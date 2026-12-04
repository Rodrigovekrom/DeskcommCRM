/**
 * ia.vek v1.9.71 (69.1, desenho aprovado pelo Rodrigo em 04/12): "um cartão por cliente".
 *
 * O caso de 04/12 (um contato com 2 cartões abertos de donos diferentes): o reengajo da 67 CLONAVA, o "reabrir do
 * Perdido" fechava só o clone DIRETO, e a transferência da conversa "vendedor -> vendedor" não mexia no cartão do
 * gerente. Aqui:
 *  (1) o helper acha o OUTRO cartão aberto do mesmo cliente (mais recente primeiro; ignora o próprio e os `ignorar`);
 *  (2) o quadro marca cada lead cujo cliente tem outro aberto;
 *  (3) a transferência feita A PARTIR DE UM CARTÃO passa também o dono do cartão, MESMO com a conversa já sendo de
 *      quem recebe; recusa lead de outro contato e lead fechado; pela Caixa de entrada (sem lead_id) nada muda.
 * O bloqueio do reabrir (a rota de mover) está no iavek-v1971-reabrir-bloqueado.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import type { AuthUser } from "@/lib/auth/types";
import { outroCartaoAbertoDoContato, outrosCartoesAbertos } from "@/lib/iavek/outro-cartao-aberto";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: vi.fn(() => false) }));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn(async () => undefined) }));

import { POST as transferir } from "@/app/api/v1/conversations/[id]/transfer/route";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "66666666-6666-4666-8666-666666666666";
const OUTRO_CONTATO = "67676767-6767-4767-8767-676767676767";
const GERENTE = "11111111-1111-4111-8111-111111111111";
const VENDEDOR = "33333333-3333-4333-8333-333333333333";
const CONV = "44444444-4444-4444-8444-444444444444";
const LEAD_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEAD_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LEAD_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

type Linha = Record<string, unknown>;

/** Um client de serviço falso: só select em crm_leads com eq/in, respondendo pelas linhas filtradas. */
function adminFalso(linhas: Linha[]) {
  return {
    from: () => {
      const filtros: Array<[string, string, unknown]> = [];
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push(["eq", c, v]), q);
      q.in = (c: string, v: unknown) => (filtros.push(["in", c, v]), q);
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data: linhas.filter((l) =>
            filtros.every(([op, c, v]) => (op === "eq" ? l[c] === v : (v as unknown[]).includes(l[c]))),
          ),
          error: null,
        }).then(ok);
      return q;
    },
  } as never;
}

const LINHAS: Linha[] = [
  { id: LEAD_A, organization_id: ORG, contact_id: CONTATO, status: "open", pipeline_id: "p1", stage_id: "s1", owner_user_id: GERENTE, updated_at: "2026-12-04T13:30:00Z" },
  { id: LEAD_B, organization_id: ORG, contact_id: CONTATO, status: "open", pipeline_id: "p1", stage_id: "s1", owner_user_id: VENDEDOR, updated_at: "2026-12-04T13:10:00Z" },
  { id: LEAD_C, organization_id: ORG, contact_id: CONTATO, status: "lost", pipeline_id: "p2", stage_id: "s9", owner_user_id: VENDEDOR, updated_at: "2026-12-03T19:20:00Z" },
];

