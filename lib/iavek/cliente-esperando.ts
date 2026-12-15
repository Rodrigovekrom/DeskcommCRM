import { z } from "zod";

import { dentroDoExpediente, inicioDoExpediente, instanteHaMinutosUteis, type HorarioComercial } from "@/lib/esteira/horas-uteis";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { PushPayload } from "@/lib/notifications/push_payload";

/**
 * ia.vek CRM-560 (0663; Rodrigo 14/12): o cliente está esperando resposta. Aos 5 min avisa SÓ o responsável (sem responsável,
 * direto a gerência); aos 15 min, a gerência. Ninguém mais da esteira recebe, e o dono antigo nunca.
 *
 * Mora em `organizations.settings.iavek.cliente_esperando`. DESLIGADO por padrão: sem a chave, ou com qualquer valor
 * inválido, nada acontece. `desde` é obrigatório para ligar: só conta mensagem que chegou depois dele, senão ligar
 * despejaria no sino toda conversa parada da loja.
 *
 * Os minutos são do horário comercial da loja (o mesmo da esteira): a mensagem da noite começa a contar na abertura, e
 * as esperas de antes da abertura viram UM aviso só por pessoa (Maestro 235556). Vai ao sino e ao celular (push).
 * Quem recebe é decidido no banco (`fn_iavek_avisar_cliente_esperando`), na hora do aviso.
 */
export const MINUTOS_DO_RESPONSAVEL = 5;
export const MINUTOS_DA_GERENCIA = 15;

const schema = z.strictObject({ ativo: z.literal(true), desde: z.string().datetime({ offset: true }) });

export function clienteEsperandoLigado(settings: unknown): { desde: string } | null {
  const r = schema.safeParse((settings as { iavek?: { cliente_esperando?: unknown } } | null)?.iavek?.cliente_esperando);
  return r.success ? { desde: r.data.desde } : null;
}

/** Os dois cortes da rodada e a abertura de hoje; null com a loja fechada (ninguém é avisado fora do horário). */
export function cortesDaEspera(
  agora: Date,
  horario: HorarioComercial,
): { corte5: string; corte15: string; abertura: string } | null {
  if (!dentroDoExpediente(agora, horario)) return null;
  const c5 = instanteHaMinutosUteis(agora, MINUTOS_DO_RESPONSAVEL, horario);
  const c15 = instanteHaMinutosUteis(agora, MINUTOS_DA_GERENCIA, horario);
  const abertura = inicioDoExpediente(agora, horario);
  return c5 && c15 && abertura ? { corte5: c5.toISOString(), corte15: c15.toISOString(), abertura: abertura.toISOString() } : null;
}

/** Um aviso gravado pela rodada, como a função devolve: só ids e números. */
export interface AvisoGravado {
  user_id: string;
  conversation_id?: string;
  quantidade?: number;
  minutos: number;
  para: "responsavel" | "gerencia";
}

/**
 * O push de um aviso. SEM nome nem texto do cliente (a regra dos avisos que vão ao celular, push-dos-avisos.ts): quem
 * precisa do dado toca e abre a conversa com a permissão que tem. O de antes da abertura abre as Não respondidas.
 */
export function pushDoClienteEsperando(a: AvisoGravado, idioma: Idioma): PushPayload {
  const min = String(a.minutos);
  if (!a.conversation_id) {
    return {
      title: traduzir("{n} clientes esperando resposta", idioma).replace("{n}", String(a.quantidade ?? "—")),
      body: traduzir("Desde antes da abertura. Toque para ver as não respondidas.", idioma),
      tag: "cliente-esperando:abertura",
      href: "/app/inbox",
    };
  }
  return {
    title: traduzir(a.para === "responsavel" ? "Cliente esperando a sua resposta" : "Cliente esperando resposta", idioma),
    body: traduzir("Há mais de {min} min sem resposta. Toque para abrir a conversa.", idioma).replace("{min}", min),
    tag: `cliente-esperando:${a.conversation_id}`,
    href: `/app/inbox?id=${a.conversation_id}`,
  };
}
