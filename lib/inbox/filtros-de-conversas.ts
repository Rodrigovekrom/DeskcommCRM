import type { ComandoDoBanco } from "@/lib/inbox/comando-da-conversa";

/**
 * ia.vek CRM-550 (Rodrigo, 27/11 e 14/12): os dois filtros da tela Conversas.
 *
 *  - Não respondidas × Todas, para todos. Começa em "Não respondidas", como o quadro, e guarda a escolha da pessoa.
 *  - Humanos × IA atendendo, do guardião para cima (`filtraHumanosOuIa`).
 *
 * Valem em Minhas e Todas. Fila, Automático, Fechadas e Arquivadas já dizem no nome qual conversa mostram: por cima
 * da Fila, "Não respondidas" esconderia quem a IA passou para a equipe e ainda espera uma pessoa.
 */
export const MOSTRAR_CONVERSAS = ["nao_respondidas", "todas"] as const;
export type MostrarConversas = (typeof MOSTRAR_CONVERSAS)[number];

export const QUEM_ATENDE = ["todas", "humanos", "ia"] as const;
export type QuemAtende = (typeof QUEM_ATENDE)[number];

export interface EscolhaDeConversas {
  mostrar: MostrarConversas;
  quem: QuemAtende;
}
export const ESCOLHA_PADRAO: EscolhaDeConversas = { mostrar: "nao_respondidas", quem: "todas" };

export function abaTemFiltrosDeConversas(aba: string): boolean {
  return aba === "mine" || aba === "all";
}

const COMANDO_DE: Record<QuemAtende, readonly ComandoDoBanco[] | undefined> = {
  todas: undefined,
  humanos: ["humano"],
  ia: ["automatico"],
};

/** O que a escolha pede ao servidor, na lista E na contagem (o número da aba tem de bater com a lista). */
export function filtroDaEscolha(
  escolha: EscolhaDeConversas,
  podeFiltrarQuem: boolean,
): { sem_resposta?: true; comando?: readonly ComandoDoBanco[] } {
  const comando = podeFiltrarQuem ? COMANDO_DE[escolha.quem] : undefined;
  return {
    ...(escolha.mostrar === "nao_respondidas" ? { sem_resposta: true as const } : {}),
    ...(comando ? { comando } : {}),
  };
}

/** Lê o que o navegador guardou; valor estranho volta ao padrão. */
export function lerEscolha(valor: string | null): EscolhaDeConversas {
  try {
    const v = JSON.parse(valor ?? "null") as Partial<EscolhaDeConversas> | null;
    return {
      mostrar: MOSTRAR_CONVERSAS.find((m) => m === v?.mostrar) ?? ESCOLHA_PADRAO.mostrar,
      quem: QUEM_ATENDE.find((q) => q === v?.quem) ?? ESCOLHA_PADRAO.quem,
    };
  } catch {
    return ESCOLHA_PADRAO;
  }
}
