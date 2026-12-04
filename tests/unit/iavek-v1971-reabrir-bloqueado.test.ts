/**
 * ia.vek v1.9.71 (69.1, desenho aprovado pelo Rodrigo em 04/12): REABRIR um cartão cujo cliente JÁ tem outro aberto é
 * RECUSADO (409 `cliente_ja_tem_cartao_aberto`), com o ponteiro para o cartão aberto (id, funil, etapa, dono e o nome do
 * dono) e SEM escrita nenhuma no lead. A exceção do v1.9.59.2: o clone DIRETO da passagem (`movido_para`, com o lead
 * perdido por `moved_to_another_pipeline`) vai em `ignorar` (o próprio reabrir o fecha). Sem outro aberto: reabre como
 * sempre. A harness é a do iavek-v19592-reabrir-do-perdido.test.ts (Route Handler REAL, auth e Supabase mockados); o
 * helper do "outro cartão" é mockado aqui (ele tem teste próprio no iavek-v1971-um-cartao-por-cliente.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readFileSync } from "node:fs";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import type { AuthUser } from "@/lib/auth/types";
import { moveLeadSchema } from "@/lib/schemas/leads";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: vi.fn(() => "razão"),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({ registraFalhaDeAtividade: vi.fn(async () => undefined) }));

vi.mock("@/lib/iavek/outro-cartao-aberto", () => ({ outroCartaoAbertoDoContato: vi.fn(async () => null) }));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentes: vi.fn(async () => new Map([["99999999-9999-4999-8999-999999999999", "Vendedor Teste"]])) }));
import { outroCartaoAbertoDoContato } from "@/lib/iavek/outro-cartao-aberto";
import { POST } from "@/app/api/v1/leads/[id]/move/route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const LEAD_ID = "44444444-4444-4444-8444-444444444444";
const PIPELINE_ID = "55555555-5555-4555-8555-555555555555";
const PERDIDO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ABERTA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ABERTA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UPDATED_AT = "2026-11-15T12:00:00.000Z";
const FECHADO_EM = "2026-11-14T10:00:00.000Z";

const ETAPAS: Record<string, Record<string, unknown>> = {
  [PERDIDO]: { id: PERDIDO, pipeline_id: PIPELINE_ID, name: "Perdido", is_lost: true, is_won: false, is_compra_futura: false },
  [ABERTA]: { id: ABERTA, pipeline_id: PIPELINE_ID, name: "Em negociação", is_lost: false, is_won: false, is_compra_futura: false },
  [OUTRA_ABERTA]: { id: OUTRA_ABERTA, pipeline_id: PIPELINE_ID, name: "Novo", is_lost: false, is_won: false, is_compra_futura: false },
};

type Filtro = [string, string, unknown];
interface Chamada {
  tabela: string;
  op: "select" | "update";
  payload?: Record<string, unknown>;
  filtros: Filtro[];
}

interface Estado {
  lead: Record<string, unknown>;
  chamadas: Chamada[];
  /** O que o banco de serviço devolve para as atividades `task_cancelled`. */
  canceladas: Array<{ source_id: string }>;
  /** As tarefas do lead (id → status), para o update de serviço. */
  tarefas: Record<string, string>;
}

