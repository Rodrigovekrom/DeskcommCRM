/**
 * GET/POST /api/v1/cron/vencidas-expiram — ia.vek CRM-534 (0666).
 *
 * Uma vez por dia, de madrugada: em cada loja que não está parada, a ligação da esteira vencida há mais de
 * IAVEK_LIGACAO_EXPIRA_DIAS sem registro expira (fica cancelada com o motivo 'expirou' e uma linha na linha do tempo do
 * lead), e o aviso do sino não lido há mais de IAVEK_SINO_EXPIRA_DIAS conta como lido (com a marca 'expirou'; não é
 * apagado). A regra inteira mora em `fn_iavek_expirar_vencidas`; aqui só os prazos, as lojas e o laço dos lotes.
 *
 * Os dois prazos vazios ou 0 = DESLIGADO: a rota responde sem ler o banco. Prazo inválido desliga aquela parte, com
 * rastro no log. Nada sai para o cliente nem para a equipe (nem sino novo, nem push). Rodada sem nada expirado não audita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { drenarLoja, prazoDoAmbiente } from "@/lib/iavek/vencidas-expiram";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  const ligacao = prazoDoAmbiente(env.IAVEK_LIGACAO_EXPIRA_DIAS);
  const sino = prazoDoAmbiente(env.IAVEK_SINO_EXPIRA_DIAS);
  if (ligacao.invalido) logger.warn("vencidas_expiram_prazo_invalido", { chave: "IAVEK_LIGACAO_EXPIRA_DIAS", requestId });
  if (sino.invalido) logger.warn("vencidas_expiram_prazo_invalido", { chave: "IAVEK_SINO_EXPIRA_DIAS", requestId });
  if (ligacao.dias === 0 && sino.dias === 0) return ok({ desligado: true }, { requestId });

  const admin = createAdminClient();
  const { data: orgs, error } = await admin.from("organizations").select("id");
  if (error) return fail("internal_error", "Não deu para ler as organizações.", 500, { requestId });
  const paradas = new Set(await idsDeOrgsParadas(admin));

  let lojas = 0;
  let ligacoes = 0;
  let avisos = 0;
  let erros = 0;
  for (const { id } of (orgs ?? []) as Array<{ id: string }>) {
    if (paradas.has(id)) continue;
    lojas += 1;
    try {
      const t = await drenarLoja(
        async (lote) => {
          const { data, error: erro } = await admin.rpc("fn_iavek_expirar_vencidas", {
            p_org: id,
            p_ligacao_dias: ligacao.dias,
            p_sino_dias: sino.dias,
            p_lote: lote,
          });
          if (erro) throw new Error(erro.message);
          return data;
        },
        { ligacao: ligacao.dias, sino: sino.dias },
      );
      ligacoes += t.ligacoes;
      avisos += t.sino;
      if (t.tem_resto) logger.info("vencidas_expiram_tem_resto", { organization_id: id, lotes: t.lotes, requestId });
      // só audita a rodada que expirou alguma coisa
      if (t.ligacoes + t.sino > 0) {
        void audit({
          action: "iavek.vencidas_expiradas",
          organizationId: id,
          bypassedRls: true,
          metadata: {
            ligacoes: t.ligacoes,
            linhas_do_tempo: t.linhas_do_tempo,
            sino: t.sino,
            lotes: t.lotes,
            tem_resto: t.tem_resto,
            ligacao_dias: ligacao.dias,
            sino_dias: sino.dias,
          },
          requestId,
        });
      }
    } catch (e) {
      erros += 1;
      logger.error("vencidas_expiram_falhou", { organization_id: id, error: e instanceof Error ? e.message : String(e), requestId });
    }
  }
  if (erros > 0) return fail("internal_error", "Alguma loja não foi conferida.", 500, { requestId });
  return ok({ lojas, ligacoes, avisos, ligacao_dias: ligacao.dias, sino_dias: sino.dias }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