describe("v1.9.71: o outro cartão aberto do mesmo cliente", () => {
  it("acha o OUTRO aberto (não o próprio, não o fechado)", async () => {
    const o = await outroCartaoAbertoDoContato(adminFalso(LINHAS), { orgId: ORG, leadId: LEAD_A, contactId: CONTATO });
    expect(o).toEqual({ lead_id: LEAD_B, pipeline_id: "p1", stage_id: "s1", owner_user_id: VENDEDOR });
  });

  it("ignorar (o clone direto da passagem) e lead sem contato: nenhum", async () => {
    expect(
      await outroCartaoAbertoDoContato(adminFalso(LINHAS), { orgId: ORG, leadId: LEAD_A, contactId: CONTATO, ignorar: [LEAD_B] }),
    ).toBeNull();
    expect(await outroCartaoAbertoDoContato(adminFalso(LINHAS), { orgId: ORG, leadId: LEAD_A, contactId: null })).toBeNull();
  });

  it("(Lupa 191219) ignorar com funil: só ignora se a linha estiver NESSE funil; funil nulo nunca ignora", async () => {
    const base = { orgId: ORG, leadId: LEAD_A, contactId: CONTATO };
    expect(await outroCartaoAbertoDoContato(adminFalso(LINHAS), { ...base, ignorar: [{ lead_id: LEAD_B, so_no_funil: "p1" }] })).toBeNull();
    expect((await outroCartaoAbertoDoContato(adminFalso(LINHAS), { ...base, ignorar: [{ lead_id: LEAD_B, so_no_funil: "p-fu" }] }))?.lead_id).toBe(LEAD_B);
    expect((await outroCartaoAbertoDoContato(adminFalso(LINHAS), { ...base, ignorar: [{ lead_id: LEAD_B, so_no_funil: null }] }))?.lead_id).toBe(LEAD_B);
  });

  it("o quadro: cada um dos 2 abertos aponta para o outro; cliente com 1 aberto fica sem marca", async () => {
    const m = await outrosCartoesAbertos(adminFalso(LINHAS), ORG, [
      { id: LEAD_A, contact_id: CONTATO, status: "open" },
      { id: LEAD_B, contact_id: CONTATO, status: "open" },
      { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", contact_id: OUTRO_CONTATO, status: "open" },
    ]);
    expect(m.get(LEAD_A)?.lead_id).toBe(LEAD_B);
    expect(m.get(LEAD_B)?.lead_id).toBe(LEAD_A);
    expect(m.size).toBe(2);
  });

  it("(71c, Maestro 214604) só o cartão ABERTO leva a marca: o Perdido/Ganho e o sem status não", async () => {
    const m = await outrosCartoesAbertos(adminFalso(LINHAS), ORG, [
      { id: LEAD_A, contact_id: CONTATO, status: "open" },
      { id: LEAD_C, contact_id: CONTATO, status: "lost" },
      { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", contact_id: CONTATO, status: "won" },
      { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", contact_id: CONTATO },
    ]);
    expect(m.get(LEAD_A)?.lead_id).toBe(LEAD_B);
    expect(m.has(LEAD_C)).toBe(false);
    expect(m.size).toBe(1);
  });
});

// ── a transferência a partir do cartão ──────────────────────────────────────────────────────────────────────────
interface Estado {
  lead: Linha | null;
  updates: Array<{ payload: Linha; filtros: Array<[string, string, unknown]> }>;
  updateDevolve: number;
}

function sessaoFalsa(estado: Estado) {
  return {
    from: (tabela: string) => {
      const filtros: Array<[string, string, unknown]> = [];
      let payload: Linha | null = null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push(["eq", c, v]), q);
      q.is = (c: string, v: unknown) => (filtros.push(["is", c, v]), q);
      q.update = (p: Linha) => ((payload = p), q);
      q.maybeSingle = async () => {
        if (tabela === "conversations") return { data: { id: CONV }, error: null };
        return { data: estado.lead, error: null };
      };
      q.then = (ok: (v: unknown) => unknown) => {
        if (payload) estado.updates.push({ payload, filtros });
        return Promise.resolve({
          data: Array.from({ length: estado.updateDevolve }, () => ({ id: estado.lead?.id })),
          error: null,
        }).then(ok);
      };
      return q;
    },
    rpc: async (fn: string) =>
      fn === "fn_conversation_assign"
        ? { data: [{ id: CONV, organization_id: ORG, contact_id: CONTATO, assigned_to_user_id: VENDEDOR, status: "claimed" }], error: null }
        : { data: null, error: null },
  };
}

function entrar(estado: Estado) {
  const user: AuthUser = {
    id: GERENTE,
    email: "g@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG, organization_name: "Org", role: "admin" }],
  };
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user, org: { orgId: ORG, name: "Org", role: "admin" } } as never);
  vi.mocked(createClient).mockResolvedValue(sessaoFalsa(estado) as never);
}

