import type { SupabaseClient } from "@supabase/supabase-js";

import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { entradaDaEsteira } from "@/lib/iavek/cronometro-72h";
import { ETAPA_DA_PASSAGEM, type CamposDaPassagem, type TipoDePassagem } from "@/lib/iavek/passagem";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";
import { preservadasNaPassagem } from "@/lib/iavek/regras-da-passagem";
import { createClient } from "@/lib/supabase/server";

/**
 * ia.vek v1.9.4 — o lado SERVIDOR da passagem do lead (regras em `passagem.ts`).
 * Service role, SEMPRE filtrando a organização à mão (CLAUDE.md).
 */

export interface LeadDaPassagem {
  id: string;
  organization_id: string;
  pipeline_id: string;
  stage_id: string;
  contact_id: string | null;
  owner_user_id: string | null;
  sdr_user_id: string | null;
  status: string;
  created_at: string;
  custom_fields: Record<string, unknown> | null;
  source_metadata: Record<string, unknown> | null;
}

const COLUNAS =
  "id, organization_id, pipeline_id, stage_id, contact_id, owner_user_id, sdr_user_id, status, created_at, custom_fields, source_metadata";

export async function lerLeadDaPassagem(admin: SupabaseClient, orgId: string, leadId: string): Promise<LeadDaPassagem | null> {
  const { data } = await admin.from("crm_leads").select(COLUNAS).eq("organization_id", orgId).eq("id", leadId).maybeSingle();
  return (data as LeadDaPassagem | null) ?? null;
}

/**
 * Pacote de segurança (31/10): quem pede ENXERGA este lead? A rota da passagem
 * lê o lead pela chave de serviço (precisa dos campos de todo o trajeto); antes
 * dela, a SESSÃO tem de vê-lo — senão é 404, como se não existisse.
 */
export async function leadVisivelPelaSessao(orgId: string, leadId: string): Promise<boolean> {
  const sessao = await createClient();
  const { data } = await sessao.from("crm_leads").select("id").eq("organization_id", orgId).eq("id", leadId).maybeSingle();
  return data !== null;
}

/** O nascimento do lead para a conta das 72h: o mesmo relógio de todo o sistema (D6). */
export { nascimentoDoLead } from "@/lib/iavek/cronometro-72h";

/** As horas do ciclo (a esteira da empresa; sem esteira, 72). */
export function horasDoCiclo(settingsDaOrg: unknown): number {
  return entradaDaEsteira(settingsDaOrg)?.horas ?? 72;
}

/** v1.9.62 (CRM-497): os motivos das tarefas fechadas na passagem (crm_tasks.cancelada_motivo). */
export const MOTIVO_DA_PASSAGEM = "passou_o_lead";
export const MOTIVO_SEM_REVISAO = "passagem_sem_revisao";

/**
 * v1.9.62 (CRM-497, D4 1A do Rodrigo): as tarefas AUTOMÁTICAS são a régua da esteira (`ligacao:L1..L7` e
 * `ligacao:quente`); toda outra tarefa aberta é DE PESSOA (inclusive `ligacao:retorno`/`retentativa` e o próximo passo).
 */
export const SOURCE_KINDS_AUTOMATICOS: readonly string[] = [
  "ligacao:L1",
  "ligacao:L2",
  "ligacao:L3",
  "ligacao:L4",
  "ligacao:L5",
  "ligacao:L6",
  "ligacao:L7",
  "ligacao:quente",
];

export interface TarefaAbertaDaPassagem {
  id: string;
  title: string;
  assigned_to: string | null;
  due_date: string | null;
  status: string;
}

/**
 * v1.9.62 (D4 1A): as tarefas DE PESSOA abertas do lead (de quem for). Quem passa o lead resolve cada uma antes; com
 * alguma aberta, a passagem por pessoa é recusada (409 `tarefas_abertas`) e NADA muda. Erro de leitura LANÇA: uma
 * leitura que não aconteceu não vira "nenhuma aberta".
 */
