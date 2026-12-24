/**
 * ia.vek economia de dados (c), desenho 3104248c: a assinatura LEVE do quadro (`GET /api/v1/pipelines/:id/board?so=assinatura`).
 *
 * O risco que a Lupa apontou: a assinatura tem de usar a MESMA sessão e os MESMOS filtros do quadro. Senão ela diverge
 * sempre (recarga inútil do quadro inteiro) ou nunca (quadro congelado). Aqui, nos 4 papéis (admin e gerente no quadro
 * da loja; SDR e vendedor na carteira, com o lado recortando as etapas), a assinatura da rota leve é IGUAL à assinatura
 * dos cartões que o quadro inteiro devolve, com o maior updated_at de propósito num lead que os filtros tiram (o
 * contato pessoal, o arquivado, o de outro dono, a etapa do outro lado). E a rota leve não lê os leads com `*`: conta
 * no banco (`head`, sem linhas) e lê 1 linha só com o updated_at; não toca nas leituras que completam o cartão.
 *
 * Controle VERMELHO: na base (b24a6a187) o `?so=assinatura` é ignorado e volta o quadro inteiro, sem `assinatura`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { assinaturaDosLeads } from "@/lib/kanban/assinatura-do-quadro";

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

type Linha = Record<string, unknown>;
const lead = (id: string, stage: string, dono: string, upd: string, extra: Linha = {}): Linha => ({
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
  updated_at: upd,
  created_at: "2026-12-01T00:00:00.000Z",
  source_metadata: { grande: "x".repeat(200) },
  ...extra,
});

// O maior updated_at de cada grupo mora num lead que os filtros TIRAM: uma assinatura sem filtro daria outro valor.
const TABELAS: Record<string, Linha[]> = {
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
    lead("l1", S_SDR, EU, "2026-12-24T01:00:00.000Z"),
    lead("l2", S_VEND, EU, "2026-12-24T02:00:00.000Z"),
    lead("l3", S_SDR, OUTRO, "2026-12-24T03:00:00.000Z"),
    lead("l4", S_VEND, OUTRO, "2026-12-24T04:00:00.000Z"),
    lead("l5", S_SDR, EU, "2026-12-24T09:00:00.000Z", { contact_id: PESSOAL }),
    lead("l6", S_VEND, EU, "2026-12-24T08:00:00.000Z", { status: "archived" }),
  ],
  contacts: [{ id: PESSOAL, organization_id: ORG, is_personal: true }],
};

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
  { nome: "admin", role: "admin", funcao: null, url: "", esperados: ["l1", "l2", "l3", "l4"] },
  { nome: "gerente", role: "manager", funcao: "gerente", url: "", esperados: ["l1", "l2", "l3", "l4"] },
  { nome: "SDR", role: "agent", funcao: "sdr", url: "escopo=carteira", esperados: ["l1"] },
  { nome: "vendedor", role: "agent", funcao: "vendedor", url: "escopo=carteira", esperados: ["l2"] },
] as const;

async function pedir(papel: (typeof PAPEIS)[number], so: boolean) {
  const sb = supabaseDeMentira(papel.funcao, papel.role);
  vi.mocked(createClient).mockResolvedValue(sb.cliente as never);
  vi.mocked(loadAuthUser).mockResolvedValue({
    id: EU,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG, role: papel.role }],
  } as never);
  const q = [papel.url, so ? "so=assinatura" : ""].filter(Boolean).join("&");
  const { GET } = await import("@/app/api/v1/pipelines/[id]/board/route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/p1/board${q ? `?${q}` : ""}`), {
    params: Promise.resolve({ id: "p1" }),
  });
  const corpo = (await res.json()) as { data: { assinatura?: string; leads?: Array<{ id: string; updated_at: string }> } };
  return { status: res.status, dado: corpo.data, lidas: sb.lidas };
}

beforeEach(() => vi.clearAllMocks());

describe("(c) a assinatura leve tem a MESMA sessão e os MESMOS filtros do quadro, nos 4 papéis", () => {
  for (const papel of PAPEIS) {
    it(`${papel.nome}: a assinatura da rota leve = a dos cartões do quadro inteiro`, async () => {
      const inteiro = await pedir(papel, false);
      expect(inteiro.status).toBe(200);
      expect((inteiro.dado.leads ?? []).map((l) => l.id).sort()).toEqual([...papel.esperados]);

      const leve = await pedir(papel, true);
      expect(leve.status).toBe(200);
      expect(leve.dado.assinatura).toBe(assinaturaDosLeads(inteiro.dado.leads));
      expect(leve.dado.leads).toBeUndefined();
    });
  }

  it("a rota leve não lê os leads com `*`: conta (head) e lê só o updated_at; nada das leituras do cartão", async () => {
    const leve = await pedir(PAPEIS[3], true);
    const dosLeads = leve.lidas.filter((l) => l.tabela === "crm_leads").map((l) => l.colunas);
    expect(dosLeads.sort()).toEqual(["id (head)", "updated_at"]);
    const tabelas = new Set(leve.lidas.map((l) => l.tabela));
    expect([...tabelas].sort()).toEqual(["contacts", "crm_leads", "crm_pipelines", "crm_stages", "user_organizations"]);
  });

  it("a rota leve devolve só a assinatura (bytes, não o quadro)", async () => {
    const leve = await pedir(PAPEIS[0], true);
    expect(Object.keys(leve.dado)).toEqual(["assinatura"]);
    expect(leve.dado.assinatura).toBe("4:2026-12-24T04:00:00.000Z");
  });
});
