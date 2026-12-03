/**
 * ia.vek v1.9.62 (CRM-497, D4): as 2 respostas do Rodrigo que ainda podem mudar, num PONTO ÚNICO (Maestro 171636).
 * Os valores de hoje são as recomendações (P1 SIM, P2 FEITAS); a resposta dele muda só esta linha.
 * v1.9.69 (Rodrigo 03/12, Maestro 010245): P1 CONFIRMADA ao contrário — o gerente passa o lead pelo quadro SEM bloqueio
 * por tarefa aberta; o SISTEMA cancela as abertas com motivo (o gerente deixa a nota ao novo responsável). P2 = A: a
 * passagem CANCELA com motivo (não marca como feita). P3: tarefas ainda não são usadas, nada a preservar.
 */
export const REGRAS_DA_PASSAGEM = {
  /** P1: a troca de dono pelo QUADRO (PATCH do lead, fora do botão de passar) também exige as tarefas resolvidas. */
  trocaPeloQuadroExigeTarefasResolvidas: false as boolean,
  /** P1 (v1.9.69): na troca de dono pelo QUADRO, as tarefas de PESSOA abertas são CANCELADAS pelo sistema, com o motivo
   *  'passagem_sem_revisao' (as automáticas já fechavam com 'passou_o_lead'). */
  trocaPeloQuadroCancelaAsDePessoa: true as boolean,
  /** P2: "Resolver todas" marca todas como FEITAS ('feita') ou as CANCELA ('excluir', com o motivo). */
  resolverTodasComo: "excluir" as "feita" | "excluir",
  /**
   * P3: na passagem SEM pessoa (72h, reengajo), as promessas da IA ao cliente seguem com o novo dono (true) ou são
   * canceladas como as outras de pessoa (false, hoje). Os source_kind em SOURCE_KINDS_DAS_PROMESSAS.
   */
  promessasDaIaSeguemComONovoDono: false as boolean,
} as const;

/** As promessas da IA ao cliente (lib/tarefas/vocabulario-de-origem.ts). */
export const SOURCE_KINDS_DAS_PROMESSAS: readonly string[] = ["promised_proposal", "promised_followup"];

/** O que a passagem sem pessoa preserva (P3): a lista vai ao banco (fn_iavek_tarefas_da_passagem, p_preservar). */
export function preservadasNaPassagem(): string[] {
  return REGRAS_DA_PASSAGEM.promessasDaIaSeguemComONovoDono ? [...SOURCE_KINDS_DAS_PROMESSAS] : [];
}