export async function tarefasDePessoaAbertas(admin: SupabaseClient, orgId: string, leadId: string): Promise<TarefaAbertaDaPassagem[]> {
  const { data, error } = await admin
    .from("crm_tasks")
    .select("id, title, assigned_to, due_date, status, source_kind")
    .eq("organization_id", orgId)
    .eq("lead_id", leadId)
    .in("status", ["pending", "in_progress"])
    .order("due_date", { ascending: true, nullsFirst: false });
  if (error) throw new Error(`tarefas_da_passagem: ${error.message}`);
  return ((data ?? []) as Array<TarefaAbertaDaPassagem & { source_kind: string | null }>)
    .filter((t) => !SOURCE_KINDS_AUTOMATICOS.includes(t.source_kind ?? ""))
    .map(({ source_kind: _s, ...t }) => t);
}

/**
 * v1.9.62 (0650, CRM-497 D4; Lupa 1718): a passagem por PESSOA numa transação só (fn_iavek_passar_lead): trava o lead,
 * confere o dono que a rota leu, recusa com tarefa de pessoa aberta, troca o dono e o guardião e fecha as automáticas.
 * O aviso 'lead_passado' do gatilho nasce sem autor (é o servidor que escreve): o autor certo é gravado aqui, como o
 * caminho do servidor de `mudarDono` já fazia.
 */
export type ResultadoDaPassagem =
  | { ok: true }
  | { ok: false; motivo: "tarefas_abertas"; tarefas: TarefaAbertaDaPassagem[] }
  | { ok: false; motivo: "dono_mudou" | "lead_fechado" | "erro" };

export async function passarLeadNumaTransacao(
  admin: SupabaseClient,
  args: { orgId: string; leadId: string; donoAnterior: string | null; dono: string; guardiao: string | null; atorId: string },
): Promise<ResultadoDaPassagem> {
  const { data, error } = await admin.rpc("fn_iavek_passar_lead" as never, {
    p_org: args.orgId,
    p_lead: args.leadId,
    p_dono_anterior: args.donoAnterior,
    p_dono: args.dono,
    p_guardiao: args.guardiao,
  } as never);
  if (error) {
    logger.error("[iavek-passagem] a passagem não rodou", { lead_id: args.leadId, erro: error.message });
    return { ok: false, motivo: "erro" };
  }
  const r = (data ?? {}) as { ok?: boolean; motivo?: string; tarefas?: TarefaAbertaDaPassagem[] };
  if (!r.ok) {
    if (r.motivo === "tarefas_abertas") return { ok: false, motivo: "tarefas_abertas", tarefas: r.tarefas ?? [] };
    return { ok: false, motivo: r.motivo === "dono_mudou" || r.motivo === "lead_fechado" ? r.motivo : "erro" };
  }
  await admin
    .from("notificacoes")
    .update({ ator_user_id: args.atorId })
    .eq("organization_id", args.orgId)
    .eq("lead_id", args.leadId)
    .eq("user_id", args.dono)
    .eq("tipo", "lead_passado")
    .is("ator_user_id", null)
    .gte("created_at", new Date(Date.now() - 120_000).toISOString());
  return { ok: true };
}

/**
 * v1.9.62 (D4): depois de uma passagem POR PESSOA (que já exigiu zero de pessoa abertas), as AUTOMÁTICAS abertas fecham
 * com o motivo 'passou_o_lead': o novo dono recebe o lead limpo, e a régua do funil cria as dela. Nunca derruba a
 * passagem (o lead já passou): erro vai ao log.
 */
export async function fecharAutomaticasDaPassagem(
  admin: SupabaseClient,
  orgId: string,
  leadId: string,
  opcoes: { tambemAsDePessoa?: boolean } = {},
): Promise<void> {
  try {
    // v1.9.69 (P1 do Rodrigo): com `tambemAsDePessoa`, as de PESSOA abertas também são canceladas, com o motivo da
    // passagem sem revisão (a troca de dono pelo quadro, que não pede mais as tarefas resolvidas antes).
    const { error } = await admin.rpc("fn_iavek_tarefas_da_passagem" as never, {
      p_org: orgId,
      p_lead: leadId,
      p_motivo_automaticas: MOTIVO_DA_PASSAGEM,
      p_motivo_de_pessoa: opcoes.tambemAsDePessoa ? MOTIVO_SEM_REVISAO : null,
    } as never);
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[iavek-passagem] as automáticas não fecharam", { lead_id: leadId, erro: e instanceof Error ? e.message : String(e) });
  }
}

