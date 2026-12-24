/**
 * ia.vek economia de dados (a2), desenho 3104248c: SÓ os cartões que mudaram (`GET /api/v1/pipelines/:id/board?ids=...`).
 *
 * As regras do desenho para a rota nova:
 *   - a MESMA sessão (RLS) e os MESMOS filtros do quadro: lado e etapas visíveis, contato pessoal, carteira, arquivado.
 *     Nos 4 papéis (admin e gerente no quadro da loja; SDR e vendedor na carteira), pedir TODOS os ids devolve
 *     exatamente os cartões que o quadro inteiro devolve, campo a campo (as mesmas leituras que completam o cartão);
 *   - o id que SAI DA VISTA não volta: o de outro dono, o da etapa do outro lado, o do contato pessoal, o arquivado;
 *     e a PASSAGEM (o dono A passa o lead para B): a carteira de A, pedindo aquele id, não o recebe mais;
 *   - nunca o cliente de serviço numa leitura de lead (a 0659 pela sessão);
 *   - até 50 ids, só uuid; fora disso 422 (nunca o quadro inteiro no lugar).
 *
 * Controle VERMELHO: na base (1891b2fc4) o `?ids=` é ignorado e volta o quadro INTEIRO (todos os cartões da vista).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => false }));

const EU = "11111111-1111-4111-8111-111111111111";
const OUTRO = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";
const S_SDR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const S_VEND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const PESSOAL = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const L = (n: number) => `dddddddd-dddd-4ddd-8ddd-ddddddddddd${n}`;

type Linha = Record<string, unknown>;
const lead = (id: string, stage: string, dono: string, extra: Linha = {}): Linha => ({
  id,
  pipeline_id: "p1",
  organization_id: ORG,
  stage_id: stage,
  owner_user_id: dono,
  owner_kind: "user",
  contact_id: null,
  status: "open",
  position_in_stage: 0,
  title: id,
  updated_at: "2026-12-24T01:00:00.000Z",
  created_at: "2026-12-01T00:00:00.000Z",
  source_metadata: { grande: "x".repeat(200) },
  ...extra,
});

let TABELAS: Record<string, Linha[]>;
function tabelasDeHoje(): Record<string, Linha[]> {
  return {
    crm_pipelines: [
      {
        id: "p1",
        organization_id: ORG,
        name: "Funil",
        is_default: true,
        settings: { iavek_lados: { [S_SDR]: "sdr", [S_VEND]: "vendedor" } },
      },
    ],
    crm_stages: [
      { id: S_SDR, pipeline_id: "p1", name: "Novo", position: 0, is_archived: false },
      { id: S_VEND, pipeline_id: "p1", name: "Negociação", position: 1, is_archived: false },
    ],
    crm_leads: [
      lead(L(1), S_SDR, EU),
      lead(L(2), S_VEND, EU),
      lead(L(3), S_SDR, OUTRO),
      lead(L(4), S_VEND, OUTRO),
      lead(L(5), S_SDR, EU, { contact_id: PESSOAL }),
      lead(L(6), S_VEND, EU, { status: "archived" }),
    ],
    contacts: [{ id: PESSOAL, organization_id: ORG, is_personal: true }],
  };
}
const TODOS = [1, 2, 3, 4, 5, 6].map(L);

/**
 * Um PostgREST de mentira que FILTRA de verdade (eq, neq, in, is, o `or` do contato pessoal, order, limit, range,
 * count/head) e anota o que foi lido. O `or` só entende a forma que a rota usa; outra forma = erro, não silêncio.
 */
