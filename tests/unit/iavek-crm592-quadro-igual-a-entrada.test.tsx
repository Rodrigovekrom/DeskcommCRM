/**
 * ia.vek CRM-563 e CRM-548: a conversa aberta pelo quadro faz o que a da Entrada faz.
 *  - a conversa aberta fica no endereço (?abrir=), volta ao recarregar e sai ao fechar;
 *  - buscar dentro da conversa, e o Esc da busca não fecha a janela;
 *  - sair sem próximo passo avisa, sem travar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardData } from "@/lib/kanban/types";

const get = vi.hoisted(() => vi.fn());
const aviso = vi.hoisted(() => vi.fn());

vi.mock("@hello-pangea/dnd", () => ({
  useKeyboardSensor: () => {},
  DragDropContext: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { warning: aviso, error: vi.fn(), success: vi.fn() }) }));
vi.mock("@/components/kanban/StageColumn", async () => {
  const { useContext } = await import("react");
  const { ConversaNoQuadroContext } = await import("@/components/iavek/conversa-no-quadro-contexto");
  return {
    StageColumn: function Coluna() {
      const abrir = useContext(ConversaNoQuadroContext);
      return <button onClick={() => abrir?.("l-1")}>abrir cartão</button>;
    },
  };
});
vi.mock("@/components/kanban/LeadDossier", () => ({ LeadDossier: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1" }, activeOrg: { orgId: "o-1", role: "agent", interface_settings: {} } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/leads/useAtRiskLeads", () => ({ useAtRiskLeads: () => ({ data: null }) }));
vi.mock("@/hooks/leads/useReactivations", () => ({ useReactivations: () => ({ data: [] }) }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: () => ({ status: "SUBSCRIBED", ultimaEntrega: null }),
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({ useRefetchDeSeguranca: () => undefined }));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/iavek/useAberturaDaConversa", () => ({ useLeituraDaConversa: () => undefined }));
vi.mock("@/components/inbox/ChatThread", () => ({
  ChatThread: ({ searchTerm }: { searchTerm: string }) => <div data-testid="fio">{searchTerm}</div>,
}));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/NumeroForaDoAr", () => ({ NumeroForaDoAr: () => null }));
vi.mock("@/components/inbox/SeloCronometro72h", () => ({ SeloCronometro72h: () => null }));
vi.mock("@/components/iavek/PedirAgendamento", () => ({ PedirAgendamento: () => null }));
vi.mock("@/components/iavek/DadosDaCompraNoCard", async () => {
  const { createContext } = await import("react");
  return { DadosDaCompraNoCard: () => null, DadosDaCompraNoCardContext: createContext(null) };
});
vi.mock("@/components/inbox/ConversationHeader", () => ({
  ConversationHeader: ({ onBuscar }: { onBuscar?: () => void }) => <button onClick={onBuscar}>buscar</button>,
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post: vi.fn(async () => ({})), patch: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { ApiError } from "@/lib/api/types";
import { KanbanBoard } from "@/components/kanban/KanbanBoard";

const quadro = (leads: string[] = ["l-1"]) =>
  ({
    pipeline: { id: "p-1", settings: null },
    stages: [{ id: "s-1", name: "Novo", position: 0 }],
    leads: leads.map((id) => ({
      id,
      title: "Fulano",
      stage_id: "s-1",
      position_in_stage: 1,
      status: "open",
      updated_at: "2026-12-14T12:00:00Z",
      contact_id: "c-1",
      owner_user_id: "u-1",
      conversa: { id: "cv-1" },
    })),
  }) as unknown as BoardData;

let qc: QueryClient;
let proximoPasso: unknown = null;
const montar = () =>
  render(
    <QueryClientProvider client={qc}>
      <KanbanBoard pipelineId="p-1" />
    </QueryClientProvider>,
  );
const noEndereco = () => new URL(window.location.href).searchParams.get("abrir");

beforeEach(() => {
  aviso.mockReset();
  proximoPasso = null;
  get.mockReset();
  get.mockImplementation((url: string) => {
    if (url === "/api/v1/conversations/cv-1")
      return Promise.resolve({
        data: {
          id: "cv-1", contact_id: "c-1", status: "claimed", assigned_to_user_id: "u-1", assignee_kind: "user", is_group: false,
          contacts: { id: "c-1", name: "Fulano", phone_number: null }, channel_sessions: null,
        },
      });
    if (url.includes("painel-iavek")) return Promise.resolve({ data: { proximo_passo: proximoPasso, lead: null } });
    return new Promise(() => {});
  });
  window.history.replaceState(null, "", "/app/pipeline?funil=novos");
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["board", "p-1"], quadro());
});

describe("CRM-548: a conversa aberta fica no endereço", () => {
  it("abrir põe ?abrir= sem perder o resto; fechar tira", async () => {
    montar();
    fireEvent.click(screen.getByText("abrir cartão"));
    expect(noEndereco()).toBe("l-1");
    expect(window.location.search).toContain("funil=novos");
    await screen.findByTestId("fio");
    fireEvent.click(screen.getByTestId("voltar-ao-quadro"));
    expect(noEndereco()).toBeNull();
    expect(window.location.search).toContain("funil=novos");
    expect(screen.queryByTestId("conversa-no-quadro")).toBeNull();
  });

  it("recarregar com ?abrir= devolve a conversa, e o endereço continua lá", async () => {
    window.history.replaceState(null, "", "/app/pipeline?abrir=l-1");
    montar();
    await screen.findByTestId("conversa-no-quadro");
    expect(noEndereco()).toBe("l-1");
  });

  it("?abrir= de um cartão que não está no quadro não abre nada", () => {
    window.history.replaceState(null, "", "/app/pipeline?abrir=de-outro");
    montar();
    expect(screen.queryByTestId("conversa-no-quadro")).toBeNull();
  });
});

describe("CRM-592: o cartão saiu do filtro 'Não respondidos' do quadro", () => {
  // O Pipeline entrega ao quadro só os cartões à vista, e o funil inteiro em `leadsDosTotais`.
  const comFiltro = (aVista: string[], funil: string[]) => (
    <QueryClientProvider client={qc}>
      <KanbanBoard pipelineId="p-1" stages={quadro().stages} leads={quadro(aVista).leads} leadsDosTotais={quadro(funil).leads} />
    </QueryClientProvider>
  );

  it("recarregar com ?abrir= de uma conversa já respondida devolve a conversa", async () => {
    window.history.replaceState(null, "", "/app/pipeline?abrir=l-1");
    render(comFiltro([], ["l-1"]));
    await screen.findByTestId("fio");
    expect(noEndereco()).toBe("l-1");
  });

  it("responder tira o cartão da vista, e a janela continua aberta", async () => {
    const { rerender } = render(comFiltro(["l-1"], ["l-1"]));
    fireEvent.click(screen.getByText("abrir cartão"));
    await screen.findByTestId("fio");
    rerender(comFiltro([], ["l-1"]));
    expect(screen.getByTestId("fio")).toBeTruthy();
  });

  it("o lead que saiu do funil da pessoa fecha a janela", async () => {
    const { rerender } = render(comFiltro(["l-1"], ["l-1"]));
    fireEvent.click(screen.getByText("abrir cartão"));
    await screen.findByTestId("fio");
    rerender(comFiltro([], []));
    expect(screen.queryByTestId("conversa-no-quadro")).toBeNull();
  });
});

describe("CRM-592: a conversa que deixou de ser da pessoa", () => {
  it("no quadro, depois do 404 ela sai da tela, mesmo com o dado antigo guardado", async () => {
    montar();
    fireEvent.click(screen.getByText("abrir cartão"));
    await screen.findByTestId("fio");
    get.mockImplementation((url: string) =>
      url === "/api/v1/conversations/cv-1" ? Promise.reject(new ApiError(404, "not_found", undefined, "r", "x")) : new Promise(() => {}),
    );
    await qc.invalidateQueries({ queryKey: ["conversations"] });
    expect(await screen.findByText("Conversa não encontrada ou fora do seu acesso.")).toBeTruthy();
    expect(screen.queryByTestId("fio")).toBeNull();
  });
});

describe("CRM-563: busca e aviso ao sair, como na Entrada", () => {
  it("o termo chega ao fio; o Esc da busca fecha só a busca", async () => {
    montar();
    fireEvent.click(screen.getByText("abrir cartão"));
    await screen.findByTestId("fio");
    fireEvent.click(screen.getByText("buscar"));
    const campo = screen.getByLabelText("Buscar nas mensagens carregadas");
    fireEvent.change(campo, { target: { value: "civic" } });
    expect(screen.getByTestId("fio").textContent).toBe("civic");
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(screen.queryByLabelText("Buscar nas mensagens carregadas")).toBeNull();
    expect(screen.getByTestId("fio").textContent).toBe("");
    expect(screen.getByTestId("conversa-no-quadro")).toBeTruthy();
    // Controle: fora da busca, o Esc fecha a janela.
    fireEvent.keyDown(screen.getByTestId("conversa-no-quadro"), { key: "Escape" });
    expect(screen.queryByTestId("conversa-no-quadro")).toBeNull();
  });

  it.each([
    ["sem próximo passo: fecha e avisa", null, 1],
    ["com próximo passo: fecha calado", { id: "t-1" }, 0],
  ])("%s", async (_n, passo, avisos) => {
    proximoPasso = passo;
    montar();
    fireEvent.click(screen.getByText("abrir cartão"));
    await screen.findByTestId("fio");
    fireEvent.click(screen.getByTestId("voltar-ao-quadro"));
    expect(screen.queryByTestId("conversa-no-quadro")).toBeNull();
    await waitFor(() => expect(get.mock.calls.some(([u]) => String(u).includes("painel-iavek"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(aviso).toHaveBeenCalledTimes(avisos);
  });
});
