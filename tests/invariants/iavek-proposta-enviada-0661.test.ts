/**
 * ia.vek CRM-440 (0661): o sino aceita 'proposta_enviada_pelo_vendedor', e a VOLTA (cópia com o MESMO md5 do
 * voltar-0661.sql de operação) tira o tipo e os avisos dele, sem tocar nos outros. Banco só deste arquivo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const ORG = "a5440661-0000-4000-8000-0000000000f0";
const GERENTE = "a5440661-0001-4000-8000-0000000000f1";
const NOVO = "proposta_enviada_pelo_vendedor";

function check(): string {
  return sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'notificacoes_tipo_check';`);
}
function avisos(tipo: string): number {
  const r = sql(`select count(*) from public.notificacoes where organization_id = '${ORG}' and tipo = '${tipo}';`);
  return Number(r.split("\n").pop());
}
function gravar(tipo: string): void {
  sql(`insert into public.notificacoes (organization_id, user_id, tipo, dados) values ('${ORG}', '${GERENTE}', '${tipo}', '{}');`);
}

beforeAll(() => {
  sql(`insert into auth.users (id, email) values ('${GERENTE}', 'c440@invariant.test') on conflict do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'c440', 'Org 0661', 'C')
      on conflict do nothing;`);
});

describe("0661: o aviso da proposta enviada pelo vendedor", () => {
  it("o tipo novo entra; um tipo inventado segue recusado", () => {
    gravar(NOVO);
    gravar("proposta_aprovada");
    expect(avisos(NOVO)).toBe(1);
    expect(() => gravar("tipo_que_nao_existe")).toThrow();
  });

  it("a volta tira o tipo e só os avisos dele", () => {
    sql(readFileSync(join(__dirname, "fixtures", "voltar-0661.sql"), "utf8"));
    expect(check()).not.toContain(NOVO);
    expect(check()).toContain("resposta_de_outro");
    expect(avisos(NOVO)).toBe(0);
    expect(avisos("proposta_aprovada")).toBe(1);
    expect(() => gravar(NOVO)).toThrow();
  });
});
