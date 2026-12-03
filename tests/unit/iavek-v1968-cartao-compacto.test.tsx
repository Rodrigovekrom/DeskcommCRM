/**
 * ia.vek v1.9.68 — o CARTÃO COMPACTO (o D1b aprovado pelo Rodrigo em 03/12; Maestro 044256).
 * (v1.9.70: o desenho mudou — ver iavek-v1970-cartao-novo.test.tsx; aqui seguem as garantias que não mudaram.)
 * Garante: 2 linhas (nome + olhinho; responsável + hora + "Conversa"); o olhinho abre a organização do lead com "—"
 * onde não há dado e o corpo de sempre DENTRO dele (nada se perdeu); "Abrir o lead completo" abre o dossiê; clicar
 * DENTRO do olhinho não abre o dossiê por baixo; o MOVER é um BOTÃO lateral que abre a lista das colunas REAIS do
 * funil e move; "Conversa" abre a conversa no quadro; NÃO há termômetro; e o olhinho NÃO tem nota interna nem linha do tempo.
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
  return {
    ...real,
    // o corpo de sempre é testado nos testes dele; aqui só importa que ele vai DENTRO do olhinho, sem o MOVER e o botão
    CorpoDoCartaoIavek: ({ noOlhinho }: { noOlhinho?: boolean }) => (
      <div data-testid="corpo-no-olhinho" data-sem-mover-e-botao={String(Boolean(noOlhinho))} />
    ),
  };
});

import { CartaoCompactoIavek } from "@/components/iavek/CartaoCompactoIavek";
import { ConversaNoQuadroContext } from "@/components/iavek/conversa-no-quadro-contexto";
import { MoverNoQuadroContext, type ColunaDoMenu } from "@/components/kanban/mover-no-quadro";
import type { CardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";

const LEAD = {
  id: "lead-1",
  title: "Cliente de Teste",
  status: "open",
  stage_id: "e-ia",
  contact_id: "c-1",
  contact_phone: "5500000000000",
  description: null,
  custom_fields: { forma_pagamento: "financiamento" },
  conversa: { id: "cv-1", preview: "Tem o carro ainda?", last_message_at: new Date().toISOString() },
} as unknown as Lead;

const CARD = {
  id: "lead-1",
  title: "Cliente de Teste",
  stageName: "IA Atendendo",
  owner: { kind: "user", name: "Vendedora Teste" },
  tags: [],
} as unknown as CardInput;

const COLUNAS: ColunaDoMenu[] = [
  { id: "e-ia", nome: "IA Atendendo", quantidade: 10, totalCents: 0 },
  { id: "e-aguardando", nome: "Aguardando atendimento", quantidade: 3, totalCents: 0 },
  { id: "e-perdido", nome: "Perdido", quantidade: 1, totalCents: 0 },
];

function montar(extra: { onOpen?: (id: string) => void; mover?: (l: Lead, e: string) => void; abrir?: (id: string) => void; dossie?: () => void } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Ctx = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ConversaNoQuadroContext.Provider value={extra.abrir ?? vi.fn()}>
        <MoverNoQuadroContext.Provider value={{ colunas: COLUNAS, mover: extra.mover ?? vi.fn(), congelar: vi.fn() }}>
          {/* o onClick do CARD (abre o dossiê), como no KanbanCard */}
          <div onClick={() => extra.dossie?.()}>{children}</div>
        </MoverNoQuadroContext.Provider>
      </ConversaNoQuadroContext.Provider>
    </QueryClientProvider>
  );
  return render(
    <CartaoCompactoIavek card={CARD} lead={LEAD} pipelineId="p-1" decidirClique={() => extra.onOpen?.("lead-1")} onOpen={extra.onOpen} />,
    { wrapper: Ctx },
  );
}

