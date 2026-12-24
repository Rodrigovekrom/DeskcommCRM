/**
 * GET /api/v1/pipelines/[id]/board
 *
 * Returns the full board snapshot for the Kanban: pipeline metadata + active
 * stages (ordered by position) + open leads (excluding archived). All RLS-
 * filtered to the caller's org via cookie session.
 *
 * Why this exists: previously useBoard hit supabase-js directly from the
 * browser. The auth cookie is httpOnly, which the browser Supabase client
 * cannot read — auth.uid() came back null and RLS dropped the pipeline row,
 * surfacing as PostgREST "Cannot coerce result to a single JSON object"
 * (PGRST116). Routing through the API ensures the server-side cookie reader
 * runs, same as every other authed query.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import { leiturasDoQuadro } from "@/lib/iavek/leitura-da-conversa";
import { novoParaVoceDesde, novosParaVoce } from "@/lib/iavek/novo-para-voce";
import { outrosCartoesAbertos } from "@/lib/iavek/outro-cartao-aberto";
import { createAdminClient } from "@/lib/supabase/admin";
import { isServiceRoleConfigured } from "@/lib/audit";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  roteiaProximasAcoes,
  type EstadoDoContato,
  type PropostaAmbigua,
} from "@/lib/leads/next-action";
import type { LeadCandidate } from "@/lib/leads/active-lead";
import { anexarDadosDoContato, type LinhaDoContatoNoQuadro } from "@/lib/kanban/dados-do-contato";
import { assinaturaDeContagem } from "@/lib/kanban/assinatura-do-quadro";
import { SELECT_DO_QUADRO } from "@/lib/kanban/colunas-do-quadro";
import { lerIdsPedidos } from "@/lib/kanban/cartoes-do-quadro";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { createClient } from "@/lib/supabase/server";
import { idsDeContatosPessoais } from "@/app/api/v1/conversations/_handler";
import type { BoardData, Pipeline, Stage } from "@/lib/kanban/types";
import { todasAsPaginas } from "@/lib/supabase/paginas";
import type { Lead } from "@/lib/types/leads";
import { etapaDoLado, etapasDoLado, ladoDaFuncao, lerLados } from "@/lib/iavek/lados-do-funil";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * Anexa a identidade do agente dono (nome + versão publicada) aos leads que têm
 * `owner_kind='ai'`.
 *
 * **Sem filtro de `is_active`/`archived_at` de propósito.** Quem é o dono é
 * pergunta de EXIBIÇÃO e vale para qualquer agente: desativar um bot não pode
 * transformar os negócios dele em cards anônimos. A lista de agentes que PODEM
 * receber um lead (o picker, `/api/v1/ai/agents/assignable`) é outra pergunta e
 * lá os filtros estão certos.
 *
 * `organization_id` é filtrado explicitamente — vem do pipeline já validado pela
 * RLS do caller, nunca do body.
 */
async function withOwnerAgents(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const agentIds = [
    ...new Set(
      leads
        .filter((l) => l.owner_kind === "ai" && l.owner_agent_id)
        .map((l) => l.owner_agent_id as string),
    ),
  ];
  if (agentIds.length === 0) return { leads, error: null };

  const { data: agents, error: agentsErr } = await supabase
    .from("ai_agents")
    .select("id, name, published_version_id")
    .eq("organization_id", organizationId)
    .in("id", agentIds);
  if (agentsErr) return { leads, error: agentsErr.message };

  const agentRows = (agents ?? []) as Array<{
    id: string;
    name: string;
    published_version_id: string | null;
  }>;

  const publishedIds = agentRows
    .map((a) => a.published_version_id)
    .filter((v): v is string => !!v);
  const versionById = new Map<string, number>();
  if (publishedIds.length > 0) {
    const { data: versions, error: versionsErr } = await supabase
      .from("ai_agent_versions")
      .select("id, version_number")
      .eq("organization_id", organizationId)
      .in("id", publishedIds);
    if (versionsErr) return { leads, error: versionsErr.message };
    for (const v of (versions ?? []) as Array<{ id: string; version_number: number }>) {
      versionById.set(v.id, v.version_number);
    }
  }

  const byId = new Map(agentRows.map((a) => [a.id, a]));
  return {
    leads: leads.map((lead) => {
      if (lead.owner_kind !== "ai" || !lead.owner_agent_id) return lead;
      const agent = byId.get(lead.owner_agent_id);
      if (!agent) return lead;
      return {
        ...lead,
        owner_agent: {
          id: agent.id,
          name: agent.name,
          version_number: agent.published_version_id
            ? (versionById.get(agent.published_version_id) ?? null)
            : null,
        },
      };
    }),
    error: null,
  };
}

