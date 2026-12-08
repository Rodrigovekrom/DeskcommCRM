/**
 * ia.vek v1.9.74 — o cartão RECEBIDO fica nos "Não respondidos" do NOVO dono até ELE responder.
 * Decisão do Rodrigo (08/12 ~17:20Z, Maestro 171147): é a REGRA (ligada por padrão), não uma opção.
 *
 * O caso de 07/12: o vendedor recebeu o cartão às 21:16Z; a última mensagem era uma resposta (do SDR), então o filtro
 * "Não respondidos" o escondia, e ele não o viu.
 *
 * NOVO PARA VOCÊ = cartão ABERTO, com conversa, a pessoa que olha é a DONA, o cartão chegou a ela (`assigned_at`) DEPOIS
 * do "desde", e ELA não respondeu ao cliente desde que o recebeu.
 *  - O que TIRA: uma mensagem de saída da DONA depois de receber (sent_by_user_id = ela) e, com
 *    RESPOSTA_PELO_CELULAR_CONTA, a saída pelo celular (sent_via 'external_device', que chega SEM pessoa: 0633).
 *  - O que NÃO tira: abrir a conversa, marcar como lido, resposta de OUTRA pessoa pelo CRM (o guardião), da IA, mensagem
 *    automática (lembrete), a mensagem 'em nome' da dona (sent_on_behalf_of_user_id: não é a dona respondendo; Maestro
 *    172437) e a resposta da dona de ANTES de receber.
 *  - O cliente falando de novo segue trazendo o cartão pela régua de sempre (`ultimaEhDoCliente`).
 *  - Um 3º dono: o `assigned_at` muda, o cartão é novo para o 3º até ELE responder.
 *
 * O "DESDE" (sem acender cartão antigo): a hora em que a versão entrou, gravada pela migration 0658 (iavek_marcos,
 * 'novo_para_voce_desde'). A variável IAVEK_NOVO_PARA_VOCE é o DISJUNTOR: 'desligado' desliga; um instante ISO troca
 * o "desde" (o canário). Sem o marco e sem a variável, desligado (o banco sem a 0658). Só leitura: nada muda dado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { todasAsPaginas } from "@/lib/supabase/paginas";

export const CHAVE_NOVO_PARA_VOCE = "IAVEK_NOVO_PARA_VOCE";
export const MARCO_NOVO_PARA_VOCE = "novo_para_voce_desde";
/**
 * DECIDIDO (A) pelo Rodrigo em 08/12 (Maestro 171257): a resposta pelo CELULAR / Venda.IA (sem pessoa) TIRA o cartão,
 * porque quem responde pelo celular já está atendendo. RISCO aceito: o celular não diz QUEM respondeu, então QUALQUER
 * resposta pelo celular da loja tira o cartão, inclusive a do guardião (SDR) pelo celular. false = (B), só pelo CRM.
 */
export const RESPOSTA_PELO_CELULAR_CONTA = true;

const ms = (v: string | null | undefined) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** A variável: 'desligado' (disjuntor), um instante ISO (troca o "desde") ou nada (vale o marco do banco). */
export function lerChave(env: Record<string, string | undefined> = process.env): "desligado" | number | null {
  const v = env[CHAVE_NOVO_PARA_VOCE]?.trim();
  if (!v) return null;
  if (v.toLowerCase() === "desligado") return "desligado";
  const t = ms(v);
  return t > 0 ? t : "desligado";
}

/** O instante desde quando a regra vale, ou null (desligada). Lê o marco da 0658 só se a variável não decidir. */
export async function novoParaVoceDesde(
  admin: SupabaseClient | null,
  env: Record<string, string | undefined> = process.env,
): Promise<number | null> {
  const chave = lerChave(env);
  if (chave === "desligado") return null;
  if (typeof chave === "number") return chave;
  if (!admin) return null;
  const { data, error } = await admin.from("iavek_marcos").select("em").eq("chave", MARCO_NOVO_PARA_VOCE).maybeSingle();
  if (error || !data) return null;
  const t = ms((data as { em: string | null }).em);
  return t > 0 ? t : null;
}

type Candidato = {
  id: string;
  status: string;
  owner_user_id: string | null;
  assigned_at: string | null;
  conversa?: { id: string } | null;
};

/** A mensagem de saída conta como resposta DA DONA? Regra pura. */
export function ehRespostaDaDona(
  m: { sent_by_user_id: string | null; sent_via: string | null },
  dona: string,
  celularConta: boolean = RESPOSTA_PELO_CELULAR_CONTA,
): boolean {
  if (m.sent_by_user_id) return m.sent_by_user_id === dona;
  return celularConta && m.sent_via === "external_device";
}

/** Regra pura: o cartão é novo para `userId`? `respondeuEm` = a 1ª resposta DELA depois de receber (ou nada). */
export function ehNovoParaVoce(lead: Candidato, userId: string, desde: number, respondeuEm: string | null | undefined): boolean {
  if (lead.status !== "open" || lead.owner_user_id !== userId || !lead.conversa?.id) return false;
  const chegou = ms(lead.assigned_at);
  if (!chegou || chegou < desde) return false;
  return !(ms(respondeuEm) > chegou);
}

type Saida = { conversation_id: string; created_at: string; sent_by_user_id: string | null; sent_via: string | null };

/**
 * Os ids dos cartões novos para `userId`. Lê só as SAÍDAS das conversas dos cartões dela recebidos depois de `desde`
 * (client de serviço, filtrado pela org e pelas conversas: a resposta conta mesmo se a RLS esconder a conversa).
 */
export async function novosParaVoce(
  db: SupabaseClient,
  orgId: string,
  userId: string,
  leads: ReadonlyArray<Candidato>,
  desde: number,
): Promise<{ ids: Set<string>; error: string | null }> {
  const ids = new Set<string>();
  const candidatos = leads.filter((l) => ehNovoParaVoce(l, userId, desde, null));
  if (candidatos.length === 0) return { ids, error: null };
  const conversas = [...new Set(candidatos.map((l) => l.conversa!.id))];
  const aPartir = new Date(Math.min(...candidatos.map((l) => ms(l.assigned_at)))).toISOString();
  const saidas: Saida[] = [];
  try {
    for (let i = 0; i < conversas.length; i += IDS_POR_LOTE) {
      const lote = conversas.slice(i, i + IDS_POR_LOTE);
      saidas.push(
        ...(await todasAsPaginas<Saida>((de, ate) =>
          db
            .from("messages")
            .select("conversation_id, created_at, sent_by_user_id, sent_via")
            .eq("organization_id", orgId)
            .eq("direction", "outbound")
            .in("conversation_id", lote)
            .gt("created_at", aPartir)
            .order("id", { ascending: true })
            .range(de, ate),
        )),
      );
    }
  } catch (err) {
    return { ids, error: err instanceof Error ? err.message : String(err) };
  }
  const respostas = new Map<string, number[]>();
  for (const s of saidas) {
    if (!ehRespostaDaDona(s, userId)) continue;
    const lista = respostas.get(s.conversation_id) ?? [];
    lista.push(ms(s.created_at));
    respostas.set(s.conversation_id, lista);
  }
  for (const l of candidatos) {
    const chegou = ms(l.assigned_at);
    const depois = (respostas.get(l.conversa!.id) ?? []).filter((t) => t > chegou);
    const primeira = depois.length > 0 ? new Date(Math.min(...depois)).toISOString() : null;
    if (ehNovoParaVoce(l, userId, desde, primeira)) ids.add(l.id);
  }
  return { ids, error: null };
}
