/**
 * ia.vek v1.9.72 (Rodrigo, 05/12): o botão "Voltar para 72h" e a etapa "Reengajou" só da esteira.
 *
 *  - `reativarLead(..., { manterDono: true })`: a MESMA volta (mesmo lead, funil e etapa de entrada, 72 h novas), sem
 *    trocar o dono nem o guardião, sem passar a conversa e sem o aviso de "reativado";
 *  - sem `manterDono`, o Reativar de antes segue igual (o SDR de Follow-up fica com o lead);
 *  - `recusaDoArrastoParaReengajou`: o arrasto de pessoa para "Reengajou" é recusado; reordenar quem já está lá passa;
 *    sem esteira ativa, nada muda.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { recusaDoArrastoParaReengajou, CODIGO_REENGAJOU_SO_DA_ESTEIRA } from "@/lib/iavek/reengajou-so-da-esteira";
import { passagemSchema } from "@/lib/iavek/passagem";

const E = "00000000-0000-4000-8000-0000000000e1";
const F = "00000000-0000-4000-8000-0000000000f1";
const F3 = "00000000-0000-4000-8000-000000000201";
const VOLTOU = "00000000-0000-4000-8000-000000000205";
const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const SDR = "33333333-3333-4333-8333-333333333333";
const VENDEDOR = "44444444-4444-4444-8444-444444444444";
const GUARDIAO = "55555555-5555-4555-8555-555555555555";
const ETAPA_DE_ENTRADA = "00000000-0000-4000-8000-000000000109";

const passadas: Array<string | null> = [];
vi.mock("@/lib/iavek/passar-a-conversa", () => ({
  passarAConversa: async (_a: unknown, args: { para: string | null }) => void passadas.push(args.para),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));

let updates: Array<{ v: Record<string, unknown>; filtros: Array<[string, unknown]> }>;
let rpcs: Array<{ nome: string; args: unknown }>;
let atividades: Array<Record<string, unknown>>;
let avisos: Array<Record<string, unknown>>;
let donoEhSdrDeFollowup: boolean;
/** v1.9.72 (Maestro 192407): a etapa da volta do botão, configurável no funil de entrada. */
let settingsDoFunilDeEntrada: Record<string, unknown>;
let slugsPedidos: string[];
const ETAPA_AGUARDANDO = "00000000-0000-4000-8000-000000000110";

function admin() {
  return {
    from(tabela: string) {
      let feito: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      const filtros: Array<[string, unknown]> = [];
      for (const m of ["select", "is", "not", "order", "limit", "neq", "in", "gte"]) q[m] = () => q;
      q.eq = (k: string, v: unknown) => {
        filtros.push([k, v]);
        return q;
      };
      q.update = (v: Record<string, unknown>) => {
        feito = v;
        if (tabela === "crm_leads") updates.push({ v, filtros });
        return q;
      };
      q.insert = (v: Record<string, unknown>) => {
        if (tabela === "crm_lead_activities") atividades.push(v);
        if (tabela === "notificacoes") avisos.push(v);
        return { then: (ok: (r: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) };
      };
      q.maybeSingle = async () => {
        if (feito) return { data: tabela === "crm_leads" ? { id: LEAD } : null, error: null };
        if (tabela === "organizations") {
          return { data: { settings: { esteira: { entrada: { pipeline_id: E, horas: 72, etapas_de_compromisso: [] } } } }, error: null };
        }
        if (tabela === "crm_pipelines") return { data: { settings: settingsDoFunilDeEntrada }, error: null };
        if (tabela === "crm_stages") {
          const slug = filtros.find(([k]) => k === "slug")?.[1];
          if (typeof slug === "string") slugsPedidos.push(slug);
          if (slug === "aguardando-atendimento") return { data: { id: ETAPA_AGUARDANDO }, error: null };
          if (slug === "nao-existe") return { data: null, error: null };
          return { data: { id: ETAPA_DE_ENTRADA }, error: null };
        }
        if (tabela === "user_organizations") {
          return {
            data: donoEhSdrDeFollowup
              ? { user_id: VENDEDOR, role: "agent", revoked_at: null, interface_settings: { funcao: "sdr_followup" } }
              : { user_id: VENDEDOR, role: "agent", revoked_at: null, interface_settings: { funcao: "vendedor" } },
            error: null,
          };
        }
        if (tabela === "crm_leads") return { data: { ...leadDoFollowup(), pipeline_id: E }, error: null };
        return { data: null, error: null };
      };
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok);
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      rpcs.push({ nome, args });
      return { data: { automaticas: 0, de_pessoa: 0 }, error: null };
    },
  };
}

