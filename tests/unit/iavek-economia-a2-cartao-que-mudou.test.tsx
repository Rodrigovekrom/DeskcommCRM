/**
 * ia.vek economia de dados (a2), desenho 3104248c: o tempo real atualiza SÓ o cartão que mudou.
 *
 * Regras do desenho, uma a uma:
 *   - o evento só diz QUAL id olhar; o cartão vem SEMPRE da rota de sessão (`?ids=`), nunca do `payload.new` no
 *     navegador (a 0659: só o responsável vê; os filtros de lado e de contato pessoal são do servidor);
 *   - o id pedido que não volta saiu da vista (a passagem de A para B): sai da tela de A;
 *   - o id DESCONHECIDO (não está na tela) pede o quadro inteiro; o evento sem id também;
 *   - mais de 50 ids, a rota falhando, o funil ou as etapas mudando: o quadro inteiro;
 *   - a aba escondida segue igual: só marca; ao voltar, 1 recarga inteira;
 *   - a conversa que muda pede só os cartões do contato, no fim da leva de 30 s.
 *
 * Controle VERMELHO: na base (1891b2fc4), o evento de um cartão da tela relia o quadro INTEIRO (sem `ids=`).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
const canais = vi.hoisted(() => ({} as Record<string, (p: unknown) => void>));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (o: { name: string; onChange?: (p: unknown) => void }) => {
    if (o.onChange) canais[o.name] = o.onChange;
    return { status: "SUBSCRIBED", ultimaEntrega: null };
  },
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({ useRefetchDeSeguranca: () => undefined }));
vi.mock("@/lib/iavek/vez-do-quadro", () => ({ liberarDepoisDoQuadro: () => {} }));

import { ESPERA_COM_MUTACAO_MS, TENTATIVAS_COM_MUTACAO, useBoard } from "@/hooks/kanban/useBoard";
import { aplicarCartoes, idsDosContatos, lerIdsPedidos, MAX_CARTOES_POR_PEDIDO, planejarLeva } from "@/lib/kanban/cartoes-do-quadro";
import type { BoardData } from "@/lib/kanban/types";

const L = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, "0")}`;
const C1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const ETAPAS = [{ id: "s1", name: "Novo", position: 0 }];
const FUNIL = { id: "p1", organization_id: "o1", settings: null };
type Cartao = { id: string; title: string; contact_id: string | null; stage_id: string; updated_at: string };
const cartao = (n: number, extra: Partial<Cartao> = {}): Cartao => ({
  id: L(n),
  title: `lead ${n}`,
  contact_id: null,
  stage_id: "s1",
  updated_at: "2026-12-24T01:00:00.000Z",
  ...extra,
});
const quadro = (leads: Cartao[], stages: unknown[] = ETAPAS) => ({ pipeline: FUNIL, stages, leads }) as unknown as BoardData;

/** O servidor: o quadro inteiro e, no `?ids=`, só os pedidos que existem nele (como a rota). */
let servidor: BoardData;
let rotaDosCartoes: "ok" | "falha" = "ok";
const idsDaUrl = (u: unknown) => new URL(String(u), "http://x").searchParams.get("ids");
const pedidosDeCartoes = () => get.mock.calls.map(([u]) => idsDaUrl(u)).filter((v): v is string => v !== null);
const quadrosInteiros = () => get.mock.calls.filter(([u]) => idsDaUrl(u) === null).length;

let visivel: "visible" | "hidden" = "visible";
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visivel });
const mudarAba = (v: "visible" | "hidden") => {
  visivel = v;
  document.dispatchEvent(new Event("visibilitychange"));
};

let qcDoTeste: QueryClient;
function montar(agruparEventosMs = 20) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qcDoTeste = qc;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return renderHook(() => useBoard("p1", { agruparEventosMs }), { wrapper });
}
const eventoDoLead = (p: unknown) =>
  Object.entries(canais).find(([n]) => n.startsWith("kanban-") && !n.includes("conversas"))?.[1]?.(p);
