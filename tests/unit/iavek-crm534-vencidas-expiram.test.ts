/**
 * ia.vek CRM-534 (0666): a ligação vencida e o aviso velho do sino expiram. Aqui: os prazos do ambiente, o laço dos lotes e
 * o TEXTO da migration, da rota e do agendamento. O comportamento no banco é a prova de sessão
 * (tests/invariants/iavek-vencidas-expiram-0666.test.ts, com o controle vermelho e a volta exata).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { drenarLoja, LOTE_DA_EXPIRACAO, prazoDoAmbiente, TETO_DE_LOTES_POR_LOJA } from "@/lib/iavek/vencidas-expiram";

const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const semComentario = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
const MIG = ler("supabase/migrations/20261229170000_0666_iavek_vencidas_expiram.sql");
const CODIGO = semComentario(MIG);
const corpo = (sql: string, ultima = false) => {
  const marca = "create or replace function public.fn_iavek_expirar_vencidas(";
  const i = ultima ? sql.lastIndexOf(marca) : sql.indexOf(marca);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3);
};

describe("prazoDoAmbiente: vazio, 0 ou inválido = desligado", () => {
  it("o número de dias vale", () => {
    expect(prazoDoAmbiente("3")).toEqual({ dias: 3, invalido: false });
    expect(prazoDoAmbiente(" 7 ")).toEqual({ dias: 7, invalido: false });
    expect(prazoDoAmbiente("365")).toEqual({ dias: 365, invalido: false });
  });
  it("vazio e 0 desligam sem aviso", () => {
    for (const v of [undefined, null, "", "  ", "0"]) expect(prazoDoAmbiente(v)).toEqual({ dias: 0, invalido: false });
  });
  it("o que não é um inteiro de 1 a 365 desliga COM aviso", () => {
    for (const v of ["-3", "3.5", "3d", "três", "366", "00", "1e2"]) expect(prazoDoAmbiente(v)).toEqual({ dias: 0, invalido: true });
  });
});

describe("drenarLoja: lotes até drenar, com teto", () => {
  it("prazos desligados: nenhuma chamada", async () => {
    let n = 0;
    const t = await drenarLoja(async () => (n += 1), { ligacao: 0, sino: 0 });
    expect(n).toBe(0);
    expect(t).toEqual({ ligacoes: 0, linhas_do_tempo: 0, sino: 0, lotes: 0, tem_resto: false });
  });
  it("repete enquanto um lote vem cheio e soma tudo", async () => {
    const respostas = [
      { ligacoes: 2, linhas_do_tempo: 2, sino: 1 },
      { ligacoes: 2, linhas_do_tempo: 2, sino: 0 },
      { ligacoes: 1, linhas_do_tempo: 1, sino: 0 },
    ];
    let i = 0;
    const t = await drenarLoja(async () => respostas[i++], { ligacao: 3, sino: 7 }, 2);
    expect(t).toEqual({ ligacoes: 5, linhas_do_tempo: 5, sino: 1, lotes: 3, tem_resto: false });
  });
  it("o teto para a loja e avisa que sobrou", async () => {
    let n = 0;
    const t = await drenarLoja(async () => ((n += 1), { ligacoes: 2, linhas_do_tempo: 2, sino: 2 }), { ligacao: 3, sino: 7 }, 2, 3);
    expect(n).toBe(3);
    expect(t.tem_resto).toBe(true);
  });
  it("resposta estranha conta 0 e para; erro do banco sobe", async () => {
    expect((await drenarLoja(async () => null, { ligacao: 3, sino: 0 })).lotes).toBe(1);
    await expect(drenarLoja(async () => Promise.reject(new Error("x")), { ligacao: 3, sino: 0 })).rejects.toThrow("x");
  });
  it("o lote e o teto padrão", () => {
    expect(LOTE_DA_EXPIRACAO).toBe(500);
    expect(TETO_DE_LOTES_POR_LOJA).toBe(20);
  });
});

describe("0666: o texto da migration", () => {
  it("o manifest do CRM-534 (0666)", () => {
    expect(MIG.split("\n")[0]).toMatch(/^-- manifest: ia\.vek CRM-534 \(0666;/);
  });
  it("a ligação: só a da esteira, com lead, aberta e vencida há mais de N dias; cancela com o motivo 'expirou', nunca 'done'", () => {
    const b = corpo(CODIGO);
    expect(b).toContain("t.status in ('pending', 'in_progress')");
    expect(b).toContain("t.source_kind like 'ligacao:%'");
    expect(b).toContain("t.lead_id is not null");
    expect(b).toContain("t.due_date is not null");
    expect(b).toContain("t.due_date < now() - make_interval(days => p_ligacao_dias)");
    expect(b).toContain("cancelada_motivo = 'expirou'");
    expect(b).not.toMatch(/status\s*=\s*'done'/);
    expect(b).toContain("'status_antes', e.status_antes");
    expect(b).toContain("jsonb_build_object('origem', 'expira_0666')");
    expect(b).toContain("for update skip locked");
  });
  it("o sino: só o não lido, marcado e não apagado", () => {
    const b = corpo(CODIGO);
    expect(b).toContain("n.lida_em is null");
    expect(b).toContain("jsonb_build_object('expirou', true)");
    expect(b).not.toMatch(/delete from public\.notificacoes/i);
  });
  it("prazo 0 ou nulo desliga cada parte; o lote fica entre 1 e 5000", () => {
    const b = corpo(CODIGO);
    expect(b).toContain("if coalesce(p_ligacao_dias, 0) > 0 then");
    expect(b).toContain("if coalesce(p_sino_dias, 0) > 0 then");
    expect(b).toContain("least(greatest(coalesce(p_lote, 500), 1), 5000)");
  });
  it("só o servidor chama; nenhuma org fixa", () => {
    expect(CODIGO).toContain("revoke execute on function public.fn_iavek_expirar_vencidas(uuid, integer, integer, integer) from public, anon, authenticated;");
    expect(CODIGO).toContain("grant execute on function public.fn_iavek_expirar_vencidas(uuid, integer, integer, integer) to service_role;");
    expect(CODIGO).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(CODIGO).not.toMatch(/fenomenos/i);
  });
  it("o baseline termina com o mesmo corpo", () => {
    expect(corpo(semComentario(ler("supabase/baseline.sql")), true)).toBe(corpo(CODIGO));
  });
});

describe("0666: a rota e o agendamento", () => {
  const ROTA = ler("app/api/v1/cron/vencidas-expiram/route.ts");
  it("desligada responde antes de ler o banco", () => {
    const desligado = ROTA.indexOf("return ok({ desligado: true }");
    expect(desligado).toBeGreaterThan(0);
    expect(ROTA.indexOf("createAdminClient()", ROTA.indexOf("async function handle"))).toBeGreaterThan(desligado);
  });
  it("pula a loja parada, chama a função do banco e só audita quando expirou algo", () => {
    expect(ROTA).toContain("idsDeOrgsParadas(admin)");
    expect(ROTA).toContain('admin.rpc("fn_iavek_expirar_vencidas"');
    expect(ROTA).toContain("if (t.ligacoes + t.sino > 0)");
    expect(ROTA).toContain('action: "iavek.vencidas_expiradas"');
  });
  it("uma vez por dia, de madrugada em SP", () => {
    expect(ler("docker/scheduler/entrypoint.sh")).toContain("10 6 * * *|120|api/v1/cron/vencidas-expiram");
  });
  it("o ambiente de exemplo sai desligado", () => {
    const ex = ler(".env.example");
    expect(ex).toMatch(/^IAVEK_LIGACAO_EXPIRA_DIAS=$/m);
    expect(ex).toMatch(/^IAVEK_SINO_EXPIRA_DIAS=$/m);
  });
});
