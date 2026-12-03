/**
 * ia.vek v1.9.70 — o CARTÃO DO QUADRO, desenho novo (Rodrigo 03/12; Maestro 182816). Só a apresentação muda.
 * Garante: o nome INTEIRO (até 2 linhas, sem `truncate`); o OLHINHO no topo e NENHUM menu de 3 pontinhos no cartão;
 * carro de interesse · valor; dono (ou "Sem dono"); a ETIQUETA (a 1ª e "+N"); o tempo RELATIVO da última mensagem
 * (o mesmo `last_message_at` de antes); MOVER embaixo, deitado, chamando o MESMO `mover` do quadro; ABRIR CONVERSA
 * chamando a MESMA `abrirNoQuadro`; e NADA de 72h nem de termômetro no cartão.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/components/kanban/KanbanCardActions", () => ({
  KanbanCardActions: () => <span data-testid="acoes-do-lead" />,
}));
vi.mock("@/components/iavek/CartaoIavek", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, CorpoDoCartaoIavek: () => <div data-testid="corpo-no-olhinho" /> };
});
// o nome do carro vem do catálogo (a consulta em cache do campo); aqui, um nome fixo para não depender da rede
vi.mock("@/components/contacts/CampoDoCatalogo", () => ({
  useNomeDoCarro: (v: unknown) => (typeof v === "string" && v ? `Carro ${v}` : null),
}));

import { CartaoCompactoIavek, haQuanto } from "@/components/iavek/CartaoCompactoIavek";
import { ConversaNoQuadroContext } from "@/components/iavek/conversa-no-quadro-contexto";
import { MoverNoQuadroContext, type ColunaDoMenu } from "@/components/kanban/mover-no-quadro";
import type { CardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";

const NOME_LONGO = "Interesse em carro — Cargo Van Branca 2019 com baú refrigerado, do anúncio de sábado";
const DUAS_HORAS_ATRAS = new Date(Date.now() - 2 * 60 * 60_000 - 5 * 60_000).toISOString();

function lead(extra: Partial<Record<string, unknown>> = {}): Lead {
  return {
    id: "lead-1",
    title: NOME_LONGO,
    status: "open",
    stage_id: "e-ia",
    contact_id: "c-1",
    contact_phone: "5500000000000",
    description: null,
    custom_fields: { carro_interesse: "Onix" },
    conversa: { id: "cv-1", preview: "Tem o carro ainda?", last_message_at: DUAS_HORAS_ATRAS },
    ...extra,
  } as unknown as Lead;
}

function card(extra: Partial<Record<string, unknown>> = {}): CardInput {
  return {
    id: "lead-1",
    title: NOME_LONGO,
    stageName: "IA Atendendo",
    owner: { kind: "user", name: "Vendedora Teste" },
    valueCents: 8_500_000,
    currency: "BRL",
    tags: ["Fonte: Meta ads", "Pagamento: financiado", "Entrada: até 5 mil"],
    ...extra,
  } as unknown as CardInput;
}

const COLUNAS: ColunaDoMenu[] = [
  { id: "e-ia", nome: "IA Atendendo", quantidade: 10, totalCents: 0 },
  { id: "e-aguardando", nome: "Aguardando atendimento", quantidade: 3, totalCents: 0 },
];

function montar(
  o: { lead?: Lead; card?: CardInput; mover?: (l: Lead, e: string) => void; abrir?: (id: string) => void; dossie?: () => void } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Ctx = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ConversaNoQuadroContext.Provider value={o.abrir ?? vi.fn()}>
        <MoverNoQuadroContext.Provider value={{ colunas: COLUNAS, mover: o.mover ?? vi.fn(), congelar: vi.fn() }}>
          <div onClick={() => o.dossie?.()}>{children}</div>
        </MoverNoQuadroContext.Provider>
      </ConversaNoQuadroContext.Provider>
    </QueryClientProvider>
  );
  return render(<CartaoCompactoIavek card={o.card ?? card()} lead={o.lead ?? lead()} pipelineId="p-1" decidirClique={() => {}} />, {
    wrapper: Ctx,
  });
}

describe("v1.9.70: o cartão do quadro, desenho novo", () => {
  it("o nome vem INTEIRO (sem truncar), em até 2 linhas, com o olhinho no topo e SEM menu de 3 pontinhos", () => {
    montar();
    const nome = screen.getByTestId("nome-do-lead");
    expect(nome.textContent).toBe(NOME_LONGO);
    expect(nome.className).toContain("line-clamp-2");
    expect(nome.className).toContain("break-words");
    expect(nome.className).not.toMatch(/(^|\s)truncate(\s|$)/);
    expect(nome.querySelector("button")?.className ?? "").not.toMatch(/(^|\s)truncate(\s|$)/);
    // o olhinho divide a 1ª linha com o nome
    expect(nome.parentElement?.querySelector('[data-testid="olhinho-do-lead"]')).toBeTruthy();
    // o menu de ações fica DENTRO do olhinho, nunca no cartão fechado
    expect(screen.queryByTestId("acoes-do-lead")).toBeNull();
    expect(screen.queryByRole("button", { name: /mais|opções|⋮|…/i })).toBeNull();
  });

  it("carro de interesse · valor; dono; e '—' / 'Sem dono' quando não há", () => {
    const { unmount } = montar();
    expect(screen.getByTestId("carro-no-cartao").textContent).toBe("Carro Onix");
    expect(screen.getByTestId("valor-no-cartao").textContent).toMatch(/R\$\s?85\.000/);
    expect(screen.getByTestId("responsavel-no-cartao").textContent).toBe("Vendedora Teste");
    unmount();
    montar({
      lead: lead({ custom_fields: {} }),
      card: card({ valueCents: null, owner: { kind: "none", name: null } }),
    });
    expect(screen.getByTestId("carro-no-cartao").textContent).toBe("—");
    expect(screen.getByTestId("valor-no-cartao").textContent).toBe("—");
    expect(screen.getByTestId("responsavel-no-cartao").textContent).toBe("Sem dono");
  });

  it("a ETIQUETA aparece (a 1ª, com '+N' e todas no title); sem etiqueta, a linha some", () => {
    const { unmount } = montar();
    const linha = screen.getByTestId("etiqueta-no-cartao");
    expect(linha.textContent).toContain("Fonte: Meta ads");
    expect(screen.getByTestId("etiquetas-a-mais").textContent).toBe("+2");
    expect(linha.getAttribute("title")).toBe("Fonte: Meta ads, Pagamento: financiado, Entrada: até 5 mil");
    unmount();
    montar({ card: card({ tags: [] }) });
    expect(screen.queryByTestId("etiqueta-no-cartao")).toBeNull();
  });

  it("o tempo da última mensagem é RELATIVO e usa o MESMO last_message_at de antes (a hora exata no title)", () => {
    montar();
    const tempo = screen.getByTestId("ultimo-horario");
    expect(tempo.textContent).toBe("há 2 h");
    expect(tempo.getAttribute("title")).toMatch(/^Última mensagem: hoje \d\d:\d\d$|^Última mensagem: ontem \d\d:\d\d$/);
    const fonte = readFileSync("components/iavek/CartaoCompactoIavek.tsx", "utf8");
    expect(fonte).toMatch(/haQuanto\(lead\.conversa\?\.last_message_at/);
  });

  it("haQuanto: agora / min / h / d, e null sem data", () => {
    const agora = new Date("2026-12-03T12:00:00Z");
    expect(haQuanto("2026-12-03T11:59:40Z", undefined, agora)).toBe("agora");
    expect(haQuanto("2026-12-03T11:55:00Z", undefined, agora)).toBe("há 5 min");
    expect(haQuanto("2026-12-03T09:30:00Z", undefined, agora)).toBe("há 2 h");
    expect(haQuanto("2026-11-30T12:00:00Z", undefined, agora)).toBe("há 3 d");
    expect(haQuanto(null, undefined, agora)).toBeNull();
    expect(haQuanto("lixo", undefined, agora)).toBeNull();
  });

  it("MOVER fica embaixo, deitado (◀ ▶ só enfeite) e chama o MESMO mover do quadro, sem abrir o dossiê", async () => {
    const mover = vi.fn();
    const dossie = vi.fn();
    montar({ mover, dossie });
    const botao = screen.getByTestId("mover-para-coluna");
    expect(botao.getAttribute("data-horizontal")).toBe("true");
    expect(botao.textContent).toBe("◀MOVER▶");
    expect(botao.className).not.toMatch(/writing-mode|vertical/);
    await userEvent.click(botao);
    const itens = await screen.findAllByTestId("coluna-do-menu");
    const aguardando = itens[1];
    if (!aguardando) throw new Error("a 2ª coluna do menu não apareceu");
    await userEvent.click(aguardando);
    await waitFor(() => expect(mover).toHaveBeenCalledWith(expect.objectContaining({ id: "lead-1" }), "e-aguardando"));
    expect(dossie).not.toHaveBeenCalled();
  });

  it("ABRIR CONVERSA fica à direita, discreto, e chama a MESMA abrirNoQuadro (sem abrir o dossiê)", async () => {
    const abrir = vi.fn();
    const dossie = vi.fn();
    montar({ abrir, dossie });
    const linhaDeBaixo = screen.getByTestId("mover-para-coluna").closest("div.flex.items-center.justify-between");
    if (!linhaDeBaixo) throw new Error("a linha de baixo não apareceu");
    const botao = within(linhaDeBaixo as HTMLElement).getByTestId("botao-abrir-conversa");
    expect(botao.textContent).toContain("Abrir conversa");
    // discreto: contorno, não o azul cheio de antes
    expect(botao.className).not.toContain("bg-primary text-primary-foreground");
    await userEvent.click(botao);
    expect(abrir).toHaveBeenCalledWith("lead-1");
    expect(dossie).not.toHaveBeenCalled();
  });

  it("SEM 72h e SEM termômetro no cartão (o relógio fica dentro da conversa, com o MANTER ATIVO)", () => {
    montar();
    expect(screen.queryByText(/72\s?h|MANTER ATIVO|Quente|Morno|Frio/i)).toBeNull();
    const fonte = readFileSync("components/iavek/CartaoCompactoIavek.tsx", "utf8");
    expect(fonte).not.toMatch(/manter-ativo|RelogioDas72|ScoreSlot|crm_lead_scores|termometro/i);
  });
});
