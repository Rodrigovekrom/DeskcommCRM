/**
 * GET /api/v1/iavek/space-do-guardiao — ia.vek v1.9.7 (opção B, Rodrigo 30/10).
 *
 * Eram os leads em que QUEM ESTÁ CONECTADO é o guardião e que já foram passados a um vendedor.
 *
 * ia.vek v1.9.75 (Rodrigo 08/12, 'só o responsável vê'): depois da passagem só o DONO vê o lead; o guardião
 * (`sdr_user_id`) não vê mais os que passou. A tela saiu do menu e esta rota responde sempre a lista VAZIA, no
 * mesmo formato de antes (para uma aba antiga aberta não quebrar). Nada é lido do banco.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { LinhaDoSpace } from "@/lib/iavek/space-do-guardiao";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const linhas: LinhaDoSpace[] = [];
  return ok({ horas: null, linhas, vendedores: [] }, { requestId });
}