/**
 * Anexa a próxima ação proposta pelo agente aos leads que a receberam.
 *
 * Os candidatos são buscados por CONTATO na org inteira, e não só neste
 * pipeline: `resolveActiveLeadForContact` precisa enxergar todos os negócios
 * abertos da pessoa para poder chamar de ambíguo o que é ambíguo. Recortando a
 * lista por pipeline, dois negócios ambíguos em boards diferentes apareceriam
 * como um único negócio em cada board, e os dois exibiriam a mesma proposta.
 */
/**
 * Abre um item de caixa por proposta sem dono — no máximo um por contato.
 *
 * Deduplicado por (kind, ref_id, status='open') porque o board é lido a cada
 * refresh: sem isto, um contato ambíguo produziria um item por render até a
 * caixa virar ruído e ninguém mais olhar.
 *
 * Falha aqui NÃO derruba o board: o aviso é importante, mas menos que a tela
 * abrir. O erro sobe para o Sentry pelo caminho normal de exceção não tratada
 * do handler — o que não pode é o usuário perder o board por causa do aviso.
 */
async function avisaAmbiguas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  ambiguas: PropostaAmbigua[],
): Promise<void> {
  if (ambiguas.length === 0) return;

  const { data: jaAbertos } = await buscaEmLotes(
    ambiguas.map((a) => a.contact_id),
    (lote) =>
      supabase
        .from("agent_inbox_items")
        .select("ref_id")
        .eq("organization_id", organizationId)
        .eq("kind", "next_action_ambiguous")
        .eq("status", "open")
        .in("ref_id", lote),
  );
  const abertos = new Set(
    ((jaAbertos ?? []) as Array<{ ref_id: string }>).map((r) => r.ref_id),
  );

  const novos = ambiguas
    .filter((a) => !abertos.has(a.contact_id))
    .map((a) => ({
      organization_id: organizationId,
      kind: "next_action_ambiguous",
      severity: "warn",
      title: `A IA propôs uma próxima ação, mas o contato tem ${a.candidateIds.length} negócios abertos`,
      body: `Proposta: "${a.texto}". Escolha a qual negócio ela pertence — o sistema não adivinha para não executar no negócio errado.`,
      ref_kind: "contact",
      ref_id: a.contact_id,
      status: "open",
    }));
  if (novos.length === 0) return;

  await supabase.from("agent_inbox_items").insert(novos);
}

/**
 * Anexa o score aos leads que o têm — LEFT JOIN, nunca INNER.
 *
 * Score ausente é estado legítimo (sinal insuficiente, cenário 17). Um INNER
 * apagaria do quadro justamente os leads sem sinal, que são os que mais
 * precisam de atenção humana — o oposto do que o produto existe para fazer.
 *
 * A faixa vem PERSISTIDA e é entregue como está: recalculá-la aqui (ou na UI)
 * ignoraria a histerese e devolveria o card piscando na fronteira, no único
 * lugar onde o CHECK de coerência não alcança.
 */
