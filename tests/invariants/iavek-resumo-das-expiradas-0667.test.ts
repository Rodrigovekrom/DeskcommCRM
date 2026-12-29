/**
 * ia.vek CRM-534 (0667): o resumo semanal à gerência das ligações que expiraram. A prova de sessão, no banco de verdade.
 *
 * fixtures/cenarios-0667.sql roda numa transação só, desfeita no fim (ROLLBACK), e as expiradas nascem pela PRÓPRIA 0666:
 *  1. com a 0667 (a do baseline): todas as linhas OK, inclusive 'sem expiradas na semana = sem aviso' (Maestro 164310);
 *  2. CONTROLE VERMELHO: o MESMO arquivo depois de fixtures/voltar-0667.sql (sem a função e sem o tipo): falham as linhas
 *     do aviso, e só elas; as de 'ninguém recebe' e a da 0666 seguem OK.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const fixture = (nome: string) => readFileSync(join(__dirname, "fixtures", nome), "utf8");
const CENARIOS = fixture("cenarios-0667.sql");
const VOLTA = fixture("voltar-0667.sql");

type Linha = { cenario: string; ok: boolean };
const linhas = (saida: string): Linha[] =>
  saida
    .split("\n")
    .filter((l) => / \| (OK|FALHOU)$/.test(l))
    .map((l) => ({ cenario: l.split(" | ")[0] ?? "", ok: l.endsWith("| OK") }));

describe("0667: o resumo semanal à gerência (prova de sessão)", () => {
  let com: Linha[];
  let sem: Linha[];
  beforeAll(() => {
    com = linhas(sql(`begin;\n${CENARIOS}\nrollback;`));
    sem = linhas(sql(`begin;\n${VOLTA}\n${CENARIOS}\nrollback;`));
  });

  it("com a 0667: as 8 linhas OK", () => {
    expect(com.filter((l) => !l.ok).map((l) => l.cenario)).toEqual([]);
    expect(com).toHaveLength(8);
  });

  it("CONTROLE VERMELHO: sem a 0667 falham só as linhas do aviso", () => {
    expect(sem).toHaveLength(8);
    expect(sem.filter((l) => !l.ok).map((l) => l.cenario)).toEqual([
      "R4 loja 1: 2 expiradas, 2 avisos (gerente e apoio)",
      "R4 loja 1: quem recebeu e a contagem (nem vendedor nem admin)",
      "R5 a mesma semana de novo não repete",
      "R6 loja 3 sem gerente: vai ao admin, não ao vendedor",
    ]);
  });
});
