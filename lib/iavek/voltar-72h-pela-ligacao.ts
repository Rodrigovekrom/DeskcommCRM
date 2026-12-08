/**
 * ia.vek v1.9.72 (Maestro 192407, achado 1 da Lupa 192343): o "agendou" registrado numa ligação de um lead do
 * FOLLOW-UP faz a volta do botão "Voltar para 72h" (mesmo lead, ciclo novo, dono e conversa mantidos), em vez de mover
 * para "Reengajou" (o beco sem saída).
 *
 * POR QUE AQUI, e não no `registrar.ts`: o registro da ligação roda SÓ com a sessão (a RLS decide; vigiado em
 * tests/unit/iavek-crm532-ligar.test.ts). A volta precisa do servidor (a função das tarefas da passagem é só do
 * service_role, e a trava "vendedor fora da coluna da IA" vale para escrita de pessoa). Então, como na rota da passagem,
 * o servidor só age DEPOIS de conferir a MESMA permissão do botão: quem registrou é o dono, o guardião ou a gestão
 * (gerente ou administrador) do lead. Sem ela, nada muda: o lead fica onde está (no Follow-up, nunca em "Reengajou").
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): o guardião (sdr_user_id) saiu; só o dono ou a gestão.
 */
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { roleAtLeast } from "@/lib/auth/types";
import { lerLeadDaPassagem, reativarLead } from "@/lib/iavek/passagem-servidor";
import { createAdminClient } from "@/lib/supabase/admin";

export async function voltarPara72hPelaLigacao(
  ctx: HandlerCtx,
  args: { orgId: string; leadId: string; userId: string; motivo: string },
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const admin = createAdminClient();
  const lead = await lerLeadDaPassagem(admin, args.orgId, args.leadId);
  if (!lead) return { ok: false, erro: "lead_nao_encontrado" };
  const { data: vinculo } = await admin
    .from("user_organizations")
    .select("role, revoked_at")
    .eq("organization_id", args.orgId)
    .eq("user_id", args.userId)
    .maybeSingle();
  const v = vinculo as { role?: string | null; revoked_at?: string | null } | null;
  const gestao = Boolean(v && !v.revoked_at && roleAtLeast(v.role, "manager"));
  const podeVoltar = lead.owner_user_id === args.userId || gestao;
  if (!podeVoltar) return { ok: false, erro: "sem_permissao" };
  const r = await reativarLead(admin, ctx, lead, { atorId: args.userId, motivo: args.motivo.slice(0, 300), manterDono: true });
  return r.ok ? { ok: true } : { ok: false, erro: r.erro };
}
