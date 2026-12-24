/**
 * ia.vek economia de dados (a1), desenho 3104248c: o quadro lê só as colunas que o cartão usa.
 *
 * O risco 1 do desenho: campo que o cartão ou um filtro usa e saiu do select some CALADO. As cercas:
 *   1. a resposta do quadro, nos 4 papéis, é a de antes (`*`) MENOS exatamente as colunas de FORA_DO_QUADRO, campo a
 *      campo (os derivados: dono, ação, score, conversa, marcadores, outro cartão, novo para você, iguais);
 *   2. a leitura dos leads pede SELECT_DO_QUADRO, não `*`;
 *   3. nenhuma tela do quadro (componentes, páginas, hooks e libs do quadro) lê uma coluna de FORA_DO_QUADRO.
 * Controle VERMELHO: na base (b24a6a187) o quadro lê `*` e devolve as colunas de fora.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAuthUser } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { COLUNAS_DO_QUADRO, FORA_DO_QUADRO, SELECT_DO_QUADRO } from "@/lib/kanban/colunas-do-quadro";

vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => false }));

const EU = "11111111-1111-4111-8111-111111111111";
const OUTRO = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";
const S_SDR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const S_VEND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

type Linha = Record<string, unknown>;
/** Um lead com TODAS as colunas de hoje preenchidas (as do quadro e as de fora). */
const lead = (id: string, stage: string, dono: string): Linha => ({
  id,
  organization_id: ORG,
  pipeline_id: "p1",
  stage_id: stage,
  contact_id: null,
  title: `negócio ${id}`,
  description: "descrição",
  status: "open",
  lost_reason: null,
  won_reason: null,
  position_in_stage: 1000,
  value_cents: 12_345_00,
  currency: "BRL",
  owner_user_id: dono,
  owner_kind: "user",
  owner_agent_id: null,
  sdr_user_id: OUTRO,
  assigned_at: "2026-12-20T00:00:00.000Z",
  last_activity_at: "2026-12-23T00:00:00.000Z",
  stage_changed_at: "2026-12-22T00:00:00.000Z",
  expected_close_date: "2026-12-31",
  closed_at: null,
  source: "manual",
  custom_fields: { carro: "x" },
  tags: ["quente"],
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-24T01:00:00.000Z",
  source_metadata: { crm615_passagem: { turma: 1 }, grande: "x".repeat(2_000) },
  external_id: "ext-1",
  created_by_user_id: OUTRO,
  retomado_de_lead_id: null,
  preco_estoque_na_venda_cents: null,
  esteira_passou_em: "2026-12-21T00:00:00.000Z",
  lost_from_stage_id: null,
  compra_futura_mes: null,
  compra_futura_tarefa_em: null,
  compra_futura_vendedor_id: null,
});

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
  crm_leads: [lead("l1", S_SDR, EU), lead("l2", S_VEND, EU), lead("l3", S_SDR, OUTRO), lead("l4", S_VEND, OUTRO)],
};

/**
 * Um PostgREST de mentira que FILTRA de verdade (eq, neq, in, is, o `or` do contato pessoal, order, limit, range,
 * count/head, e a projeção das colunas pedidas) e anota o que foi lido. O `or` só entende a forma que a rota usa; outra forma = erro, não silêncio.
 */
