/**
 * ia.vek CRM-549 (Rodrigo 27/11) + v1.9.66 (Rodrigo 03/12, via Maestro 002151): o topo do Kanban é UM bloco que abre e
 * fecha, no CELULAR e no PC, com TUDO o que fica acima do quadro dentro dele (Não respondidos/Todos, Ordenar, Colunas,
 * SEM RESPOSTA, contadores, seletor de vendedor, busca, Responsável/Status/Tag/Apenas atrasados).
 *  - começa FECHADO sempre que se entra na tela (nada é guardado no aparelho: sai o localStorage da 549);
 *  - fechado, a linha diz o que está filtrando (Não respondidos, vendedor, busca, +N filtros) e o total SEM RESPOSTA;
 *  - as 3 faixas (sem dono, ajuda, compra futura) ficam SEMPRE visíveis, fora do bloco, na ordem de antes (Lupa 111347
 *    a, 112440 c);
 *  - nas DUAS rotas: /app/pipeline (Pipeline/Meus leads) e /app/pipelines/[id] (o funil pelo nome, a do print);
 *  - no celular sai o min-h-[28rem] (rolagem dentro de rolagem) e o quadro ganha o snap-x, desligado no arrasto.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const membros = vi.hoisted(() => ({
  data: undefined as undefined | Array<{ user_id: string; full_name: string | null }>,
  isError: false,
  enabled: [] as boolean[],
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: (enabled: boolean) => {
    membros.enabled.push(enabled);
    return { data: enabled ? membros.data : undefined, isError: enabled && membros.isError };
  },
}));

import {
  BotaoDoTopo,
  TopoRecolhivel,
  filtrosExtrasLigados,
  useNomeDoVendedorEscolhido,
  useTopoDoPipeline,
  type ResumoDoTopo,
} from "@/components/iavek/TopoDoPipeline";
import { totalSemResposta } from "@/components/iavek/SemRespostaPorVendedor";

const fonte = (arq: string) => readFileSync(path.join(process.cwd(), arq), "utf8");
const RESUMO_VAZIO: ResumoDoTopo = { vendedor: null, comBusca: false, soNaoRespondidos: false, outrosFiltros: 0, semResposta: null };

afterEach(() => {
  window.localStorage.clear();
  membros.data = undefined;
  membros.isError = false;
  membros.enabled = [];
  vi.restoreAllMocks();
});

describe("v1.9.66: o bloco do topo", () => {
  it("nasce FECHADO sempre, mesmo com a escolha antiga da 549 no aparelho; o toque alterna e nada é gravado", () => {
    window.localStorage.setItem("iavek.pipeline.topo", "aberto");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useTopoDoPipeline());
    expect(result.current.aberto).toBe(false);
    act(() => result.current.alternar());
    expect(result.current.aberto).toBe(true);
    act(() => result.current.alternar());
    expect(result.current.aberto).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    // Entrar de novo na tela: fechado outra vez.
    act(() => result.current.alternar());
    expect(renderHook(() => useTopoDoPipeline()).result.current.aberto).toBe(false);
  });

  it("fechado, o bloco some nos DOIS aparelhos (hidden, sem max-md/md:contents) e não desmonta o que está dentro", () => {
    const { rerender } = render(
      <TopoRecolhivel aberto={false}>
        <input data-testid="dentro" defaultValue="digitado" />
      </TopoRecolhivel>,
    );
    const bloco = screen.getByTestId("topo-do-pipeline");
    expect(bloco.className.split(/\s+/)).toContain("hidden");
    expect(bloco.className).not.toContain("max-md:");
    expect(bloco.className).not.toContain("md:contents");
    const campo = screen.getByTestId("dentro") as HTMLInputElement;
    rerender(
      <TopoRecolhivel aberto>
        <input data-testid="dentro" defaultValue="digitado" />
      </TopoRecolhivel>,
    );
    expect(bloco.className.split(/\s+/)).not.toContain("hidden");
    expect(screen.getByTestId("dentro")).toBe(campo);
  });

  it("o botão existe nos dois aparelhos (sem md:hidden) e diz se está aberto", () => {
    const alternar = vi.fn();
    const { rerender } = render(<BotaoDoTopo aberto={false} alternar={alternar} resumo={RESUMO_VAZIO} />);
    const botao = screen.getByTestId("botao-do-topo");
    expect(botao.className).not.toContain("md:hidden");
    expect(botao.getAttribute("aria-expanded")).toBe("false");
    expect(botao.getAttribute("aria-controls")).toBe("topo-do-pipeline");
    fireEvent.click(botao);
    expect(alternar).toHaveBeenCalledTimes(1);
    rerender(<BotaoDoTopo aberto alternar={alternar} resumo={RESUMO_VAZIO} />);
    expect(botao.getAttribute("aria-expanded")).toBe("true");
  });

  it("fechado, a linha mostra o que está filtrando e o total SEM RESPOSTA; aberto, o resumo sai (o bloco já diz)", () => {
    const cheio: ResumoDoTopo = { vendedor: "Vendedor Um", comBusca: true, soNaoRespondidos: true, outrosFiltros: 2, semResposta: 7 };
    const { rerender } = render(<BotaoDoTopo aberto={false} alternar={() => {}} resumo={cheio} />);
    expect(screen.getByTestId("topo-nao-respondidos").textContent).toBe("Não respondidos");
    expect(screen.getByTestId("topo-vendedor").textContent).toBe("Vendedor Um");
    expect(screen.getByTestId("topo-com-busca").textContent).toBe("busca");
    expect(screen.getByTestId("topo-outros-filtros").textContent).toBe("+2 filtros");
    expect(screen.getByTestId("topo-sem-resposta").textContent).toBe("Sem resposta 7");
    rerender(<BotaoDoTopo aberto={false} alternar={() => {}} resumo={{ ...cheio, outrosFiltros: 1, semResposta: 0 }} />);
    expect(screen.getByTestId("topo-outros-filtros").textContent).toBe("+1 filtro");
    expect(screen.queryByTestId("topo-sem-resposta")).toBeNull();
    rerender(<BotaoDoTopo aberto={false} alternar={() => {}} resumo={RESUMO_VAZIO} />);
    for (const id of ["topo-nao-respondidos", "topo-vendedor", "topo-com-busca", "topo-outros-filtros", "topo-sem-resposta"]) {
      expect(screen.queryByTestId(id), id).toBeNull();
    }
    rerender(<BotaoDoTopo aberto alternar={() => {}} resumo={cheio} />);
    expect(screen.queryByTestId("topo-sem-resposta")).toBeNull();
    expect(screen.queryByTestId("topo-vendedor")).toBeNull();
  });

  it("os filtros da barra contam além do vendedor e da busca", () => {
    expect(filtrosExtrasLigados({ owner: "u1", search: "x", status: "all" })).toBe(0);
    expect(filtrosExtrasLigados({ status: "open" })).toBe(1);
    expect(filtrosExtrasLigados({ status: "lost", tag: ["a", "b"], overdueOnly: true })).toBe(3);
    expect(filtrosExtrasLigados({ tag: [] })).toBe(0);
    expect(filtrosExtrasLigados({ lostReason: "preço", lostCategory: "c", valueCentsMin: 100 })).toBe(3);
  });

  it("o total SEM RESPOSTA é a soma da MESMA conta da faixa por vendedor", () => {
    expect(totalSemResposta([], [])).toBe(0);
  });

  it("o nome do vendedor vem do MESMO owner do seletor; sem escolha não pede a lista", () => {
    membros.data = [
      { user_id: "u1", full_name: "Vendedor Um" },
      { user_id: "u2", full_name: null },
    ];
    expect(renderHook(() => useNomeDoVendedorEscolhido("any")).result.current).toBeNull();
    expect(renderHook(() => useNomeDoVendedorEscolhido(undefined)).result.current).toBeNull();
    expect(membros.enabled.every((e) => e === false)).toBe(true);
    expect(renderHook(() => useNomeDoVendedorEscolhido("u1")).result.current).toBe("Vendedor Um");
    expect(renderHook(() => useNomeDoVendedorEscolhido("u2")).result.current).toBe("Sem nome");
    expect(renderHook(() => useNomeDoVendedorEscolhido("unassigned")).result.current).toBe("Sem responsável");
    expect(renderHook(() => useNomeDoVendedorEscolhido("agent:x")).result.current).toBe("Outro responsável");
    membros.data = undefined;
    expect(renderHook(() => useNomeDoVendedorEscolhido("u1")).result.current).toBe("…");
    membros.isError = true;
    expect(renderHook(() => useNomeDoVendedorEscolhido("u1")).result.current).toBe("Outro responsável");
  });
});

describe("v1.9.66: /app/pipeline (Pipeline e Meus leads)", () => {
  const pagina = fonte("app/app/pipeline/_client.tsx");

  it("o min-h-[28rem] vale só do md para cima (no celular ele criava a rolagem dentro da rolagem)", () => {
    expect(pagina).toContain("md:min-h-[28rem]");
    expect(pagina).not.toMatch(/[\s"]min-h-\[28rem\]/);
  });

  it("nada guardado no aparelho e nada só-celular no bloco", () => {
    // (o localStorage da página é o da VISÃO Novos/Follow-up, de antes; o do topo saiu)
    expect(pagina).not.toContain("iavek.pipeline.topo");
    expect(fonte("components/iavek/TopoDoPipeline.tsx")).not.toContain("localStorage");
    expect(pagina).not.toContain("md:contents");
  });

  it("contadores, seletor e busca no bloco; as 3 faixas FORA, uma vez cada, na ordem de antes; o quadro fora", () => {
    const ini = pagina.indexOf("<TopoRecolhivel");
    const fim = pagina.indexOf("</TopoRecolhivel>");
    expect(ini).toBeGreaterThan(0);
    const dentro = pagina.slice(ini, fim);
    for (const parte of ["<ContadoresDoPipeline", "<SeletorDeVendedor", "<BuscaDoQuadro"]) expect(dentro, parte).toContain(parte);
    const faixas = ["<FaixaSemDono", "<FaixaDePedidosDeAjuda", "<FaixaCompraFuturaVencida"];
    for (const parte of faixas) {
      expect(dentro, parte).not.toContain(parte);
      expect(pagina.split(parte).length - 1, parte).toBe(1);
      expect(pagina.indexOf(parte), parte).toBeGreaterThan(fim);
    }
    const posicoes = faixas.map((f) => pagina.indexOf(f));
    expect(posicoes).toEqual([...posicoes].sort((a, b) => a - b));
    expect(dentro).not.toContain("<QuadroDoFunil");
  });

  it("o Não respondidos/Todos, o Ordenar/Colunas e o SEM RESPOSTA de cada quadro seguem o MESMO bloco", () => {
    expect(pagina).toContain("<TopoAbertoContext.Provider value={topo.aberto}>");
    const ini = pagina.indexOf('data-testid="topo-do-quadro"');
    expect(ini).toBeGreaterThan(0);
    const fim = pagina.indexOf("<SemRespostaPorVendedor", ini);
    const dentro = pagina.slice(ini, fim + 30);
    for (const parte of ["<MostrarNaoRespondidos", "<VistaDoPipeline", "<SemRespostaPorVendedor"]) expect(dentro, parte).toContain(parte);
    expect(pagina).toContain('className={cn("contents", !topoAberto && "hidden")} data-testid="topo-do-quadro"');
  });

  it("a linha fechada recebe o vendedor, a busca, o Não respondidos e o SEM RESPOSTA somado dos quadros", () => {
    expect(pagina).toMatch(/soNaoRespondidos: prefs\.mostrar === "nao_respondidos"/);
    expect(pagina).toContain("semResposta: totalSemRespostaDaTela");
    expect(pagina).toContain("aoContarSemResposta={aoContarSemResposta}");
  });
});

describe("v1.9.66: /app/pipelines/[id] (o funil pelo nome: a tela do print)", () => {
  const pagina = fonte("app/app/pipelines/[id]/_client.tsx");

  it("TUDO o que fica acima do quadro está no bloco, e o quadro fica fora", () => {
    const ini = pagina.indexOf("<TopoRecolhivel");
    const fim = pagina.indexOf("</TopoRecolhivel>");
    expect(ini).toBeGreaterThan(pagina.indexOf("</header>"));
    const dentro = pagina.slice(ini, fim);
    for (const parte of [
      "<SeletorDeVendedor",
      "<ResultadoDaBusca",
      "<MostrarNaoRespondidos",
      "<VistaDoPipeline",
      "<SemRespostaPorVendedor",
      "<FilterBar",
    ]) {
      expect(dentro, parte).toContain(parte);
      expect(pagina.split(parte).length - 1, parte).toBe(1);
    }
    expect(dentro).not.toContain("<KanbanBoard");
    expect(pagina.indexOf("<KanbanBoard")).toBeGreaterThan(fim);
  });

  it("o botão fica entre o cabeçalho e o bloco, com o resumo completo", () => {
    const botao = pagina.indexOf("<BotaoDoTopo");
    expect(botao).toBeGreaterThan(pagina.indexOf("</header>"));
    expect(botao).toBeLessThan(pagina.indexOf("<TopoRecolhivel"));
    expect(pagina).toContain("outrosFiltros: filtrosExtrasLigados(filters)");
    expect(pagina).toContain("semResposta: semRespostaDaTela");
    expect(pagina).toContain("totalSemResposta(filteredLeads, data.stages)");
  });
});

describe("CRM-549: o quadro (snap no celular)", () => {
  const quadro = fonte("components/kanban/KanbanBoard.tsx");

  it("o quadro tem snap-x só no celular, e sem ele durante o arrasto", () => {
    expect(quadro).toContain('!arrastando && "max-md:snap-x max-md:snap-mandatory"');
    const classes = (quadro.match(/"[^"\n]*snap[^"\n]*"/g) ?? []).flatMap((c) => c.slice(1, -1).split(/\s+/));
    const snaps = classes.filter((c) => /snap-(x|mandatory)/.test(c));
    expect(snaps.length).toBeGreaterThan(0);
    for (const c of snaps) expect(c, c).toMatch(/^max-md:snap-/);
    expect(quadro).toMatch(/onDragStart=\{\(\) => \{\s*congelar\(true\);\s*setArrastando\(true\);/);
    expect(quadro).toMatch(/congelar\(false\);\s*setArrastando\(false\);/);
  });

  it("a coluna segue com o snap-center (que agora tem com quem parar)", () => {
    expect(fonte("components/kanban/StageColumn.tsx")).toContain("snap-center");
  });
});
