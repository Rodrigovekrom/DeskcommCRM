/**
 * ia.vek v1.9.67 (Rodrigo 03/12, Maestro 034324/035348): o NOME do botão que segura o lead nas 72h é "MANTER ATIVO".
 * Antes: "Manter por mais 72h" (o relógio clicável do painel, CRM-536) e "Manter em negociação" (a inbox clássica,
 * v1.9.23). Só o NOME mudou: a função, a rota /api/v1/iavek/esteira/manter, a coluna mantido_ate e o TEMPO extra
 * (as mesmas 72h) NÃO mudam. O objetivo do botão é o lead não ir ao Follow-up automático.
 *
 * CAIXA (Rodrigo 03/12, Maestro 035348): MAIÚSCULAS só nos RÓTULOS DE BOTÃO (o confirmar do relógio e o botão da inbox
 * clássica), como texto literal (nenhum CSS uppercase); a dica, a pergunta e o "Mantido ativo" em caixa normal.
 *
 * Os textos moram AQUI, num ponto só: trocar a caixa ou o nome é mudar estes valores e as mesmas chaves
 * no dicionário (lib/i18n/dicionario.ts, es) e no lib/i18n/traducoes/en.json. O guardião de i18n
 * (tests/unit/helpers/chave-dinamica.ts) lê `t(TEXTOS_MANTER_ATIVO.x)` desta tabela.
 */
export const TEXTOS_MANTER_ATIVO = {
  /** o rótulo do botão (inbox clássica) e o botão de confirmar a pergunta (relógio do painel) */
  botao: "MANTER ATIVO",
  /** o título da pergunta antes de manter */
  pergunta: "Manter ativo?",
  /** a dica do relógio clicável */
  dica: "Toque para manter ativo.",
  /** o que o relógio diz depois de mantido; {tempo} = o que falta */
  mantido: "Mantido ativo: {tempo}",
} as const;
