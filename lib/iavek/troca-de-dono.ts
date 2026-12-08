/**
 * ia.vek v1.9.75 (0659; Lupa 193726 risco 1): a MESMA regra da fn_iavek_trocar_dono_do_lead, conferida na rota ANTES de gravar
 * qualquer campo. Sem isto, o PATCH gravava o resto (etapa, tags, valor) pela sessão e só depois a função recusava o dono:
 * metade do pedido ficava gravada e a pessoa via erro. A função no banco continua sendo a guarda final.
 */
export type MotivoDaRecusa =
  | "so_o_sdr_dono"
  | "so_a_gerencia_se_atribui"
  | "dono_novo_fora_da_loja"
  | "lead_fechado";

export const MENSAGEM_DA_RECUSA: Record<MotivoDaRecusa, string> = {
  so_o_sdr_dono: "só o SDR dono do lead, o gerente e o admin trocam o responsável",
  so_a_gerencia_se_atribui: "só a gerência atribui a si um lead de outra pessoa",
  dono_novo_fora_da_loja: "o dono novo não é membro ativo desta loja",
  lead_fechado: "lead fechado só a gerência troca o dono",
};

/** Regra pura (igual à da função 0659, na mesma ordem): null = pode. */
export function recusaDaTrocaDeDono(a: {
  eu: string;
  gestao: boolean;
  minhaFuncao: string | null;
  donoDeAgora: string | null;
  statusDoLead: string;
  donoNovo: string;
  donoNovoAtivo: boolean;
}): MotivoDaRecusa | null {
  if (!a.donoNovoAtivo) return "dono_novo_fora_da_loja";
  if (a.gestao) return null;
  if (a.donoNovo === a.eu) return "so_a_gerencia_se_atribui";
  if (a.statusDoLead !== "open") return "lead_fechado";
  if (a.donoDeAgora !== a.eu || !["sdr", "sdr_followup"].includes(a.minhaFuncao ?? "")) return "so_o_sdr_dono";
  return null;
}