/** Um construtor de consulta encadeável: registra os filtros e responde por `maybeSingle` ou `then`. */
function consulta(estado: Estado, tabela: string, op: Chamada["op"], payload?: Record<string, unknown>) {
  const chamada: Chamada = { tabela, op, payload, filtros: [] };
  estado.chamadas.push(chamada);
  const val = (col: string) => chamada.filtros.find(([, c]) => c === col)?.[2];
  const responder = async (): Promise<{ data: unknown; error: null }> => {
    if (tabela === "crm_leads" && op === "select") return { data: estado.lead, error: null };
    if (tabela === "crm_leads" && op === "update") return { data: { id: LEAD_ID }, error: null };
    if (tabela === "crm_stages") return { data: ETAPAS[String(val("id"))] ?? null, error: null };
    if (tabela === "crm_pipelines") return { data: { settings: {} }, error: null };
    // v1.9.71 (Lupa 191219): o Follow-up da esteira da org (o clone direto só não conta se estiver nele)
    if (tabela === "organizations") return { data: { settings: { esteira: { followup: { pipeline_id: FU_PIPELINE } } } }, error: null };
    if (tabela === "crm_lead_activities") return { data: estado.canceladas, error: null };
    if (tabela === "crm_tasks" && op === "update") {
      const ids = (val("id") as string[]) ?? [];
      const mudadas = ids.filter((id) => estado.tarefas[id] === "cancelled");
      for (const id of mudadas) estado.tarefas[id] = String(payload?.status);
      return { data: mudadas.map((id) => ({ id })), error: null };
    }
    return { data: null, error: null };
  };
  const qb: Record<string, unknown> = {};
  for (const f of ["eq", "in", "gte"]) {
    qb[f] = (col: string, v: unknown) => {
      chamada.filtros.push([f, col, v]);
      return qb;
    };
  }
  for (const f of ["select", "order", "limit"]) qb[f] = () => qb;
  qb.maybeSingle = responder;
  qb.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => responder().then(ok, erro);
  return qb;
}

function cliente(estado: Estado) {
  return {
    from: (tabela: string) => ({
      select: () => consulta(estado, tabela, "select"),
      update: (payload: Record<string, unknown>) => consulta(estado, tabela, "update", payload),
    }),
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
}

function sessao(estado: Estado) {
  const user: AuthUser = {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role: "agent" }],
  };
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG_ID, name: "Org", role: "agent" } } as never);
  vi.mocked(createClient).mockResolvedValue(cliente(estado) as never);
  vi.mocked(createAdminClient).mockReturnValue(cliente(estado) as never);
}

function leadPerdido(): Record<string, unknown> {
  return {
    id: LEAD_ID,
    organization_id: ORG_ID,
    pipeline_id: PIPELINE_ID,
    stage_id: PERDIDO,
    status: "lost",
    lost_reason: "no_response",
    closed_at: FECHADO_EM,
    updated_at: UPDATED_AT,
    contact_id: "66666666-6666-4666-8666-666666666666",
    source_metadata: { esteira_inicio: "2026-11-01T00:00:00.000Z", esteira_manter_ate: "2026-11-20T00:00:00.000Z", origem: "anuncio" },
  };
}

function pedido(corpo: Record<string, unknown>) {
  return new NextRequest(`http://local/api/v1/leads/${LEAD_ID}/move`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ position_in_stage: 1000, expected_updated_at: UPDATED_AT, ...corpo }),
  });
}

const mover = (corpo: Record<string, unknown>) => POST(pedido(corpo), { params: Promise.resolve({ id: LEAD_ID }) });
const updatesDoLead = (e: Estado) => e.chamadas.filter((c) => c.tabela === "crm_leads" && c.op === "update");

const OUTRO_LEAD = "77777777-7777-4777-8777-777777777777";
const FU_PIPELINE = "99999999-9999-4999-8999-99999999fafa";
const DONO_OUTRO = "99999999-9999-4999-8999-999999999999";

