/**
 * ia.vek v1.9.69 (P4 = A do Rodrigo, 03/12): cada usuário só cria (ou passa) tarefa PARA SI; o gerente (e acima) cria
 * para quem quiser. Ponto único da regra, usado na criação (POST /api/v1/tasks) e na edição (PATCH /api/v1/tasks/:id).
 */
import type { Role } from "@/lib/auth/types";

const RANK: Record<Role, number> = { viewer: 1, agent: 2, ai_operator: 2, manager: 3, admin: 4 };

/** O gerente (e acima) atribui a qualquer um. */
export function atribuiParaQualquerUm(papel: Role): boolean {
  return (RANK[papel] ?? 0) >= RANK.manager;
}

/**
 * O responsável final de uma tarefa que ESTE usuário cria: o gerente fica com o que pediu (até sem responsável); os
 * outros, com eles mesmos quando não dizem, e `null` (recusa) quando pedem outra pessoa.
 */
export function responsavelNaCriacao(papel: Role, eu: string, pedido: string | null | undefined): string | null | "recusa" {
  if (atribuiParaQualquerUm(papel)) return pedido ?? null;
  if (pedido == null || pedido === eu) return eu;
  return "recusa";
}

/** Na edição: quem não é gerente só pode deixar o responsável em si mesmo (ou não mexer nele). */
export function edicaoDeResponsavelPermitida(papel: Role, eu: string, pedido: string | null | undefined): boolean {
  if (pedido === undefined || atribuiParaQualquerUm(papel)) return true;
  return pedido === eu;
}