function leadDoFollowup() {
  return {
    id: LEAD,
    organization_id: ORG,
    pipeline_id: F,
    stage_id: F3,
    contact_id: "contato-1",
    owner_user_id: VENDEDOR,
    sdr_user_id: GUARDIAO,
    status: "open",
    created_at: "2026-11-01T12:00:00Z",
    custom_fields: {},
    source_metadata: { origem: "anuncio", esteira_inicio: "2026-11-01T12:00:00Z" },
  };
}

async function voltar(manterDono: boolean, lead = leadDoFollowup()) {
  const { reativarLead } = await import("@/lib/iavek/passagem-servidor");
  const ctx = { organization_id: ORG, actor: { type: "user", id: VENDEDOR }, requestId: "t" } as never;
  return reativarLead(admin() as never, ctx, lead as never, { atorId: VENDEDOR, motivo: "cliente quer atendimento", manterDono });
}

beforeEach(() => {
  updates = [];
  rpcs = [];
  atividades = [];
  avisos = [];
  donoEhSdrDeFollowup = false;
  settingsDoFunilDeEntrada = { etapa_de_entrada: "novo" };
  slugsPedidos = [];
  passadas.length = 0;
});

describe("v1.9.72: Voltar para 72h (reativarLead com manterDono)", () => {
  it("move o MESMO lead para a entrada com 72 h novas, SEM tocar no dono nem no guardião", async () => {
    const r = await voltar(true);
    expect(r).toEqual({ ok: true, novoLeadId: LEAD, para: VENDEDOR });
    expect(updates).toHaveLength(1);
    const v = updates[0]!.v;
    expect(v).toMatchObject({ pipeline_id: E, stage_id: ETAPA_DE_ENTRADA });
    for (const k of ["owner_user_id", "owner_kind", "owner_agent_id", "sdr_user_id", "assigned_at"]) expect(v).not.toHaveProperty(k);
    const md = v.source_metadata as Record<string, unknown>;
    expect(md.origem).toBe("anuncio");
    expect(md.esteira_inicio).not.toBe("2026-11-01T12:00:00Z");
    expect(md.volta).toMatchObject({ de_pipeline: F, de_etapa: F3, de_dono: VENDEDOR, motivo: "cliente quer atendimento", modo: "voltar_72h" });
    expect(updates[0]!.filtros).toEqual(expect.arrayContaining([["id", LEAD], ["status", "open"], ["pipeline_id", F]]));
  });

  it("a conversa NÃO muda de mão e ninguém recebe aviso de reativado", async () => {
    await voltar(true);
    expect(passadas).toEqual([]);
    expect(avisos).toEqual([]);
  });

  it("mesmo com o dono SDR de Follow-up, o dono fica (nada de virar guardião)", async () => {
    donoEhSdrDeFollowup = true;
    await voltar(true);
    expect(updates[0]!.v).not.toHaveProperty("sdr_user_id");
    expect(passadas).toEqual([]);
  });

  it("as automáticas fecham; as de pessoa seguem (com pessoa no botão), e o novo dono das preservadas é o MESMO dono", async () => {
    await voltar(true);
    expect(rpcs).toContainEqual({
      nome: "fn_iavek_tarefas_da_passagem",
      args: { p_org: ORG, p_lead: LEAD, p_motivo_automaticas: "passou_o_lead", p_motivo_de_pessoa: null, p_preservar: [], p_novo_dono: VENDEDOR },
    });
  });

  it("a linha do tempo: stage_changed entre funis e a passagem 'voltar_72h' do dono para ele mesmo", async () => {
    await voltar(true);
    const troca = atividades.find((a) => a.type === "stage_changed");
    expect(troca?.payload).toMatchObject({ from_pipeline_id: F, pipeline_id: E, volta_da_esteira: true });
    const passagem = atividades.find((a) => a.type === "iavek_passagem");
    expect(passagem?.payload).toMatchObject({ tipo: "voltar_72h", de: VENDEDOR, para: VENDEDOR });
  });

  it("CONTROLE: sem manterDono, o Reativar de antes passa o lead ao guardião e a conversa vai junto", async () => {
    const r = await voltar(false);
    expect(r).toMatchObject({ ok: true, para: GUARDIAO });
    expect(updates[0]!.v).toMatchObject({ owner_user_id: GUARDIAO, sdr_user_id: GUARDIAO });
    expect(passadas).toEqual([GUARDIAO]);
    expect((updates[0]!.v.source_metadata as { volta: Record<string, unknown> }).volta).not.toHaveProperty("modo");
  });

  it("lead fechado ou já na entrada não volta", async () => {
    expect(await voltar(true, { ...leadDoFollowup(), status: "lost" })).toEqual({ ok: false, erro: "lead_nao_esta_aberto" });
    expect(await voltar(true, { ...leadDoFollowup(), pipeline_id: E })).toEqual({ ok: false, erro: "ja_esta_na_entrada" });
    expect(updates).toEqual([]);
  });
});

