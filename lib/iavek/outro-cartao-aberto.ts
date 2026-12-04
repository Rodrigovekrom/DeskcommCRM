import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * ia.vek v1.9.71 (CRM-524/69.1, desenho aprovado pelo Rodrigo em 04/12): "um cartão por cliente".
 *
 * O caso que gerou o pedido (04/12, um contato com 2 cartões abertos de donos diferentes): o reengajo da 67 CLONAVA, o
 * "reabrir do Perdido" fechava só o clone DIRETO e não seguia a cadeia, e o cliente ficava com 2 cartões abertos.
 * Daqui em diante:
 *  - REABRIR um cartão cujo cliente JÁ tem outro aberto (em qualquer funil, por qualquer caminho) é RECUSADO, com o
 *    ponteiro para o cartão aberto (`outroCartaoAbertoDoContato`). A única exceção é a do v1.9.59.2: o clone DIRETO da
 *    passagem (`movido_para`) que está no Follow-up da esteira, que o próprio reabrir fecha (`fecharCloneDaPassagem`),
 *    não conta. Fora do Follow-up ele conta (o reabrir não o fecharia). Risco que fica: se o `fecharCloneDaPassagem`
 *    LANÇAR, o catch dele só loga, e ficam 2 abertos; o selo do quadro mostra;
 *  - o quadro marca o cartão cujo cliente tem OUTRO aberto (`outrosCartoesAbertos`), para o problema não ficar escondido.
 *
 * Client de SERVIÇO, sempre filtrado pela organização: o outro cartão costuma ser de OUTRA pessoa, que a RLS esconderia
 * de quem reabre (e a pergunta "o cliente já tem cartão aberto?" não pode depender de quem pergunta). Sai só o id, o
 * funil, a etapa e o dono: nada do cliente.
 */
export interface OutroCartao {
  lead_id: string;
  pipeline_id: string;
  stage_id: string;
  owner_user_id: string | null;
}

interface LinhaAberta {
  id: string;
  contact_id: string | null;
  pipeline_id: string;
  stage_id: string;
  owner_user_id: string | null;
  updated_at: string | null;
}

const LOTE = 200;

function maisRecentePrimeiro(a: LinhaAberta, b: LinhaAberta): number {
  return (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || a.id.localeCompare(b.id);
}

/**
 * O outro cartão ABERTO do mesmo cliente (o mais recente), fora o próprio lead e os `ignorar`. Nulo quando não há
 * (ou quando o lead não tem contato). Lança se a leitura falhar: quem chama decide (a rota recusa com 500 e não reabre).
 */
export async function outroCartaoAbertoDoContato(
  admin: SupabaseClient,
  p: {
    orgId: string;
    leadId: string;
    contactId: string | null | undefined;
    /**
     * Os que NÃO contam. Um id puro: sempre ignorado. `{ lead_id, so_no_funil }`: ignorado SÓ se a linha achada estiver
     * nesse funil (Lupa 191219: o clone direto da passagem só é fechado pelo reabrir quando está no Follow-up da esteira;
     * fora dele, ele CONTA, senão o cliente ficaria com 2 abertos). `so_no_funil` nulo: nunca ignora.
     */
    ignorar?: ReadonlyArray<string | { lead_id: string; so_no_funil: string | null }>;
  },
): Promise<OutroCartao | null> {
  if (!p.contactId) return null;
  const { data, error } = await admin
    .from("crm_leads")
    .select("id, contact_id, pipeline_id, stage_id, owner_user_id, updated_at")
    .eq("organization_id", p.orgId)
    .eq("contact_id", p.contactId)
    .eq("status", "open");
  if (error) throw new Error(error.message);
  const ignorados = p.ignorar ?? [];
  const ignora = (l: LinhaAberta) =>
    l.id === p.leadId ||
    ignorados.some((i) =>
      typeof i === "string" ? i === l.id : i.lead_id === l.id && i.so_no_funil !== null && l.pipeline_id === i.so_no_funil,
    );
  const linhas = (Array.isArray(data) ? data : []) as LinhaAberta[];
  const outros = linhas.filter((l) => !ignora(l)).sort(maisRecentePrimeiro);
  const o = outros[0];
  return o ? { lead_id: o.id, pipeline_id: o.pipeline_id, stage_id: o.stage_id, owner_user_id: o.owner_user_id } : null;
}

/**
 * Para cada lead ABERTO do quadro, o OUTRO cartão aberto do mesmo cliente (o mais recente), se houver. Uma ida ao banco
 * por lote de contatos. Um mapa vazio quando nenhum cliente tem 2 abertos.
 * v1.9.71c (Maestro 214604, decisão do Rodrigo): só o cartão ABERTO leva a marca. Ganho/Perdido não (no canário, 485 de
 * 858 marcas eram de fechados: o cliente voltou e tem cartão novo, o que é o normal). Status ausente = não marca.
 */
export async function outrosCartoesAbertos(
  admin: SupabaseClient,
  orgId: string,
  todos: ReadonlyArray<{ id: string; contact_id: string | null; status?: string | null }>,
): Promise<Map<string, OutroCartao>> {
  const leads = todos.filter((l) => l.status === "open");
  const contatos = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  const porContato = new Map<string, LinhaAberta[]>();
  for (let i = 0; i < contatos.length; i += LOTE) {
    const lote = contatos.slice(i, i + LOTE);
    const { data, error } = await admin
      .from("crm_leads")
      .select("id, contact_id, pipeline_id, stage_id, owner_user_id, updated_at")
      .eq("organization_id", orgId)
      .eq("status", "open")
      .in("contact_id", lote);
    if (error) throw new Error(error.message);
    for (const l of (Array.isArray(data) ? data : []) as LinhaAberta[]) {
      if (!l.contact_id) continue;
      const lista = porContato.get(l.contact_id) ?? [];
      lista.push(l);
      porContato.set(l.contact_id, lista);
    }
  }
  const resultado = new Map<string, OutroCartao>();
  for (const lead of leads) {
    if (!lead.contact_id) continue;
    const outro = (porContato.get(lead.contact_id) ?? []).filter((l) => l.id !== lead.id).sort(maisRecentePrimeiro)[0];
    if (outro) {
      resultado.set(lead.id, {
        lead_id: outro.id,
        pipeline_id: outro.pipeline_id,
        stage_id: outro.stage_id,
        owner_user_id: outro.owner_user_id,
      });
    }
  }
  return resultado;
}