async function withScores(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  if (leads.length === 0) return { leads, error: null };

  const { data, error } = await buscaEmLotes(
    leads.map((l) => l.id),
    (lote) =>
      supabase
        .from("crm_lead_scores")
        .select(
          "lead_id, ai_probability, ai_probability_reason, ai_probability_band, ai_probability_evidence, ai_probability_at",
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote),
  );
  if (error) return { leads, error: error.message };

  const porLead = new Map<string, NonNullable<Lead["score"]>>();
  for (const row of (data ?? []) as Array<{
    lead_id: string;
    ai_probability: number | string | null;
    ai_probability_reason: string | null;
    ai_probability_band: string | null;
    ai_probability_evidence: { factors?: unknown } | null;
    ai_probability_at: string | null;
  }>) {
    // `numeric` chega como string no supabase-js; `null` continua null — e a
    // diferença entre null e 0 é justamente o que não pode se perder aqui.
    if (row.ai_probability === null || row.ai_probability_band === null) continue;
    const factors = Array.isArray(row.ai_probability_evidence?.factors)
      ? (row.ai_probability_evidence.factors as NonNullable<Lead["score"]>["factors"])
      : [];
    porLead.set(row.lead_id, {
      probability: Number(row.ai_probability),
      reason: row.ai_probability_reason ?? "",
      band: row.ai_probability_band as NonNullable<Lead["score"]>["band"],
      factors,
      at: row.ai_probability_at,
    });
  }

  return {
    leads: leads.map((lead) => {
      const score = porLead.get(lead.id);
      return score ? { ...lead, score } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa a conversa mais recente do contato — o atalho do quadro para o inbox.
 *
 * LEFT, como o score: lead sem contato (criado à mão, vindo de webhook) e
 * contato sem conversa são estados normais, e sumir com esses cards do quadro
 * seria esconder justamente os que ninguém atendeu ainda.
 *
 * A MAIS RECENTE por contato, não todas: o card mostra uma linha, e escolher na
 * UI exigiria trazer o histórico inteiro de cada lead para descartar quase tudo.
 *
 * Ordena por `last_message_at` e fica com a primeira de cada contato — as
 * conversas já vêm ordenadas, então o primeiro visto é o mais recente.
 *
 * A MESMA consulta traz os marcadores de TODAS as conversas do contato
 * (`conversation_tags`, a terceira caixa — decisão do dono, doc 40, 19/09).
 * Aqui e não numa função própria porque ela já lê cada conversa do contato:
 * uma coluna a mais custa bytes; outra consulta com a mesma lista de ids na URL
 * custaria outra ida ao banco por quadro aberto.
 */
async function withConversas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  if (contactIds.length === 0) return { leads, error: null };

  // Em lotes, e a ordem continua valendo para o que importa: as conversas de um
  // contato caem todas no mesmo lote, e é DENTRO do contato que "a primeira vista
  // vence" lê a ordem.
  const { data, error } = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("conversations")
      .select("id, contact_id, last_message_preview, last_message_at, last_inbound_at, ultima_resposta_em, ultima_resposta_humana_em, unread_count_for_assignee, tags")
      .eq("organization_id", organizationId)
      .in("contact_id", lote)
      .order("last_message_at", { ascending: false, nullsFirst: false }),
  );
  if (error) return { leads, error: error.message };

  const porContato = new Map<string, NonNullable<Lead["conversa"]>>();
  const marcadoresPorContato = new Map<string, Set<string>>();
  for (const row of (data ?? []) as Array<{
    id: string;
    contact_id: string;
    last_message_preview: string | null;
    last_message_at: string | null;
    last_inbound_at: string | null;
    ultima_resposta_em: string | null;
    ultima_resposta_humana_em: string | null;
    unread_count_for_assignee: number | null;
    tags: string[] | null;
  }>) {
    // Os marcadores somam TODAS as conversas; a linha do card é só a mais recente.
    for (const tag of row.tags ?? []) {
      const doContato = marcadoresPorContato.get(row.contact_id) ?? new Set<string>();
      doContato.add(tag);
      marcadoresPorContato.set(row.contact_id, doContato);
    }
    // Primeira vista vence: a consulta já veio ordenada por atividade.
    if (porContato.has(row.contact_id)) continue;
    porContato.set(row.contact_id, {
      id: row.id,
      preview: row.last_message_preview,
      last_message_at: row.last_message_at,
      unread: row.unread_count_for_assignee ?? 0,
      last_inbound_at: row.last_inbound_at,
      ultima_resposta_humana_em: row.ultima_resposta_humana_em,
      ultima_resposta_em: row.ultima_resposta_em,
    });
  }

  return {
    leads: leads.map((lead) => {
      if (!lead.contact_id) return lead;
      const conversa = porContato.get(lead.contact_id);
      const marcadores = marcadoresPorContato.get(lead.contact_id);
      return {
        ...lead,
        // `null`, nunca ausente: contato sem conversa é "não há conversa", e é
        // assim que o card e o dossiê sabem mostrar "Abrir conversa" (#1993).
        // Ausente (`undefined`) fica para o lead SEM contato, que sai acima.
        conversa: conversa ?? null,
        // Vazio não vira campo, como `contact_tags`: o payload não engorda.
        ...(marcadores && marcadores.size > 0 ? { conversation_tags: [...marcadores] } : {}),
      };
    }),
    error: null,
  };
}

/**
 * Anexa os marcadores do CONTATO — a outra caixa de marcador do produto.
 *
 * O filtro de marcador do quadro lia só `crm_leads.tags`, escrita em "Editar
 * lead". Quem marca a PESSOA (no Inbox ou na ficha) escreve em `contacts.tags`,
 * e esse marcador não chegava ao quadro: não filtrava e nem aparecia na lista
 * de opções. É o mesmo desencontro que o Inbox tinha no filtro dele.
 *
 * LEFT, como o score e a conversa: negócio sem contato é estado normal, e o
 * card dele não pode sumir do quadro por não ter marcador de pessoa.
 *
 * Marcador vazio não vira campo: `contact_tags` só é escrito quando há alguma
 * etiqueta, para o payload do quadro não engordar com array vazio em todo card.
 *
 * A MESMA leitura de `contacts` também alimenta telefone, e-mail e links do card
 * (`anexarDadosDoContato`): uma consulta por quadro, não duas.
 */
async function withMarcadoresDoContato(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leadsDoQuadro: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leadsDoQuadro.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads: leadsDoQuadro, error: null };

  const { data, error } = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("contacts")
      .select("id, tags, phone_number, email, custom_fields, is_anonymized")
      .eq("organization_id", organizationId)
      .in("id", lote),
  );
  if (error) return { leads: leadsDoQuadro, error: error.message };

  const linhas = (data ?? []) as Array<{ id: string; tags: string[] | null } & LinhaDoContatoNoQuadro>;
  const leads = anexarDadosDoContato(leadsDoQuadro, linhas);

  const porContato = new Map<string, string[]>();
  for (const row of linhas) {
    const tags = row.tags ?? [];
    if (tags.length > 0) porContato.set(row.id, tags);
  }
  if (porContato.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const contact_tags = lead.contact_id ? porContato.get(lead.contact_id) : undefined;
      return contact_tags ? { ...lead, contact_tags } : lead;
    }),
    error: null,
  };
}

