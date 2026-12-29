/**
 * ia.vek CRM-588 (0665): no Follow-up também o cartão leva a conversa ao DONO DO CARTÃO. A prova de sessão, no banco de verdade.
 *
 * fixtures/cenarios-0665.sql roda numa transação só, desfeita no fim (ROLLBACK), duas vezes:
 *  1. com a 0665 (a do baseline): todas as linhas OK;
 *  2. CONTROLE VERMELHO (Maestro 153139, trava a): o MESMO arquivo depois de fixtures/voltar-0665.sql (o corpo da 0657, com a
 *     exceção do Follow-up). Os casos do Follow-up TÊM de falhar, e só eles; os que a 0665 não muda seguem OK.
 * E a trava b (o novo dono x a etapa que ele enxerga): as linhas VIS levam o dono do cartão, a função, a etapa e o funil, e a
 * regra é a da tela (lib/iavek/lados-do-funil.ts, a mesma do quadro). Onde o dono não vê a etapa, o teste diz qual caso é.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { etapasDoLado, ladoDaFuncao, lerLados } from "@/lib/iavek/lados-do-funil";

import { sql } from "./gov-helpers";

const fixture = (nome: string) => readFileSync(join(__dirname, "fixtures", nome), "utf8");
const CENARIOS = fixture("cenarios-0665.sql");
const VOLTA = fixture("voltar-0665.sql");

type Linha = { cenario: string; ok: boolean };
type Vis = { caso: string; dono: string; funcao: string; etapa: string; conversa: string; enxerga: boolean };

function rodar(antes: string): { linhas: Linha[]; vis: Vis[] } {
  const saida = sql(`begin;\n${antes}\n${CENARIOS}\nrollback;`).split("\n");
  const linhas = saida
    .filter((l) => / \| (OK|FALHOU)$/.test(l))
    .map((l) => ({ cenario: l.split(" | ")[0] ?? "", ok: l.endsWith("| OK") }));
  const vis = saida
    .filter((l) => l.startsWith("VIS|"))
    .map((l) => {
      const [, caso = "", dono = "", funcao = "", etapa = "", conversa = "", settings = "{}", etapas = "[]"] = l.split("|");
      const lista = JSON.parse(etapas) as { id: string; name: string; position: number }[];
      const visiveis = etapasDoLado(lista, lerLados(JSON.parse(settings)), ladoDaFuncao(funcao));
      return { caso, dono, funcao, etapa, conversa, enxerga: visiveis.some((e) => e.id === etapa) };
    });
  return { linhas, vis };
}

const FOLLOWUP_QUE_FALHA_SEM_A_0665 = [
  "F1 passagem 72h->Follow-up: dono do cartão / da conversa",
  "F1 o rastro conversation_transferred (regra, sem pessoa)",
  "F1 a SDR de follow-up vê cartão/conversa; o vendedor não",
  "F2 depois: dono do cartão / da conversa",
  "F3 depois: dono / conversa / ela vê o cartão / ela vê a conversa",
  "F9 depois: dono do cartão / da conversa",
  "F10 depois: dono do cartão / da conversa",
  "F11 depois: dono do cartão / da conversa",
];

describe("0665: no Follow-up a conversa vai ao dono do cartão (prova de sessão)", () => {
  let com: ReturnType<typeof rodar>;
  let sem: ReturnType<typeof rodar>;
  beforeAll(() => {
    com = rodar("");
    sem = rodar(VOLTA);
  });

  it("com a 0665: as 20 linhas OK", () => {
    expect(com.linhas.filter((l) => !l.ok).map((l) => l.cenario)).toEqual([]);
    expect(com.linhas).toHaveLength(20);
  });

  it("CONTROLE VERMELHO: sem a 0665 (o corpo da 0657) falham os casos do Follow-up, e só eles", () => {
    expect(sem.linhas).toHaveLength(20);
    expect(sem.linhas.filter((l) => !l.ok).map((l) => l.cenario)).toEqual(FOLLOWUP_QUE_FALHA_SEM_A_0665);
  });

  it("o novo dono x a etapa: com a 0665 a conversa está com o dono do cartão; ele vê a etapa, menos nos 2 casos montados para não ver", () => {
    expect(com.vis.map((v) => [v.caso, v.dono, v.funcao, v.conversa, v.enxerga])).toEqual([
      ["f1", "f", "sdr_followup", "conversa-com-o-dono", true],
      ["f2", "vb", "vendedor", "conversa-com-o-dono", true],
      ["f3", "va", "vendedor", "conversa-com-o-dono", true],
      ["f7", "va", "vendedor", "conversa-com-o-dono", true],
      // F9: a etapa Follow-up do lado do SDR (iavek_lados): o vendedor não a vê
      ["f9", "vb", "vendedor", "conversa-com-o-dono", false],
      // F10: o cartão antes da etapa Suporte IA: o vendedor só vê as de posição maior
      ["f10", "va", "vendedor", "conversa-com-o-dono", false],
      ["f11", "vb", "vendedor", "conversa-com-o-dono", true],
    ]);
  });

  it("sem a 0665 a conversa fica com outra pessoa nos casos do Follow-up (o que a 0665 muda); a visão da etapa é a mesma", () => {
    expect(sem.vis.filter((v) => v.conversa === "conversa-com-outro").map((v) => v.caso)).toEqual(["f1", "f2", "f3", "f9", "f10", "f11"]);
    expect(sem.vis.map((v) => v.enxerga)).toEqual(com.vis.map((v) => v.enxerga));
  });
});