const eventoDaConversa = (p: unknown) => Object.entries(canais).find(([n]) => n.startsWith("kanban-conversas-"))?.[1]?.(p);
const titulos = (r: ReturnType<typeof montar>) =>
  ((r.result.current.data?.leads ?? []) as unknown as Cartao[]).map((l) => `${l.id.slice(-1)}:${l.title}`);

async function pronto() {
  const r = montar();
  await waitFor(() => expect(r.result.current.isSuccess).toBe(true));
  get.mockClear();
  return r;
}

beforeEach(() => {
  visivel = "visible";
  rotaDosCartoes = "ok";
  servidor = quadro([cartao(1), cartao(2, { contact_id: C1 }), cartao(3)]);
  get.mockImplementation(async (url: string) => {
    const ids = idsDaUrl(url);
    if (ids === null) return { data: servidor };
    if (rotaDosCartoes === "falha") throw new Error("rota fora");
    const pedidos = new Set(ids.split(","));
    return { data: { ...servidor, leads: servidor.leads.filter((l) => pedidos.has(l.id)) } };
  });
});
afterEach(() => {
  get.mockReset();
  vi.useRealTimers();
});

describe("(a2) o evento de um cartão da tela pede SÓ esse cartão, pela rota de sessão", () => {
  it("1 evento = 1 pedido `?ids=` daquele id, 0 quadros inteiros, e o cartão trocado com o que a ROTA devolveu", async () => {
    const r = await pronto();
    servidor = quadro([cartao(1), cartao(2, { contact_id: C1, title: "lead 2 (servidor)" }), cartao(3)]);
    // o payload traz outro título: o quadro NÃO o usa (o cartão vem da rota)
    await act(async () => eventoDoLead({ new: { id: L(2), title: "do payload", owner_user_id: "x" } }));
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(2)]));
    await waitFor(() => expect(titulos(r)).toEqual(["1:lead 1", "2:lead 2 (servidor)", "3:lead 3"]));
    expect(quadrosInteiros()).toBe(0);
    expect(JSON.stringify(r.result.current.data)).not.toContain("do payload");
  });

  it("a leva junta os ids: 3 eventos de 2 cartões = 1 pedido com os 2", async () => {
    await pronto();
    await act(async () => {
      eventoDoLead({ new: { id: L(1) } });
      eventoDoLead({ new: { id: L(3) } });
      eventoDoLead({ new: { id: L(1) } });
    });
    await waitFor(() => expect(pedidosDeCartoes()).toHaveLength(1));
    expect(pedidosDeCartoes()[0]!.split(",").sort()).toEqual([L(1), L(3)]);
    expect(quadrosInteiros()).toBe(0);
  });

  it("a PASSAGEM: o id pedido não volta (saiu da vista) e o cartão SAI da tela", async () => {
    const r = await pronto();
    servidor = quadro([cartao(1), cartao(3)]); // o L(2) foi para outro dono: a rota não o devolve
    await act(async () => eventoDoLead({ new: { id: L(2) } }));
    await waitFor(() => expect(titulos(r)).toEqual(["1:lead 1", "3:lead 3"]));
    expect(quadrosInteiros()).toBe(0);
  });

  it("o DELETE (só o old.id) também vai pela rota; o que não volta sai", async () => {
    const r = await pronto();
    servidor = quadro([cartao(1), cartao(2, { contact_id: C1 })]);
    await act(async () => eventoDoLead({ old: { id: L(3) } }));
    await waitFor(() => expect(titulos(r)).toEqual(["1:lead 1", "2:lead 2"]));
    expect(pedidosDeCartoes()).toEqual([L(3)]);
  });

  it("sem agrupamento (a outra tela): 1 evento = 1 pedido do cartão, na hora", async () => {
    const r = montar(0);
    await waitFor(() => expect(r.result.current.isSuccess).toBe(true));
    get.mockClear();
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1)]));
    expect(quadrosInteiros()).toBe(0);
  });
});