async function withNextActions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
  defaultPipelineId: string | null,
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads, error: null };

  const [{ data: estados, error: estadosErr }, { data: candidatos, error: candErr }] =
    await Promise.all([
      buscaEmLotes(contactIds, (lote) =>
        supabase
          .from("lead_state")
          .select("contact_id, next_action, next_action_seq, updated_at")
          .eq("organization_id", organizationId)
          .in("contact_id", lote)
          .not("next_action", "is", null),
      ),
      buscaEmLotes(contactIds, (lote) =>
        supabase
          .from("crm_leads")
          .select(
            "id, organization_id, pipeline_id, status, last_activity_at, created_at, contact_id",
          )
          .eq("organization_id", organizationId)
          .eq("status", "open")
          .in("contact_id", lote),
      ),
    ]);
  if (estadosErr) return { leads, error: estadosErr.message };
  if (candErr) return { leads, error: candErr.message };
  if (!estados || estados.length === 0) return { leads, error: null };

  const { porLead, ambiguas } = roteiaProximasAcoes(
    estados as EstadoDoContato[],
    (candidatos ?? []) as Array<LeadCandidate & { contact_id: string | null }>,
    { defaultPipelineId },
  );

  // Recusar o palpite não pode virar silêncio: a proposta que não achou dono vai
  // para a caixa, onde um humano desambigua. Escrever a partir de um GET não é
  // bonito, e é deliberado — a ambiguidade só EXISTE quando se olha o conjunto
  // de negócios abertos AGORA, e é aqui que esse olhar acontece. Fazer no
  // momento da escrita da proposta perderia o caso em que o segundo negócio
  // nasce depois dela.
  await avisaAmbiguas(supabase, organizationId, ambiguas);

  if (porLead.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const acao = porLead.get(lead.id);
      return acao ? { ...lead, next_action: acao } : lead;
    }),
    error: null,
  };
}

