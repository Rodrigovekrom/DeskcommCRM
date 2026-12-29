/**
 * GET/POST /api/v1/cron/vencidas-resumo-semanal — ia.vek CRM-534 (0667), o resumo semanal ao gerente.
 *
 * Segunda de manhã: em cada loja que não está parada, se a 0666 expirou alguma ligação nos 7 dias (UTC) antes do dia da
 * rodada, cada pessoa da gerência ganha 1 aviso no sino com a contagem. Sem expiradas na semana, nenhum aviso. A mesma
 * semana não repete (a função confere por pessoa). A regra inteira mora em `fn_iavek_resumo_das_expiradas`; aqui só a
 * janela e as lojas. Só sino: nenhum push, nada ao cliente. Rodada sem aviso não audita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { janelaDaSemana } from "@/lib/iavek/vencidas-expiram";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  const { desde, ate } = janelaDaSemana(new Date());
  const admin = createAdminClient();
  const { data: orgs, error } = await admin.from("organizations").select("id");
  if (error) return fail("internal_error", "Não deu para ler as organizações.", 500, { requestId });
  const paradas = new Set(await idsDeOrgsParadas(admin));

  let lojas = 0;
  let avisos = 0;
  let erros = 0;
  for (const { id } of (orgs ?? []) as Array<{ id: string }>) {
    if (paradas.has(id)) continue;
    lojas += 1;
    const { data, error: erro } = await admin.rpc("fn_iavek_resumo_das_expiradas", { p_org: id, p_desde: desde, p_ate: ate });
    if (erro) {
      erros += 1;
      logger.error("vencidas_resumo_falhou", { organization_id: id, error: erro.message, requestId });
      continue;
    }
    const r = (data ?? {}) as { expiradas?: number; avisos?: number };
    const n = typeof r.avisos === "number" ? r.avisos : 0;
    avisos += n;
    // só audita a rodada que avisou alguém
    if (n > 0) {
      void audit({
        action: "iavek.vencidas_resumo_semanal",
        organizationId: id,
        bypassedRls: true,
        metadata: { expiradas: r.expiradas ?? 0, avisos: n, desde, ate },
        requestId,
      });
    }
  }
  if (erros > 0) return fail("internal_error", "Alguma loja não foi conferida.", 500, { requestId });
  return ok({ lojas, avisos, desde, ate }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
