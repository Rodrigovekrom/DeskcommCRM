import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "@/lib/api/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ia.vek CRM-592 (reprodução da Lupa, 160748): em "Não respondidas" a conversa sai da lista quando a pessoa responde, e
 * passa a vir da busca única. Ela segue aberta enquanto é da pessoa, e sai da tela assim que deixa de ser.
 */

const { ORG, CONVERSA, OUTRA_CONVERSA, CONVERSA_ROW } = vi.hoisted(() => {
  const ORG = "00000000-0000-4000-8000-0000000000aa";
  const CONVERSA = "00000000-0000-4000-8000-0000000000cc";
  const OUTRA_CONVERSA = "00000000-0000-4000-8000-0000000000dd";
  const CONTATO = "00000000-0000-4000-8000-0000000000c1";
  return {
    ORG,
    CONVERSA,
    OUTRA_CONVERSA,
    CONTATO,
    CONVERSA_ROW: {
      id: CONVERSA,
      organization_id: ORG,
      contact_id: CONTATO,
      status: "claimed",
      tags: [],
      contacts: {
        id: CONTATO,
        display_name: "Cliente Encerramento",
        name: null,
        phone_number: "+5511999887666",
        tags: [],
      },
    },
  };
});

let fase = "lista"; // lista | respondida | transferida
const get = vi.fn(async (bruta?: string): Promise<unknown> => {
  const url = bruta ?? "";
  if (url.startsWith("/api/v1/conversations?")) {
    return { data: fase === "lista" ? [CONVERSA_ROW] : [], meta: { cursor: null, has_more: false } };
  }
  if (url === `/api/v1/conversations/${CONVERSA}`) {
    if (fase === "transferida") throw new ApiError(404, "not_found", undefined, "r", "x");
    return { data: CONVERSA_ROW };
  }
  if (url === `/api/v1/conversations/${OUTRA_CONVERSA}`) {
    return { data: { ...CONVERSA_ROW, id: OUTRA_CONVERSA } };
  }
  if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  if (url === "/api/v1/conversations/counts") return { data: {} };
  if (url === "/api/v1/conversation-tags") return { data: [] };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useFuncaoVistaOpcional: () => null,
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  usePermission: () => true,
}));
// ia.vek CRM-563: a leitura da pessoa grava no servidor; aqui ela não é o assunto.
vi.mock("@/hooks/iavek/useAberturaDaConversa", () => ({ useLeituraDaConversa: () => undefined }));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));

/** O painel do contato vira sonda: ele diz de QUAL conversa recebeu objeto. */
vi.mock("@/components/inbox/CRMSidePanel", () => ({
  CRMSidePanel: ({ conversation }: { conversation: { id: string } | null }) => (
    <div data-testid="painel">{conversation ? conversation.id : "sem-conversa"}</div>
  ),
}));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <>
      <button onClick={() => onSelect(CONVERSA)}>Abrir cliente</button>
      <button onClick={() => onSelect(OUTRA_CONVERSA)}>Abrir outro cliente</button>
    </>
  ),
}));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({
  InboxKeyboardShortcuts: () => null,
}));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";
import { RECARGA_DA_CONVERSA_MS } from "@/hooks/inbox/useConversation";

describe("CRM-592: a conversa respondida e a transferida", () => {
  const abrir = async () => {
    fase = "lista";
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><InboxLayout initialSelectedId={CONVERSA} /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByTestId("painel")).toHaveTextContent(CONVERSA));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    return qc;
  };
  const ir = async (qc: QueryClient, f: string) => {
    fase = f;
    await qc.invalidateQueries({ queryKey: ["conversations"] });
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    await qc.invalidateQueries({ queryKey: ["conversation"] });
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    await new Promise((r) => setTimeout(r, 50));
  };
  it("controle: respondeu, saiu da lista, segue aberta", async () => {
    const qc = await abrir();
    await ir(qc, "respondida");
    expect(screen.getByTestId("painel")).toHaveTextContent(CONVERSA);
  });
  it("respondeu e DEPOIS transferiu: a conversa sai da tela", async () => {
    const qc = await abrir();
    await ir(qc, "respondida");
    await ir(qc, "transferida");
    expect(qc.getQueryState(["conversation", CONVERSA])?.status).toBe("error");
    expect(screen.getByTestId("painel")).toHaveTextContent("sem-conversa");
  });
  it("a transferida sem busca única antes (outra pessoa a levou): sai, e não volta quando a tela recarrega", async () => {
    const qc = await abrir();
    await ir(qc, "transferida");
    expect(screen.getByTestId("painel")).toHaveTextContent("sem-conversa");
    const vistos: string[] = [];
    const olho = new MutationObserver(() => vistos.push(screen.getByTestId("painel").textContent ?? ""));
    olho.observe(document.body, { subtree: true, childList: true, characterData: true });
    await ir(qc, "transferida");
    olho.disconnect();
    expect(vistos).not.toContain(CONVERSA);
  });

  it("sem aviso do tempo real: a própria tela pergunta de novo e descobre", async () => {
    const qc = await abrir();
    await ir(qc, "respondida");
    vi.useFakeTimers();
    try {
      // a busca única já estava agendada com o relógio de verdade: recomeça a contagem no de mentira
      await act(async () => void (await qc.refetchQueries({ queryKey: ["conversation", CONVERSA] })));
      expect(screen.getByTestId("painel")).toHaveTextContent(CONVERSA);
      fase = "transferida";
      await act(() => vi.advanceTimersByTimeAsync(RECARGA_DA_CONVERSA_MS + 100));
      expect(screen.getByTestId("painel")).toHaveTextContent("sem-conversa");
    } finally {
      vi.useRealTimers();
    }
  });
});
