import { z } from "zod";

import { dentroDoExpediente, instanteHaMinutosUteis, type HorarioComercial } from "@/lib/esteira/horas-uteis";

/**
 * ia.vek CRM-560 (0663; Rodrigo 14/12): o cliente está esperando resposta. Aos 5 min avisa SÓ o responsável (sem responsável,
 * direto a gerência); aos 15 min, a gerência. Ninguém mais da esteira recebe, e o dono antigo nunca.
 *
 * Mora em `organizations.settings.iavek.cliente_esperando`. DESLIGADO por padrão: sem a chave, ou com qualquer valor
 * inválido, nada acontece. `desde` é obrigatório para ligar: só conta mensagem que chegou depois dele, senão ligar
 * despejaria no sino toda conversa parada da loja.
 *
 * Os minutos são do horário comercial da loja (o mesmo da esteira): a mensagem da noite começa a contar na abertura.
 * Quem recebe é decidido no banco (`fn_iavek_avisar_cliente_esperando`), na hora do aviso.
 */
export const MINUTOS_DO_RESPONSAVEL = 5;
export const MINUTOS_DA_GERENCIA = 15;

const schema = z.strictObject({ ativo: z.literal(true), desde: z.string().datetime({ offset: true }) });

export function clienteEsperandoLigado(settings: unknown): { desde: string } | null {
  const r = schema.safeParse((settings as { iavek?: { cliente_esperando?: unknown } } | null)?.iavek?.cliente_esperando);
  return r.success ? { desde: r.data.desde } : null;
}

/** Os dois cortes da rodada; null com a loja fechada (ninguém é avisado fora do horário). */
export function cortesDaEspera(agora: Date, horario: HorarioComercial): { corte5: string; corte15: string } | null {
  if (!dentroDoExpediente(agora, horario)) return null;
  const c5 = instanteHaMinutosUteis(agora, MINUTOS_DO_RESPONSAVEL, horario);
  const c15 = instanteHaMinutosUteis(agora, MINUTOS_DA_GERENCIA, horario);
  return c5 && c15 ? { corte5: c5.toISOString(), corte15: c15.toISOString() } : null;
}
