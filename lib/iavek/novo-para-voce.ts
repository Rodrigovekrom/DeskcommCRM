/**
 * ia.vek v1.9.74 (caso de 07/12, Maestro 140416; pergunta 1 ao Rodrigo, ainda SEM resposta): o cartão que a pessoa
 * RECEBEU e ainda NÃO abriu aparece no "Não respondidos" dela, até ela abrir a conversa.
 *
 * O caso: o vendedor recebeu o cartão às 21:16Z; a última mensagem era uma resposta (do SDR), então o filtro padrão
 * "Não respondidos" o escondia, e ele não o viu.
 *
 * NOVO PARA VOCÊ = cartão ABERTO, a pessoa que olha é a DONA, e ela não abriu a conversa ("Abriu a conversa",
 * `conversation_viewed`, lib/iavek/leitura-da-conversa.ts) depois de o cartão chegar a ela (`assigned_at`).
 *
 * A CHAVE (desligada por padrão): a variável IAVEK_NOVO_PARA_VOCE com o instante (ISO) a partir do qual conta.
 * Ausente, vazia ou inválida = desligada. Só os cartões recebidos DEPOIS desse instante entram: ligar a chave não
 * acende de uma vez os cartões antigos que a pessoa trabalhou sem abrir a conversa pelo CRM. Só leitura: nada muda dado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { TIPO_DA_ABERTURA, vistoAteDaLinha } from "@/lib/iavek/leitura-da-conversa";
import { IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { todasAsPaginas } from "@/lib/supabase/paginas";

export const CHAVE_NOVO_PARA_VOCE = "IAVEK_NOVO_PARA_VOCE";

const ms = (v: string | null | undefined) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** O instante desde quando a regra vale, ou null (desligada). */
export function novoParaVoceDesde(env: Record<string, string | undefined> = process.env): number | null {
  const t = ms(env[CHAVE_NOVO_PARA_VOCE]?.trim());
  return t > 0 ? t : null;
}

type Candidato = { id: string; status: string; owner_user_id: string | null; assigned_at: string | null };

/** Regra pura: o cartão é novo para `userId`? */
export function ehNovoParaVoce(lead: Candidato, userId: string, desde: number, vistoAte: string | null | undefined): boolean {
  if (lead.status !== "open" || lead.owner_user_id !== userId) return false;
  const chegou = ms(lead.assigned_at);
  if (!chegou || chegou < desde) return false;
  return ms(vistoAte) < chegou;
}

/** Os ids dos cartões novos para `userId` (lê só as aberturas dele, nos cartões dele recebidos depois de `desde`). */
export async function novosParaVoce(
  supabase: SupabaseClient,
  orgId: string,
  userId: string,
  leads: ReadonlyArray<Candidato>,
  desde: number,
): Promise<{ ids: Set<string>; error: string | null }> {
  const ids = new Set<string>();
  const candidatos = leads.filter((l) => ehNovoParaVoce(l, userId, desde, null));
  if (candidatos.length === 0) return { ids, error: null };
  type Abertura = { lead_id: string; performed_at: string; payload: Record<string, unknown> | null };
  const aberturas: Abertura[] = [];
  try {
    const todos = candidatos.map((l) => l.id);
    for (let i = 0; i < todos.length; i += IDS_POR_LOTE) {
      const lote = todos.slice(i, i + IDS_POR_LOTE);
      aberturas.push(
        ...(await todasAsPaginas<Abertura>((de, ate) =>
          supabase
            .from("crm_lead_activities")
            .select("lead_id, performed_at, payload")
            .eq("organization_id", orgId)
            .eq("type", TIPO_DA_ABERTURA)
            .eq("performed_by_user_id", userId)
            .in("lead_id", lote)
            .order("id", { ascending: true })
            .range(de, ate),
        )),
      );
    }
  } catch (err) {
    return { ids, error: err instanceof Error ? err.message : String(err) };
  }
  const visto = new Map<string, string>();
  for (const a of aberturas) {
    const v = vistoAteDaLinha(a);
    if (ms(v) > ms(visto.get(a.lead_id))) visto.set(a.lead_id, v);
  }
  for (const l of candidatos) if (ehNovoParaVoce(l, userId, desde, visto.get(l.id))) ids.add(l.id);
  return { ids, error: null };
}
