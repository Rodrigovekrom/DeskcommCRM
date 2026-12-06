import type { SupabaseClient } from "@supabase/supabase-js";

import { membrosComPapel } from "@/lib/iavek/avisos-da-proposta";
import { logger } from "@/lib/logger";

/** O evento do aviso (tipo "aviso_da_loja", o mesmo da "esteira parada": sem migration nova). */
export const EVENTO_SEM_SDR_FOLLOWUP = "sem_sdr_followup";
const INTERVALO_ENTRE_AVISOS_MS = 24 * 3_600_000;

/**
 * ia.vek v1.9.73 (Rodrigo 05/12, Maestro 000625/000728): o lead que passa das 72h vai ao SDR DE FOLLOW-UP. Sem nenhum
 * ativo na loja, a esteira NÃO deixa o lead sem dono (fica com o guardião, a regra de antes), mas a GESTÃO (gerente e
 * admin) é avisada no sino: no máximo 1 aviso por dia por loja. Nunca derruba a passagem: erro vai ao log.
 */
export async function avisarSemSdrDeFollowup(admin: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    const { count, error: erroDaContagem } = await admin
      .from("notificacoes")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("tipo", "aviso_da_loja")
      .eq("dados->>evento", EVENTO_SEM_SDR_FOLLOWUP)
      .gte("created_at", new Date(Date.now() - INTERVALO_ENTRE_AVISOS_MS).toISOString());
    if (erroDaContagem || (count ?? 0) > 0) return false;
    const destinos = await membrosComPapel(admin, orgId, ["manager", "admin"]);
    if (destinos.length === 0) return false;
    const { error } = await admin.from("notificacoes").insert(
      destinos.map((user_id) => ({
        organization_id: orgId,
        user_id,
        tipo: "aviso_da_loja",
        ator_user_id: null,
        dados: { evento: EVENTO_SEM_SDR_FOLLOWUP },
      })),
    );
    if (error) {
      logger.error("esteira_aviso_sem_sdr_followup_falhou", { organization_id: orgId, error: error.message });
      return false;
    }
    return true;
  } catch (e) {
    logger.error("esteira_aviso_sem_sdr_followup_falhou", { organization_id: orgId, error: e instanceof Error ? e.message : String(e) });
    return false;
  }
}