describe("v1.9.72: o pedido 'voltar_72h' da passagem", () => {
  it("aceita o tipo com motivo opcional e recusa campo a mais", () => {
    expect(passagemSchema.safeParse({ tipo: "voltar_72h", lead_id: LEAD }).success).toBe(true);
    expect(passagemSchema.safeParse({ tipo: "voltar_72h", lead_id: LEAD, motivo: "quer atendimento" }).success).toBe(true);
    expect(passagemSchema.safeParse({ tipo: "voltar_72h", lead_id: LEAD, dono: SDR }).success).toBe(false);
  });
});

describe("v1.9.72: 'Reengajou' é só da esteira", () => {
  const esteira = {
    esteira: {
      ativa: true,
      entrada: { pipeline_id: E, horas: 72, etapas_de_compromisso: [] },
      followup: { pipeline_id: F, fases: [{ ate_dia: 90, etapa_id: F3 }], etapa_reengajou: VOLTOU },
    },
  };

  it("o arrasto de pessoa para Reengajou é recusado, com o caminho certo na mensagem", () => {
    const r = recusaDoArrastoParaReengajou({ settingsDaOrg: esteira, etapaDestino: VOLTOU, etapaAtual: F3 });
    expect(r?.codigo).toBe(CODIGO_REENGAJOU_SO_DA_ESTEIRA);
    expect(r?.mensagem).toContain("Voltar para 72h");
  });

  it("reordenar quem JÁ está em Reengajou passa (não é entrada)", () => {
    expect(recusaDoArrastoParaReengajou({ settingsDaOrg: esteira, etapaDestino: VOLTOU, etapaAtual: VOLTOU })).toBeNull();
  });

  it("as outras etapas do Follow-up seguem livres", () => {
    expect(recusaDoArrastoParaReengajou({ settingsDaOrg: esteira, etapaDestino: F3, etapaAtual: VOLTOU })).toBeNull();
  });

  it("sem esteira ativa (ou sem esteira), nada muda", () => {
    const desligada = { esteira: { ...esteira.esteira, ativa: false } };
    expect(recusaDoArrastoParaReengajou({ settingsDaOrg: desligada, etapaDestino: VOLTOU, etapaAtual: F3 })).toBeNull();
    expect(recusaDoArrastoParaReengajou({ settingsDaOrg: {}, etapaDestino: VOLTOU, etapaAtual: F3 })).toBeNull();
    expect(recusaDoArrastoParaReengajou({ settingsDaOrg: null, etapaDestino: VOLTOU, etapaAtual: F3 })).toBeNull();
  });

  it("em espanhol, a mensagem sai traduzida", () => {
    const r = recusaDoArrastoParaReengajou({ settingsDaOrg: esteira, etapaDestino: VOLTOU, etapaAtual: F3, idioma: "es" });
    expect(r?.mensagem).toContain("Volver a 72h");
  });
});

describe("v1.9.72: a etapa de destino do botão é configurável (settings.etapa_da_volta_72h do funil de entrada)", () => {
  it("com a config, o botão leva para ela", async () => {
    settingsDoFunilDeEntrada = { etapa_de_entrada: "novo", etapa_da_volta_72h: "aguardando-atendimento" };
    await voltar(true);
    expect(updates[0]!.v).toMatchObject({ stage_id: ETAPA_AGUARDANDO });
  });

  it("a volta automática (Reativar, sem manterDono) ignora a config e segue na etapa de entrada", async () => {
    settingsDoFunilDeEntrada = { etapa_de_entrada: "novo", etapa_da_volta_72h: "aguardando-atendimento" };
    await voltar(false);
    expect(updates[0]!.v).toMatchObject({ stage_id: ETAPA_DE_ENTRADA });
    expect(slugsPedidos).not.toContain("aguardando-atendimento");
  });

  it("slug configurado que não existe: cai na etapa de entrada", async () => {
    settingsDoFunilDeEntrada = { etapa_de_entrada: "novo", etapa_da_volta_72h: "nao-existe" };
    await voltar(true);
    expect(updates[0]!.v).toMatchObject({ stage_id: ETAPA_DE_ENTRADA });
    expect(slugsPedidos).toEqual(["nao-existe", "novo"]);
  });
});
