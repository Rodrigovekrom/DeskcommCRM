/**
 * ia.vek CRM-534 (0667): o resumo semanal à gerência das ligações que expiraram. Aqui: a janela, o TEXTO da migration, da
 * rota, do sino e do agendamento. O comportamento no banco é a prova de sessão
 * (tests/invariants/iavek-resumo-das-expiradas-0667.test.ts, com o controle vermelho).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { janelaDaSemana } from "@/lib/iavek/vencidas-expiram";

const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const semComentario = (s: string) =>
  s
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("--"))
    .join("\n");
const MIG = ler("supabase/migrations/20261229180000_0667_iavek_resumo_semanal_das_expiradas.sql");
const CODIGO = semComentario(MIG);
const TIPOS_0663 = [...ler("supabase/migrations/20261215000000_0663_iavek_cliente_esperando.sql").matchAll(/^\s+'([a-z_]+)',?$/gm)].map((m) => m[1]);
const corpo = (sql: string, ultima = false) => {
  const marca = "create or replace function public.fn_iavek_resumo_das_expiradas(";
  const i = ultima ? sql.lastIndexOf(marca) : sql.indexOf(marca);
  expect(i).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3);
};

describe("janelaDaSemana: os 7 dias (UTC) antes do dia da rodada", () => {
  it("segunda de manhã cobre a semana anterior inteira", () => {
    expect(janelaDaSemana(new Date("2027-01-04T11:00:00Z"))).toEqual({ desde: "2026-12-28T00:00:00.000Z", ate: "2027-01-04T00:00:00.000Z" });
  });
  it("a mesma segunda, em qualquer hora, dá a mesma janela (a função não repete o aviso)", () => {
    expect(janelaDaSemana(new Date("2027-01-04T00:00:00Z"))).toEqual(janelaDaSemana(new Date("2027-01-04T23:59:59Z")));
  });
});

describe("0667: o texto da migration", () => {
  it("o manifest do CRM-534 (0667)", () => {
    expect(MIG.split("\n")[0]).toMatch(/^-- manifest: ia\.vek CRM-534 \(0667;/);
  });
  it("o check do sino é a lista inteira da 0663 + o tipo novo (nenhum tipo de outro pacote cai)", () => {
    const i = CODIGO.indexOf("add constraint notificacoes_tipo_check check (tipo in (");
    const lista = [...CODIGO.slice(i, CODIGO.indexOf("));", i)).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(TIPOS_0663.length).toBeGreaterThan(20);
    expect(lista).toEqual([...TIPOS_0663, "ligacoes_expiradas_semana"]);
  });
  it("conta só as linhas da 0666 na janela; sem expiradas, nenhum aviso; não repete a semana", () => {
    const b = corpo(CODIGO);
    expect(b).toContain("a.metadata->>'origem' = 'expira_0666'");
    expect(b).toContain("a.performed_at >= p_desde and a.performed_at < p_ate");
    expect(b).toMatch(/if v_n = 0 then\s*\n\s*return jsonb_build_object\('expiradas', 0, 'avisos', 0\);/);
    expect(b).toContain("(n.dados->>'semana_de')::timestamptz = p_desde");
  });
  it("a gerência é a régua da 0663", () => {
    const b = corpo(CODIGO);
    expect(b).toContain("uo.interface_settings->>'funcao' in ('gerente', 'apoio')");
    expect(b).toContain("coalesce(uo.interface_settings->>'funcao', '') not in ('sdr', 'sdr_followup', 'suporte', 'vendedor', 'analista_ficha')");
  });
  it("só o servidor chama; nenhuma org fixa; o baseline tem o mesmo corpo", () => {
    expect(CODIGO).toContain("revoke execute on function public.fn_iavek_resumo_das_expiradas(uuid, timestamptz, timestamptz) from public, anon, authenticated;");
    expect(CODIGO).toContain("grant execute on function public.fn_iavek_resumo_das_expiradas(uuid, timestamptz, timestamptz) to service_role;");
    expect(CODIGO).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(corpo(semComentario(ler("supabase/baseline.sql")), true)).toBe(corpo(CODIGO));
  });
});

describe("0667: a rota, o sino e o agendamento", () => {
  it("a rota pula a loja parada, chama a função com a janela e só audita quando avisou", () => {
    const r = ler("app/api/v1/cron/vencidas-resumo-semanal/route.ts");
    expect(r).toContain("janelaDaSemana(new Date())");
    expect(r).toContain("idsDeOrgsParadas(admin)");
    expect(r).toContain('admin.rpc("fn_iavek_resumo_das_expiradas"');
    expect(r).toContain("if (n > 0)");
    expect(r).not.toMatch(/enviarPush/);
  });
  it("o sino fala a contagem, no singular e no plural, com tradução", () => {
    const s = ler("components/shell/SinoPessoal.tsx");
    expect(s).toContain('case "ligacoes_expiradas_semana":');
    const en = JSON.parse(ler("lib/i18n/traducoes/en.json")) as Record<string, string>;
    expect(en["1 ligação expirou sem registro na semana passada"]).toBeTruthy();
    expect(en["{n} ligações expiraram sem registro na semana passada"]).toContain("{n}");
  });
  it("segunda de manhã", () => {
    expect(ler("docker/scheduler/entrypoint.sh")).toContain("0 11 * * 1|60|api/v1/cron/vencidas-resumo-semanal");
  });
});
