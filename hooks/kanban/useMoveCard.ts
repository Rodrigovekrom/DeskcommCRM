"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { invalidarQuadrosDoFunil } from "@/hooks/kanban/useBoard";
import { liberarEcoLocal, marcarEcoLocal } from "@/lib/kanban/local-echo";
import { ApiError } from "@/lib/api/types";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { VendaDaLoja } from "@/lib/iavek/venda-da-loja";
import type { Lead } from "@/lib/types/leads";
import type { BoardData } from "@/lib/kanban/types";

export interface MoveArgs {
  leadId: string;
  stageId: string;
  positionInStage: number;
  expectedUpdatedAt: string;
  /**
   * Os campos que o diálogo de campos obrigatórios coletou (issue #1536) —
   * viajam NA MESMA escrita que muda a etapa, nunca num PATCH anterior.
   */
  customFields?: Record<string, unknown>;
  /** O motivo do ganho coletado pelo mesmo diálogo, quando o destino fecha. */
  wonReason?: string;
  /** ia.vek v1.9.12: valor final e data, na loja de carros. */
  venda?: VendaDaLoja;
  /** ia.vek v1.9.18: por onde veio, para a auditoria. */
  via?: "arrasto" | "botao" | "desfazer";
  /** ia.vek v1.9.45 (CRM-294): "AAAA-MM", quando o destino é a Compra futura. */
  compraFuturaMes?: string;
  /** ia.vek v1.9.59.2: o motivo para tirar o lead do Perdido (texto livre, vai à linha do tempo). */
  motivoReabertura?: string;
}

/**
 * O arrasto que o servidor RECUSOU por `reabertura_cria_novo` (issue #1538) e
 * que tem porta: o funil é `novo_negocio`, o card encerrado continua encerrado,
 * e a saída é criar a nova tentativa. Guardada AQUI, no próprio hook do arrasto,
 * porque este é o único lugar que conhece os dois lados ao mesmo tempo — o card
 * que foi arrastado e a etapa que ele tentou alcançar (a retomada nasce justamente
 * na etapa em que o operador soltou o card).
 */
export interface RetomadaPendente {
  leadId: string;
  stageId: string;
}

/** O que a recusa `required_fields_missing` devolve para a tela abrir o diálogo. */
export interface RecusaDeCampos {
  /** Os argumentos originais do move — o diálogo só acrescenta o que coletou. */
  args: MoveArgs;
  faltando: { chave: string; rotulo: string; tipo?: string; opcoes?: { value: string; label: string }[] }[];
}

interface OpcoesDeMove {
  /**
   * A recusa de campos obrigatórios vira DIÁLOGO, não toast (issue #1536):
   * toast diz "deu errado" sem o que fazer; o diálogo pede só o que falta e
   * reenvia o MESMO move. Quem não passa esta opção (outros consumidores do
   * hook) cai no `showApiError` de sempre.
   */
  onCamposFaltando?: (recusa: RecusaDeCampos) => void;
  /**
   * A recusa `reabertura_cria_novo` (issue #1538) também vira diálogo: o funil
   * retoma como novo negócio, e a tela oferece criar a nova tentativa na etapa
   * em que o card foi solto. Sem esta opção, cai no toast de sempre.
   */
  onRetomada?: (retomada: RetomadaPendente) => void;
  /**
   * ia.vek v1.8.3: a TRAVA DA LOJA (0590, `iavek_campos_obrigatorios`) cobra
   * guardião, vendedor, etiquetas e contexto — coisas que o diálogo do funil
   * não preenche. A tela mostra o que falta e leva à ficha do lead. Sem esta
   * opção, cai no toast de sempre.
   */
  onTravaDaLoja?: (trava: TravaDaLoja) => void;
  /** ia.vek v1.9.20 (0608): mover para Agendado sem horário abre a janela de agendar. */
  onAgendadoSemHorario?: (args: MoveArgs) => void;
  /**
   * ia.vek v1.9.59.2: tirar do Perdido sem o motivo (`motivo_da_reabertura_obrigatorio`) abre a janela do
   * motivo com o MESMO movimento (rede de segurança: a tela já pergunta antes; o Desfazer de uma perda ou de uma
   * venda cai aqui, e a tela decide pelo status do lead se a janela é a do Perdido ou a do Vendido).
   */
  onMotivoDaReabertura?: (args: MoveArgs) => void;
  /**
   * ia.vek v1.9.71: reabrir um cartão cujo cliente JÁ tem outro aberto é recusado (`cliente_ja_tem_cartao_aberto`, 409),
   * com o ponteiro para o cartão aberto. A tela mostra o aviso com "Abrir esse cartão". Sem esta opção, cai no toast.
   */
  onClienteJaTemCartao?: (outro: OutroCartaoDaRecusa, args: MoveArgs) => void;
}

