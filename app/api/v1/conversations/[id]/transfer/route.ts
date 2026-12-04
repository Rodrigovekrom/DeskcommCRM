import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/conversations/[id]/transfer — reatribui a conversa a outro
 * atendente. Decisão G1-06d (spec 13 §5): transferência é IMEDIATA, sem etapa
 * de aceite do destino.
 *
 * G3-01: a mudança de dono acontece via rpc `fn_conversation_assign`
 * (migration 0031) — UPDATE de assigned_to_user_id + INSERT do evento
 * `reason='transfer'` em `conversation_assignment_events` na MESMA transação,
 * com `unread_count_for_assignee` re-zerado pro novo dono.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit, isServiceRoleConfigured } from "@/lib/audit";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { transferConversationSchema, validateRequest } from "@/lib/schemas";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Conversation } from "@/lib/types/messaging";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  const supabase = await createClient();

  // spec 13 §4: escrita é agent+ (viewer é read-only).
  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const user = authz.user;
  const orgId = authz.org.orgId; // fonte confiável (cookie validado), nunca o body

  let input;
  try {
    input = await validateRequest(transferConversationSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  // ia.vek v1.9.19: só troca o responsável de uma conversa quem enxerga a conversa.
  const { data: visivel } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (!visivel) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  // Destino tem que ser membro ativo agent+ da MESMA org (a RLS de
  // user_organizations só mostra o próprio membership a um agent — por isso o
  // admin client, filtrado pela org resolvida acima).
  if (isServiceRoleConfigured()) {
    const admin = createAdminClient();
    const { data: member, error: memberErr } = await admin
      .from("user_organizations")
      .select("role")
      .eq("organization_id", orgId)
      .eq("user_id", input.to_user_id)
      .is("revoked_at", null)
      .maybeSingle();
    if (memberErr) {
      return fail("internal_error", memberErr.message, 500, { requestId });
    }
    if (!member || member.role === "viewer") {
      return fail("unprocessable_entity", t("Destino não é um atendente desta organização."), 422, {
        requestId,
      });
    }
  }

  const { data, error } = await supabase.rpc("fn_conversation_assign", {
    p_organization_id: orgId,
    p_conversation_id: id,
    p_to_user_id: input.to_user_id,
    p_reason: "transfer",
    // Imediata (G1-06d): sem optimistic lock — reatribui qualquer que seja o dono atual.
    p_enforce_expected: false,
  });

  if (error) {
    return fail("internal_error", error.message, 500, { requestId });
  }
  const row = data?.[0];
  if (!row) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  }

  const conv = row as unknown as Conversation;

  await audit({
    action: "conversation.transferred",
    actorUserId: user.id,
    organizationId: conv.organization_id,
    resourceType: "conversation",
    resourceId: conv.id,
    requestId,
    metadata: {
      to_user_id: input.to_user_id,
      ...(input.reason ? { note: input.reason } : {}),
    },
  });

  // Notificação ao destino (G1-06d): evento no bus; worker/Realtime consome.
  await supabase
    .rpc("emit_event", {
      p_event_type: "conversation.transferred",
      p_entity_kind: "conversation",
      p_entity_id: conv.id,
      p_payload: { assigned_to_user_id: input.to_user_id, transferred_by: user.id },
      p_metadata: { request_id: requestId },
      p_organization_id: conv.organization_id,
    })
    .then(({ error: emitErr }) => {
      if (emitErr) console.error("[conversation.transfer] emit_event failed", emitErr.message);
    });

  // O motivo que a pessoa escreveu ao transferir chega à TELA por aqui. Antes ele
  // ia só para `metadata` do audit log, cuja policy exige `admin` — ou seja,
  // sumia justamente para quem vai continuar o atendimento. O `reason` da
  // atividade é coberto pela cascata de anonimização da LGPD, que é o que
  // permite texto escrito por humano sobre um cliente morar ali.
  await registrarTrocaDeComando({
    supabase,
    organizationId: conv.organization_id,
    conversationId: conv.id,
    contactId: conv.contact_id,
    tipo: "conversation_transferred",
    actor: { type: "user", id: user.id, role: authz.org.role },
    // Canônico em português: quem traduz é a LEITURA (`t(item.reason)`). Ver o
    // bloco "vocabulario de dominio persistido" em `lib/i18n/dicionario.ts`.
    motivo: input.reason?.trim()
      ? `Transferiu a conversa: ${input.reason.trim()}`
      : "Transferiu a conversa para outro atendente",
    payload: { to_user_id: input.to_user_id },
  });

  // ia.vek v1.9.71 (69.1, desenho aprovado pelo Rodrigo em 04/12): a transferência feita A PARTIR DE UM CARTÃO passa
  // também o DONO desse cartão, mesmo que a conversa já fosse de quem recebe (o caso de 04/12: o gatilho 0579 só leva
  // os leads do dono ANTERIOR da conversa; "vendedor -> vendedor" não mexia no cartão do gerente). Só o lead ABERTO do
  // MESMO contato da conversa, pela sessão de quem transfere (a RLS decide se pode), com a trava otimista no dono de
  // antes. Os gatilhos de crm_leads seguem iguais: o aviso 'lead_passado' a quem recebe, como em toda troca de dono.
  // Nada de mensagem ao cliente. Falha aqui NÃO desfaz a transferência da conversa: a resposta diz o que houve.
  let cartao: { lead_id: string; passou: boolean; motivo?: string } | undefined;
  if (input.lead_id) {
    const { data: doCartao } = await supabase
      .from("crm_leads")
      .select("id, contact_id, status, owner_user_id")
      .eq("id", input.lead_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    const l = doCartao as { id: string; contact_id: string | null; status: string; owner_user_id: string | null } | null;
    if (!l) cartao = { lead_id: input.lead_id, passou: false, motivo: "lead_nao_encontrado" };
    else if (l.contact_id !== conv.contact_id) cartao = { lead_id: l.id, passou: false, motivo: "outro_contato" };
    else if (l.status !== "open") cartao = { lead_id: l.id, passou: false, motivo: "lead_fechado" };
    else if (l.owner_user_id === input.to_user_id) cartao = { lead_id: l.id, passou: true, motivo: "ja_era_dele" };
    else {
      let q = supabase
        .from("crm_leads")
        .update({ owner_user_id: input.to_user_id, owner_agent_id: null, owner_kind: "user", assigned_at: new Date().toISOString() })
        .eq("id", l.id)
        .eq("organization_id", orgId)
        .eq("status", "open");
      q = l.owner_user_id === null ? q.is("owner_user_id", null) : q.eq("owner_user_id", l.owner_user_id);
      const { data: mudou, error: errCartao } = await q.select("id");
      cartao = errCartao
        ? { lead_id: l.id, passou: false, motivo: "erro" }
        : (mudou ?? []).length === 1
          ? { lead_id: l.id, passou: true }
          : { lead_id: l.id, passou: false, motivo: "dono_mudou_ou_sem_permissao" };
      if (errCartao) console.error("[conversation.transfer] o cartão não passou", errCartao.message);
    }
  }

  return ok(cartao ? { ...conv, cartao } : conv, { requestId });
}