async function post(corpo: Record<string, unknown>) {
  const req = new NextRequest(`http://localhost/api/v1/conversations/${CONV}/transfer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const res = await transferir(req, { params: Promise.resolve({ id: CONV }) });
  return { status: res.status, body: (await res.json()) as { data: Record<string, unknown> } };
}

describe("v1.9.71: transferir A PARTIR DO CARTÃO passa o dono do cartão", () => {
  let estado: Estado;
  beforeEach(() => {
    estado = { lead: null, updates: [], updateDevolve: 1 };
    entrar(estado);
  });

  it("⭐ o caso de 04/12: a conversa já era do vendedor, e o cartão do gerente PASSA ao vendedor (trava no dono de antes)", async () => {
    estado.lead = { id: LEAD_A, contact_id: CONTATO, status: "open", owner_user_id: GERENTE };
    const r = await post({ to_user_id: VENDEDOR, lead_id: LEAD_A });
    expect(r.status).toBe(200);
    expect(r.body.data.cartao).toEqual({ lead_id: LEAD_A, passou: true });
    expect(estado.updates).toHaveLength(1);
    expect(estado.updates[0]?.payload).toMatchObject({ owner_user_id: VENDEDOR, owner_kind: "user", owner_agent_id: null });
    expect(estado.updates[0]?.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "id", LEAD_A],
        ["eq", "organization_id", ORG],
        ["eq", "status", "open"],
        ["eq", "owner_user_id", GERENTE],
      ]),
    );
  });

  it("o cartão já é de quem recebe: nada muda", async () => {
    estado.lead = { id: LEAD_B, contact_id: CONTATO, status: "open", owner_user_id: VENDEDOR };
    const r = await post({ to_user_id: VENDEDOR, lead_id: LEAD_B });
    expect(r.body.data.cartao).toEqual({ lead_id: LEAD_B, passou: true, motivo: "ja_era_dele" });
    expect(estado.updates).toHaveLength(0);
  });

  it("lead de OUTRO contato ou FECHADO: recusa (a conversa transfere, o cartão não)", async () => {
    estado.lead = { id: LEAD_A, contact_id: OUTRO_CONTATO, status: "open", owner_user_id: GERENTE };
    expect((await post({ to_user_id: VENDEDOR, lead_id: LEAD_A })).body.data.cartao).toMatchObject({ passou: false, motivo: "outro_contato" });
    estado.lead = { id: LEAD_C, contact_id: CONTATO, status: "lost", owner_user_id: GERENTE };
    expect((await post({ to_user_id: VENDEDOR, lead_id: LEAD_C })).body.data.cartao).toMatchObject({ passou: false, motivo: "lead_fechado" });
    expect(estado.updates).toHaveLength(0);
  });

  it("o dono mudou no meio (ou a RLS não deixou): 0 linhas, passou false", async () => {
    estado.lead = { id: LEAD_A, contact_id: CONTATO, status: "open", owner_user_id: GERENTE };
    estado.updateDevolve = 0;
    expect((await post({ to_user_id: VENDEDOR, lead_id: LEAD_A })).body.data.cartao).toMatchObject({
      passou: false,
      motivo: "dono_mudou_ou_sem_permissao",
    });
  });

  it("pela Caixa de entrada (sem lead_id): só a conversa, como sempre (sem 'cartao' na resposta)", async () => {
    const r = await post({ to_user_id: VENDEDOR });
    expect(r.status).toBe(200);
    expect(r.body.data.cartao).toBeUndefined();
    expect(estado.updates).toHaveLength(0);
  });
});