describe("(a2) a fila dos cartões e o quadro inteiro no meio", () => {
  it("FILA: a 2ª leva só pede os cartões depois que a 1ª respondeu (a resposta velha nunca chega por último)", async () => {
    const r = await pronto();
    let soltar!: () => void;
    const original = get.getMockImplementation()!;
    get.mockImplementationOnce((url: string) => new Promise((ok) => (soltar = () => ok(original(url)))));
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1)]));
    servidor = quadro([cartao(1), cartao(2, { contact_id: C1 }), cartao(3, { title: "três" })]);
    await act(async () => eventoDoLead({ new: { id: L(3) } }));
    await new Promise((ok) => setTimeout(ok, 80));
    expect(pedidosDeCartoes()).toEqual([L(1)]);
    await act(async () => soltar());
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1), L(3)]));
    await waitFor(() => expect(titulos(r)).toEqual(["1:lead 1", "2:lead 2", "3:três"]));
    expect(quadrosInteiros()).toBe(0);
  });

  it("o quadro INTEIRO chega enquanto os cartões vêm: os cartões (mais velhos) não entram por cima dele", async () => {
    const r = await pronto();
    let soltar!: () => void;
    const velho = { data: { ...servidor, leads: [cartao(1, { title: "velho" })] } };
    get.mockImplementationOnce(() => new Promise((ok) => (soltar = () => ok(velho))));
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1)]));
    servidor = quadro([cartao(1, { title: "do inteiro" }), cartao(2, { contact_id: C1 }), cartao(3)]);
    await act(async () => qcDoTeste.invalidateQueries({ queryKey: ["board", "p1"], exact: true }));
    await waitFor(() => expect(titulos(r)[0]).toBe("1:do inteiro"));
    await act(async () => soltar());
    await new Promise((ok) => setTimeout(ok, 50));
    expect(titulos(r)[0]).toBe("1:do inteiro");
    expect(quadrosInteiros()).toBe(1);
  });
});

describe("(a2) com uma MUTAÇÃO em curso (Lupa 115452): a resposta dos cartões não desfaz o otimismo", () => {
  /** Uma mutação em voo no MESMO QueryClient (o arrasto do useMoveCard, a edição do useUpdateLead). */
  function mutacaoEmVoo() {
    let terminar!: () => void;
    const fim = new Promise<void>((ok) => (terminar = ok));
    void qcDoTeste.getMutationCache().build(qcDoTeste, { mutationFn: () => fim }).execute(undefined);
    return terminar;
  }
  const arrastarOtimista = (n: number, etapa: string) =>
    qcDoTeste.setQueryData<BoardData>(["board", "p1"], (q) =>
      q ? { ...q, leads: q.leads.map((l) => (l.id === L(n) ? { ...l, stage_id: etapa, title: "arrastado" } : l)) } : q,
    );
  const etapaDe = (r: ReturnType<typeof montar>, n: number) =>
    ((r.result.current.data?.leads ?? []) as unknown as Cartao[]).find((l) => l.id === L(n))?.stage_id;

  it("arrasto DURANTE o pedido de cartões: o cartão não volta; o pedido é refeito depois da mutação", async () => {
    const r = await pronto();
    let soltar!: () => void;
    const velho = { data: { ...servidor, leads: [cartao(1)] } }; // lido antes do commit: etapa s1
    get.mockImplementationOnce(() => new Promise((ok) => (soltar = () => ok(velho))));
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1)]));
    let terminar!: () => void;
    await act(async () => {
      terminar = mutacaoEmVoo();
      arrastarOtimista(1, "s2");
    });
    await waitFor(() => expect(etapaDe(r, 1)).toBe("s2"));
    await act(async () => soltar());
    await new Promise((ok) => setTimeout(ok, 50));
    expect(etapaDe(r, 1)).toBe("s2"); // o cartão NÃO voltou sob o cursor
    // o commit assentou no servidor e a mutação termina: o pedido refeito traz o cartão do servidor
    servidor = quadro([cartao(1, { stage_id: "s2", title: "do servidor" }), cartao(2, { contact_id: C1 }), cartao(3)]);
    await act(async () => terminar());
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1), L(1)]), { timeout: ESPERA_COM_MUTACAO_MS + 1_500 });
    await waitFor(() => expect(titulos(r)[0]).toBe("1:do servidor"));
    expect(etapaDe(r, 1)).toBe("s2");
    expect(quadrosInteiros()).toBe(0);
  });

  it("mutação em curso ANTES do pedido: nem pede; espera e pede depois", async () => {
    const r = await pronto();
    let terminar!: () => void;
    await act(async () => {
      terminar = mutacaoEmVoo();
      arrastarOtimista(1, "s2");
    });
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await new Promise((ok) => setTimeout(ok, 80));
    expect(pedidosDeCartoes()).toEqual([]);
    expect(etapaDe(r, 1)).toBe("s2");
    servidor = quadro([cartao(1, { stage_id: "s2" }), cartao(2, { contact_id: C1 }), cartao(3)]);
    await act(async () => terminar());
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(1)]), { timeout: ESPERA_COM_MUTACAO_MS + 1_500 });
    expect(quadrosInteiros()).toBe(0);
  });

  it(`a mutação que não termina: depois de ${TENTATIVAS_COM_MUTACAO} esperas, o quadro inteiro (a mudança não se perde)`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pronto();
    await act(async () => void mutacaoEmVoo());
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    for (let i = 0; i < TENTATIVAS_COM_MUTACAO; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ESPERA_COM_MUTACAO_MS);
      });
    }
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([]);
  });
});