/** v1.9.62: a 1ª etapa ABERTA do funil (nem ganho, nem perda, nem arquivada), pela posição. */
async function primeiraEtapaAberta(admin: SupabaseClient, orgId: string, pipelineId: string): Promise<string | null> {
  const { data } = await admin
    .from("crm_stages")
    .select("id")
    .eq("organization_id", orgId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .eq("is_won", false)
    .eq("is_lost", false)
    .order("position", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

export async function etapaPorSlug(
  admin: SupabaseClient,
  orgId: string,
  pipelineId: string,
  slug: string,
): Promise<string | null> {
  const { data } = await admin
    .from("crm_stages")
    .select("id")
    .eq("organization_id", orgId)
    .eq("pipeline_id", pipelineId)
    .eq("slug", slug)
    .eq("is_archived", false)
    .maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

/** Grava os campos do negócio pelo MESMO merge atômico da tela (0502). */
export async function anotarCampos(
  admin: SupabaseClient,
  orgId: string,
  leadId: string,
  campos: CamposDaPassagem | undefined,
): Promise<Record<string, unknown> | null> {
  if (!campos || Object.keys(campos).length === 0) return null;
  const { data, error } = await admin.rpc("fn_lead_anotar_campos", { p_org: orgId, p_lead: leadId, p_campos: campos });
  if (error) throw new Error(error.message);
  return (data as Record<string, unknown> | null) ?? {};
}

/**
 * Troca o dono (e o guardião). Primeiro com a SESSÃO de quem age — o aviso
 * "passou o lead" do gatilho 0579 sai no nome dele —; se a RLS não deixar,
 * pelo servidor, e o aviso que o gatilho gravou sem autor ganha o autor certo.
 */
export async function mudarDono(
  admin: SupabaseClient,
  args: {
    orgId: string;
    leadId: string;
    dono: string;
    guardiao: string | null;
    atorId: string;
    /** O dono que a rota leu e conferiu. Pelo servidor, só troca se ainda for ele. */
    donoAnterior: string | null;
  },
): Promise<boolean> {
  const mudanca = {
    owner_user_id: args.dono,
    owner_kind: "user",
    owner_agent_id: null,
    sdr_user_id: args.guardiao,
    assigned_at: new Date().toISOString(),
  };
  const sessao = await createClient();
  const { data: peloAtor } = await sessao
    .from("crm_leads")
    .update(mudanca)
    .eq("organization_id", args.orgId)
    .eq("id", args.leadId)
    .select("id")
    .maybeSingle();
  if (peloAtor) return true;
  // Pacote de segurança (31/10): pelo servidor, só com o dono que a rota
  // conferiu — se outra pessoa mudou o dono no meio do caminho, não passa por
  // cima dela (a rota responde que não conseguiu).
  let consulta = admin.from("crm_leads").update(mudanca).eq("organization_id", args.orgId).eq("id", args.leadId);
  consulta = args.donoAnterior ? consulta.eq("owner_user_id", args.donoAnterior) : consulta.is("owner_user_id", null);
  const { data: peloServidor } = await consulta.select("id").maybeSingle();
  if (!peloServidor) return false;
  await admin
    .from("notificacoes")
    .update({ ator_user_id: args.atorId })
    .eq("organization_id", args.orgId)
    .eq("lead_id", args.leadId)
    .eq("user_id", args.dono)
    .eq("tipo", "lead_passado")
    .is("ator_user_id", null)
    .gte("created_at", new Date(Date.now() - 120_000).toISOString());
  return true;
}

/**
 * O aviso de QUEM RECEBE a passagem: o gatilho já gravou "passou o lead para
 * você"; aqui ele vira o aviso certo (devolvido, reativado), com o motivo.
 * Sem o aviso do gatilho (o dono não mudou), grava um novo.
 */
export async function avisoDaPassagem(
  admin: SupabaseClient,
  args: {
    orgId: string;
    leadId: string;
    para: string;
    atorId: string | null;
    tipo: "lead_passado" | "lead_devolvido" | "lead_retirado" | "lead_reativado";
    dados: Record<string, unknown>;
    converterOAvisoDoGatilho: boolean;
  },
): Promise<void> {
  if (args.converterOAvisoDoGatilho) {
    // Só o aviso MAIS RECENTE (o que esta passagem gerou) — um "passou o lead"
    // anterior, do mesmo lead, fica como estava.
    const { data: doGatilho } = await admin
      .from("notificacoes")
      .select("id")
      .eq("organization_id", args.orgId)
      .eq("lead_id", args.leadId)
      .eq("user_id", args.para)
      .eq("tipo", "lead_passado")
      .gte("created_at", new Date(Date.now() - 120_000).toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (doGatilho) {
      await admin
        .from("notificacoes")
        .update({ tipo: args.tipo, dados: args.dados, ator_user_id: args.atorId })
        .eq("organization_id", args.orgId)
        .eq("id", (doGatilho as { id: string }).id);
      return;
    }
  }
  if (args.para === args.atorId) return;
  await admin
    .from("notificacoes")
    .insert({
      organization_id: args.orgId,
      user_id: args.para,
      tipo: args.tipo,
      lead_id: args.leadId,
      ator_user_id: args.atorId,
      dados: args.dados,
    })
    .then(
      () => undefined,
      () => undefined,
    );
}

/** Move pela MESMA rota da tela (atividade, eventos); a trava de campos é do banco. */
export async function moverParaAEtapaDaPassagem(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  lead: LeadDaPassagem,
  tipo: TipoDePassagem,
): Promise<boolean> {
  const slug = ETAPA_DA_PASSAGEM[tipo];
  if (!slug) return false;
  const etapa = await etapaPorSlug(admin, lead.organization_id, lead.pipeline_id, slug);
  if (!etapa || etapa === lead.stage_id) return false;
  try {
    await moveLeadHandler(admin, ctx, lead.id, { to_stage_id: etapa, reason: "Passagem do lead" });
    return true;
  } catch (err) {
    logger.warn("[iavek-passagem] não consegui mover o lead", {
      organization_id: lead.organization_id,
      lead_id: lead.id,
      causa: err instanceof Error ? err.message.slice(0, 200) : String(err),
    });
    return false;
  }
}

/** O RESUMO da passagem, na linha do tempo do lead (o cartão "Passagem" lê daqui). */
export async function registrarPassagem(
  admin: SupabaseClient,
  args: {
    lead: LeadDaPassagem;
    actor: Actor;
    tipo: TipoDePassagem;
    de: string | null;
    para: string | null;
    detalhes: Record<string, unknown>;
  },
): Promise<void> {
  const porque: Record<TipoDePassagem, string> = {
    agendamento: "O guardião marcou o agendamento e passou o lead ao vendedor",
    negociar: "O guardião passou o lead ao vendedor para negociar",
    devolver: "O vendedor devolveu o lead ao guardião",
    trocar_vendedor: "O lead foi passado a outro vendedor",
    reativar: "O lead reativou e voltou ao guardião",
    voltar_72h: "O lead voltou do follow-up para o funil de 72h, com o mesmo dono",
  };
  const r = await emitLeadActivity(admin, {
    organizationId: args.lead.organization_id,
    leadId: args.lead.id,
    contactId: args.lead.contact_id,
    type: args.tipo === "reativar" ? "iavek_reativado" : "iavek_passagem",
    sourceModule: "iavek_passagem",
    actor: args.actor,
    reason: porque[args.tipo],
    payload: { tipo: args.tipo, de: args.de, para: args.para, ...args.detalhes },
  });
  if (!r.ok) {
    logger.warn("[iavek-passagem] a passagem não foi para a linha do tempo", {
      organization_id: args.lead.organization_id,
      lead_id: args.lead.id,
      causa: r.error,
    });
  }
}

/**
 * REATIVAR (decisão do Rodrigo, 27/10): o lead do follow-up que voltou —
 * respondeu no WhatsApp (a esteira detecta) ou o SDR marcou na tela — VOLTA
 * PARA O SDR e o processo recomeça: o MESMO lead volta ao funil de ENTRADA (v1.9.62,
 * CRM-497: era um clone), na etapa de entrada, com um NOVO ciclo de 72h, dono = o
 * guardião (o SDR que já cuidava; sem guardião, fica sem dono e aparece em
 * "Chegaram agora — sem dono"). Devolve o id do próprio lead em `novoLeadId`.
 */
/** v1.9.52: o dono do lead do Follow-up, SE ele é um SDR de Follow-up ativo (role agent, sem revogação) na org. */
export async function sdrDeFollowupQueCuidava(
  db: Pick<SupabaseClient, "from">,
  lead: { organization_id: string; owner_user_id: string | null },
): Promise<string | null> {
  if (!lead.owner_user_id) return null;
  const { data } = await db
    .from("user_organizations")
    .select("user_id, role, revoked_at, interface_settings")
    .eq("organization_id", lead.organization_id)
    .eq("user_id", lead.owner_user_id)
    .maybeSingle();
  const v = data as { role?: string; revoked_at?: string | null; interface_settings?: { funcao?: string } | null } | null;
  return v && v.role === "agent" && !v.revoked_at && v.interface_settings?.funcao === "sdr_followup" ? lead.owner_user_id : null;
}

/**
 * v1.9.73: o dono do lead, SE ele ainda é membro ativo da loja (qualquer função), e se ele é SDR (função 'sdr' ou
 * 'sdr_followup': só SDR é guardião). Senão null.
 */
export async function donoAindaAtivo(
  db: Pick<SupabaseClient, "from">,
  lead: { organization_id: string; owner_user_id: string | null },
): Promise<{ id: string; ehSdr: boolean } | null> {
  if (!lead.owner_user_id) return null;
  const { data } = await db
    .from("user_organizations")
    .select("user_id, revoked_at, interface_settings")
    .eq("organization_id", lead.organization_id)
    .eq("user_id", lead.owner_user_id)
    .maybeSingle();
  const v = data as { revoked_at?: string | null; interface_settings?: { funcao?: string } | null } | null;
  if (!v || v.revoked_at) return null;
  const funcao = v.interface_settings?.funcao;
  return { id: lead.owner_user_id, ehSdr: funcao === "sdr" || funcao === "sdr_followup" };
}

/** v1.9.73: o SDR de Follow-up da vez (o rodízio da 0634, que registra a vez); sem nenhum ativo (ou erro), null. */
async function sdrDeFollowupDaVez(admin: SupabaseClient, lead: { id: string; organization_id: string }): Promise<string | null> {
  const { data, error } = await admin.rpc("fn_iavek_sdr_followup_da_vez" as never, { p_org: lead.organization_id, p_lead: lead.id } as never);
  if (error) {
    logger.warn("[iavek-reativar] o SDR de Follow-up da vez falhou", { leadId: lead.id, codigo: error.code ?? null });
    return null;
  }
  return typeof data === "string" ? data : null;
}

export async function reativarLead(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  lead: LeadDaPassagem,
  args: {
    atorId: string | null;
    motivo: string;
    /**
     * ia.vek v1.9.72 (Rodrigo, 05/12, botão "Voltar para 72h"): a MESMA volta (mesmo lead, entrada, 72 h novas), mas
     * o dono, o guardião e a conversa FICAM com quem já atende: nada de SDR de Follow-up, de aviso nem de transferência.
     */
    manterDono?: boolean;
    /**
     * ia.vek v1.9.73 (Rodrigo 05/12, Maestro 000728): a volta AUTOMÁTICA (o cliente voltou a falar) fica com QUEM
     * TRABALHAVA o lead no Follow-up: o dono de agora, se ainda é membro ativo da loja (qualquer função). Nunca
     * devolve ao SDR das 72h. Só se o dono saiu (ou não há dono): o SDR de Follow-up da vez; sem nenhum, o guardião.
     */
    manterDonoDoFollowup?: boolean;
  },
): Promise<{ ok: true; novoLeadId: string; para: string | null } | { ok: false; erro: string }> {
  const { data: org, error: erroDaOrg } = await admin.from("organizations").select("settings").eq("id", lead.organization_id).maybeSingle();
  // ia.vek v1.9.14: erro de leitura não é "sem funil": dizia que a reativação não tinha para onde ir.
  if (erroDaOrg) return { ok: false, erro: "leitura_da_organizacao" };
  const entrada = entradaDaEsteira((org as { settings?: unknown } | null)?.settings);
  if (!entrada) return { ok: false, erro: "sem_funil_de_entrada" };
  const { data: funil } = await admin
    .from("crm_pipelines")
    .select("settings")
    .eq("organization_id", lead.organization_id)
    .eq("id", entrada.pipeline_id)
    .maybeSingle();
  const settingsDoFunil = (funil as { settings?: { etapa_de_entrada?: unknown; etapa_da_volta_72h?: unknown } } | null)?.settings;
  // v1.9.72 (Maestro 192407): a etapa de destino do "Voltar para 72h" é CONFIGURÁVEL no funil de entrada
  // (`settings.etapa_da_volta_72h`, o slug; ex.: o "Aguardando atendimento", se o Rodrigo escolher). Sem ela, a mesma
  // etapa de entrada da volta de sempre. A volta automática (Reativar) não muda.
  // Slug configurado que não existe (ou arquivado): cai na etapa de entrada, e depois na 1ª aberta.
  const slugDaVolta72h = args.manterDono === true ? settingsDoFunil?.etapa_da_volta_72h : undefined;
  const slugDaEntrada = settingsDoFunil?.etapa_de_entrada;
  const etapaDaVolta72h =
    typeof slugDaVolta72h === "string" && slugDaVolta72h
      ? await etapaPorSlug(admin, lead.organization_id, entrada.pipeline_id, slugDaVolta72h)
      : null;
  const etapa =
    etapaDaVolta72h ??
    (typeof slugDaEntrada === "string" ? await etapaPorSlug(admin, lead.organization_id, entrada.pipeline_id, slugDaEntrada) : null);
  // ia.vek v1.9.62 (CRM-497, "sempre um cartão só"): a volta MOVE o mesmo lead para a entrada (era o clone da tela).
  // A etapa é a de entrada do funil (o slug); sem ela, a 1ª etapa aberta do funil. Ela TEM de ser do funil de entrada.
  const etapaDaVolta = etapa ?? (await primeiraEtapaAberta(admin, lead.organization_id, entrada.pipeline_id));
  if (!etapaDaVolta) return { ok: false, erro: "entrada_sem_etapa" };
  if (lead.status !== "open") return { ok: false, erro: "lead_nao_esta_aberto" };
  if (lead.pipeline_id === entrada.pipeline_id) return { ok: false, erro: "ja_esta_na_entrada" };
  // ia.vek v1.9.52 (CRM-254, resposta 1 do Rodrigo): se quem cuidava do lead no Follow-up é um SDR DE FOLLOW-UP ativo
  // (o dono do lead do Follow-up), ELE fica com o reativado, como dono E guardião, para passar ao vendedor como o
  // guardião faz (muda a regra de 27/10, que devolvia ao guardião de antes). Sem SDR de Follow-up, a regra de antes.
  const manterDono = args.manterDono === true;
  const manterDonoDoFollowup = !manterDono && args.manterDonoDoFollowup === true;
  const donoAtivo = manterDonoDoFollowup ? await donoAindaAtivo(admin, lead) : null;
  const guardiao = manterDono
    ? null
    : manterDonoDoFollowup
      ? (donoAtivo?.id ?? (await sdrDeFollowupDaVez(admin, lead)) ?? lead.sdr_user_id)
      : ((await sdrDeFollowupQueCuidava(admin, lead)) ?? lead.sdr_user_id);
  // v1.9.73 (Maestro 002127, Lupa 002115): o dono mantido que NÃO é SDR (ex.: vendedor) segue dono, mas o GUARDIÃO de
  // antes (o SDR) fica: só SDR é guardião. Dono SDR (de entrada ou de Follow-up): dono E guardião, como antes.
  const guardiaoGravado = donoAtivo && !donoAtivo.ehSdr && guardiao === donoAtivo.id ? lead.sdr_user_id : guardiao;
  // Quem fica com o lead depois da volta (o "para" da linha do tempo e das tarefas preservadas).
  const ficaCom = manterDono ? lead.owner_user_id : guardiao;
  const agora = new Date().toISOString();
  // Ciclo novo: o nascimento das 72h é AGORA. O rastro da volta fica no source_metadata.
  const { data: movido, error: erroDoMove } = await admin
    .from("crm_leads")
    .update({
      pipeline_id: entrada.pipeline_id,
      stage_id: etapaDaVolta,
      source_metadata: {
        ...(lead.source_metadata ?? {}),
        esteira_inicio: agora,
        volta: {
          em: agora,
          de_pipeline: lead.pipeline_id,
          de_etapa: lead.stage_id,
          de_dono: lead.owner_user_id,
          // v1.9.73: o guardião de antes da volta fica no rastro.
          de_guardiao: lead.sdr_user_id ?? null,
          motivo: args.motivo,
          ...(manterDono ? { modo: "voltar_72h" } : manterDonoDoFollowup ? { modo: "manteve_quem_trabalhava" } : {}),
        },
      },
      ...(manterDono
        ? {}
        : guardiao
          ? { owner_user_id: guardiao, owner_kind: "user", owner_agent_id: null, sdr_user_id: guardiaoGravado, assigned_at: agora }
          : { owner_user_id: null, owner_kind: null, owner_agent_id: null }),
    })
    .eq("organization_id", lead.organization_id)
    .eq("id", lead.id)
    .eq("status", "open")
    .eq("pipeline_id", lead.pipeline_id)
    .select("id")
    .maybeSingle();
  if (erroDoMove || !movido) {
    logger.warn("[iavek-reativar] a volta não moveu o lead", { leadId: lead.id, erro: erroDoMove?.message ?? "lead_mudou" });
    return { ok: false, erro: erroDoMove?.code ?? "lead_mudou" };
  }
  // D4 (Rodrigo, 21/11): as automáticas abertas fecham com o motivo da passagem; SEM pessoa (a esteira, atorId nulo) as
  // de pessoa também, com 'passagem_sem_revisao'. Com pessoa, a rota já exigiu zero de pessoa abertas (1A).
  try {
    const { error } = await admin.rpc("fn_iavek_tarefas_da_passagem" as never, {
      p_org: lead.organization_id,
      p_lead: lead.id,
      p_motivo_automaticas: MOTIVO_DA_PASSAGEM,
      p_motivo_de_pessoa: args.atorId ? null : MOTIVO_SEM_REVISAO,
      p_preservar: args.atorId ? [] : preservadasNaPassagem(),
      p_novo_dono: ficaCom ?? null,
    } as never);
    if (error) throw new Error(error.message);
  } catch (e) {
    logger.error("[iavek-reativar] as tarefas da volta não fecharam", { leadId: lead.id, erro: e instanceof Error ? e.message : String(e) });
  }
  const r = await emitLeadActivity(admin, {
    organizationId: lead.organization_id,
    leadId: lead.id,
    contactId: lead.contact_id,
    type: "stage_changed",
    sourceModule: "iavek_passagem",
    sourceId: lead.id,
    actor: ctx.actor,
    reason: manterDono
      ? "Voltou para o funil de 72h (botão Voltar para 72h): ciclo novo, com o mesmo dono"
      : "Voltou para a entrada: o lead reativou e começa um ciclo novo de 72h",
    payload: {
      from_stage_id: lead.stage_id,
      to_stage_id: etapaDaVolta,
      from_pipeline_id: lead.pipeline_id,
      pipeline_id: entrada.pipeline_id,
      volta_da_esteira: true,
    },
  });
  if (!r.ok) logger.warn("[iavek-reativar] a volta não foi para a linha do tempo", { leadId: lead.id, erro: r.error });
  const novo = { id: lead.id };
  const novoLead = await lerLeadDaPassagem(admin, lead.organization_id, novo.id);
  if (novoLead) {
    await registrarPassagem(admin, {
      lead: novoLead,
      actor: ctx.actor,
      tipo: manterDono ? "voltar_72h" : "reativar",
      de: lead.owner_user_id,
      para: ficaCom,
      detalhes: { motivo: args.motivo, veio_do_lead: lead.id, ...(manterDonoDoFollowup ? { manteve_quem_trabalhava: guardiao === lead.owner_user_id } : {}) },
    });
  }
  if (guardiao && !manterDono) {
    await passarAConversa(admin, { orgId: lead.organization_id, contactId: lead.contact_id, para: guardiao, actor: ctx.actor, motivo: "O lead reativou e voltou ao guardião" });
    await avisoDaPassagem(admin, {
      orgId: lead.organization_id,
      leadId: novo.id,
      para: guardiao,
      atorId: args.atorId,
      tipo: "lead_reativado",
      dados: { motivo: args.motivo },
      converterOAvisoDoGatilho: true,
    });
  }
  return { ok: true, novoLeadId: novo.id, para: ficaCom };
}

/** O nome do cliente para o aviso de quem PERDE o lead (ele não lê mais o lead). */
export async function nomeDoCliente(
  admin: SupabaseClient,
  orgId: string,
  contactId: string | null,
  t: (s: string) => string,
): Promise<string | null> {
  if (!contactId) return null;
  const { data } = await admin
    .from("contacts")
    .select("name, display_name, phone_number")
    .eq("organization_id", orgId)
    .eq("id", contactId)
    .maybeSingle();
  return data ? rotuloDoContato(data as never, t) : null;
}

import { passarAConversa } from "@/lib/iavek/passar-a-conversa";
export { passarAConversa };
