/**
 * ia.vek v1.9.69b (03/12, achado do --provar-volta): a PRODUÇÃO tem a 0581 do UPSTREAM (desfecho_do_negocio_so_nasce_do_negocio,
 * commit 79f75e2b0): o emit_event recusa (42501) lead.won/lost/reopened/assigned vindos de SESSÃO, e o gatilho do lead só
 * passa porque se anuncia com `deskcomm.desfecho_pelo_negocio`. A 0653 reescreve esse gatilho: tem de MANTER o sinal (e
 * devolvê-lo no fim), e o retorno cedo do sinal administrativo (iavek.mudanca_administrativa) vem ANTES de ligá-lo.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const MIG = "supabase/migrations/20261203100000_0653_iavek_cartao_unico.sql";

function corpo(sql: string): string {
  const m = /create or replace function public\.fn_emit_event_on_lead_change\(\)[\s\S]*?as \$\$([\s\S]*?)\$\$;/.exec(sql);
  if (!m?.[1]) throw new Error("não achei a fn_emit_event_on_lead_change");
  return m[1];
}

describe("0653: a fn_emit_event_on_lead_change mantém o sinal da 0581 do upstream", () => {
  const c = corpo(readFileSync(MIG, "utf8"));

  it("liga o sinal deskcomm.desfecho_pelo_negocio e o devolve ao valor anterior antes do return", () => {
    const liga = c.indexOf("perform set_config('deskcomm.desfecho_pelo_negocio', 'on', true)");
    const devolve = c.indexOf("perform set_config('deskcomm.desfecho_pelo_negocio', coalesce(v_antes, ''), true)");
    const primeiroLog = c.indexOf("fn_log_event");
    expect(liga).toBeGreaterThan(-1);
    expect(devolve).toBeGreaterThan(liga);
    expect(primeiroLog).toBeGreaterThan(liga);
    expect(c.lastIndexOf("fn_log_event")).toBeLessThan(devolve);
  });

  it("o retorno cedo do sinal administrativo vem ANTES de ligar o sinal (não deixa a chave ligada)", () => {
    const adm = c.indexOf("current_setting('iavek.mudanca_administrativa', true)");
    const liga = c.indexOf("perform set_config('deskcomm.desfecho_pelo_negocio', 'on', true)");
    expect(adm).toBeGreaterThan(-1);
    expect(adm).toBeLessThan(liga);
  });

  it("o baseline.sql termina com o MESMO corpo (o self-host aplica o último)", () => {
    const base = readFileSync("supabase/baseline.sql", "utf8");
    const todos = [...base.matchAll(/create or replace function public\.fn_emit_event_on_lead_change\(\)[\s\S]*?as \$\$([\s\S]*?)\$\$;/g)];
    const ultimo = todos.at(-1)?.[1];
    expect(ultimo).toBe(c);
  });
});