function supabaseDeMentira(funcao: string | null, role: string) {
  const lidas: Array<{ tabela: string; colunas: string }> = [];
  const vinculos: Linha[] = [{ organization_id: ORG, user_id: EU, role, revoked_at: null, interface_settings: { funcao } }];
  const from = (tabela: string) => {
    let linhas: Linha[] = tabela === "user_organizations" ? vinculos : [...(TABELAS[tabela] ?? [])];
    let um = false;
    let soContagem = false;
    const b: Record<string, unknown> = {};
    const filtro = (f: (l: Linha) => boolean) => {
      linhas = linhas.filter(f);
      return b;
    };
    Object.assign(b, {
      select: (colunas = "*", opcoes?: { count?: string; head?: boolean }) => {
        lidas.push({ tabela, colunas: opcoes?.head ? `${colunas} (head)` : colunas });
        soContagem = !!opcoes?.head;
        return b;
      },
      eq: (c: string, v: unknown) => filtro((l) => l[c] === v),
      neq: (c: string, v: unknown) => filtro((l) => l[c] !== v),
      in: (c: string, vs: unknown[]) => filtro((l) => vs.includes(l[c])),
      is: (c: string, v: unknown) => filtro((l) => (l[c] ?? null) === v),
      not: () => b,
      or: (expr: string) => {
        if (tabela !== "crm_leads") return b;
        const m = /^contact_id\.is\.null,contact_id\.not\.in\.\(([^)]*)\)$/.exec(expr);
        if (!m) throw new Error(`or que o dublê não entende: ${expr}`);
        const fora = (m[1] ?? "").split(",");
        return filtro((l) => l.contact_id === null || !fora.includes(String(l.contact_id)));
      },
      gte: () => b,
      lte: () => b,
      gt: () => b,
      lt: () => b,
      filter: () => b,
      contains: () => b,
      order: (c: string, o?: { ascending?: boolean }) => {
        if (o?.ascending === false) linhas = [...linhas].sort((x, y) => String(y[c] ?? "").localeCompare(String(x[c] ?? "")));
        return b;
      },
      limit: (n: number) => {
        linhas = linhas.slice(0, n);
        return b;
      },
      range: (de: number, ate: number) => {
        linhas = linhas.slice(de, ate + 1);
        return b;
      },
      maybeSingle: () => {
        um = true;
        return b;
      },
      single: () => {
        um = true;
        return b;
      },
      then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
        Promise.resolve({
          data: soContagem ? null : um ? (linhas[0] ?? null) : linhas,
          error: null,
          count: linhas.length,
        }).then(ok, erro),
    });
    return b;
  };
  return {
    lidas,
    cliente: {
      auth: { getUser: async () => ({ data: { user: { id: EU } }, error: null }) },
      from,
      rpc: async () => ({ data: null, error: null }),
    },
  };
}

const PAPEIS = [
  { nome: "admin", role: "admin", funcao: null, url: "", esperados: [L(1), L(2), L(3), L(4)] },
  { nome: "gerente", role: "manager", funcao: "gerente", url: "", esperados: [L(1), L(2), L(3), L(4)] },
  { nome: "SDR", role: "agent", funcao: "sdr", url: "escopo=carteira", esperados: [L(1)] },
  { nome: "vendedor", role: "agent", funcao: "vendedor", url: "escopo=carteira", esperados: [L(2)] },
] as const;

async function pedir(papel: (typeof PAPEIS)[number], extra: string) {
  const sb = supabaseDeMentira(papel.funcao, papel.role);
  vi.mocked(createClient).mockResolvedValue(sb.cliente as never);
  vi.mocked(loadAuthUser).mockResolvedValue({
    id: EU,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG, role: papel.role }],
  } as never);
  const q = [papel.url, extra].filter(Boolean).join("&");
  const { GET } = await import("@/app/api/v1/pipelines/[id]/board/route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/p1/board${q ? `?${q}` : ""}`), {
    params: Promise.resolve({ id: "p1" }),
  });
  const corpo = (await res.json()) as { data?: { leads?: Array<Record<string, unknown> & { id: string }>; stages?: unknown[] } };
  return { status: res.status, dado: corpo.data, lidas: sb.lidas };
}
const ids = (dado: { leads?: Array<{ id: string }> } | undefined) => (dado?.leads ?? []).map((l) => l.id).sort();

beforeEach(() => {
  vi.clearAllMocks();
  TABELAS = tabelasDeHoje();
});

