/**
 * ia.vek CRM-560 (0663): a VOLTA deixa o banco como na 0652 (as 24 do sino, sem a função). A cópia em `fixtures/` tem o MESMO
 * conteúdo do voltar-0663.sql de operação. Banco só deste arquivo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const tipos = () =>
  [...sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'notificacoes_tipo_check';`).matchAll(/'([^']+)'::text/g)].map((m) => m[1]!);
// O check é um CONJUNTO: a ordem dos tipos no texto depende de qual migration o escreveu por último (a 77 grava a união com
// 'cliente_esperando' antes de 'proposta_enviada_pelo_vendedor'; a 0663, no fim). No Pack 1 (v1.9.78) o baseline traz a ordem da 77
// e a 0663 reaplicada traz a dela: mesmos 27 tipos, outra ordem (CI 49579466622). Por isso compara ordenado.
const ordenados = (l: string[]) => [...l].sort();
// ia.vek CRM-534 (0667): tipos que migrations DEPOIS da 0663 acrescentam ao check. A volta e a ida da 0663 gravam a lista
// FIXA dela (a fixture é cópia do voltar-0663.sql de operação e a migration já está em produção: nenhuma das duas se edita),
// então esses tipos saem nas duas. Na operação, isso quer dizer: voltar a 0663 com a 0667 no ar pede o voltar-0667 ANTES.
const DEPOIS_DA_0663 = ["ligacoes_expiradas_semana"];
const semOsDeDepois = (l: string[]) => l.filter((t) => !DEPOIS_DA_0663.includes(t));
const funcoes = () => Number(lastLine(sql(`select count(*) from pg_proc where proname = 'fn_iavek_avisar_cliente_esperando';`)));

describe("0663: ida e volta", () => {
  it("a volta tira a função, o tipo e os avisos dele; a ida de novo põe tudo, duas vezes sem erro", () => {
    const antes = tipos();
    expect(funcoes()).toBe(1);
    expect(antes).toContain("cliente_esperando");
    const U = "a5600663-0001-4000-8000-0000000000f1";
    const ORG = "a5600663-0000-4000-8000-0000000000f0";
    sql(`insert into auth.users (id, email) values ('${U}', 'c560v@invariant.test');
      insert into public.organizations (id, slug, legal_name, display_name) values ('${ORG}', 'c560-volta', 'Org volta 0663', 'V');
      insert into public.notificacoes (organization_id, user_id, tipo, dados) values ('${ORG}', '${U}', 'cliente_esperando', '{}'), ('${ORG}', '${U}', 'resposta_de_outro', '{}');`);
    sql(readFileSync(join(__dirname, "fixtures", "voltar-0663.sql"), "utf8"));
    expect(funcoes()).toBe(0);
    expect(ordenados(tipos())).toEqual(ordenados(semOsDeDepois(antes).filter((t) => t !== "cliente_esperando")));
    expect(lastLine(sql(`select string_agg(tipo, ',') from public.notificacoes where user_id = '${U}';`))).toBe("resposta_de_outro");
    const ida = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", "20261215000000_0663_iavek_cliente_esperando.sql"), "utf8");
    sql(ida);
    sql(ida);
    expect(funcoes()).toBe(1);
    expect(ordenados(tipos())).toEqual(ordenados(semOsDeDepois(antes)));
  });
});
