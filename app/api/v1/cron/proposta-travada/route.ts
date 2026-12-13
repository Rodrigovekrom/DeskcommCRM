/**
 * GET/POST /api/v1/cron/proposta-travada — D3.
 *
 * Proposta entra em `enviando` ao ter o número alocado (send/route.ts). Se o
 * processo morrer entre a alocação e a resposta do WhatsApp, a linha fica
 * `enviando` para sempre — o mesmo defeito que `recover-stuck-messages`
 * (issue #129) resolveu para mensagem, aqui para proposta.
 *
 *   - CRM-599: decide pelo estado da MENSAGEM, com a mesma régua da rota
 *     (`lib/propostas/desfecho-do-envio.ts`). Saiu: conclui como `enviada`.
 *     Segurada na fila (mensagem de pessoa não sai sozinha): marca a mensagem
 *     como falha e devolve a proposta. Ainda `sending`: espera a próxima rodada;
 *   - o que volta a `rascunho` RETÉM numero/ano (o número já foi reservado;
 *     devolver o abriria buraco na sequência) e grava `ultima_falha_envio`;
 *   - abre UM aviso por organização por rodada das devolvidas, e um por
 *     proposta confirmada depois (`agent_inbox_items`, kind `proposta_travada`);
 *   - não reenvia nada — mesma doutrina do `recover-stuck-messages`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  acharMensagemDoEnvio,
  concluirEnvio,
  devolverARascunho,
  ENVIO_INTERROMPIDO,
  lerMensagem,
  resolverDesfecho,
  type MensagemDaProposta,
} from "@/lib/propostas/desfecho-do-envio";

export const dynamic = "force-dynamic";

export const STUCK_AFTER_MS = 5 * 60 * 1000;
const SCAN_LIMIT = 500;

interface PropostaTravada {
  id: string;
  organization_id: string;
  message_id: string | null;
  contact_id: string | null;
  lead_id: string | null;
  substitui_id: string | null;
  numero: number | null;
  ano: number | null;
  destinatario_nome: string | null;
  updated_at: string;
}

export interface RecuperarResult {
  scanned: number;
  revertidas: number;
  /** Estavam presas, mas a mensagem saiu: concluídas como enviadas. */
  confirmadas: number;
  organizations: number;
}

export async function recuperarPropostasTravadas(
  admin: ReturnType<typeof createAdminClient>,
  now: Date,
  requestId: string,
): Promise<RecuperarResult> {
  const cutoff = new Date(now.getTime() - STUCK_AFTER_MS).toISOString();

  const { data, error } = await admin
    .from("crm_proposals")
    .select("id, organization_id, message_id, contact_id, lead_id, substitui_id, numero, ano, destinatario_nome, updated_at")
    .eq("status", "enviando")
    .lt("updated_at", cutoff)
    .limit(SCAN_LIMIT);
  if (error) throw new Error(`query_failed: ${error.message}`);

  const travadas = (data ?? []) as PropostaTravada[];
  if (travadas.length === 0) return { scanned: 0, revertidas: 0, confirmadas: 0, organizations: 0 };

  const devolvidas = new Map<string, string[]>();
  let confirmadas = 0;
  for (const p of travadas) {
    try {
      const mensagem = p.message_id
        ? await lerMensagem(admin, p.organization_id, p.message_id)
        : p.contact_id
          ? await acharMensagemDoEnvio(admin, {
              orgId: p.organization_id, contactId: p.contact_id, propostaId: p.id, desde: p.updated_at,
            })
          : null;
      const desfecho = mensagem
        ? await resolverDesfecho(admin, p.organization_id, mensagem)
        : { tipo: "rascunho" as const, motivo: ENVIO_INTERROMPIDO };
      if (desfecho.tipo === "aguardar") continue;
      if (desfecho.tipo === "enviada") {
        if (await confirmar(admin, p, mensagem!, requestId)) confirmadas += 1;
        continue;
      }
      const voltou = await devolverARascunho(admin, {
        orgId: p.organization_id, propostaId: p.id, motivo: desfecho.motivo,
      });
      if (voltou) devolvidas.set(p.organization_id, [...(devolvidas.get(p.organization_id) ?? []), p.id]);
    } catch (err) {
      // Sem saber o estado, não mexe: a próxima rodada tenta de novo. Uma proposta não segura as outras.
      logger.error("[proposta-travada] proposta não resolvida", {
        error: err instanceof Error ? err.message : String(err), organization_id: p.organization_id, requestId,
      });
    }
  }

  let revertidas = 0;
  for (const [orgId, ids] of devolvidas) {
    const n = ids.length;
    revertidas += n;

    const { error: inboxErr } = await admin.from("agent_inbox_items").insert({
      organization_id: orgId,
      kind: "proposta_travada",
      severity: "critical",
      title: n === 1 ? "Uma proposta não confirmou o envio" : `${n} propostas não confirmaram o envio`,
      body:
        `Ficaram mais de ${STUCK_AFTER_MS / 60000} minutos em envio e voltaram a rascunho, com o número mantido. ` +
        `Abra a proposta para ver o motivo, confira a conversa e envie de novo — nada foi reenviado sozinho.`,
      // "proposal" é a chave de `REFERENCIAS_DE_AVISO` (lib/ai/inbox-destino.ts)
      // — não o nome da tabela. Errar aqui faz o botão "Abrir proposta" nunca
      // aparecer (falha fechada, sem erro visível).
      ref_kind: "proposal",
      ref_id: ids[0] ?? null,
    });
    if (inboxErr) {
      logger.error("[proposta-travada] aviso na Central falhou", { error: inboxErr.message, organization_id: orgId, requestId });
    }
  }

  return { scanned: travadas.length, revertidas, confirmadas, organizations: devolvidas.size };
}