describe("(a2) os cartões pedidos têm a MESMA sessão, os MESMOS filtros e o MESMO formato do quadro, nos 4 papéis", () => {
  for (const papel of PAPEIS) {
    it(`${papel.nome}: pedir os 6 ids devolve só os da vista, iguais aos do quadro inteiro, campo a campo`, async () => {
      const inteiro = await pedir(papel, "");
      expect(inteiro.status).toBe(200);
      expect(ids(inteiro.dado)).toEqual([...papel.esperados]);

      const cartoes = await pedir(papel, `ids=${TODOS.join(",")}`);
      expect(cartoes.status).toBe(200);
      expect(ids(cartoes.dado)).toEqual([...papel.esperados]);
      const porId = new Map((inteiro.dado?.leads ?? []).map((l) => [l.id, l] as const));
      for (const c of cartoes.dado?.leads ?? []) expect(c).toEqual(porId.get(c.id));
      expect(cartoes.dado?.stages).toEqual(inteiro.dado?.stages);
    });

    it(`${papel.nome}: os que saem da vista (outro dono, outro lado, pessoal, arquivado) não voltam`, async () => {
      const fora = TODOS.filter((id) => !(papel.esperados as readonly string[]).includes(id));
      const cartoes = await pedir(papel, `ids=${fora.join(",")}`);
      expect(cartoes.status).toBe(200);
      expect(ids(cartoes.dado)).toEqual([]);
    });
  }

  it("pede SÓ os ids: 1 id = 1 cartão (CONTROLE VERMELHO na base: o ?ids= era ignorado e vinha o quadro inteiro)", async () => {
    const cartoes = await pedir(PAPEIS[0], `ids=${L(3)}`);
    expect(cartoes.status).toBe(200);
    expect(ids(cartoes.dado)).toEqual([L(3)]);
  });

  it("a PASSAGEM: o vendedor passa o lead para outro dono; a carteira dele, pedindo aquele id, não o recebe mais", async () => {
    const vend = PAPEIS[3];
    const antes = await pedir(vend, `ids=${L(2)}`);
    expect(ids(antes.dado)).toEqual([L(2)]);
    const l2 = TABELAS.crm_leads!.find((l) => l.id === L(2))!;
    l2.owner_user_id = OUTRO;
    l2.updated_at = "2026-12-24T05:00:00.000Z";
    const depois = await pedir(vend, `ids=${L(2)}`);
    expect(depois.status).toBe(200);
    expect(ids(depois.dado)).toEqual([]);
    // e quem gerencia a loja continua vendo, com o dono novo
    const gerente = await pedir(PAPEIS[1], `ids=${L(2)}`);
    expect((gerente.dado?.leads ?? [])[0]?.owner_user_id).toBe(OUTRO);
  });

  it("a leitura dos leads é a do quadro (as mesmas colunas, sem `*`), pela sessão; nunca o cliente de serviço", async () => {
    const { SELECT_DO_QUADRO } = await import("@/lib/kanban/colunas-do-quadro");
    const cartoes = await pedir(PAPEIS[3], `ids=${L(2)}`);
    const dosLeads = cartoes.lidas.filter((l) => l.tabela === "crm_leads").map((l) => l.colunas);
    expect(dosLeads).toContain(SELECT_DO_QUADRO);
    expect(dosLeads).not.toContain("*");
    expect(createAdminClient).not.toHaveBeenCalled();
    expect((cartoes.dado?.leads ?? [])[0]).not.toHaveProperty("source_metadata");
  });

  it("fora do contrato = 422, nunca o quadro inteiro no lugar: vazio, id que não é uuid, 51 ids, junto com a assinatura", async () => {
    const muitos = Array.from({ length: 51 }, (_, i) => `eeeeeeee-eeee-4eee-8eee-${String(i).padStart(12, "0")}`);
    for (const extra of ["ids=", `ids=${L(1)},nao-e-uuid`, `ids=${muitos.join(",")}`, `ids=${L(1)}&so=assinatura`]) {
      const r = await pedir(PAPEIS[0], extra);
      expect(r.status, extra).toBe(422);
      expect(r.dado).toBeUndefined();
    }
    const cinquenta = await pedir(PAPEIS[0], `ids=${muitos.slice(0, 50).join(",")}`);
    expect(cinquenta.status).toBe(200);
  });
});