/** O ponteiro que a recusa `cliente_ja_tem_cartao_aberto` devolve em `details`. */
export interface OutroCartaoDaRecusa {
  lead_id: string;
  pipeline_id: string;
  stage_id: string;
  owner_user_id: string | null;
  dono_nome: string | null;
}

/** O que a recusa da trava da loja devolve: o lead e os rótulos do que falta. */
export interface TravaDaLoja {
  leadId: string;
  faltam: string[];
}

export function useMoveCard(pipelineId: string, opcoes: OpcoesDeMove = {}) {
  const qc = useQueryClient();
  const queryKey = ["board", pipelineId] as const;

  return useMutation({
    mutationFn: async (args: MoveArgs) => {
      // Minha própria ação não pulsa: o card já se moveu sob o cursor.
      marcarEcoLocal(args.leadId);
      return apiClient.post<{ data: Lead }>(`/api/v1/leads/${args.leadId}/move`, {
        stage_id: args.stageId,
        position_in_stage: args.positionInStage,
        expected_updated_at: args.expectedUpdatedAt,
        ...(args.customFields ? { custom_fields: args.customFields } : {}),
        ...(args.wonReason !== undefined ? { won_reason: args.wonReason } : {}),
        ...(args.venda ? { venda: args.venda } : {}),
        ...(args.via ? { via: args.via } : {}),
        ...(args.compraFuturaMes ? { compra_futura_mes: args.compraFuturaMes } : {}),
        ...(args.motivoReabertura ? { motivo_reabertura: args.motivoReabertura } : {}),
      });
    },
    // ia.vek v1.7.7: por PREFIXO (`setQueriesData`) — o mesmo funil pode estar
    // em cache como quadro (`["board", id]`) e como carteira do vendedor
    // (`["board", id, "carteira"]`); o card tem de andar nos dois.
    // v1.8.2: o prefixo também alcança a faixa "sem dono" do Pipeline do
    // vendedor (`["board", id, "sem-dono"]`), que NÃO é quadro (`{ total, itens }`).
    // Sem o `Array.isArray`, o `.leads.map` lançava, o POST nunca saía e a tela
    // dizia "Erro inesperado" — nenhum arrasto andava no Pipeline do vendedor.
    onMutate: async (args) => {
      await qc.cancelQueries({ queryKey });
      const snapshots = qc.getQueriesData<BoardData>({ queryKey });
      qc.setQueriesData<BoardData>({ queryKey }, (atual) =>
        atual && Array.isArray(atual.leads)
          ? {
              ...atual,
              leads: atual.leads.map((l) =>
                l.id === args.leadId
                  ? { ...l, stage_id: args.stageId, position_in_stage: args.positionInStage }
                  : l,
              ),
            }
          : atual,
      );
      return { snapshots };
    },
    onSuccess: (res, args) => {
      // A resposta é o lead como o servidor o deixou, com o `updated_at` final.
      // Sem gravá-la aqui, o cache seguia com o valor de antes até o refetch do
      // `onSettled` chegar, e arrastar o mesmo card de novo nesse intervalo
      // mandava `expected_updated_at` velho → 409 (issue #916).
      qc.setQueriesData<BoardData>({ queryKey }, (atual) =>
        atual && Array.isArray(atual.leads)
          ? {
              ...atual,
              leads: atual.leads.map((l) => (l.id === args.leadId ? { ...l, ...res.data } : l)),
            }
          : atual,
      );
    },
    onError: (err, args, ctx) => {
      for (const [chave, dado] of ctx?.snapshots ?? []) qc.setQueryData(chave, dado);
      if (err instanceof ApiError && err.status === 409) {
        // Reconcile authoritative state — server already gave new updated_at.
        void invalidarQuadrosDoFunil(qc, pipelineId);
      }
      if (err instanceof ApiError && err.code === "reabertura_cria_novo" && opcoes.onRetomada) {
        // NÃO toast: um "erro" genérico mentiria sobre uma recusa que tem
        // porta. O diálogo É a resposta — e ele leva a etapa que o operador
        // alvejou, para a retomada nascer no lugar certo. Vem ANTES do ramo de
        // campos: o servidor recusa a reabertura antes da régua de campos.
        opcoes.onRetomada({ leadId: args.leadId, stageId: args.stageId });
        return;
      }
      // O DIAGNÓGOSTO em vez do toast (issue #1536): a recusa traz em
      // `details.faltando` chave e rótulo de cada campo — é a tela que sabe
      // transformar isso em formulário, então quem move é quem decide como
      // perguntar. O rollback acima já devolveu o card; o reenvio parte do
      // MESMO `expected_updated_at`, porque a recusa veio antes de qualquer
      // escrita — não há segundo carimbo para recolher.
      if (err instanceof ApiError && err.code === "cliente_ja_tem_cartao_aberto" && opcoes.onClienteJaTemCartao) {
        const d = (err.details ?? {}) as Partial<OutroCartaoDaRecusa>;
        if (typeof d.lead_id === "string" && typeof d.pipeline_id === "string") {
          opcoes.onClienteJaTemCartao(
            {
              lead_id: d.lead_id,
              pipeline_id: d.pipeline_id,
              stage_id: typeof d.stage_id === "string" ? d.stage_id : "",
              owner_user_id: typeof d.owner_user_id === "string" ? d.owner_user_id : null,
              dono_nome: typeof d.dono_nome === "string" ? d.dono_nome : null,
            },
            args,
          );
          return;
        }
      }
      if (err instanceof ApiError && err.code === "motivo_da_reabertura_obrigatorio" && opcoes.onMotivoDaReabertura) {
        opcoes.onMotivoDaReabertura(args);
        return;
      }
      if (err instanceof ApiError && err.code === "iavek_agendado_sem_horario" && opcoes.onAgendadoSemHorario) {
        opcoes.onAgendadoSemHorario(args);
        return;
      }
      const faltam = (err instanceof ApiError ? err.details?.faltam : undefined) as string[] | undefined;
      if (
        err instanceof ApiError &&
        err.code === "iavek_campos_obrigatorios" &&
        Array.isArray(faltam) &&
        faltam.length > 0 &&
        opcoes.onTravaDaLoja
      ) {
        opcoes.onTravaDaLoja({ leadId: args.leadId, faltam });
        return;
      }
      const faltando = (err instanceof ApiError ? err.details?.faltando : undefined) as
        | RecusaDeCampos["faltando"]
        | undefined;
      if (err instanceof ApiError && err.status === 422 && Array.isArray(faltando) && faltando.length > 0) {
        if (opcoes.onCamposFaltando) {
          opcoes.onCamposFaltando({ args, faltando });
          return;
        }
      }
      showApiError(err);
    },
    onSettled: (_data, _err, args) => {
      // A marca fecha com a AÇÃO, não com o relógio: daqui em diante só a folga
      // curta do último evento da cascata (ver lib/kanban/local-echo.ts).
      liberarEcoLocal(args.leadId);
      void invalidarQuadrosDoFunil(qc, pipelineId);
    },
  });
}
