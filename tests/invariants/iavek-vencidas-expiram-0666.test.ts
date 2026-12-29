/**
 * ia.vek CRM-534 (0666): a ligação vencida sem registro e o aviso velho do sino expiram. A prova de sessão, no banco de verdade.
 *
 * fixtures/cenarios-0666.sql roda numa transação só, desfeita no fim (ROLLBACK):
 *  1. com a 0666 (a do baseline): todas as linhas OK (o prazo 0 desliga, o lote, a rodada de 3 e 7 dias, o que não expira);
 *  2. CONTROLE VERMELHO: o MESMO arquivo depois de fixtures/voltar-0666.sql (sem a função): falham as linhas do que devia
 *     expirar, e só elas; as do que NÃO expira seguem OK;
 *  3. a volta EXATA dos dados (fixtures/desfazer-0666.sql): tudo o que a rodada fechou volta ao estado de antes, pela marca.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const fixture = (nome: string) => readFileSync(join(__dirname, "fixtures", nome), "utf8");
const CENARIOS = fixture("cenarios-0666.sql");
const VOLTA = fixture("voltar-0666.sql");
const DESFAZER = fixture("desfazer-0666.sql");

type Linha = { cenario: string; ok: boolean };
const linhas = (saida: string): Linha[] =>
  saida
    .split("\n")
    .filter((l) => / \| (OK|FALHOU)$/.test(l))
    .map((l) => ({ cenario: l.split(" | ")[0] ?? "", ok: l.endsWith("| OK") }));

const O_QUE_EXPIRA = [
  "E1 prazo 0/0: contas",
  "E2 lote 1: contas",
  "E3 rodada 3/7: contas (o resto)",
  "E3 L3 vencida há 4 dias",
  "E3 L2 em andamento vencida há 4 dias",
  "E3 quente vencida há 10 dias",
  "E3 linhas do tempo, com o status de antes",
  "E3 aviso não lido de 8 dias",
  "E5 segunda rodada: contas",
];

// antes do desfazer: o que a rodada expirou (sem isso, desfazer o nada passaria sem provar coisa alguma)
const ANTES_DO_DESFAZER = `
select 'A ' || (select count(*) from public.crm_tasks where cancelada_motivo = 'expirou') || '/' ||
       (select count(*) from public.notificacoes where dados ? 'expirou');
`;
// depois da rodada e do desfazer: o estado de cada tarefa e aviso do cenário, e as linhas que sobraram
const DEPOIS_DO_DESFAZER = `
select 'D ' || string_agg(k || '=' || pg_temp.st(substr(k, 3)), ',' order by k) from ids where k like 't\\_%';
select 'S ' || string_agg(k || '=' || pg_temp.sino(substr(k, 3)), ',' order by k) from ids where k like 'n\\_%';
select 'L ' || count(*) from public.crm_lead_activities where metadata->>'origem' = 'expira_0666';
`;

describe("0666: a ligação vencida e o aviso velho do sino expiram (prova de sessão)", () => {
  let com: Linha[];
  let sem: Linha[];
  let volta: string[];
  beforeAll(() => {
    com = linhas(sql(`begin;\n${CENARIOS}\nrollback;`));
    sem = linhas(sql(`begin;\n${VOLTA}\n${CENARIOS}\nrollback;`));
    volta = sql(`begin;\n${CENARIOS}\n${ANTES_DO_DESFAZER}\n${DESFAZER}\n${DEPOIS_DO_DESFAZER}\nrollback;`)
      .split("\n")
      .filter((l) => /^(A|D|S|L) /.test(l));
  });

  it("com a 0666: as 15 linhas OK", () => {
    expect(com.filter((l) => !l.ok).map((l) => l.cenario)).toEqual([]);
    expect(com).toHaveLength(15);
  });

  it("CONTROLE VERMELHO: sem a função falham as linhas do que expira, e só elas", () => {
    expect(sem).toHaveLength(15);
    expect(sem.filter((l) => !l.ok).map((l) => l.cenario)).toEqual(O_QUE_EXPIRA);
  });

  it("a volta dos dados é exata: a rodada expirou 3 ligações e 1 aviso, e depois cada tarefa e aviso como antes, e nenhuma linha 'expira_0666' sobra", () => {
    expect(volta).toEqual([
      "A 3/1",
      "D t_cancelada_10d=cancelled,t_feita_10d=done,t_l2_4d_andamento=in_progress,t_l3_4d=pending,t_l4_2d=pending," +
        "t_org2_10d=pending,t_outra_10d=pending,t_quente_10d=pending,t_sem_lead_10d=pending,t_sem_prazo=pending",
      "S n_lido_20d=lida_antes,n_nl_6d=nao_lida,n_nl_8d=nao_lida,n_org2_nl_8d=nao_lida",
      "L 0",
    ]);
  });
});