/**
 * ia.vek v1.9.71: a marca "este cliente tem outro cartão aberto". O outro costuma ser de OUTRA pessoa (a RLS o
 * esconderia), então lê com o client de SERVIÇO, filtrado pela org, e devolve só o id, o funil e o dono. Sem service
 * role, nenhuma marca (o quadro não quebra por ela).
 */
async function withOutroCartaoAberto(
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  if (!isServiceRoleConfigured() || leads.length === 0) return { leads, error: null };
  try {
    const mapa = await outrosCartoesAbertos(createAdminClient(), organizationId, leads);
    if (mapa.size === 0) return { leads, error: null };
    const nomes = await nomesDosAtendentes([...mapa.values()].map((o) => o.owner_user_id));
    return {
      leads: leads.map((lead) => {
        const o = mapa.get(lead.id);
        return o
          ? {
              ...lead,
              outro_cartao_aberto: {
                lead_id: o.lead_id,
                pipeline_id: o.pipeline_id,
                owner_user_id: o.owner_user_id,
                dono_nome: o.owner_user_id ? (nomes.get(o.owner_user_id) ?? null) : null,
              },
            }
          : lead;
      }),
      error: null,
    };
  } catch (err) {
    return { leads, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * ia.vek v1.9.25: junta, lead a lead, os campos que cada leitura acrescentou. Cada uma devolve a
 * MESMA lista, na mesma ordem, com campos próprios; se alguma mudou o tamanho, é defeito.
 */
function juntarPorPosicao(base: Lead[], partes: Lead[][]): Lead[] {
  for (const p of partes) {
    if (p.length !== base.length) throw new Error("quadro: uma leitura mudou o número de cartões");
  }
  return base.map((lead, i) => Object.assign({}, lead, ...partes.map((p) => p[i])) as Lead);
}

/**
 * ia.vek v1.9.26: `source_metadata` é registro interno do lead (de onde veio, para onde foi movido,
 * de quem foi clonado). Nenhuma tela do quadro o lê (o relógio das 72h é calculado no servidor, no
 * painel do contato), e ele ia em todo cartão. Sai da resposta; continua no banco, intacto.
 */
function semCamposInternos(leads: Lead[]): Lead[] {
  return leads.map((lead) => {
    const { source_metadata: _interno, ...resto } = lead as Lead & { source_metadata?: unknown };
    return resto as Lead;
  });
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: pipelineId } = await ctx.params;

  const supabase = await createClient();
  // v1.9.25: as duas perguntas de quem é correm juntas (eram duas idas ao servidor de login em fila).
  const [
    {
      data: { user },
      error: authErr,
    },
    authUser,
  ] = await Promise.all([supabase.auth.getUser(), loadAuthUser()]);
  if (authErr || !user) {
    return fail("unauthenticated", "Auth required.", 401, { requestId });
  }
  const t = (texto: string) => traduzir(texto, authUser?.idioma ?? "pt-BR");
  // ia.vek v1.7.7: `?escopo=carteira` é o Pipeline do vendedor — só os leads
  // de que ele é DONO. O corte acontece na consulta, e não no navegador: com o
  // pool pequeno, cada carga do quadro (e cada evento do tempo real) deixa de
  // ler o funil inteiro para ler só a carteira de quem pede.
  const soMinhaCarteira = req.nextUrl.searchParams.get("escopo") === "carteira";
  // ia.vek economia de dados (c), desenho 3104248c: `?so=assinatura` é a rede de segurança do quadro. Passa pela MESMA
  // função (a mesma sessão e RLS, o mesmo funil, etapas, lado e contatos pessoais) e, no lugar das páginas de leads
  // com `*` e das leituras que completam o cartão, conta no banco e lê só o maior updated_at (tamanho fixo).
  const soAssinatura = req.nextUrl.searchParams.get("so") === "assinatura";
  // ia.vek economia de dados (a2), desenho 3104248c: `?ids=a,b,...` (até 50) são SÓ esses cartões, para o tempo real
  // atualizar o cartão que mudou sem reler o quadro. Passa pela MESMA função, com o MESMO recorte (sessão e RLS, funil,
  // arquivado, carteira, lado, contato pessoal) e as MESMAS leituras que completam o cartão; o único acréscimo é o
  // `.in("id", ids)` na consulta dos leads. O id pedido que não volta saiu da vista de quem pede.
  const idsPedidos = lerIdsPedidos(req.nextUrl.searchParams.get("ids"));
  if (idsPedidos === "invalido" || (idsPedidos !== null && soAssinatura)) {
    return fail("validation_error", t("Parâmetros inválidos."), 422, { requestId });
  }
  // ia.vek v1.9.3: na carteira, o LADO de quem pede (SDR ou vendedor) recorta
  // as etapas. A função vem do vínculo desta organização.
  // ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): a carteira do SDR
  // é só a de DONO, como a do vendedor. O guardião (sdr_user_id) não vê mais o
  // lead que passou; a coluna fica só como rastro.
  const lado = soMinhaCarteira
    ? await ladoDeQuemPede(supabase, pipelineId, user.id, req.nextUrl.searchParams.get("ver_como"))
    : null;
  // ia.vek v1.9.14: o quadro lê em páginas. Sem isso, acima do teto de linhas do
  // servidor os últimos cartões somem da tela sem aviso nenhum. Ordem estável com `id`.
  const paginaDeLeads = (de: number, ate: number) => {
    // ia.vek economia de dados (a1): só as colunas que o cartão usa (lib/kanban/colunas-do-quadro.ts), não `*`.
    let consultaDeLeads = supabase
      .from("crm_leads")
      .select(SELECT_DO_QUADRO)
      .eq("pipeline_id", pipelineId)
      .neq("status", "archived");
    if (soMinhaCarteira) {
      // `lado` continua recortando as etapas mais abaixo; o filtro de dono é o mesmo para os dois.
      consultaDeLeads = consultaDeLeads.eq("owner_user_id", user.id);
    }
    if (idsPedidos) consultaDeLeads = consultaDeLeads.in("id", idsPedidos);
    return consultaDeLeads.order("position_in_stage").order("id").range(de, ate);
  };

  // ia.vek v1.9.26: os contatos pessoais dependem só da organização do funil; são lidos assim que o
  // funil chega, junto com as páginas de leads, e não depois delas (uma ida ao banco a menos em fila).
  const leituraDoFunil = supabase.from("crm_pipelines").select("*").eq("id", pipelineId).maybeSingle();
  const leituraDosPessoais = Promise.resolve(leituraDoFunil).then(({ data }) =>
    data ? idsDeContatosPessoais(supabase, (data as Pipeline).organization_id) : ([] as string[]),
  );
  const [
    { data: pipeline, error: pipelineErr },
    { data: stages, error: stagesErr },
    { leads, leadsErr },
    pessoais,
  ] = await Promise.all([
    leituraDoFunil,
    supabase
      .from("crm_stages")
      .select("*")
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false)
      .order("position"),
    (soAssinatura ? Promise.resolve([] as Lead[]) : todasAsPaginas<Lead>(paginaDeLeads as never)).then(
      (lidos) => ({ leads: lidos, leadsErr: null as { message: string } | null }),
      (erro: unknown) => ({ leads: [] as Lead[], leadsErr: { message: erro instanceof Error ? erro.message : String(erro) } }),
    ),
    leituraDosPessoais,
  ]);

  if (pipelineErr) return fail("internal_error", pipelineErr.message, 500, { requestId });
  if (stagesErr) return fail("internal_error", stagesErr.message, 500, { requestId });
  if (leadsErr) return fail("internal_error", leadsErr.message, 500, { requestId });
  if (!pipeline) return fail("resource_not_found", t("Pipeline não encontrado."), 404, { requestId });

  // Contato pessoal some do board mas a linha continua no banco (spec 21, etapa
  // 8, decisão 2 — critério 4): o card não é listado e volta ao desmarcar, com
  // o histórico intacto. Filtro em memória sobre a lista já lida: o board não
  // pagina, então nada se perde por filtrar depois de ler. NUNCA `delete`.
  // ia.vek v1.9.3: só as etapas do lado de quem pede (funil sem lados: todas).
  const lados = lerLados((pipeline as Pipeline).settings);
  const etapasVisiveis = etapasDoLado((stages ?? []) as Stage[], lados, lado);
  const idsVisiveis = new Set(etapasVisiveis.map((st) => st.id));
  const leadsVisiveis = ((leads ?? []) as Lead[]).filter(
    (l) =>
      (pessoais.length === 0 || l.contact_id === null || !pessoais.includes(l.contact_id)) &&
      (lado === null || idsVisiveis.has(l.stage_id)),
  );
  if (soAssinatura) {
    const assinatura = await assinaturaNoBanco(supabase, {
      pipelineId,
      donoUserId: soMinhaCarteira ? user.id : null,
      etapasDoLado: lado === null ? null : [...idsVisiveis],
      pessoais,
    });
    if (assinatura.error) return fail("internal_error", assinatura.error, 500, { requestId });
    return ok({ assinatura: assinatura.valor }, { requestId });
  }

  // ia.vek v1.9.25: as leituras que completam o cartão são INDEPENDENTES (cada uma junta
  // campos próprios ao mesmo lead) e corriam uma depois da outra: cada ida ao banco somava. Agora
  // correm juntas e o resultado é juntado por posição. Medido no canário: o quadro levava ~1,2 s.
  const orgId = (pipeline as Pipeline).organization_id;
  const [comDono, comAcao, comScore, comConversa, comMarcadores, comOutroCartao] = await Promise.all([
    withOwnerAgents(supabase, orgId, leadsVisiveis),
    supabase
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", orgId)
      .eq("is_default", true)
      .maybeSingle()
      .then(({ data: padrao }) =>
        withNextActions(supabase, orgId, leadsVisiveis, (padrao as { id: string } | null)?.id ?? null),
      ),
    withScores(supabase, orgId, leadsVisiveis),
    withConversas(supabase, orgId, leadsVisiveis),
    withMarcadoresDoContato(supabase, orgId, leadsVisiveis),
    withOutroCartaoAberto(orgId, leadsVisiveis),
  ]);
  const erroDoQuadro =
    comDono.error ?? comAcao.error ?? comScore.error ?? comConversa.error ?? comMarcadores.error ?? comOutroCartao.error;
  if (erroDoQuadro) return fail("internal_error", erroDoQuadro, 500, { requestId });
  const juntos = juntarPorPosicao(leadsVisiveis, [
    comDono.leads,
    comAcao.leads,
    comScore.leads,
    comConversa.leads,
    comMarcadores.leads,
    comOutroCartao.leads,
  ]);

  // CRM-244 (Fase 2): as não lidas DE QUEM PEDE e, para o admin, o "já vi". Só as conversas que
  // esperam resposta de pessoa vão ao banco (lib/iavek/leitura-da-conversa.ts).
  const ehAdmin = authUser?.organizations.find((o) => o.organization_id === orgId)?.role === "admin";
  const nomes = new Map(etapasVisiveis.map((st) => [st.id, st.name] as const));
  const leituras = await leiturasDoQuadro(supabase, orgId, user.id, ehAdmin, juntos, (id) => nomes.get(id));
  if (leituras.error) return fail("internal_error", leituras.error, 500, { requestId });
  // v1.9.74 (Rodrigo 08/12): o cartão recebido fica nos "Não respondidos" do novo dono até ELE responder
  // (lib/iavek/novo-para-voce.ts; o "desde" é o marco da 0658; IAVEK_NOVO_PARA_VOCE=desligado é o disjuntor).
  const servico = isServiceRoleConfigured() ? createAdminClient() : null;
  const desde = await novoParaVoceDesde(servico);
  const novos = desde === null ? null : await novosParaVoce(servico ?? supabase, orgId, user.id, juntos, desde);
  if (novos?.error) return fail("internal_error", novos.error, 500, { requestId });
  const leadsDoQuadro = juntos.map((l) => {
    const lido = leituras.porLead.get(l.id);
    const comLeitura = lido && l.conversa ? { ...l, conversa: { ...l.conversa, ...lido } } : l;
    return novos?.ids.has(l.id) ? { ...comLeitura, novo_para_voce: true } : comLeitura;
  });

  const board: BoardData = {
    pipeline: pipeline as Pipeline,
    stages: etapasVisiveis,
    leads: semCamposInternos(leadsDoQuadro),
  };

  return ok(board, { requestId });
}

/**
 * ia.vek economia de dados (c): a assinatura do quadro CONTADA no banco, com os MESMOS recortes de `leadsVisiveis`
 * no GET acima, um a um (o teste iavek-economia-c-assinatura-da-rota cobra a igualdade nos 4 papéis):
 *   - `.eq("pipeline_id")` e `.neq("status", "archived")`: os da `paginaDeLeads`;
 *   - o dono, na carteira: o mesmo `.eq("owner_user_id", user.id)`;
 *   - o lado: `idsVisiveis.has(l.stage_id)` vira `.in("stage_id", idsVisiveis)`, só com lado;
 *   - o contato pessoal: `contact_id === null || !pessoais.includes(contact_id)` vira o mesmo `or`, só com pessoais.
 * Pela sessão (RLS), nunca pelo cliente de serviço. Devolve `<contagem>:<maior updated_at>`, como `assinaturaDosLeads`.
 */
async function assinaturaNoBanco(
  supabase: Awaited<ReturnType<typeof createClient>>,
  recorte: { pipelineId: string; donoUserId: string | null; etapasDoLado: string[] | null; pessoais: string[] },
): Promise<{ valor: string; error: string | null }> {
  const consulta = (colunas: string, opcoes?: { count: "exact"; head: true }) => {
    let q = supabase
      .from("crm_leads")
      .select(colunas, opcoes)
      .eq("pipeline_id", recorte.pipelineId)
      .neq("status", "archived");
    if (recorte.donoUserId) q = q.eq("owner_user_id", recorte.donoUserId);
    if (recorte.etapasDoLado) q = q.in("stage_id", recorte.etapasDoLado);
    if (recorte.pessoais.length > 0) q = q.or(`contact_id.is.null,contact_id.not.in.(${recorte.pessoais.join(",")})`);
    return q;
  };
  const [contagem, maior] = await Promise.all([
    consulta("id", { count: "exact", head: true }),
    consulta("updated_at").order("updated_at", { ascending: false, nullsFirst: false }).limit(1),
  ]);
  if (contagem.error) return { valor: "", error: contagem.error.message };
  if (maior.error) return { valor: "", error: maior.error.message };
  const ultimo = ((maior.data ?? []) as Array<{ updated_at?: string | null }>)[0]?.updated_at ?? null;
  return { valor: assinaturaDeContagem(contagem.count ?? 0, ultimo), error: null };
}

/**
 * ia.vek v1.9.3 — o lado (SDR/vendedor) de quem abre a carteira, lido do
 * VÍNCULO desta organização (que só o admin grava).
 */
async function ladoDeQuemPede(
  supabase: Awaited<ReturnType<typeof createClient>>,
  pipelineId: string,
  userId: string,
  verComo?: string | null,
): Promise<"sdr" | "vendedor" | null> {
  const { data: funil } = await supabase
    .from("crm_pipelines")
    .select("organization_id")
    .eq("id", pipelineId)
    .maybeSingle();
  if (!funil) return null;
  const { data: vinculo } = await supabase
    .from("user_organizations")
    .select("interface_settings, role")
    .eq("organization_id", (funil as { organization_id: string }).organization_id)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (!vinculo) return null;
  // v1.9.18: o "Ver como" do admin só RECORTA a apresentação, nunca abre mais do que ele já vê.
  if (verComo && (vinculo as { role?: string }).role === "admin") return ladoDaFuncao(verComo);
  return ladoDaFuncao((vinculo.interface_settings as { funcao?: unknown } | null)?.funcao);
}
