/**
 * ia.vek v1.7.6 — a proposta do vendedor e a aprovação do gerente.
 *
 * Decisão do dono do produto (21/10/2026):
 *   · o vendedor (e o SDR) cria e prepara a proposta do PRÓPRIO lead — o lead
 *     em que ele é o dono (`crm_leads.owner_user_id`);
 *   · gerente e admin preparam e enviam a proposta de qualquer lead.
 *
 * CRM-440 (17/11/2026, "proposta: liberar"): o vendedor ENVIA direto ao cliente
 * a proposta do próprio lead; a gerência recebe um aviso no sino e corrige
 * depois. Antes disso ele só "pedia aprovação". O estado `aguardando_aprovacao`
 * segue aceito para o que já estava esperando (e para uma aba antiga aberta): o
 * gerente aprova ou devolve como antes, ou o próprio vendedor envia.
 *
 * As regras puras ficam aqui (testáveis sem banco); o acesso ao banco é de
 * `exigirPropostaDoProprioLead`, que as rotas chamam depois do `requireRole`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fail } from "@/lib/api/wrappers";
import { roleAtLeast } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

export const AGUARDANDO_APROVACAO = "aguardando_aprovacao" as const;

/** Gerente e admin: mexem na proposta de qualquer lead, aprovam e devolvem as que aguardam. */
export function aprovaProposta(role: string | null | undefined): boolean {
  return roleAtLeast(role, "manager");
}

/** O vendedor só pede aprovação de um rascunho. */
export function podePedirAprovacao(status: string): boolean {
  return status === "rascunho";
}

/** O que pode ir ao cliente: o rascunho ou o que ainda aguardava aprovação. */
export function podeSerEnviada(status: string): boolean {
  return status === "rascunho" || status === AGUARDANDO_APROVACAO;
}

/** Devolver só o que está aguardando. */
export function podeSerDevolvida(status: string): boolean {
  return status === AGUARDANDO_APROVACAO;
}

/** O motivo da devolução: obrigatório, limpo, até 500 caracteres. */
export function motivoDaDevolucao(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const limpo = bruto.trim();
  return limpo.length >= 3 && limpo.length <= 500 ? limpo : null;
}

/**
 * Quem não é gerente/admin só mexe na proposta de um lead DELE. Devolve o 403
 * (ou 404) pronto, ou `null` para seguir. Usa o client que a rota passar —
 * service role ou sessão —, sempre filtrando a organização à mão.
 */
export async function exigirPropostaDoProprioLead(args: {
  db: SupabaseClient;
  orgId: string;
  propostaId: string;
  userId: string;
  role: string;
  requestId: string;
  idioma?: Idioma;
}): Promise<Response | null> {
  const { db, orgId, propostaId, userId, role, requestId, idioma } = args;
  if (aprovaProposta(role)) return null;
  const t = (s: string) => traduzir(s, idioma ?? "pt-BR");
  const { data: proposta, error } = await db
    .from("crm_proposals")
    .select("id, lead_id")
    .eq("organization_id", orgId)
    .eq("id", propostaId)
    .maybeSingle();
  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!proposta) return fail("not_found", t("Proposta não encontrada."), 404, { requestId });
  return exigirLeadProprio({
    db,
    orgId,
    leadId: proposta.lead_id as string | null,
    userId,
    role,
    requestId,
    idioma,
  });
}

/**
 * A mesma régua, a partir do lead (criar proposta para um lead).
 *
 * ia.vek CRM-440 (Lupa 195251): no ENVIO a rota passa também o contato da proposta, que é para quem o PDF vai. A RLS
 * deixa um `agent` alterar `contact_id` e `lead_id` do rascunho direto pela API; sem esta conferência, o vendedor dono
 * de um lead mandaria o documento ao cliente de outra pessoa. Lead sem contato também é recusado.
 */
export async function exigirLeadProprio(args: {
  db: SupabaseClient;
  orgId: string;
  leadId: string | null;
  /** Só no envio: para quem a proposta vai. Ausente = a rota não manda nada a ninguém. */
  contatoDaProposta?: string | null;
  userId: string;
  role: string;
  requestId: string;
  idioma?: Idioma;
}): Promise<Response | null> {
  const { db, orgId, leadId, contatoDaProposta, userId, role, requestId, idioma } = args;
  if (aprovaProposta(role)) return null;
  const t = (s: string) => traduzir(s, idioma ?? "pt-BR");
  const recusa = () =>
    fail("forbidden", t("Você só prepara e envia proposta de lead seu. Peça ao gerente."), 403, {
      requestId,
    });
  if (!leadId) return recusa();
  const { data: lead, error } = await db
    .from("crm_leads")
    .select("owner_user_id, contact_id")
    .eq("organization_id", orgId)
    .eq("id", leadId)
    .maybeSingle();
  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (lead?.owner_user_id !== userId) return recusa();
  if (contatoDaProposta !== undefined && (!lead.contact_id || lead.contact_id !== contatoDaProposta)) {
    return fail("forbidden", t("O cliente desta proposta não é o do lead. Peça ao gerente."), 403, { requestId });
  }
  return null;
}
