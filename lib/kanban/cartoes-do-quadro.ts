/**
 * ia.vek economia de dados (a2), desenho 3104248c: atualizar SÓ o cartão que mudou, regras puras.
 *
 * O evento do tempo real só diz QUAL id olhar; o cartão vem SEMPRE da rota de sessão
 * (`GET /api/v1/pipelines/:id/board?ids=...`, a mesma função do quadro inteiro: a mesma sessão e RLS, o mesmo funil,
 * etapas, lado, contato pessoal e carteira). Nunca do `payload.new` no navegador: a 0659 ("só o responsável vê")
 * e os filtros de contato pessoal e de lado moram no servidor.
 *
 * A recarga INTEIRA continua para o que um cartão só não resolve:
 *   - o id que não está na tela (lead novo, ou que entrou na vista): não se sabe onde ele cai;
 *   - o evento sem id;
 *   - mais de MAX_CARTOES_POR_PEDIDO ids na leva;
 *   - o funil ou as etapas mudaram (etapa criada, renomeada, os lados);
 *   - a rota dos cartões falhou.
 */
import type { BoardData } from "@/lib/kanban/types";

/** O teto de ids por pedido (a rota recusa acima disto). Acima, a recarga inteira. */
export const MAX_CARTOES_POR_PEDIDO = 50;

/** Um id de lead (uuid). A rota só aceita isto: o id vai para um `in` do banco. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Os ids do `?ids=` da rota. `null` = sem o parâmetro (o quadro inteiro); `"invalido"` = vazio, id que não é uuid,
 * ou mais de MAX_CARTOES_POR_PEDIDO (a rota responde 422, não devolve o quadro inteiro no lugar).
 */
export function lerIdsPedidos(valor: string | null): string[] | null | "invalido" {
  if (valor === null) return null;
  const ids = [...new Set(valor.split(",").map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > MAX_CARTOES_POR_PEDIDO) return "invalido";
  if (!ids.every((id) => UUID.test(id))) return "invalido";
  return ids;
}

export type PlanoDaLeva = { tipo: "inteiro" } | { tipo: "cartoes"; ids: string[] };

/**
 * O que fazer com a leva de eventos: pedir só os cartões, ou o quadro inteiro.
 * `semId`: algum evento da leva veio sem id (não dá para saber de quem é).
 */
export function planejarLeva(
  quadro: Pick<BoardData, "leads"> | undefined,
  ids: Iterable<string>,
  semId: boolean,
): PlanoDaLeva {
  if (semId || !quadro) return { tipo: "inteiro" };
  const lista = [...new Set(ids)];
  if (lista.length === 0 || lista.length > MAX_CARTOES_POR_PEDIDO) return { tipo: "inteiro" };
  const naTela = new Set(quadro.leads.map((l) => l.id));
  // O id desconhecido pede o quadro inteiro (desenho 3104248c, a2.3).
  if (!lista.every((id) => naTela.has(id))) return { tipo: "inteiro" };
  return { tipo: "cartoes", ids: lista };
}

/** Os ids dos cartões da tela cujo CONTATO teve a conversa mudada (o canal de conversations). */
export function idsDosContatos(quadro: Pick<BoardData, "leads"> | undefined, contatos: Iterable<string>): string[] {
  if (!quadro) return [];
  const alvo = new Set(contatos);
  if (alvo.size === 0) return [];
  return quadro.leads.filter((l) => !!l.contact_id && alvo.has(l.contact_id)).map((l) => l.id);
}

/**
 * Junta a resposta da rota dos cartões no quadro da tela.
 *   - o id pedido que VOLTOU troca o cartão no lugar (o objeto inteiro, como veio do servidor);
 *   - o id pedido que NÃO voltou saiu da vista de quem pede (passou para outro dono, foi para etapa do outro lado,
 *     virou contato pessoal, foi arquivado ou apagado): sai da tela;
 *   - o que não foi pedido fica como está.
 * Devolve `null` quando o funil ou as etapas da resposta não são os da tela: a mudança é estrutural, e o certo é a
 * recarga inteira.
 */
export function aplicarCartoes(atual: BoardData, pedidos: readonly string[], resposta: BoardData): BoardData | null {
  if (JSON.stringify(resposta.pipeline) !== JSON.stringify(atual.pipeline)) return null;
  if (JSON.stringify(resposta.stages) !== JSON.stringify(atual.stages)) return null;
  const pedido = new Set(pedidos);
  const vieram = new Map(resposta.leads.filter((l) => pedido.has(l.id)).map((l) => [l.id, l] as const));
  return {
    ...atual,
    leads: atual.leads.flatMap((l) => {
      if (!pedido.has(l.id)) return [l];
      const novo = vieram.get(l.id);
      return novo ? [novo] : [];
    }),
  };
}
