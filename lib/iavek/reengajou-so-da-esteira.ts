/**
 * ia.vek v1.9.72 (Rodrigo, 05/12): a etapa "Reengajou" do Follow-up é SÓ DA ESTEIRA.
 *
 * A esteira põe ali o cliente do Follow-up que voltou a falar e, na mesma rodada, o leva de volta à entrada
 * (`reativarLead`). Arrastado À MÃO para lá, o card ficava num beco sem saída: a rodada não processa quem já está em
 * "Reengajou" (medido em 05/12: 6 cartões parados, todos arrastados por pessoas). A pessoa que quer o lead de volta
 * no atendimento usa o botão "Voltar para 72h" (mesmo lead, ciclo novo, mesmo dono).
 *
 * Só o ARRASTO de pessoa é recusado (a rota de mover e o lote). A esteira move pelo `moveLeadHandler` e segue igual.
 * Sem esteira ativa na organização, nada muda (a etapa não é declarada como "Reengajou").
 */
import { configDaEsteira } from "@/lib/esteira/config";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

export const CODIGO_REENGAJOU_SO_DA_ESTEIRA = "reengajou_so_pela_esteira";
export const MENSAGEM_REENGAJOU_SO_DA_ESTEIRA =
  "A etapa Reengajou é só da esteira. Para levar o lead de volta ao atendimento, abra o lead e use \"Voltar para 72h\".";

/** A etapa "Reengajou" declarada na esteira ATIVA da organização, ou null. */
export function etapaReengajouDaOrg(settingsDaOrg: unknown): string | null {
  return configDaEsteira(settingsDaOrg).funis?.followup.etapa_reengajou ?? null;
}

/**
 * Recusa a escrita de PESSOA que levaria o card para "Reengajou". Reordenar quem já está lá (mesma etapa) passa.
 */
export function recusaDoArrastoParaReengajou(args: {
  settingsDaOrg: unknown;
  etapaDestino: string;
  etapaAtual: string | null;
  idioma?: Idioma;
}): { codigo: string; mensagem: string } | null {
  const reengajou = etapaReengajouDaOrg(args.settingsDaOrg);
  if (!reengajou || args.etapaDestino !== reengajou || args.etapaAtual === reengajou) return null;
  return {
    codigo: CODIGO_REENGAJOU_SO_DA_ESTEIRA,
    mensagem: traduzir(MENSAGEM_REENGAJOU_SO_DA_ESTEIRA, args.idioma ?? "pt-BR"),
  };
}