function supabaseDeMentira(funcao: string | null, role: string, projetar: boolean) {
  const lidas: Array<{ tabela: string; colunas: string }> = [];
  const vinculos: Linha[] = [{ organization_id: ORG, user_id: EU, role, revoked_at: null, interface_settings: { funcao } }];
  const from = (tabela: string) => {
    let linhas: Linha[] = tabela === "user_organizations" ? vinculos : [...(TABELAS[tabela] ?? [])];
    let um = false;
    let soContagem = false;
    let pedidas: string[] | null = null;
    const b: Record<string, unknown> = {};
    const filtro = (f: (l: Linha) => boolean) => {
      linhas = linhas.filter(f);
      return b;
    };
    Object.assign(b, {
      select: (colunas = "*", opcoes?: { count?: string; head?: boolean }) => {
        lidas.push({ tabela, colunas: opcoes?.head ? `${colunas} (head)` : colunas });
        soContagem = !!opcoes?.head;
        // `projetar` = o PostgREST de verdade (só as colunas pedidas); sem ele, o `*` de antes.
        // A projeção vale no FIM (depois dos filtros), como no banco.
        if (projetar && colunas !== "*" && !soContagem) pedidas = colunas.split(",").map((c) => c.trim());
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
          data: (() => {
            const p = pedidas;
            const vistas = p ? linhas.map((l) => Object.fromEntries(p.filter((c) => c in l).map((c) => [c, l[c]]))) : linhas;
            return soContagem ? null : um ? (vistas[0] ?? null) : vistas;
          })(),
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
  { nome: "admin", role: "admin", funcao: null, url: "" },
  { nome: "gerente", role: "manager", funcao: "gerente", url: "" },
  { nome: "SDR", role: "agent", funcao: "sdr", url: "?escopo=carteira" },
  { nome: "vendedor", role: "agent", funcao: "vendedor", url: "?escopo=carteira" },
] as const;

async function quadro(papel: (typeof PAPEIS)[number], projetar: boolean) {
  const sb = supabaseDeMentira(papel.funcao, papel.role, projetar);
  vi.mocked(createClient).mockResolvedValue(sb.cliente as never);
  vi.mocked(loadAuthUser).mockResolvedValue({
    id: EU,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG, role: papel.role }],
  } as never);
  const { GET } = await import("@/app/api/v1/pipelines/[id]/board/route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/pipelines/p1/board${papel.url}`), {
    params: Promise.resolve({ id: "p1" }),
  });
  expect(res.status).toBe(200);
  const corpo = (await res.json()) as { data: { leads: Linha[] } };
  return { leads: corpo.data.leads, lidas: sb.lidas };
}

beforeEach(() => vi.clearAllMocks());

describe("(a1) o quadro lê só as colunas do cartão", () => {
  it("as duas listas não se cruzam, e as de fora não incluem nada que o servidor do quadro usa", () => {
    const dentro = new Set<string>(COLUNAS_DO_QUADRO);
    for (const c of FORA_DO_QUADRO) expect(dentro.has(c), c).toBe(false);
    for (const c of ["id", "organization_id", "pipeline_id", "stage_id", "contact_id", "status", "owner_user_id",
      "owner_kind", "owner_agent_id", "assigned_at", "last_activity_at", "created_at", "updated_at", "sdr_user_id"]) {
      expect(dentro.has(c), c).toBe(true);
    }
  });

  for (const papel of PAPEIS) {
    it(`${papel.nome}: a resposta é a de antes MENOS exatamente as colunas de fora`, async () => {
      const antes = await quadro(papel, false);
      const depois = await quadro(papel, true);
      expect(depois.leads.length).toBeGreaterThan(0);
      expect(depois.leads.length).toBe(antes.leads.length);
      for (let i = 0; i < antes.leads.length; i++) {
        const esperado = { ...antes.leads[i] };
        for (const c of FORA_DO_QUADRO) delete esperado[c];
        expect(depois.leads[i]).toEqual(esperado);
        for (const c of FORA_DO_QUADRO) expect(depois.leads[i], c).not.toHaveProperty(c);
        for (const c of COLUNAS_DO_QUADRO) expect(depois.leads[i], c).toHaveProperty(c);
      }
    });
  }

  it("a leitura dos leads pede a lista, não `*`", async () => {
    const r = await quadro(PAPEIS[0], true);
    const dosLeads = r.lidas.filter((l) => l.tabela === "crm_leads").map((l) => l.colunas);
    expect(dosLeads.length).toBeGreaterThan(0);
    for (const c of dosLeads) expect(c).toBe(SELECT_DO_QUADRO);
  });
});

/** Os arquivos .ts/.tsx (sem testes) de uma pasta, recursivo. */
function arquivos(pasta: string): string[] {
  const saida: string[] = [];
  for (const nome of readdirSync(pasta)) {
    const p = join(pasta, nome);
    if (statSync(p).isDirectory()) saida.push(...arquivos(p));
    else if (/\.tsx?$/.test(nome) && !/\.test\./.test(nome)) saida.push(p);
  }
  return saida;
}
const semComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("(a1) nenhuma tela do quadro lê uma coluna de fora", () => {
  const PASTAS = ["components/kanban", "app/app/pipeline", "app/app/pipelines", "hooks/kanban", "lib/kanban"];
  const TELAS_IAVEK_DO_QUADRO = ["components/iavek/CartaoIavek.tsx", "lib/iavek/ordem-do-quadro.ts"];
  const fontes = [...PASTAS.flatMap(arquivos), ...TELAS_IAVEK_DO_QUADRO].filter((f) => f !== "lib/kanban/colunas-do-quadro.ts");
  it("as pastas existem e têm código", () => {
    expect(fontes.length).toBeGreaterThan(20);
  });
  for (const c of FORA_DO_QUADRO) {
    it(`${c}: nenhuma leitura`, () => {
      // Escrever (o move grava compra_futura_mes) não é ler: só o acesso de LEITURA no objeto (`x.col`, `x?.col`, `x["col"]`).
      const leitura = new RegExp(`[\\w\\)\\]]\\??\\.${c}\\b|\\[["']${c}["']\\]`);
      const quem = fontes.filter((f) => leitura.test(semComentarios(readFileSync(f, "utf8"))));
      expect(quem).toEqual([]);
    });
  }
});