describe("(a2) o que pede o quadro INTEIRO", () => {
  it("o id DESCONHECIDO (lead novo, ou que entrou na vista): o quadro inteiro, sem pedir cartões", async () => {
    const r = await pronto();
    servidor = quadro([cartao(1), cartao(2, { contact_id: C1 }), cartao(3), cartao(9)]);
    await act(async () => eventoDoLead({ new: { id: L(9) } }));
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([]);
    await waitFor(() => expect(titulos(r)).toContain("9:lead 9"));
  });

  it("o desconhecido junto com um conhecido na mesma leva: o quadro inteiro", async () => {
    await pronto();
    await act(async () => {
      eventoDoLead({ new: { id: L(1) } });
      eventoDoLead({ new: { id: L(9) } });
    });
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([]);
  });

  it("o evento SEM id: o quadro inteiro", async () => {
    await pronto();
    await act(async () => eventoDoLead({}));
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([]);
  });

  it("a rota dos cartões FALHOU: o quadro inteiro (o cartão não fica velho calado)", async () => {
    await pronto();
    rotaDosCartoes = "falha";
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([L(1)]);
  });

  it("as ETAPAS mudaram (etapa criada ou renomeada): a resposta dos cartões não entra, vem o quadro inteiro", async () => {
    const r = await pronto();
    servidor = quadro([cartao(1, { title: "novo" }), cartao(2, { contact_id: C1 }), cartao(3)], [
      { id: "s1", name: "Novo (renomeada)", position: 0 },
    ]);
    await act(async () => eventoDoLead({ new: { id: L(1) } }));
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    await waitFor(() =>
      expect((r.result.current.data?.stages as unknown as Array<{ name: string }>)[0]?.name).toBe("Novo (renomeada)"),
    );
  });

  it("aba ESCONDIDA: nenhum pedido (nem de cartão); ao voltar, 1 quadro inteiro", async () => {
    await pronto();
    act(() => mudarAba("hidden"));
    await act(async () => {
      eventoDoLead({ new: { id: L(1) } });
      eventoDoLead({ new: { id: L(2) } });
    });
    await new Promise((ok) => setTimeout(ok, 60));
    expect(get.mock.calls.length).toBe(0);
    act(() => mudarAba("visible"));
    await waitFor(() => expect(quadrosInteiros()).toBe(1));
    expect(pedidosDeCartoes()).toEqual([]);
  });
});