describe("v1.9.71: reabrir com o cliente já tendo outro cartão aberto", () => {
  let estado: Estado;
  beforeEach(() => {
    vi.mocked(outroCartaoAbertoDoContato).mockReset();
    vi.mocked(outroCartaoAbertoDoContato).mockResolvedValue(null);
    estado = { lead: leadPerdido(), chamadas: [], canceladas: [], tarefas: {} } as Estado;
    sessao(estado);
  });

  it("⭐ há outro aberto: 409 cliente_ja_tem_cartao_aberto, com o ponteiro e o nome do dono, e o lead NÃO é tocado", async () => {
    vi.mocked(outroCartaoAbertoDoContato).mockResolvedValue({
      lead_id: OUTRO_LEAD,
      pipeline_id: PIPELINE_ID,
      stage_id: ABERTA,
      owner_user_id: DONO_OUTRO,
    });
    const res = await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error?: { code?: string; details?: Record<string, unknown> } };
    expect(corpo.error?.code).toBe("cliente_ja_tem_cartao_aberto");
    expect(corpo.error?.details).toMatchObject({ lead_id: OUTRO_LEAD, pipeline_id: PIPELINE_ID, owner_user_id: DONO_OUTRO, dono_nome: "Vendedor Teste" });
    expect(updatesDoLead(estado)).toHaveLength(0);
  });

  it("a pergunta vai com a org, o próprio lead e o contato; sem clone de passagem, nada é ignorado", async () => {
    await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(vi.mocked(outroCartaoAbertoDoContato).mock.calls[0]?.[1]).toEqual({
      orgId: ORG_ID,
      leadId: LEAD_ID,
      contactId: "66666666-6666-4666-8666-666666666666",
      ignorar: [],
    });
  });

  it("perdido PELA PASSAGEM: o clone direto (movido_para) vai em ignorar SÓ no funil de Follow-up (o reabrir o fecha só lá)", async () => {
    estado.lead = { ...leadPerdido(), lost_reason: "moved_to_another_pipeline", source_metadata: { movido_para: { lead_id: OUTRO_LEAD } } };
    await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(vi.mocked(outroCartaoAbertoDoContato).mock.calls[0]?.[1]).toMatchObject({
      ignorar: [{ lead_id: OUTRO_LEAD, so_no_funil: FU_PIPELINE }],
    });
  });

  it("perdido por OUTRO motivo (ex.: o 'other' do 04/12): o movido_para NÃO é ignorado", async () => {
    estado.lead = { ...leadPerdido(), lost_reason: "other", source_metadata: { movido_para: { lead_id: OUTRO_LEAD } } };
    await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(vi.mocked(outroCartaoAbertoDoContato).mock.calls[0]?.[1]).toMatchObject({ ignorar: [] });
  });

  it("sem outro aberto: reabre como sempre (200, 1 escrita no lead)", async () => {
    const res = await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(res.status).toBe(200);
    expect(updatesDoLead(estado)).toHaveLength(1);
  });

  it("andar entre etapas ABERTAS (não é reabrir): nem pergunta", async () => {
    estado.lead = { ...leadPerdido(), status: "open", stage_id: OUTRA_ABERTA, lost_reason: null, closed_at: null };
    await mover({ stage_id: ABERTA });
    expect(vi.mocked(outroCartaoAbertoDoContato)).not.toHaveBeenCalled();
  });

  it("⭐ (Lupa 191219) clone direto aberto FORA do Follow-up: CONTA, e o reabrir é recusado apontando para ele", async () => {
    const real = await vi.importActual<typeof import("@/lib/iavek/outro-cartao-aberto")>("@/lib/iavek/outro-cartao-aberto");
    const linhas = (funil: string) => [
      { id: OUTRO_LEAD, organization_id: ORG_ID, contact_id: "66666666-6666-4666-8666-666666666666", status: "open", pipeline_id: funil, stage_id: ABERTA, owner_user_id: DONO_OUTRO, updated_at: "2026-12-04T10:00:00Z" },
    ];
    const adminCom = (funil: string) =>
      ({
        from: () => {
          const q: Record<string, unknown> = {};
          q.select = () => q;
          q.eq = () => q;
          q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: linhas(funil), error: null }).then(ok);
          return q;
        },
      }) as never;
    estado.lead = { ...leadPerdido(), lost_reason: "moved_to_another_pipeline", source_metadata: { movido_para: { lead_id: OUTRO_LEAD } } };

    // o clone está em OUTRO funil (não no Follow-up): conta -> 409 apontando para ele
    vi.mocked(outroCartaoAbertoDoContato).mockImplementation((_a, p) => real.outroCartaoAbertoDoContato(adminCom(PIPELINE_ID), p));
    const res = await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error?: { code?: string; details?: Record<string, unknown> } };
    expect(corpo.error?.code).toBe("cliente_ja_tem_cartao_aberto");
    expect(corpo.error?.details?.lead_id).toBe(OUTRO_LEAD);
    expect(updatesDoLead(estado)).toHaveLength(0);

    // o MESMO clone no Follow-up: não conta (o reabrir o fecha) -> reabre
    vi.mocked(outroCartaoAbertoDoContato).mockImplementation((_a, p) => real.outroCartaoAbertoDoContato(adminCom(FU_PIPELINE), p));
    const res2 = await mover({ stage_id: ABERTA, motivo_reabertura: "O cliente voltou a falar" });
    expect(res2.status).toBe(200);
  });
});