/** A mensagem saiu e o servidor não chegou a concluir: conclui como a rota, e avisa o que a rota não chegou a fazer. */
async function confirmar(
  admin: ReturnType<typeof createAdminClient>,
  p: PropostaTravada,
  mensagem: MensagemDaProposta,
  requestId: string,
): Promise<boolean> {
  const campos: Record<string, unknown> = {
    sent_at: mensagem.sent_at ?? new Date().toISOString(),
    ...(mensagem.sent_by_user_id ? { sent_by_user_id: mensagem.sent_by_user_id } : {}),
    message_id: mensagem.id,
  };
  if (!p.destinatario_nome && p.contact_id) {
    const { data: contato } = await admin
      .from("contacts")
      .select("name, display_name, email, phone_number")
      .eq("organization_id", p.organization_id)
      .eq("id", p.contact_id)
      .maybeSingle();
    if (contato) campos.destinatario_nome = rotuloDoContato(contato, (texto) => texto);
  }
  const concluida = await concluirEnvio(admin, {
    orgId: p.organization_id,
    proposta: p,
    campos,
    actor: mensagem.sent_by_user_id
      ? { type: "user", id: mensagem.sent_by_user_id }
      : { type: "api_token", id: "cron:proposta-travada" },
  });
  if (!concluida) return false;
  // O retorno da versão anterior segue aberto no negócio: a nova o herda, para a decisão do cliente cancelá-lo.
  if (concluida.retornoDaAnterior) {
    await admin
      .from("crm_proposals")
      .update({ retorno_id: concluida.retornoDaAnterior })
      .eq("organization_id", p.organization_id)
      .eq("id", p.id);
  }
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: p.organization_id,
    kind: "proposta_travada",
    severity: "warn",
    title: "O envio de uma proposta foi confirmado depois",
    body:
      "A proposta chegou ao WhatsApp e ficou como enviada. O valor do negócio e o retorno não foram atualizados sozinhos: " +
      "abra a proposta e confira os dois.",
    ref_kind: "proposal",
    ref_id: p.id,
  });
  if (error) {
    logger.error("[proposta-travada] aviso na Central falhou", {
      error: error.message, organization_id: p.organization_id, requestId,
    });
  }
  return true;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  let result: RecuperarResult;
  try {
    result = await recuperarPropostasTravadas(createAdminClient(), new Date(), requestId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error("[proposta-travada] falhou", { error: detail, requestId });
    return fail("internal_error", "Failed to recover stuck proposals.", 500, { requestId });
  }

  if (result.revertidas + result.confirmadas > 0) {
    void audit({
      action: "proposal.recovered_from_stuck", organizationId: null, bypassedRls: true,
      metadata: result as unknown as Record<string, unknown>, requestId,
    });
  }
  return ok(result, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
