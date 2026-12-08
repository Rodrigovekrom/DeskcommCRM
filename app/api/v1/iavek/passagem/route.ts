/**
 * /api/v1/iavek/passagem — ia.vek v1.9.4, o trajeto do lead em 72h (CRM-209).
 *
 * GET  ?lead_id=  o RESUMO para quem recebe (campos, o que falta, as últimas
 *                 passagens) e o que QUEM ESTÁ CONECTADO pode fazer com o lead.
 * POST            uma passagem: `negociar` | `devolver` | `trocar_vendedor` |
 *                 `reativar` | `voltar_72h` (regras em lib/iavek/passagem.ts). A passagem por
 *                 agendamento é o "Marcar agendamento" do SDR (pedidos-de-agendamento).
 *
 * Só na loja (perfil loja de carros, fora do modo agendamento). Quem pode o
 * quê sai do VÍNCULO no banco (papel e função) e do próprio lead (dono e
 * guardião) — nunca do corpo. Service role, sempre filtrando a organização.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { funcaoDaTela } from "@/lib/iavek/funcoes";
import {
  CAMPOS_DA_PASSAGEM,
  MOTIVOS_DE_DESISTENCIA,
  camposQueFaltam,
  dentroDoPrazo,
  passagemSchema,
  podeTrocarVendedor,
} from "@/lib/iavek/passagem";
import {
  anotarCampos,
  avisoDaPassagem,
  horasDoCiclo,
  lerLeadDaPassagem,
  moverParaAEtapaDaPassagem,
  nomeDoCliente,
  passarAConversa,
  nascimentoDoLead,
  reativarLead,
  registrarPassagem,
  leadVisivelPelaSessao,
  tarefasDePessoaAbertas,
  passarLeadNumaTransacao,
  type ResultadoDaPassagem,
  type LeadDaPassagem,
} from "@/lib/iavek/passagem-servidor";
import { ehLojaDeCarros, lerPerfilDaEmpresa } from "@/lib/iavek/perfil-da-empresa";
import { vendedoresDaLoja } from "@/lib/iavek/sdr-marca-direto";
import { objetivosDosLeads, pessoasDosLeads } from "@/lib/iavek/responsavel-do-lead";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";
import { SOURCE_KIND_PROXIMO_PASSO } from "@/lib/iavek/proximo-passo";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

export const dynamic = "force-dynamic";

type Autorizado = Extract<Awaited<ReturnType<typeof requireRole>>, { ok: true }>;
type Admin = ReturnType<typeof createAdminClient>;

interface Contexto {
  lead: LeadDaPassagem;
  loja: boolean;
  souGestor: boolean;
  funcao: string | null;
  dentroDas72h: boolean;
  noFollowup: boolean;
  horas: number;
}

async function contexto(admin: Admin, authz: Autorizado, leadId: string): Promise<Contexto | null> {
  const lead = await lerLeadDaPassagem(admin, authz.org.orgId, leadId);
  if (!lead) return null;
  const { data: org } = await admin.from("organizations").select("settings").eq("id", authz.org.orgId).maybeSingle();
  const settings = (org as { settings?: unknown } | null)?.settings;
  const perfil = lerPerfilDaEmpresa(settings);
  const horas = horasDoCiclo(settings);
  const followup = (settings as { esteira?: { followup?: { pipeline_id?: string } } } | null)?.esteira?.followup?.pipeline_id;
  return {
    lead,
    loja: ehLojaDeCarros(perfil) && !perfil.modo_agendamento,
    souGestor: roleAtLeast(authz.org.role, "manager"),
    funcao: funcaoDaTela(authz.org.interface_settings?.funcao),
    dentroDas72h: dentroDoPrazo(nascimentoDoLead(lead), new Date(), horas),
    noFollowup: Boolean(followup) && lead.pipeline_id === followup,
    horas,
  };
}

function permissoes(c: Contexto, eu: string) {
  const aberto = c.lead.status === "open";
  const souDono = c.lead.owner_user_id === eu;
  const souGuardiao = c.lead.sdr_user_id === eu;
  // v1.9.52 (Lupa 021102): o SDR de Follow-up, guardião do reativado, passa ao vendedor pelo mesmo botão do SDR.
  const sdr = c.funcao === "sdr" || c.funcao === "suporte" || c.funcao === "sdr_followup";
  // ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): o guardião (sdr_user_id) não age mais sobre o lead que
  // passou. Negociar, Reativar e "Voltar para 72h" ficam com o DONO ou a gestão; trocar o vendedor, só a gestão
  // (o dono é o próprio vendedor). `souGuardiao` só segue para o Devolver não devolver o lead a quem já o tem.
  return {
    // v1.9.4 (28/10): o gerente também passa o lead para o vendedor, a qualquer momento.
    negociar: c.loja && aberto && !c.noFollowup && (c.souGestor || (sdr && souDono)),
    devolver: c.loja && aberto && souDono && Boolean(c.lead.sdr_user_id) && !souGuardiao,
    trocar_vendedor:
      c.loja && aberto && Boolean(c.lead.owner_user_id) && !c.noFollowup &&
      podeTrocarVendedor({ souGuardiao: false, souGestor: c.souGestor, dentroDas72h: c.dentroDas72h }),
    reativar: c.loja && aberto && c.noFollowup && (souDono || c.souGestor),
    // v1.9.72 (Rodrigo, 05/12): "Voltar para 72h", as MESMAS pessoas do reativar; o dono e a conversa ficam.
    voltar_72h: c.loja && aberto && c.noFollowup && (souDono || c.souGestor),
  };
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const t = (s: string) => traduzir(s, authz.user.idioma);
  const leadId = req.nextUrl.searchParams.get("lead_id") ?? "";
  if (!z.string().uuid().safeParse(leadId).success) return fail("validation_failed", t("Lead inválido."), 422, { requestId });
  if (!(await leadVisivelPelaSessao(authz.org.orgId, leadId))) {
    return fail("not_found", t("Lead não encontrado."), 404, { requestId });
  }
  const admin = createAdminClient();
  const c = await contexto(admin, authz, leadId);
  if (!c) return fail("not_found", t("Lead não encontrado."), 404, { requestId });
  const pode = permissoes(c, authz.user.id);
  const { data: historico } = await admin
    .from("crm_lead_activities")
    .select("id, type, created_at, performed_by_user_id, payload")
    .eq("organization_id", authz.org.orgId)
    .eq("lead_id", leadId)
    .in("type", ["iavek_passagem", "iavek_reativado"])
    .order("created_at", { ascending: false })
    .limit(10);
  const linhas = (historico ?? []) as Array<{ id: string; type: string; created_at: string; performed_by_user_id: string | null; payload: Record<string, unknown> | null }>;
  const pessoas = new Set<string>();
  for (const l of linhas) {
    if (l.performed_by_user_id) pessoas.add(l.performed_by_user_id);
    for (const k of ["de", "para"]) if (typeof l.payload?.[k] === "string") pessoas.add(l.payload[k] as string);
  }
  if (c.lead.owner_user_id) pessoas.add(c.lead.owner_user_id);
  if (c.lead.sdr_user_id) pessoas.add(c.lead.sdr_user_id);
  const nomes = await nomesDosAtendentes([...pessoas]);
  const nome = (id: unknown) => (typeof id === "string" ? (nomes.get(id) ?? null) : null);
  // v1.9.5 (CRM-196): a função de quem cuida e o objetivo atual do lead.
  const [funcoes, objetivos] = await Promise.all([
    pessoasDosLeads(admin, authz.org.orgId, [c.lead.owner_user_id, c.lead.sdr_user_id].filter((x): x is string => Boolean(x))),
    objetivosDosLeads(admin, authz.org.orgId, [leadId]),
  ]);
  return ok(
    {
      loja: c.loja,
      dono: {
        id: c.lead.owner_user_id,
        nome: nome(c.lead.owner_user_id),
        funcao: c.lead.owner_user_id ? (funcoes[c.lead.owner_user_id]?.funcao ?? null) : null,
      },
      guardiao: {
        id: c.lead.sdr_user_id,
        nome: nome(c.lead.sdr_user_id),
        funcao: c.lead.sdr_user_id ? (funcoes[c.lead.sdr_user_id]?.funcao ?? null) : null,
      },
      objetivo: objetivos[leadId] ?? null,
      dentro_das_72h: c.dentroDas72h,
      fim_das_72h: new Date(Date.parse(nascimentoDoLead(c.lead)) + c.horas * 3_600_000).toISOString(),
      no_followup: c.noFollowup,
      campos: Object.fromEntries(
        [...CAMPOS_DA_PASSAGEM.map((x) => x.chave), "troca_modelo", "troca_ano"].map((k) => [k, c.lead.custom_fields?.[k] ?? null]),
      ),
      faltam: camposQueFaltam(c.lead.custom_fields),
      pode,
      vendedores: pode.negociar || pode.trocar_vendedor ? await vendedoresDaLoja(admin, authz.org.orgId) : [],
      motivos_de_desistencia: MOTIVOS_DE_DESISTENCIA,
      historico: linhas.map((l) => ({
        id: l.id,
        tipo: l.payload?.tipo ?? l.type,
        quando: l.created_at,
        quem: nome(l.performed_by_user_id),
        de: nome(l.payload?.de),
        para: nome(l.payload?.para),
        detalhes: l.payload ?? {},
      })),
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const t = (s: string) => traduzir(s, authz.user.idioma);
  const parsed = passagemSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Preencha os campos da passagem."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const p = parsed.data;
  if (!(await leadVisivelPelaSessao(authz.org.orgId, p.lead_id))) {
    return fail("not_found", t("Lead não encontrado."), 404, { requestId });
  }
  const admin = createAdminClient();
  const c = await contexto(admin, authz, p.lead_id);
  if (!c) return fail("not_found", t("Lead não encontrado."), 404, { requestId });
  const eu = authz.user.id;
  const pode = permissoes(c, eu);
  const proibido = (msg: string) => fail("forbidden_role", t(msg), 403, { requestId });
  const ctx = { organization_id: authz.org.orgId, actor: { type: "user" as const, id: eu, role: authz.org.role }, requestId };
  const orgId = authz.org.orgId;
  const lead = c.lead;
  // v1.9.62 (CRM-497, D4 1A do Rodrigo): quem PASSA o lead resolve antes TODAS as tarefas de pessoa abertas dele (de
  // quem for). Com alguma aberta: 409 com a lista, e NADA muda. Perguntado depois da permissão, antes da 1ª escrita.
  const recusaPorTarefasAbertas = async (): Promise<Response | null> => {
    const abertas = await tarefasDePessoaAbertas(admin, orgId, lead.id);
    if (abertas.length === 0) return null;
    return fail("tarefas_abertas", t("Antes de passar o lead, resolva as tarefas abertas dele."), 409, {
      requestId,
      details: { tarefas: abertas },
    });
  };
  // v1.9.62 (0650): a recusa da transação da passagem. 'tarefas_abertas' (nasceu uma no meio): o mesmo 409 com a lista;
  // 'dono_mudou' (outra pessoa assumiu no meio): 409, sem passar por cima; o resto: 500 com a mensagem (já traduzida) do caminho.
  const falhaDaPassagem = (r: Exclude<ResultadoDaPassagem, { ok: true }>, msg: string): Response => {
    if (r.motivo === "tarefas_abertas") {
      return fail("tarefas_abertas", t("Antes de passar o lead, resolva as tarefas abertas dele."), 409, {
        requestId,
        details: { tarefas: r.tarefas },
      });
    }
    if (r.motivo === "dono_mudou") {
      return fail("state_conflict", t("Outra pessoa mudou o dono deste lead agora. Atualize e confira."), 409, { requestId });
    }
    return fail("internal_error", msg, 500, { requestId });
  };

  if (p.tipo === "negociar") {
    if (!pode.negociar) return proibido("Só o dono do lead (ou a gerência) passa o lead para negociar.");
    if (!(await vendedoresDaLoja(admin, orgId)).some((v) => v.id === p.vendedor_id)) {
      return fail("validation_failed", t("Escolha um vendedor da loja."), 422, { requestId });
    }
    const comTarefas = await recusaPorTarefasAbertas();
    if (comTarefas) return comTarefas;
    const campos = (await anotarCampos(admin, orgId, lead.id, p.campos)) ?? lead.custom_fields;
    const faltam = camposQueFaltam(campos);
    if (faltam.length > 0) {
      return fail("validation_failed", `${t("Faltam campos para passar o lead")}: ${faltam.map(t).join(", ")}`, 422, {
        requestId,
        details: { faltam },
      });
    }
    const guardiao = lead.sdr_user_id ?? (c.funcao === "sdr" || c.funcao === "suporte" ? eu : null);
    // v1.9.62 (CRM-535): a ETAPA antes do DONO. Com o dono primeiro, o gatilho da 0648 levaria o lead à coluna de
    // entrada do vendedor e a passagem o moveria de novo para 'qualificado' (2 movimentos, 2 avisos ao guardião).
    await moverParaAEtapaDaPassagem(admin, ctx, lead, "negociar");
    // v1.9.62 (0650): o dono, o guardião e o fecho das automáticas numa transação, com as tarefas conferidas de novo
    const passou = await passarLeadNumaTransacao(admin, { orgId, leadId: lead.id, dono: p.vendedor_id, guardiao, atorId: eu, donoAnterior: lead.owner_user_id });
    if (!passou.ok) return falhaDaPassagem(passou, t("Não consegui passar o lead."));
    await passarAConversa(admin, { orgId, contactId: lead.contact_id, para: p.vendedor_id, actor: ctx.actor, motivo: "Passou o lead para negociar" });
    await criarTarefaInterna(admin, {
      organizationId: orgId,
      titulo: p.proximo_passo.o_que,
      venceEmDias: 0,
      venceEm: new Date(p.proximo_passo.quando),
      atribuirA: { usuario_id: p.vendedor_id },
      prioridade: "high",
      leadId: lead.id,
      origem: "iavek:passagem",
      sourceKind: SOURCE_KIND_PROXIMO_PASSO,
      requestId,
    });
    await registrarPassagem(admin, {
      lead,
      actor: ctx.actor,
      tipo: "negociar",
      de: eu,
      para: p.vendedor_id,
      detalhes: { campos: soOsDaPassagem(campos), contexto: p.contexto, objecao: p.objecao, proximo_passo: p.proximo_passo },
    });
    return feito(authz, requestId, lead.id, "negociar", { vendedor_id: p.vendedor_id });
  }

  if (p.tipo === "devolver") {
    if (!pode.devolver) return proibido("Só o vendedor dono do lead devolve ao guardião.");
    const comTarefas = await recusaPorTarefasAbertas();
    if (comTarefas) return comTarefas;
    const guardiao = lead.sdr_user_id as string;
    // v1.9.62 (0650): o dono, o guardião e o fecho das automáticas numa transação, com as tarefas conferidas de novo
    const passou = await passarLeadNumaTransacao(admin, { orgId, leadId: lead.id, dono: guardiao, guardiao, atorId: eu, donoAnterior: lead.owner_user_id });
    if (!passou.ok) return falhaDaPassagem(passou, t("Não consegui devolver o lead."));
    await moverParaAEtapaDaPassagem(admin, ctx, { ...lead, owner_user_id: guardiao }, "devolver");
    await passarAConversa(admin, { orgId, contactId: lead.contact_id, para: guardiao, actor: ctx.actor, motivo: "Devolveu o lead ao guardião" });
    await avisoDaPassagem(admin, {
      orgId,
      leadId: lead.id,
      para: guardiao,
      atorId: eu,
      tipo: "lead_devolvido",
      dados: { motivo: p.motivo },
      converterOAvisoDoGatilho: true,
    });
    await registrarPassagem(admin, {
      lead,
      actor: ctx.actor,
      tipo: "devolver",
      de: eu,
      para: guardiao,
      detalhes: { motivo: p.motivo, feito: p.feito, proximo_passo_sugerido: p.proximo_passo_sugerido },
    });
    return feito(authz, requestId, lead.id, "devolver", { motivo: p.motivo });
  }

  if (p.tipo === "trocar_vendedor") {
    if (!pode.trocar_vendedor) {
      // ia.vek v1.9.59.2 (CRM-438 e): a recusa é a mesma antes e depois das 72h. v1.9.75: o guardião não troca mais.
      return proibido("Só a gerência troca o vendedor.");
    }
    if (p.vendedor_id === lead.owner_user_id) return fail("validation_failed", t("O lead já está com este vendedor."), 422, { requestId });
    if (!(await vendedoresDaLoja(admin, orgId)).some((v) => v.id === p.vendedor_id)) {
      return fail("validation_failed", t("Escolha um vendedor da loja."), 422, { requestId });
    }
    const comTarefas = await recusaPorTarefasAbertas();
    if (comTarefas) return comTarefas;
    const anterior = lead.owner_user_id as string;
    // v1.9.62 (0650): o dono, o guardião e o fecho das automáticas numa transação, com as tarefas conferidas de novo
    const passou = await passarLeadNumaTransacao(admin, { orgId, leadId: lead.id, dono: p.vendedor_id, guardiao: lead.sdr_user_id, atorId: eu, donoAnterior: lead.owner_user_id });
    if (!passou.ok) return falhaDaPassagem(passou, t("Não consegui trocar o vendedor."));
    await passarAConversa(admin, { orgId, contactId: lead.contact_id, para: p.vendedor_id, actor: ctx.actor, motivo: "Passou o lead a outro vendedor" });
    // Quem perdeu o lead fica sabendo, com o motivo.
    await avisoDaPassagem(admin, {
      orgId,
      leadId: lead.id,
      para: anterior,
      atorId: eu,
      tipo: "lead_retirado",
      dados: { motivo: p.motivo, contato_nome: await nomeDoCliente(admin, orgId, lead.contact_id, t) },
      converterOAvisoDoGatilho: false,
    });
    await registrarPassagem(admin, {
      lead,
      actor: ctx.actor,
      tipo: "trocar_vendedor",
      de: anterior,
      para: p.vendedor_id,
      detalhes: { motivo: p.motivo, campos: soOsDaPassagem(lead.custom_fields) },
    });
    return feito(authz, requestId, lead.id, "trocar_vendedor", { de: anterior, para: p.vendedor_id, motivo: p.motivo });
  }

  // v1.9.72 (Rodrigo, 05/12): "Voltar para 72h". O lead NÃO passa de mão (o dono, o guardião e a conversa ficam), então
  // a trava das tarefas de pessoa (D4 1A, que é de quem PASSA o lead) não se aplica: elas seguem com o mesmo dono.
  if (p.tipo === "voltar_72h") {
    if (!pode.voltar_72h) return proibido("Só o dono ou a gestão levam um lead do follow-up de volta para as 72h.");
    const r = await reativarLead(admin, ctx, lead, { atorId: eu, motivo: p.motivo ?? "Voltar para 72h na tela", manterDono: true });
    if (!r.ok) return fail("state_conflict", t("Não consegui levar o lead de volta para as 72h."), 409, { requestId, details: { causa: r.erro } });
    return feito(authz, requestId, lead.id, "voltar_72h", { para: r.para });
  }

  // reativar
  if (!pode.reativar) return proibido("Só o dono ou a gestão reativam um lead do follow-up.");
  const comTarefas = await recusaPorTarefasAbertas();
  if (comTarefas) return comTarefas;
  const r = await reativarLead(admin, ctx, lead, { atorId: eu, motivo: p.motivo ?? "Reativado na tela" });
  if (!r.ok) return fail("state_conflict", t("Não consegui reativar o lead."), 409, { requestId, details: { causa: r.erro } });
  return feito(authz, requestId, lead.id, "reativar", { novo_lead_id: r.novoLeadId, para: r.para });
}

/** No resumo vão só os 7 campos da passagem (nada de outros dados do negócio). */
function soOsDaPassagem(campos: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const c = campos ?? {};
  return Object.fromEntries(
    [...CAMPOS_DA_PASSAGEM.map((x) => x.chave), "troca_modelo", "troca_ano"].filter((k) => k in c).map((k) => [k, c[k]]),
  );
}

function feito(authz: Autorizado, requestId: string, leadId: string, tipo: string, metadata: Record<string, unknown>) {
  void audit({
    action: "iavek.lead_passagem",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "crm_leads",
    resourceId: leadId,
    requestId,
    metadata: { tipo, ...metadata },
  });
  return ok({ lead_id: leadId, tipo, ...metadata }, { requestId });
}
