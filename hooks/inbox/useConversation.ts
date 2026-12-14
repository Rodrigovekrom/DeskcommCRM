"use client";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { ConversationWithContact } from "./useConversationsRealtime";

/**
 * Busca uma conversa por id (G4-02, GAP D). RLS-scoped: uma conversa fora do
 * escopo do agent (own*) volta 404 — o caller distingue "not found" de "carregando"
 * para renderizar um estado vazio claro em deep-link, sem stack trace. `retry:false`
 * evita re-tentar o 404.
 */
/**
 * ia.vek CRM-592: o tempo real não avisa quem PERDEU o acesso (a RLS já não entrega a mudança). Enquanto a busca única é a
 * fonte da conversa aberta, ela pergunta de novo no mesmo passo do quadro. Parou de ser desta pessoa (404): para de perguntar.
 */
export const RECARGA_DA_CONVERSA_MS = 20_000;

export function useConversation(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["conversation", id],
    enabled: enabled && !!id,
    retry: false,
    refetchInterval: (q) => (isNotFound(q.state.error) ? false : RECARGA_DA_CONVERSA_MS),
    queryFn: () =>
      apiClient
        .get<{ data: ConversationWithContact }>(`/api/v1/conversations/${id}`)
        .then((r) => r.data),
  });
}

/** true quando o erro é um 404 (conversa inexistente ou fora do escopo). */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
