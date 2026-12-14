/**
 * GET/POST /api/v1/cron/cliente-esperando — ia.vek CRM-560 (0663).
 *
 * A cada minuto, para cada loja que LIGOU o aviso e está no horário comercial: quem tem cliente esperando há 5 min (o
 * responsável) ou 15 min (a gerência) ganha 1 aviso no sino. A regra inteira mora em `fn_iavek_avisar_cliente_esperando`;
 * aqui só se decide QUAIS lojas e os dois cortes de hora. Nada sai para o cliente. Rodada sem aviso não audita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { configDaEsteira } from "@/lib/esteira/config";
import { clienteEsperandoLigado, cortesDaEspera } from "@/lib/iavek/cliente-esperando";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

interface Resumo {
  em_curso?: boolean;
  esperando?: number;
  ao_responsavel?: number;
  a_gerencia?: number;
  falhas?: number;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  const admin = createAdminClient();
  const { data: orgs, error } = await admin
    .from("organizations")
    .select("id, settings")
    .eq("settings->iavek->cliente_esperando->>ativo", "true");
  if (error) return fail("internal_error", "Não deu para ler as organizações.", 500, { requestId });

  const agora = new Date();
  const ligadas = ((orgs ?? []) as Array<{ id: string; settings: unknown }>).flatMap((org) => {
    const cfg = clienteEsperandoLigado(org.settings);
    // ligada com valor inválido = desligada, mas com rastro: senão a loja acha que está avisando.
    if (!cfg) logger.warn("cliente_esperando_config_invalida", { organization_id: org.id, requestId });
    const cortes = cortesDaEspera(agora, configDaEsteira(org.settings).horario);
    return cfg && cortes ? [{ id: org.id, desde: cfg.desde, ...cortes }] : [];
  });
  if (ligadas.length === 0) return ok({ lojas: 0, avisos: 0 }, { requestId });

  const paradas = new Set(await idsDeOrgsParadas(admin));
  let lojas = 0;
  let avisos = 0;
  let erros = 0;
  for (const loja of ligadas) {
    if (paradas.has(loja.id)) continue;
    lojas += 1;
    const { data, error: erro } = await admin.rpc("fn_iavek_avisar_cliente_esperando", {
      p_org: loja.id,
      p_desde: loja.desde,
      p_corte_5: loja.corte5,
      p_corte_15: loja.corte15,
    });
    if (erro) {
      erros += 1;
      logger.error("cliente_esperando_falhou", { organization_id: loja.id, error: erro.message, requestId });
      continue;
    }
    const r = (data ?? {}) as Resumo;
    if ((r.falhas ?? 0) > 0) logger.error("cliente_esperando_conversas_com_falha", { organization_id: loja.id, falhas: r.falhas, requestId });
    const n = (r.ao_responsavel ?? 0) + (r.a_gerencia ?? 0);
    if (n === 0) continue;
    avisos += n;
    void audit({
      action: "iavek.cliente_esperando_avisado",
      organizationId: loja.id,
      bypassedRls: true,
      metadata: { esperando: r.esperando, ao_responsavel: r.ao_responsavel, a_gerencia: r.a_gerencia },
      requestId,
    });
  }
  if (erros > 0) return fail("internal_error", "Alguma loja não foi conferida.", 500, { requestId });
  return ok({ lojas, avisos }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> { return handle(req); }
export async function POST(req: NextRequest): Promise<Response> { return handle(req); }
