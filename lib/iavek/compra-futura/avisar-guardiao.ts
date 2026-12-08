/**
 * ia.vek v1.9.45 (CRM-294, decisão (c) do Rodrigo, DESLIGADA até o ok): quando o lead vai para Compra
 * futura, o GUARDIÃO dele (crm_leads.sdr_user_id) é avisado por push, se não foi ele mesmo quem moveu.
 * Liga em settings.iavek.compra_futura.avisar_guardiao. Nunca derruba o movimento: falhar só registra.
 *
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): o aviso vai ao DONO do lead (crm_leads.owner_user_id),
 * não mais ao guardião, que deixou de ver o lead que passou. O nome do arquivo, da função e da chave de settings
 * (`avisar_guardiao`) ficam, para não mexer na configuração gravada das lojas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { enviarPushAoUsuario } from "@/lib/notifications/web_push";

export function avisarGuardiaoLigado(settings: unknown): boolean {
  const v = (settings as { iavek?: { compra_futura?: { avisar_guardiao?: unknown } } } | null)?.iavek?.compra_futura?.avisar_guardiao;
  return v === true;
}

export async function avisarGuardiaoDaCompraFutura(
  admin: Pick<SupabaseClient, "from">,
  params: { orgId: string; leadId: string; titulo: string; donoId: string | null; quemMoveu: string; mes: string | null },
): Promise<"avisou" | "desligado" | "sem_dono" | "foi_o_dono" | "falhou"> {
  try {
    if (!params.donoId) return "sem_dono";
    if (params.donoId === params.quemMoveu) return "foi_o_dono";
    const { data: org } = await admin.from("organizations").select("settings").eq("id", params.orgId).maybeSingle();
    if (!avisarGuardiaoLigado((org as { settings?: unknown } | null)?.settings)) return "desligado";
    const mes = params.mes ? `${params.mes.slice(5, 7)}/${params.mes.slice(0, 4)}` : "";
    await enviarPushAoUsuario(params.orgId, params.donoId, {
      title: "Lead em Compra futura",
      body: `${params.titulo.slice(0, 90)}${mes ? ` · previsto para ${mes}` : ""}`,
      tag: `compra-futura:${params.leadId}`,
      href: "/app/pipeline",
    });
    return "avisou";
  } catch (err) {
    logger.warn("compra_futura_aviso_ao_guardiao_falhou", {
      organization_id: params.orgId,
      lead_id: params.leadId,
      error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return "falhou";
  }
}
