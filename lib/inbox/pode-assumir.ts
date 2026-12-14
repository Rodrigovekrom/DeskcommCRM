/**
 * ia.vek CRM-592 (Rodrigo, 14/12): a regra ÚNICA do "Assumir", na Entrada, no quadro, no atalho de teclado e na rota.
 *
 * Assumir só existe em conversa SEM pessoa dona (sem ninguém, ou com a IA): traz para si e cala o automático.
 * Conversa de um colega não se toma: passar de pessoa para pessoa é o Transferir.
 * `assigned_to_user_id` é sempre uma PESSOA: com a IA no comando ele é nulo.
 */
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas/messaging";

export function podeAssumirConversa(
  c: { assigned_to_user_id?: string | null; status: string } | null | undefined,
): boolean {
  if (!c || c.assigned_to_user_id) return false;
  return !(CONVERSATION_TERMINAL_STATUSES as readonly string[]).includes(c.status);
}
