/**
 * ia.vek v1.9.73 (Rodrigo 05/12, Maestro 000625/000728): o dono na esteira.
 *
 *  (b) a volta AUTOMÁTICA (`reativarLead` com `manterDonoDoFollowup`) fica com QUEM TRABALHAVA o lead no Follow-up (o
 *      dono, se ainda é membro ativo, de qualquer função); só se ele saiu: o SDR de Follow-up da vez; sem nenhum, o guardião.
 *      O Reativar de pessoa (sem a opção) segue a regra de antes;
 *  (c) o guardião de antes fica no rastro (passagem.de_guardiao na ida, volta.de_guardiao na volta);
 *  (a) a ida sem nenhum SDR de Follow-up ativo: o lead fica com o guardião (nunca sem dono) e a gestão é avisada
 *      (aviso_da_loja / sem_sdr_followup, no máximo 1 por dia).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const DONO = "33333333-3333-4333-8333-333333333333";
const GUARDIAO = "44444444-4444-4444-8444-444444444444";
const SDR_FU = "55555555-5555-4555-8555-555555555555";
const GERENTE = "66666666-6666-4666-8666-666666666666";
const E = "00000000-0000-4000-8000-0000000000e1";
const F = "00000000-0000-4000-8000-0000000000f1";
const F3 = "00000000-0000-4000-8000-000000000201";
const ETAPA_DE_ENTRADA = "00000000-0000-4000-8000-000000000109";

const espioes = vi.hoisted(() => ({ avisoSemSdr: vi.fn(async () => true), passadas: [] as Array<string | null> }));
vi.mock("@/lib/iavek/passar-a-conversa", () => ({
  passarAConversa: async (_a: unknown, args: { para: string | null }) => void espioes.passadas.push(args.para),
}));
vi.mock("@/lib/iavek/conversa-segue-o-dono", () => ({ conversaSegueODono: async () => true }));
vi.mock("@/lib/ai/agents/org-tem-automatico", () => ({ orgTemAutomatico: async () => undefined }));
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ performHumanHandoff: async () => undefined }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));

let updates: Array<Record<string, unknown>>;
let rpcs: Array<{ nome: string; args: unknown }>;
let avisos: Array<Record<string, unknown>>;
let vinculoDoDono: Record<string, unknown> | null;
let daVez: string | null;
let donoDoLead: string | null;

function admin() {
  return {
    from(tabela: string) {
      let feito: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "is", "not", "order", "limit", "neq", "in", "gte", "eq"]) q[m] = () => q;
      q.update = (v: Record<string, unknown>) => {
        feito = v;
        if (tabela === "crm_leads") updates.push(v);
        return q;
      };
      q.insert = (v: Record<string, unknown>) => {
        if (tabela === "notificacoes") avisos.push(v);
        return { then: (ok: (r: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) };
      };
      q.maybeSingle = async () => {
        if (feito) return { data: tabela === "crm_leads" ? { id: LEAD } : null, error: null };
        if (tabela === "organizations") {
          return { data: { settings: { esteira: { entrada: { pipeline_id: E, horas: 72, etapas_de_compromisso: [] } } } }, error: null };
        }
        if (tabela === "crm_pipelines") return { data: { settings: { etapa_de_entrada: "novo" } }, error: null };
        if (tabela === "crm_stages") return { data: { id: ETAPA_DE_ENTRADA, pipeline_id: F }, error: null };
        if (tabela === "user_organizations") return { data: vinculoDoDono, error: null };
        if (tabela === "crm_leads") {
          return {
            data: {
              id: LEAD,
              contact_id: null,
              pipeline_id: "funil-entrada",
              stage_id: "etapa-entrada",
              status: "open",
              created_at: "2026-11-10T12:00:00Z",
              owner_user_id: DONO,
              sdr_user_id: GUARDIAO,
              source_metadata: { origem: "anuncio" },
              esteira_passou_em: null,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      };
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok);
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      rpcs.push({ nome, args });
      if (nome === "fn_iavek_sdr_followup_da_vez") return { data: daVez, error: null };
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
    owner_user_id: donoDoLead,
    sdr_user_id: GUARDIAO,
    status: "open",
    created_at: "2026-11-01T12:00:00Z",
    custom_fields: {},
    source_metadata: { origem: "anuncio", esteira_inicio: "2026-11-01T12:00:00Z" },
  };
}

async function voltar(opcoes: { manterDonoDoFollowup?: boolean }) {
  const { reativarLead } = await import("@/lib/iavek/passagem-servidor");
  const ctx = { organization_id: ORG, actor: { type: "webhook", id: "esteira" }, requestId: "t" } as never;
  return reativarLead(admin() as never, ctx, leadDoFollowup() as never, { atorId: null, motivo: "O cliente voltou a falar", ...opcoes });
}

beforeEach(() => {
  updates = [];
  rpcs = [];
  avisos = [];
  vinculoDoDono = { user_id: DONO, role: "agent", revoked_at: null, interface_settings: { funcao: "sdr" } };
  daVez = SDR_FU;
  donoDoLead = DONO;
  espioes.passadas.length = 0;
  espioes.avisoSemSdr.mockClear();
});

describe("v1.9.73 (b): a volta automática fica com quem trabalhava no Follow-up", () => {
  it("o dono ativo (de qualquer função, aqui um SDR de entrada) FICA: nada de guardião, nem rodízio", async () => {
    const r = await voltar({ manterDonoDoFollowup: true });
    expect(r).toEqual({ ok: true, novoLeadId: LEAD, para: DONO });
    expect(updates[0]).toMatchObject({ pipeline_id: E, owner_user_id: DONO, sdr_user_id: DONO });
    expect(rpcs.some((x) => x.nome === "fn_iavek_sdr_followup_da_vez")).toBe(false);
    expect(espioes.passadas).toEqual([DONO]);
    const volta = (updates[0]!.source_metadata as Record<string, Record<string, unknown>>).volta!;
    expect(volta).toMatchObject({ de_dono: DONO, de_guardiao: GUARDIAO, modo: "manteve_quem_trabalhava" });
  });

  it("o dono mantido que NÃO é SDR (vendedor): segue dono, mas o guardião de antes (o SDR) FICA", async () => {
    vinculoDoDono = { user_id: DONO, role: "agent", revoked_at: null, interface_settings: { funcao: "vendedor" } };
    const r = await voltar({ manterDonoDoFollowup: true });
    expect(r).toMatchObject({ ok: true, para: DONO });
    expect(updates[0]).toMatchObject({ owner_user_id: DONO, sdr_user_id: GUARDIAO });
  });

  it("o dono SDR de Follow-up: dono E guardião", async () => {
    vinculoDoDono = { user_id: DONO, role: "agent", revoked_at: null, interface_settings: { funcao: "sdr_followup" } };
    await voltar({ manterDonoDoFollowup: true });
    expect(updates[0]).toMatchObject({ owner_user_id: DONO, sdr_user_id: DONO });
  });

  it("o dono que SAIU: vai ao SDR de Follow-up da vez", async () => {
    vinculoDoDono = { user_id: DONO, role: "agent", revoked_at: "2026-12-01T00:00:00Z", interface_settings: { funcao: "sdr" } };
    const r = await voltar({ manterDonoDoFollowup: true });
    expect(r).toMatchObject({ ok: true, para: SDR_FU });
    expect(updates[0]).toMatchObject({ owner_user_id: SDR_FU, sdr_user_id: SDR_FU });
  });

  it("sem dono e sem SDR de Follow-up ativo: o guardião (nunca sem dono quando há guardião)", async () => {
    donoDoLead = null;
    daVez = null;
    const r = await voltar({ manterDonoDoFollowup: true });
    expect(r).toMatchObject({ ok: true, para: GUARDIAO });
    expect(updates[0]).toMatchObject({ owner_user_id: GUARDIAO });
  });

  it("CONTROLE: o Reativar sem a opção segue a regra de antes (dono que não é SDR de Follow-up -> guardião)", async () => {
    const r = await voltar({});
    expect(r).toMatchObject({ ok: true, para: GUARDIAO });
    expect(updates[0]).toMatchObject({ owner_user_id: GUARDIAO, sdr_user_id: GUARDIAO });
    const volta = (updates[0]!.source_metadata as Record<string, Record<string, unknown>>).volta!;
    expect(volta.de_guardiao).toBe(GUARDIAO);
    expect(volta).not.toHaveProperty("modo");
  });
});

describe("v1.9.73 (a, c): a ida sem SDR de Follow-up", () => {
  async function passar() {
    vi.doMock("@/lib/esteira/aviso-sem-sdr-followup", () => ({ avisarSemSdrDeFollowup: espioes.avisoSemSdr }));
    vi.resetModules();
    const { depsReaisDaEsteira } = await import("@/lib/esteira/deps-reais");
    const deps = depsReaisDaEsteira(admin() as never, ORG, () => new Date("2026-11-13T15:00:00Z"));
    return deps.passarParaFollowup({ id: LEAD, contact_id: null, inicio: "2026-11-10T12:00:00Z" } as never, "etapa-fu");
  }

  it("sem nenhum ativo: fica com o guardião, guarda de_guardiao e AVISA a gestão", async () => {
    daVez = null;
    const r = await passar();
    expect(r.ok).toBe(true);
    expect(updates[0]).toMatchObject({ owner_user_id: GUARDIAO });
    expect((updates[0]!.source_metadata as Record<string, Record<string, unknown>>).passagem).toMatchObject({ de_dono: DONO, de_guardiao: GUARDIAO });
    expect(espioes.avisoSemSdr).toHaveBeenCalledTimes(1);
  });

  it("CONTROLE: com SDR de Follow-up ativo, ele recebe e NÃO há aviso", async () => {
    const r = await passar();
    expect(r.ok).toBe(true);
    expect(updates[0]).toMatchObject({ owner_user_id: SDR_FU, sdr_user_id: SDR_FU });
    expect(espioes.avisoSemSdr).not.toHaveBeenCalled();
  });
});

describe("v1.9.73: o aviso à gestão (1 por dia)", () => {
  function db(jaAvisadoHoje: number) {
    const inseridos: unknown[] = [];
    return {
      inseridos,
      from(tabela: string) {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "gte", "is", "in"]) q[m] = () => q;
        q.insert = async (v: unknown) => {
          inseridos.push(v);
          return { error: null };
        };
        q.then = (ok: (r: unknown) => unknown) =>
          Promise.resolve(
            tabela === "notificacoes" ? { count: jaAvisadoHoje, error: null } : { data: [{ user_id: GERENTE, role: "manager" }], error: null },
          ).then(ok);
        return q;
      },
    };
  }

  it("avisa gerente e admin com aviso_da_loja / sem_sdr_followup", async () => {
    vi.doUnmock("@/lib/esteira/aviso-sem-sdr-followup");
    vi.resetModules();
    const { avisarSemSdrDeFollowup } = await import("@/lib/esteira/aviso-sem-sdr-followup");
    const d = db(0);
    expect(await avisarSemSdrDeFollowup(d as never, ORG)).toBe(true);
    expect(d.inseridos).toEqual([[{ organization_id: ORG, user_id: GERENTE, tipo: "aviso_da_loja", ator_user_id: null, dados: { evento: "sem_sdr_followup" } }]]);
  });

  it("já avisou nas últimas 24 h: não repete", async () => {
    vi.doUnmock("@/lib/esteira/aviso-sem-sdr-followup");
    vi.resetModules();
    const { avisarSemSdrDeFollowup } = await import("@/lib/esteira/aviso-sem-sdr-followup");
    const d = db(1);
    expect(await avisarSemSdrDeFollowup(d as never, ORG)).toBe(false);
    expect(d.inseridos).toEqual([]);
  });
});
