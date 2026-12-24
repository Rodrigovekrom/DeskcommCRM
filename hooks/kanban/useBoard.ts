"use client";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ehEcoLocal } from "@/lib/kanban/local-echo";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { aplicarConversaNoQuadro } from "@/lib/iavek/ordem-do-quadro";
import { useRefetchDeSeguranca } from "@/hooks/realtime/useRefetchDeSeguranca";
import { apiClient } from "@/lib/api/client";
import type { BoardData } from "@/lib/kanban/types";
import { assinaturaDosLeads, INTERVALO_DA_REDE_DO_QUADRO_MS } from "@/lib/kanban/assinatura-do-quadro";
import { liberarDepoisDoQuadro } from "@/lib/iavek/vez-do-quadro";
import { aplicarCartoes, idsDosContatos, planejarLeva } from "@/lib/kanban/cartoes-do-quadro";

/**
 * Fetch board via API route (NOT direct supabase-js).
 *
 * Why: the auth cookie `sb-deskcomm-auth` is httpOnly so the browser Supabase
 * client cannot read it — auth.uid() ends up null, RLS hides the pipeline,
 * and PostgREST returns PGRST116. Routing through /api/v1/pipelines/[id]/board
 * uses the server-side cookie reader, identical to every other authed query.
 */
function urlDoQuadro(
  pipelineId: string,
  escopo?: EscopoDoQuadro,
  verComo?: string | null,
  so?: "assinatura",
  ids?: readonly string[],
): string {
  const params = new URLSearchParams();
  if (escopo) {
    params.set("escopo", escopo);
    if (verComo) params.set("ver_como", verComo);
  }
  if (so) params.set("so", so);
  if (ids && ids.length > 0) params.set("ids", ids.join(","));
  const q = params.toString();
  return `/api/v1/pipelines/${pipelineId}/board${q ? `?${q}` : ""}`;
}

async function fetchBoard(pipelineId: string, escopo?: EscopoDoQuadro, verComo?: string | null): Promise<BoardData> {
  const res = await apiClient.get<{ data: BoardData }>(urlDoQuadro(pipelineId, escopo, verComo));
  // apiClient unwraps { data, meta } envelope already in some helpers;
  // ours returns the parsed JSON literally. Handle both shapes safely.
  if (res && typeof res === "object" && "data" in res) {
    return (res as { data: BoardData }).data;
  }
  return res as unknown as BoardData;
}

/**
 * ia.vek economia de dados (a2): SÓ os cartões `ids`, pela MESMA rota e pelos MESMOS parâmetros do quadro (escopo, ver
 * como): a mesma sessão e os mesmos filtros por construção. O id que não volta saiu da vista de quem pede.
 */
async function fetchCartoesDoQuadro(
  pipelineId: string,
  escopo: EscopoDoQuadro | undefined,
  verComo: string | null | undefined,
  ids: readonly string[],
): Promise<BoardData> {
  const res = await apiClient.get<{ data: BoardData }>(urlDoQuadro(pipelineId, escopo, verComo, undefined, ids));
  const corpo = (res && typeof res === "object" && "data" in res ? (res as { data: BoardData }).data : res) as BoardData;
  if (!corpo || !Array.isArray(corpo.leads) || !Array.isArray(corpo.stages)) throw new Error("quadro: cartões sem formato");
  return corpo;
}

/**
 * ia.vek economia de dados (c): a assinatura do quadro no SERVIDOR, pelos MESMOS parâmetros do quadro (escopo, ver como)
 * e pela mesma rota, para os filtros serem os mesmos por construção. ~bytes, em vez do quadro inteiro.
 */