describe("(a2) a conversa que muda pede só os cartões do contato, no fim da leva de 30 s", () => {
  it("2 mensagens do contato C1 em 30 s = 1 pedido do cartão dele; 0 quadros inteiros", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await pronto();
    await act(async () => {
      eventoDaConversa({ new: { id: "conv1", contact_id: C1, last_message_preview: "oi" } });
      eventoDaConversa({ new: { id: "conv1", contact_id: C1, last_message_preview: "oi de novo" } });
      eventoDaConversa({ new: { id: "conv9", contact_id: "contato-de-fora" } });
    });
    expect(get.mock.calls.length).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await waitFor(() => expect(pedidosDeCartoes()).toEqual([L(2)]));
    expect(quadrosInteiros()).toBe(0);
  });
});

describe("(a2) as regras puras", () => {
  const atual = quadro([cartao(1), cartao(2, { contact_id: C1 }), cartao(3)]);

  it("planejarLeva: conhecido = cartões; desconhecido, sem id, vazio, sem quadro ou acima de 50 = inteiro", () => {
    expect(planejarLeva(atual, [L(1), L(1), L(3)], false)).toEqual({ tipo: "cartoes", ids: [L(1), L(3)] });
    expect(planejarLeva(atual, [L(1), L(9)], false)).toEqual({ tipo: "inteiro" });
    expect(planejarLeva(atual, [L(1)], true)).toEqual({ tipo: "inteiro" });
    expect(planejarLeva(atual, [], false)).toEqual({ tipo: "inteiro" });
    expect(planejarLeva(undefined, [L(1)], false)).toEqual({ tipo: "inteiro" });
    const grande = quadro(Array.from({ length: 60 }, (_, i) => cartao(i + 1)));
    const muitos = Array.from({ length: MAX_CARTOES_POR_PEDIDO + 1 }, (_, i) => L(i + 1));
    expect(planejarLeva(grande, muitos, false)).toEqual({ tipo: "inteiro" });
    expect(planejarLeva(grande, muitos.slice(0, MAX_CARTOES_POR_PEDIDO), false).tipo).toBe("cartoes");
  });

  it("aplicarCartoes: troca no lugar, tira o que não voltou, deixa o resto; funil ou etapas diferentes = null", () => {
    const resposta = quadro([cartao(3, { title: "três" })]);
    const junto = aplicarCartoes(atual, [L(1), L(3)], resposta)!;
    expect((junto.leads as unknown as Cartao[]).map((l) => `${l.id.slice(-1)}:${l.title}`)).toEqual(["2:lead 2", "3:três"]);
    expect(aplicarCartoes(atual, [L(1)], quadro([], [{ id: "s2" }]))).toBeNull();
    expect(aplicarCartoes(atual, [L(1)], { ...quadro([]), pipeline: { ...FUNIL, settings: { x: 1 } } } as unknown as BoardData)).toBeNull();
    // o que veio sem ter sido pedido não entra
    expect(aplicarCartoes(atual, [L(1)], quadro([cartao(1), cartao(7)]))!.leads.map((l) => l.id)).toEqual([L(1), L(2), L(3)]);
  });

  it("idsDosContatos: só os cartões da tela daqueles contatos", () => {
    expect(idsDosContatos(atual, [C1, "outro"])).toEqual([L(2)]);
    expect(idsDosContatos(atual, [])).toEqual([]);
    expect(idsDosContatos(undefined, [C1])).toEqual([]);
  });

  it("lerIdsPedidos: sem o parâmetro = null; vazio, não-uuid ou acima de 50 = inválido; repetidos saem", () => {
    expect(lerIdsPedidos(null)).toBeNull();
    expect(lerIdsPedidos("")).toBe("invalido");
    expect(lerIdsPedidos(`${L(1)},x`)).toBe("invalido");
    expect(lerIdsPedidos(`${L(1)},${L(1)}, ${L(2)}`)).toEqual([L(1), L(2)]);
    const muitos = Array.from({ length: 51 }, (_, i) => L(i + 1)).join(",");
    expect(lerIdsPedidos(muitos)).toBe("invalido");
  });
});
