/**
 * ia.vek v1.9.71: a transferência aberta A PARTIR DO CARTÃO manda o `lead_id` (o hook) e o diálogo só o passa quando
 * recebe o lead (o cabeçalho manda só no modo "no-quadro"; a Caixa de entrada não manda). Leitura da fonte para a
 * ligação cabeçalho -> diálogo -> quadro, e o hook pelo apiClient mockado.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
const post = vi.fn(async () => ({ data: {} }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: (...a: unknown[]) => post(...(a as [])) } }));

import { useTransferConversation } from "@/hooks/inbox/useTransferConversation";

function envolver() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
}

describe("v1.9.71: transferir pelo cartão manda o lead", () => {
  it("com lead_id: vai no corpo", async () => {
    const { result } = renderHook(() => useTransferConversation(), { wrapper: envolver() });
    result.current.mutate({ conversation_id: "c-1", to_user_id: "u-2", lead_id: "l-1" });
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post).toHaveBeenLastCalledWith("/api/v1/conversations/c-1/transfer", { to_user_id: "u-2", lead_id: "l-1" });
  });

  it("sem lead_id (a Caixa de entrada): o corpo de sempre", async () => {
    const { result } = renderHook(() => useTransferConversation(), { wrapper: envolver() });
    result.current.mutate({ conversation_id: "c-1", to_user_id: "u-2", reason: "folga" });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenLastCalledWith("/api/v1/conversations/c-1/transfer", { to_user_id: "u-2", reason: "folga" });
  });

  it("a ligação: o quadro passa o lead ao cabeçalho, que só o repassa ao diálogo no modo no-quadro", () => {
    const quadro = readFileSync("components/iavek/ConversaNoQuadro.tsx", "utf8");
    expect(quadro).toMatch(/modo="no-quadro"\s*\n\s*leadId=\{lead\.id\}/);
    const cabecalho = readFileSync("components/inbox/ConversationHeader.tsx", "utf8");
    expect(cabecalho).toMatch(/leadId=\{modo === "no-quadro" \? leadId : undefined\}/);
    const dialogo = readFileSync("components/inbox/ReassignDialog.tsx", "utf8");
    expect(dialogo).toMatch(/\.\.\.\(leadId \? \{ lead_id: leadId \} : \{\}\)/);
  });
});