async function fetchAssinaturaDoQuadro(pipelineId: string, escopo?: EscopoDoQuadro, verComo?: string | null): Promise<string> {
  const res = await apiClient.get<{ data: { assinatura: string } }>(urlDoQuadro(pipelineId, escopo, verComo, "assinatura"));
  const corpo = res && typeof res === "object" && "data" in res ? (res as { data: { assinatura?: unknown } }).data : res;
  const assinatura = (corpo as { assinatura?: unknown } | null)?.assinatura;
  if (typeof assinatura !== "string") throw new Error("quadro: assinatura sem formato");
  return assinatura;
}

/**
 * Quanto tempo o card fica marcado como "acabou de chegar".
 *
 * NÃO é para bater com `--duration-slow` (320ms) do CSS, e a diferença é
 * DELIBERADA: com movimento normal a animação dura os 320ms e o resto da
 * janela é invisível; com `prefers-reduced-motion` o fundo estático fica os
 * 1200ms inteiros, que é o que torna a alternativa perceptível — 320ms de
 * fundo estático ninguém vê. Alinhar os dois números "para consertar a
 * divergência" apaga a pista de acessibilidade.
 */
const PULSE_MS = 1_200;

/** O id do lead dentro do payload do postgres_changes (new, ou old no delete). */
function idDoEvento(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { new?: { id?: unknown }; old?: { id?: unknown } };
  const id = p.new?.id ?? p.old?.id;
  return typeof id === "string" ? id : null;
}

/**
 * A CHAVE DE CACHE DO QUADRO — uma só, e exportada.
 *
 * `useMotivosDePerdaDoFunil` lê o quadro pela cache em vez de buscar de novo. Com
 * a chave escrita como literal nos dois lados, mudar a daqui faria aquele hook
 * devolver `[]` em silêncio — a janela de perder voltaria ao padrão do produto,
 * que é exatamente o defeito da #918, e os testes continuariam verdes porque
 * cada um escreve a sua própria literal.
 */
export function chaveDoQuadro(pipelineId: string | null) {
  return ["board", pipelineId] as const;
}

/**
 * ia.vek v1.9.51.4 (Lupa 192902): o que uma AÇÃO recarrega depois de assentar: os quadros do funil (o da loja, a
 * carteira), mas NÃO a faixa sem dono (["board", id, "sem-dono"]), que segue o painel, que segue o quadro. Pela
 * chave-prefixo ["board", id] a faixa ia ao servidor 2 a 3 vezes por clique (MEDIDO no canário).
 */
export function invalidarQuadrosDoFunil(qc: QueryClient, pipelineId: string | null) {
  return qc.invalidateQueries({
    predicate: (q) => q.queryKey[0] === "board" && q.queryKey[1] === pipelineId && q.queryKey[2] !== "sem-dono",
  });
}

/**
 * ia.vek v1.7.7: `"carteira"` = só os leads de que quem pede é dono (o Pipeline
 * do vendedor). A chave de cache COMEÇA pela do quadro (`["board", id, …]`), de
 * propósito: toda invalidação por `["board", id]` alcança as duas, e quem
 * atualiza o cache otimista usa `setQueriesData` com o prefixo.
 */
export type EscopoDoQuadro = "carteira";

export function chaveDaCarteira(pipelineId: string | null) {
  return ["board", pipelineId, "carteira"] as const;
}

export interface OpcoesDoQuadro {
  escopo?: EscopoDoQuadro;
  /**
   * Agrupa os eventos do tempo real numa janela (ms) antes de buscar de novo.
   * Sem isso, cada lead que muda dispara um refetch do quadro inteiro em cada
   * aba aberta — com o pool pequeno, a rajada de leads novos vira fila.
   */
  agruparEventosMs?: number;
  /** v1.9.18: a função do "Ver como" de quem administra; só recorta a apresentação. */
  verComo?: string | null;
  /** v1.9.18: espera saber o "Ver como" antes de baixar o quadro. */
  esperar?: boolean;
}

/**
 * ia.vek economia de dados (a2), Lupa 115452: com uma mutação em curso, a resposta dos cartões espera e o pedido é
 * refeito (no máximo TENTATIVAS_COM_MUTACAO vezes; depois, o quadro inteiro).
 */
