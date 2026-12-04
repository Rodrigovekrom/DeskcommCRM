/**
 * ia.vek v1.9.71: a marca "este cliente tem OUTRO cartão aberto" no cartão do quadro (o problema de 04/12 à vista):
 * aparece só quando o quadro manda `outro_cartao_aberto`, com o nome do dono no title. A harness é a do
 * iavek-v1970-cartao-novo.test.tsx.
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

describe("v1.9.71: a marca do outro cartão aberto", () => {
  it("sem outro cartão: nenhuma marca", () => {
    montar();
    expect(screen.queryByTestId("outro-cartao-aberto")).toBeNull();
  });

  it("⭐ com outro cartão: a marca aparece, com o dono no title", () => {
    montar({
      lead: lead({
        outro_cartao_aberto: { lead_id: "lead-2", pipeline_id: "p-1", owner_user_id: "u-2", dono_nome: "Gerente Teste" },
      }),
    });
    const marca = screen.getByTestId("outro-cartao-aberto");
    expect(marca.textContent).toBe("Outro cartão aberto");
    expect(marca.getAttribute("title")).toBe("Este cliente tem outro cartão aberto (com Gerente Teste)");
  });

  it("sem o nome do dono: o title sem o 'com'", () => {
    montar({ lead: lead({ outro_cartao_aberto: { lead_id: "lead-2", pipeline_id: "p-1", owner_user_id: null, dono_nome: null } }) });
    expect(screen.getByTestId("outro-cartao-aberto").getAttribute("title")).toBe("Este cliente tem outro cartão aberto");
  });
});