describe("v1.9.68: o cartão compacto (D1b)", () => {
  it("2 linhas: o nome + o olhinho; o responsável + a hora + 'Conversa'; e o MOVER lateral", () => {
    montar();
    const cartao = screen.getByTestId("cartao-compacto");
    expect(within(cartao).getByText("Cliente de Teste")).toBeTruthy();
    expect(within(cartao).getByTestId("olhinho-do-lead")).toBeTruthy();
    expect(within(cartao).getByTestId("responsavel-no-cartao").textContent).toBe("Vendedora Teste");
    // v1.9.70: a hora virou relativa ("agora", "há 2 h"; a exata no title) e o MOVER deitou embaixo
    expect(within(cartao).getByTestId("ultimo-horario").textContent).toBe("agora");
    expect(within(cartao).getByTestId("ultimo-horario").getAttribute("title")).toMatch(/^Última mensagem: hoje \d\d:\d\d$/);
    expect(within(cartao).getByTestId("botao-abrir-conversa").textContent).toContain("Abrir conversa");
    const mover = within(cartao).getByTestId("mover-para-coluna");
    expect(mover.getAttribute("data-horizontal")).toBe("true");
    expect(mover.textContent).toContain("MOVER");
    // a organização NÃO fica no cartão fechado (foi para o olhinho)
    expect(screen.queryByTestId("corpo-no-olhinho")).toBeNull();
    expect(screen.queryByText("Mover para a coluna:")).toBeNull();
  });

  it("SEM termômetro (frio/morno/quente fica para outra versão)", () => {
    montar();
    expect(screen.queryByText(/Quente|Morno|Frio/)).toBeNull();
    const fonte = readFileSync("components/iavek/CartaoCompactoIavek.tsx", "utf8");
    expect(fonte).not.toMatch(/ScoreSlot|score-band|crm_lead_scores/);
  });

  it("o olhinho abre a organização: '—' onde não há dado, o corpo de sempre dentro, e 'Abrir o lead completo' abre o dossiê", async () => {
    const onOpen = vi.fn();
    const dossie = vi.fn();
    montar({ onOpen, dossie });
    await userEvent.click(screen.getByTestId("olhinho-do-lead"));
    const painel = await screen.findByTestId("olhinho-aberto");
    expect(within(painel).getByTestId("olhinho-ultima-mensagem").textContent).toContain("Tem o carro ainda?");
    // SEM nota interna e SEM linha do tempo (Rodrigo 03/12, Maestro 044742)
    expect(within(painel).queryByTestId("olhinho-nota")).toBeNull();
    expect(within(painel).queryByText(/Nota interna|Linha do tempo/)).toBeNull();
    expect(within(painel).getByTestId("olhinho-carro-anuncio").textContent).toBe("—");
    expect(within(painel).getByTestId("corpo-no-olhinho").getAttribute("data-sem-mover-e-botao")).toBe("true");
    expect(within(painel).getByTestId("acoes-do-lead")).toBeTruthy();
    // clicar DENTRO do olhinho não abre o dossiê por baixo
    await userEvent.click(within(painel).getByTestId("olhinho-ultima-mensagem"));
    expect(dossie).not.toHaveBeenCalled();
    await userEvent.click(within(painel).getByTestId("abrir-lead-completo"));
    expect(onOpen).toHaveBeenCalledWith("lead-1");
    expect(dossie).not.toHaveBeenCalled();
  });

  it("(Lupa 050103 o1) 1º toque no olhinho ABRE e não abre o dossiê; 2º toque FECHA", async () => {
    const onOpen = vi.fn();
    const dossie = vi.fn();
    montar({ onOpen, dossie });
    const olho = screen.getByTestId("olhinho-do-lead");
    await userEvent.click(olho);
    expect(await screen.findByTestId("olhinho-aberto")).toBeTruthy();
    expect(olho.getAttribute("aria-expanded")).toBe("true");
    expect(onOpen).not.toHaveBeenCalled();
    expect(dossie).not.toHaveBeenCalled();
    await userEvent.click(olho);
    await waitFor(() => expect(screen.queryByTestId("olhinho-aberto")).toBeNull());
    expect(olho.getAttribute("aria-expanded")).toBe("false");
    expect(onOpen).not.toHaveBeenCalled();
    expect(dossie).not.toHaveBeenCalled();
  });

  it("o MOVER é um BOTÃO: abre a lista das colunas REAIS (a atual marcada e desligada) e move", async () => {
    const mover = vi.fn();
    const dossie = vi.fn();
    montar({ mover, dossie });
    await userEvent.click(screen.getByTestId("mover-para-coluna"));
    const itens = await screen.findAllByTestId("coluna-do-menu");
    expect(itens.map((i) => i.textContent?.replace(/\s*\d+ · .*$/, "").trim())).toEqual([
      "✓ IA Atendendo",
      "Aguardando atendimento",
      "Perdido",
    ]);
    const [atual, aguardando] = itens;
    expect(atual?.getAttribute("data-disabled")).not.toBeNull();
    if (!aguardando) throw new Error("a 2ª coluna do menu não apareceu");
    await userEvent.click(aguardando);
    await waitFor(() => expect(mover).toHaveBeenCalledWith(LEAD, "e-aguardando"));
    expect(dossie).not.toHaveBeenCalled();
  });

  it("'Conversa' abre a conversa no quadro (e não o dossiê)", async () => {
    const abrir = vi.fn();
    const dossie = vi.fn();
    montar({ abrir, dossie });
    await userEvent.click(screen.getByTestId("botao-abrir-conversa"));
    expect(abrir).toHaveBeenCalledWith("lead-1");
    expect(dossie).not.toHaveBeenCalled();
  });

  it("o KanbanCard usa o cartão compacto nos quadros do ia.vek (e o card de sempre fora deles)", () => {
    const fonte = readFileSync("components/kanban/KanbanCard.tsx", "utf8");
    expect(fonte).toMatch(/cartaoIavek \? \(\s*<CartaoCompactoIavek/);
  });
});