export const ESPERA_COM_MUTACAO_MS = 1_000;
export const TENTATIVAS_COM_MUTACAO = 5;

/** ia.vek v1.9.51 (Lupa 012629): o quadro apagado ao voltar a aba solta o clique depois disto, mesmo sem resposta. */
export const TETO_DO_BLOQUEIO_MS = 8_000;

export function useBoard(pipelineId: string | null, opcoes: OpcoesDoQuadro = {}) {
  const qc = useQueryClient();
  const { escopo, agruparEventosMs = 0, verComo = null, esperar = false } = opcoes;
  // ia.vek economia de dados (c), desenho 3104248c (Lupa 010018): a chave ESTÁVEL entre renders. Era um array novo a
  // cada render, o que recriava o `verificar` da rede de segurança e reiniciava o timer dela: MEDIDO na medida zero, o
  // quadro inteiro era relido a cada 76 s ou 108 s (45 s depois do último redesenho), não a cada 45 s. Com o intervalo
  // de minutos, sem esta chave estável a rede NUNCA dispararia numa tela que redesenha (quadro congelado calado).
  const queryKey = useMemo(
    () => (escopo ? [...chaveDaCarteira(pipelineId), verComo] : [...chaveDoQuadro(pipelineId)]),
    [pipelineId, escopo, verComo],
  );
  const agrupador = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soEcoNaLeva = useRef(false);
  // ia.vek economia de dados (a2): os ids da leva (e se algum evento veio sem id), para pedir só esses cartões.
  const idsNaLeva = useRef<Set<string>>(new Set());
  const semIdNaLeva = useRef(false);

  /**
   * ia.vek v1.9.51 (Maestro 011542, CPU): com a aba ESCONDIDA, o evento do tempo real só MARCA o quadro como velho
   * (sem ir ao banco); ao VOLTAR a aba, ele recarrega UMA vez e, até o dado novo chegar, `atualizandoAoVoltar` avisa a
   * tela (que não mostra o velho como se fosse atual). MEDIDO no canário: com a aba escondida, o quadro e o painel
   * recarregavam 44 + 44 vezes em 11 min, sem ninguém olhando. O que AVISA a pessoa (som, contador, notificação de
   * mensagem nova e de lead passado, a central do sino pelo useAgentInbox) NÃO passa por aqui e segue na hora.
   * A regra é por `visibilityState` (aba escondida/minimizada), NÃO por foco: a janela visível no 2º monitor segue ao vivo.
   */
  const pendenteAoVoltar = useRef(false);
  const [atualizandoAoVoltar, setAtualizandoAoVoltar] = useState(false);
  // (Lupa 012629) com o banco lento, o quadro não fica travado: depois de TETO_DO_BLOQUEIO_MS ele volta a aceitar o
  // clique, mostrando o velho com o aviso discreto 'ainda atualizando…' até o dado novo chegar.
  const [aindaAtualizando, setAindaAtualizando] = useState(false);
  const recarregar = useCallback(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      pendenteAoVoltar.current = true;
      void qc.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
      return;
    }
    void qc.invalidateQueries({ queryKey, exact: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave é derivada de pipelineId/escopo/verComo
  }, [qc, pipelineId, escopo, verComo]);
  useEffect(() => {
    const aoVoltar = () => {
      if (document.visibilityState !== "visible" || !pendenteAoVoltar.current) return;
      pendenteAoVoltar.current = false;
      setAtualizandoAoVoltar(true);
      const teto = setTimeout(() => {
        setAtualizandoAoVoltar(false);
        setAindaAtualizando(true);
      }, TETO_DO_BLOQUEIO_MS);
      void qc.refetchQueries({ queryKey, exact: true }).finally(() => {
        clearTimeout(teto);
        setAtualizandoAoVoltar(false);
        setAindaAtualizando(false);
      });
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => document.removeEventListener("visibilitychange", aoVoltar);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave é derivada de pipelineId/escopo/verComo
  }, [qc, pipelineId, escopo, verComo]);

  /**
   * ia.vek economia de dados (a2), desenho 3104248c: a leva do tempo real pede SÓ os cartões que mudaram, e não o
   * quadro inteiro (~8 MB puxados pelo app a cada recarga). O evento só diz QUAL id olhar; o cartão vem da rota de
   * sessão, nunca do `payload.new`. Volta à recarga inteira (`recarregar`, com a regra da aba escondida) quando:
   *   - a aba está escondida (marca o quadro como velho; ao voltar, 1 recarga inteira, como já era);
   *   - o plano pede (id que não está na tela, evento sem id, mais de 50 ids, sem quadro);
   *   - o quadro inteiro já está a caminho (ele é que manda; o React Query o recomeça, como antes);
   *   - a rota dos cartões falhou, ou o funil e as etapas mudaram (estrutural).
   * Os pedidos de cartões vão em FILA (um de cada vez): a resposta mais velha nunca chega depois da mais nova. Se um
   * quadro inteiro chegou ou saiu enquanto os cartões vinham, ele começou DEPOIS do evento e já traz a mudança: os
   * cartões não entram por cima dele.
   * (Lupa 115452) Com uma MUTAÇÃO em curso (o arrasto, a edição otimista do cartão), a resposta dos cartões NÃO entra:
   * ela foi lida antes do commit e desfaria o otimismo (o cartão voltaria à etapa velha sob o cursor, e com o updated_at
   * velho o 2º arrasto daria 409). O `useMoveCard.onMutate` cancela a recarga inteira em voo pelo mesmo motivo. O
   * pedido é refeito depois de ESPERA_COM_MUTACAO_MS (a mudança do evento não se perde); depois de
   * TENTATIVAS_COM_MUTACAO, o quadro inteiro.
   */
  const cargasInteiras = useRef(0);
  const filaDosCartoes = useRef<Promise<void>>(Promise.resolve());
  const esperasComMutacao = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const atualizarCartoes = useCallback(
    (ids: Iterable<string>, semId = false) => {
      const pedirCartoes = (lista: string[], tentativa: number) => {
        filaDosCartoes.current = filaDosCartoes.current.then(async () => {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            recarregar();
            return;
          }
          const plano = planejarLeva(qc.getQueryData<BoardData>(queryKey), lista, semId);
          if (plano.tipo === "inteiro" || qc.isFetching({ queryKey, exact: true }) > 0) {
            recarregar();
            return;
          }
          const depoisDaMutacao = () => {
            if (tentativa >= TENTATIVAS_COM_MUTACAO) {
              recarregar();
              return;
            }
            const espera = setTimeout(() => {
              esperasComMutacao.current.delete(espera);
              pedirCartoes(lista, tentativa + 1);
            }, ESPERA_COM_MUTACAO_MS);
            esperasComMutacao.current.add(espera);
          };
          if (qc.isMutating() > 0) {
            depoisDaMutacao();
            return;
          }
          const cargas = cargasInteiras.current;
          let resposta: BoardData;
          try {
            resposta = await fetchCartoesDoQuadro(pipelineId as string, escopo, verComo, plano.ids);
          } catch {
            recarregar();
            return;
          }
          if (cargasInteiras.current !== cargas || qc.isFetching({ queryKey, exact: true }) > 0) return;
          if (qc.isMutating() > 0) {
            depoisDaMutacao();
            return;
          }
          const atual = qc.getQueryData<BoardData>(queryKey);
          const junto = atual ? aplicarCartoes(atual, plano.ids, resposta) : null;
          if (!junto) {
            recarregar();
            return;
          }
          qc.setQueryData<BoardData>(queryKey, junto);
        });
      };
      pedirCartoes([...ids], 0);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave é derivada de pipelineId/escopo/verComo
    [qc, pipelineId, escopo, verComo, recarregar],
  );

  /**
   * Cards que acabaram de mudar POR EVENTO REMOTO — o pulso da Wave 3.
   *
   * Só entra aqui o que veio de fora: a própria ação já tem feedback (o card se
   * move sob o cursor) e pulsar nela seria ruído com cara de novidade. Cada id
   * sai sozinho depois de PULSE_MS: o pulso acontece UMA vez e cessa, em vez de
   * virar destaque persistente.
   */
  const [pulses, setPulses] = useState<Map<string, number>>(new Map());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const quadro = await fetchBoard(pipelineId as string, escopo, verComo);
      // ia.vek economia de dados (a2): conta as cargas INTEIRAS, para os cartões em voo não entrarem por cima delas.
      cargasInteiras.current += 1;
      return quadro;
    },
    enabled: !!pipelineId && !esperar,
  });
  // ia.vek v1.9.26: o board chegou (ou falhou): os pedidos que não desenham o cartão seguem.
  const chegou = query.isSuccess || query.isError;
  useEffect(() => {
    if (chegou) liberarDepoisDoQuadro();
  }, [chegou]);

  const onChange = useCallback(
    (payload: unknown) => {
      // ia.vek v1.9.51 (CPU): `exact`: o tempo real recarrega SÓ este quadro. Sem ele, a chave ["board", id] casava como
      // prefixo a faixa sem dono (["board", id, "sem-dono"]) e a carteira do mesmo funil, que iam ao banco a cada evento
      // (a faixa já recarrega pelo próprio efeito, quando o quadro recarrega: ia 2 vezes).
      // Conservative: invalidate the board on any change. Optimistic patches
      // arrive faster via useMoveCard's onMutate; this just reconciles
      // cross-user changes within ~250ms.
      const leadId = idDoEvento(payload);
      if (agruparEventosMs > 0) {
        // ia.vek v1.9.51.4 (Lupa 192902): se TODOS os eventos da leva são o eco de uma ação MINHA (a marca do
        // local-echo, aberta pela mutação até ela assentar + a folga), a leva não recarrega o quadro: a própria ação
        // já recarrega no onSettled, DEPOIS do commit, e vê o mesmo dado. Um evento de fora (outro lead, outra pessoa,
        // ou sem id) na leva = recarrega como antes. MEDIDO no canário: era a 2ª ida do quadro em cada clique.
        // O RISCO aceito (Lupa 202643): o onSettled da ação recarrega DEPOIS do commit, então uma mudança de OUTRA
        // pessoa que entrou ANTES disso já vem junto. Só se perde a que entra entre o onSettled e o fim da folga do
        // local-echo (~1 s), no MESMO lead, numa leva só de ecos; o quadro se corrige no próximo evento (ou ao voltar a
        // aba). É a mesma janela que o pulso já aceita. Quem mexer aqui: não alongue a folga sem rever isto.
        const eco = !!leadId && ehEcoLocal(leadId);
        if (leadId) idsNaLeva.current.add(leadId);
        else semIdNaLeva.current = true;
        if (!agrupador.current) {
          soEcoNaLeva.current = eco;
          agrupador.current = setTimeout(() => {
            agrupador.current = null;
            const ids = idsNaLeva.current;
            const semId = semIdNaLeva.current;
            idsNaLeva.current = new Set();
            semIdNaLeva.current = false;
            if (soEcoNaLeva.current) return;
            // ia.vek economia de dados (a2): só os cartões da leva (o id desconhecido pede o quadro inteiro).
            atualizarCartoes(ids, semId);
          }, agruparEventosMs);
        } else if (!eco) {
          soEcoNaLeva.current = false;
        }
      } else {
        atualizarCartoes(leadId ? [leadId] : [], !leadId);
      }

      // Janela, não marca gasta por evento: uma ação minha chega aqui em DUAS
      // parcelas (o movimento e o carimbo de `last_activity_at` da atividade).
      if (!leadId || ehEcoLocal(leadId)) return;

      // CONTADOR, não booleano. Com um Set, o segundo evento remoto no mesmo
      // card dentro da janela não mudava nada: o id já estava lá, a classe
      // nunca saía do elemento e a animação CSS não reinicia sem a classe
      // sair — pior, o timeout do primeiro evento apagava tudo no meio do
      // segundo. Chegava coisa de fora e a tela não dizia nada, que é o pecado
      // que esta peça existe para matar.
      setPulses((atual) => {
        const proximo = new Map(atual);
        proximo.set(leadId, (proximo.get(leadId) ?? 0) + 1);
        return proximo;
      });

      // Cada evento reinicia a contagem: a janela é do ÚLTIMO evento.
      const anterior = timers.current.get(leadId);
      if (anterior) clearTimeout(anterior);
      timers.current.set(
        leadId,
        setTimeout(() => {
          timers.current.delete(leadId);
          setPulses((atual) => {
            if (!atual.has(leadId)) return atual;
            const proximo = new Map(atual);
            proximo.delete(leadId);
            return proximo;
          });
        }, PULSE_MS),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave é derivada de pipelineId/escopo
    [qc, pipelineId, escopo, agruparEventosMs, recarregar, atualizarCartoes],
  );

  // O STATUS DO CANAL NÃO PODE SER DESCARTADO. `useRealtimeChannel` calcula
  // SUBSCRIBED / CHANNEL_ERROR / TIMED_OUT / CLOSED e, sem atribuir o retorno,
  // esse valor morria na linha seguinte — enquanto ele é o único que separa
  // DUAS FAMÍLIAS INTEIRAS de causa: "a assinatura morreu" e "nada aconteceu"
  // têm exatamente a mesma aparência na tela, que é silêncio.
  //
  // Assinatura que morre calada é peça sem sinal de vida: o "log morto" do
  // checklist do sistema vivo, na versão cara, porque a tela continua parecendo
  // certa enquanto o board já não escuta mais nada.
  const { status: realtimeStatus, ultimaEntrega } = useRealtimeChannel({
    name: pipelineId ? `kanban-${pipelineId}${escopo ? `-${escopo}` : ""}` : "kanban-disabled",
    postgresChanges: pipelineId
      ? {
          event: "*",
          schema: "public",
          table: "crm_leads",
          filter: `pipeline_id=eq.${pipelineId}`,
        }
      : undefined,
    onChange,
    enabled: !!pipelineId,
  });

  // ia.vek v1.9.5 (CRM-179): a PRÉVIA DA ÚLTIMA MENSAGEM no cartão muda sem
  // recarregar. A prévia mora na CONVERSA (`last_message_preview`), não no
  // lead — então o canal acima, que escuta `crm_leads`, nunca a via. Este
  // escuta as conversas da empresa (a RLS entrega só as que a pessoa vê) e
  // recarrega o quadro quando a conversa de um cliente DESTE quadro muda,
  // juntando a rajada de mensagens numa leitura só.
  const orgDoQuadro = (query.data as BoardData | undefined)?.pipeline?.organization_id ?? null;
  const contatosDoQuadro = useRef<Set<string>>(new Set());
  useEffect(() => {
    contatosDoQuadro.current = new Set(
      ((query.data as BoardData | undefined)?.leads ?? [])
        .map((l) => (l as { contact_id?: string | null }).contact_id)
        .filter((c): c is string => Boolean(c)),
    );
  }, [query.data]);
  const agrupadorDaConversa = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ia.vek economia de dados (a2): os contatos da leva de conversas; ao fim dela, só os cartões desses contatos.
  const contatosNaLeva = useRef<Set<string>>(new Set());
  const aoMudarAConversa = useCallback(
    (payload: unknown) => {
      const nova = (payload as { new?: { id?: string; contact_id?: string | null } } | null)?.new;
      if (!nova?.contact_id || !contatosDoQuadro.current.has(nova.contact_id)) return;
      // ia.vek v1.9.18: o cartão sobe na hora, com o que o tempo real trouxe; baixar o
      // quadro inteiro levava segundos. A recarga abaixo só reconcilia, sem pressa.
      if (nova.id) {
        const conversa = nova as Parameters<typeof aplicarConversaNoQuadro>[1];
        qc.setQueryData<BoardData>(queryKey, (atual) =>
          atual ? { ...atual, leads: aplicarConversaNoQuadro(atual.leads, conversa) } : atual,
        );
      }
      contatosNaLeva.current.add(nova.contact_id);
      if (agrupadorDaConversa.current) return;
      agrupadorDaConversa.current = setTimeout(() => {
        agrupadorDaConversa.current = null;
        const contatos = contatosNaLeva.current;
        contatosNaLeva.current = new Set();
        // ia.vek economia de dados (a2): a reconciliação pede só os cartões dos contatos da leva, não o quadro inteiro.
        const ids = idsDosContatos(qc.getQueryData<BoardData>(queryKey), contatos);
        if (ids.length > 0) atualizarCartoes(ids);
      }, Math.max(agruparEventosMs, 30_000));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a chave é derivada de pipelineId/escopo
    [qc, pipelineId, escopo, agruparEventosMs, recarregar, atualizarCartoes],
  );
  useRealtimeChannel({
    name: pipelineId && orgDoQuadro ? `kanban-conversas-${pipelineId}${escopo ? `-${escopo}` : ""}` : "kanban-conversas-disabled",
    postgresChanges: orgDoQuadro
      ? { event: "UPDATE", schema: "public", table: "conversations", filter: `organization_id=eq.${orgDoQuadro}` }
      : undefined,
    onChange: aoMudarAConversa,
    enabled: !!pipelineId && !!orgDoQuadro,
  });
  useEffect(
    () => () => {
      if (agrupadorDaConversa.current) clearTimeout(agrupadorDaConversa.current);
    },
    [],
  );

  // Timers pendentes morrem com o componente — senão um setState chega depois
  // do unmount e o React reclama (e o Map de timers vaza).
  useEffect(() => {
    const pendentes = timers.current;
    const esperas = esperasComMutacao.current;
    return () => {
      for (const t of pendentes.values()) clearTimeout(t);
      pendentes.clear();
      for (const t of esperas) clearTimeout(t);
      esperas.clear();
      if (agrupador.current) clearTimeout(agrupador.current);
    };
  }, []);

  // A REDE DE SEGURANÇA. Sem ela, um canal que para de entregar deixa o board
  // congelado num passado que parece presente — e nem voltar para a aba
  // conserta. A assinatura é a contagem de leads mais o maior `updated_at`: é
  // sensível a exatamente o que o canal deveria ter trazido (lead novo, lead
  // movido, lead editado) e barata de calcular a cada verificação.
  // ia.vek economia de dados (c): a rede pergunta a assinatura ao servidor (rota leve) e só relê o quadro inteiro se
  // ela for diferente da tela; e confere a cada INTERVALO_DA_REDE_DO_QUADRO_MS, não a cada 45 s.
  const seguranca = useRefetchDeSeguranca<BoardData>({
    queryKey,
    assinatura: (d) => assinaturaDosLeads(d?.leads as Array<{ updated_at?: string | null }> | undefined),
    buscarAssinatura: () => fetchAssinaturaDoQuadro(pipelineId as string, escopo, verComo),
    intervaloMs: INTERVALO_DA_REDE_DO_QUADRO_MS,
    ultimaEntrega,
    enabled: !!pipelineId,
  });

  return { ...query, pulses, realtimeStatus, seguranca, atualizandoAoVoltar, aindaAtualizando };
}
