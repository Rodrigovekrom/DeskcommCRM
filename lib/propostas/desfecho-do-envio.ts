/**
 * ia.vek CRM-599 (Maestro 200957, Lupa 201639): o que aconteceu com a proposta mandada ao cliente. A rota de envio e o cron
 * `proposta-travada` decidem e concluem por AQUI, para não divergirem. Nada neste arquivo reenvia mensagem.
 *
 * A mensagem de PESSOA que fica `queued` não sai nunca: o reenvio automático só pega IA, automação e sistema. E `queued`
 * sozinho não prova que não saiu: o WhatsApp pode ter aceitado e a gravação do `sent` ter falhado. Quem prova é o
 * `metadata.queued_reason`, gravado nos três pontos que seguram o envio (`app/api/v1/messages/_handler.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { resolverAvisoDeRevisaoSeProntaOuEncerrada } from "@/lib/propostas/aviso-de-revisao";

export const WHATSAPP_DESCONECTADO = "O WhatsApp está desconectado. Conecte e envie de novo.";
export const ENVIO_NAO_CONFIRMADO =
  "Não foi possível confirmar o envio. Confira na conversa se o PDF já chegou antes de enviar de novo.";
export const ENVIO_INTERROMPIDO = "O envio foi interrompido antes de a proposta sair. Envie de novo.";

const COLUNAS = "id, status, error_code, error_message, metadata, sent_at, sent_by_user_id, media_storage_path";

export interface MensagemDaProposta {
  id: string;
  status: string;
  error_code?: string | null;
  error_message?: string | null;
  metadata?: Record<string, unknown> | null;
  sent_at?: string | null;
  sent_by_user_id?: string | null;
  media_storage_path?: string | null;
}

export type Desfecho = { tipo: "enviada" } | { tipo: "aguardar" } | { tipo: "rascunho"; motivo: string };

/** A mensagem, por id. Erro de leitura LANÇA: sem saber o estado, ninguém decide. */
export async function lerMensagem(db: SupabaseClient, orgId: string, id: string): Promise<MensagemDaProposta | null> {
  const { data, error } = await db.from("messages").select(COLUNAS).eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`query_messages_failed: ${error.message}`);
  return (data as MensagemDaProposta | null) ?? null;
}

/**
 * A mensagem DESTA tentativa de envio quando a proposta ainda não a tem gravada (o servidor caiu no meio): pela marca
 * `metadata.proposal_id`, criada depois de a proposta entrar em envio (`desde`) — a de uma tentativa anterior não serve.
 */
export async function acharMensagemDoEnvio(
  db: SupabaseClient,
  args: { orgId: string; contactId: string; propostaId: string; desde: string },
): Promise<MensagemDaProposta | null> {
  const { data, error } = await db
    .from("messages")
    .select(COLUNAS)
    .eq("organization_id", args.orgId)
    .eq("contact_id", args.contactId)
    .eq("metadata->>proposal_id", args.propostaId)
    .gte("created_at", args.desde)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`query_messages_failed: ${error.message}`);
  return (data as MensagemDaProposta | null) ?? null;
}

const seguradaNaFila = (m: MensagemDaProposta) => m.status === "queued" && Boolean(m.metadata?.queued_reason);

/**
 * As falhas em que o PDF com certeza NÃO chegou (Lupa 202916): as nossas, antes de falar com o canal, e a recusa 4xx dele.
 * Qualquer outra (5xx, conexão cortada, sem resposta, código desconhecido) pode ter acontecido DEPOIS de o PDF sair.
 */
const FALHAS_ANTES_DE_SAIR = new Set([
  "storage_sign_failed",
  "channel_archived",
  "channel_disabled",
  "missing_phone_number",
  "pre_go_live",
  "pre_go_live_indisponivel",
  "proposal_not_sent",
]);
/** A recusa 4xx do canal (`<canal>_400`, `<canal>_422: …`, `<canal>_send_failed: 403 …`). O 408 é falta de resposta, não recusa. */
const RECUSA_DO_CANAL = /^[a-z]+(?:_[a-z]+)*(?:_|: )4(?!08)\d\d(?!\d)/;

const naoSaiuComCerteza = (m: MensagemDaProposta) =>
  FALHAS_ANTES_DE_SAIR.has(m.error_code ?? "") || RECUSA_DO_CANAL.test(m.error_message ?? "");

/** Só lê: o que o estado da mensagem diz. A segurada na fila é tratada em `resolverDesfecho`. */
function ler(m: MensagemDaProposta): Desfecho {
  if (m.status === "sent" || m.status === "delivered" || m.status === "read") return { tipo: "enviada" };
  if (m.status === "queued") return { tipo: "rascunho", motivo: ENVIO_NAO_CONFIRMADO };
  if (m.status === "failed") {
    return {
      tipo: "rascunho",
      motivo: naoSaiuComCerteza(m) ? (m.error_message ?? "Falha desconhecida ao enviar.") : ENVIO_NAO_CONFIRMADO,
    };
  }
  return { tipo: "aguardar" };
}

/**
 * Decide o destino da proposta. A mensagem segurada na fila vira `failed` ANTES de a proposta voltar a rascunho, e só se
 * ainda estiver na fila com o motivo; se mudou no meio, vale o que ela diz agora.
 */
