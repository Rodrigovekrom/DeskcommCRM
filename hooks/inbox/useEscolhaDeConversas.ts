"use client";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { lerEscolha, type EscolhaDeConversas } from "@/lib/inbox/filtros-de-conversas";

/**
 * ia.vek CRM-550: a escolha dos filtros de Conversas, lembrada POR PESSOA neste navegador (como os painéis
 * recolhidos). Sem armazenamento, a escolha vale só nesta visita.
 */
const ouvintes = new Set<() => void>();
const daVisita = new Map<string, string>();
const chave = (userId: string) => `iavek:conversas-filtro:${userId}`;

function ler(userId: string | null | undefined): string | null {
  if (!userId) return null;
  try {
    return window.localStorage.getItem(chave(userId)) ?? daVisita.get(userId) ?? null;
  } catch {
    return daVisita.get(userId) ?? null;
  }
}

function ouvir(avisar: () => void) {
  ouvintes.add(avisar);
  return () => void ouvintes.delete(avisar);
}

export function useEscolhaDeConversas(userId: string | null | undefined) {
  const valor = useSyncExternalStore(ouvir, () => ler(userId), () => null);
  const escolha = useMemo(() => lerEscolha(valor), [valor]);
  const escolher = useCallback(
    (nova: EscolhaDeConversas) => {
      if (!userId) return;
      const texto = JSON.stringify(nova);
      daVisita.set(userId, texto);
      try {
        window.localStorage.setItem(chave(userId), texto);
      } catch {
        // sem armazenamento: vale só nesta visita.
      }
      for (const avisar of ouvintes) avisar();
    },
    [userId],
  );
  return { escolha, escolher };
}
