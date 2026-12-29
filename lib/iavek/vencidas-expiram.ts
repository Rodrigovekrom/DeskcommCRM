/**
 * ia.vek CRM-534 (0666): a ligação vencida sem registro e o aviso velho do sino EXPIRAM (decisão do Rodrigo de 21/11:
 * 'expirar: 3 dias, sino 7 dias'). A regra mora em `fn_iavek_expirar_vencidas`; aqui só os prazos do ambiente e o laço
 * que drena uma loja em lotes.
 *
 * Os prazos vêm de IAVEK_LIGACAO_EXPIRA_DIAS e IAVEK_SINO_EXPIRA_DIAS. Vazio, 0 ou inválido = DESLIGADO (a imagem sai
 * assim: a 1ª rodada pega o acúmulo inteiro, e liga só de madrugada, com ordem e medida antes). Inválido desliga com
 * rastro no log: o lado seguro de um prazo mal escrito é não expirar nada.
 */

/**
 * ia.vek CRM-534 (0667): a janela do resumo semanal à gerência: os 7 dias (UTC) antes do dia da rodada, [desde, ate).
 * Em UTC porque a loja não guarda fuso; a rodada é segunda de manhã e a janela cobre a semana anterior inteira.
 */
export function janelaDaSemana(agora: Date): { desde: string; ate: string } {
  const ate = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate()));
  const desde = new Date(ate.getTime() - 7 * 24 * 60 * 60 * 1000);
  return { desde: desde.toISOString(), ate: ate.toISOString() };
}

/** Um lote por chamada; a função do banco aceita de 1 a 5000. */
export const LOTE_DA_EXPIRACAO = 500;
/** Teto de chamadas por loja numa rodada: o acúmulo drena em dias, sem rodada sem fim. */
export const TETO_DE_LOTES_POR_LOJA = 20;
/** O maior prazo aceito (1 ano). Acima disso é erro de digitação, não decisão. */
export const PRAZO_MAXIMO_DIAS = 365;

export type Prazo = { dias: number; invalido: boolean };

/** '3' -> 3. Vazio ou '0' -> 0 (desligado). Qualquer outra coisa (negativo, fração, texto, > 365) -> 0 e inválido. */
export function prazoDoAmbiente(valor: string | undefined | null): Prazo {
  const v = (valor ?? "").trim();
  if (v === "" || v === "0") return { dias: 0, invalido: false };
  if (!/^[0-9]+$/.test(v)) return { dias: 0, invalido: true };
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1 || n > PRAZO_MAXIMO_DIAS) return { dias: 0, invalido: true };
  return { dias: n, invalido: false };
}

export type RodadaDaFuncao = { ligacoes: number; linhas_do_tempo: number; sino: number };
export type Totais = RodadaDaFuncao & { lotes: number; tem_resto: boolean };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/** Lê o jsonb da função; o que faltar conta 0. */
export function lerRodada(data: unknown): RodadaDaFuncao {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  return { ligacoes: num(d.ligacoes), linhas_do_tempo: num(d.linhas_do_tempo), sino: num(d.sino) };
}

/**
 * Drena UMA loja: chama a função até um lote vir incompleto nas duas partes, ou até o teto. Erro do banco sobe (quem
 * chama conta a loja como falha e segue para a próxima).
 */
export async function drenarLoja(
  chamar: (lote: number) => Promise<unknown>,
  prazos: { ligacao: number; sino: number },
  lote = LOTE_DA_EXPIRACAO,
  teto = TETO_DE_LOTES_POR_LOJA,
): Promise<Totais> {
  const t: Totais = { ligacoes: 0, linhas_do_tempo: 0, sino: 0, lotes: 0, tem_resto: false };
  if (prazos.ligacao <= 0 && prazos.sino <= 0) return t;
  for (;;) {
    const r = lerRodada(await chamar(lote));
    t.lotes += 1;
    t.ligacoes += r.ligacoes;
    t.linhas_do_tempo += r.linhas_do_tempo;
    t.sino += r.sino;
    const cheio = r.ligacoes >= lote || r.sino >= lote;
    if (!cheio) return t;
    if (t.lotes >= teto) {
      t.tem_resto = true;
      return t;
    }
  }
}