export async function resolverDesfecho(db: SupabaseClient, orgId: string, m: MensagemDaProposta): Promise<Desfecho> {
  if (!seguradaNaFila(m)) return ler(m);
  const { data, error } = await db
    .from("messages")
    .update({ status: "failed", error_code: "proposal_not_sent", error_message: WHATSAPP_DESCONECTADO })
    .eq("organization_id", orgId)
    .eq("id", m.id)
    .eq("status", "queued")
    .not("metadata->>queued_reason", "is", null)
    .select("id")
    .maybeSingle();
  if (error) return { tipo: "aguardar" };
  if (data) return { tipo: "rascunho", motivo: WHATSAPP_DESCONECTADO };
  const agora = await lerMensagem(db, orgId, m.id);
  return !agora || seguradaNaFila(agora) ? { tipo: "aguardar" } : ler(agora);
}

/** Volta a rascunho, com o número mantido e o motivo na tela, só se ainda estiver em envio. `null` = já não estava. */
export async function devolverARascunho(
  db: SupabaseClient,
  args: { orgId: string; propostaId: string; motivo: string; campos?: Record<string, unknown> },
): Promise<Record<string, unknown> | null> {
  const { data, error } = await db
    .from("crm_proposals")
    .update({ ...args.campos, status: "rascunho", ultima_falha_envio: args.motivo })
    .eq("organization_id", args.orgId)
    .eq("id", args.propostaId)
    .eq("status", "enviando")
    .select("*")
    .maybeSingle();
  if (error) throw new Error(`proposal_update_failed: ${error.message}`);
  return (data as Record<string, unknown> | null) ?? null;
}

interface PropostaEmEnvio {
  id: string;
  lead_id: string | null;
  contact_id: string | null;
  substitui_id?: string | null;
  numero: number | null;
  ano: number | null;
}

/**
 * A proposta saiu: vira `enviada` (só se ainda em envio), a versão anterior sai de cena e a linha do tempo registra.
 * `null` = já não estava em envio, e nada foi tocado. Valor do negócio e retorno ficam com a rota.
 */
export async function concluirEnvio(
  db: SupabaseClient,
  args: { orgId: string; proposta: PropostaEmEnvio; campos: Record<string, unknown>; actor: Actor },
): Promise<{ proposta: Record<string, unknown>; retornoDaAnterior: string | null } | null> {
  const { orgId, proposta } = args;
  const { data: enviada, error } = await db
    .from("crm_proposals")
    .update({ ...args.campos, status: "enviada" })
    .eq("organization_id", orgId)
    .eq("id", proposta.id)
    .eq("status", "enviando")
    .select("*")
    .maybeSingle();
  if (error) throw new Error(`proposal_update_failed: ${error.message}`);
  if (!enviada) return null;

  // N2 (aviso de revisão): enviada não está mais em rascunho — não faz mais
  // sentido revisar. Fire-and-forget, nunca derruba o envio já confirmado.
  void resolverAvisoDeRevisaoSeProntaOuEncerrada(db, orgId, proposta.id, { forcar: true });

  // D4 — a v2 foi EFETIVAMENTE enviada: a v1 sai de cena (vira
  // `substituida`). Só aqui: nem na criação da v2 (revise/route.ts, onde a v1
  // continua `enviada` de propósito), nem em falha/fila (a v2 volta a
  // rascunho e a v1 segue vigente).
  //
  // `.eq("status", "enviada")` (achado Crítico da revisão C4): a v1 pode ter
  // sido decidida (aceita/recusada) ENQUANTO a v2 ficava em rascunho — nada
  // impede `decide/route.ts` de agir sobre ela nesse meio-tempo, porque só
  // exige `status = 'enviada'`. Sem o filtro, este UPDATE sobrescrevia a
  // decisão já registrada (e `decided_at`/`decided_by_user_id` continuavam
  // gravados numa linha que juridicamente não conta mais como aceita/
  // recusada). Com o filtro, a v1 só vira `substituida` se AINDA estiver
  // `enviada` — decidida, o UPDATE não afeta linha nenhuma, sem erro.
  // Achado Importante da revisão final da C3b+E1: o retorno automático da v1
  // (`v1.retorno_id`) sobrevivia à troca em silêncio — `agendaRetornoNoCrm`
  // recusa por `ja_existe_retorno` (o negócio já tem retorno aberto, que É o
  // da v1) e a v2 seguia sem `retorno_id`; o decide só cancela o retorno da
  // proposta que ele está decidindo, então R1 nunca era cancelado e disparava
  // depois do cliente já ter aceitado/recusado a v2. Devolvemos aqui o
  // `retorno_id` da v1 para quem chamou herdá-lo na v2.
  let retornoDaAnterior: string | null = null;
  if (proposta.substitui_id) {
    const { data: anterior } = await db
      .from("crm_proposals")
      .select("retorno_id")
      .eq("organization_id", orgId)
      .eq("id", proposta.substitui_id)
      .maybeSingle();
    retornoDaAnterior = (anterior as { retorno_id: string | null } | null)?.retorno_id ?? null;

    await db
      .from("crm_proposals")
      .update({ status: "substituida" })
      .eq("organization_id", orgId)
      .eq("id", proposta.substitui_id)
      .eq("status", "enviada");
  }

  if (proposta.lead_id) {
    await emitLeadActivity(db, {
      organizationId: orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
      type: "proposal_sent", sourceModule: "proposals", sourceId: proposta.id,
      actor: args.actor,
      reason: `Proposta ${proposta.numero}/${proposta.ano} enviada ao cliente`,
    });
  }
  return { proposta: enviada as Record<string, unknown>, retornoDaAnterior };
}
