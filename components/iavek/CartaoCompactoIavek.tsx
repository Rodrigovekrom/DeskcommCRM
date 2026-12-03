"use client";
/**
 * ia.vek v1.9.68 — o CARTÃO COMPACTO do quadro (o D1b aprovado pelo Rodrigo em 03/12; Maestro 044256).
 *
 * Duas linhas, ~75 px, para caberem 5 cartões no celular de 390x844 com o topo fechado:
 *   1ª: o nome do lead + o OLHINHO no canto superior direito (abre a organização do lead);
 *   2ª: o responsável + a hora da última mensagem + o botão "Conversa" (com as não lidas).
 * Na lateral, o botão MOVER (o mesmo menu do "Mover para a coluna:", com as colunas REAIS do funil). Arrastar continua.
 * SEM termômetro (fica para outra versão, quando a régua existir).
 *
 * O OLHINHO mostra o que saiu do cartão (Rodrigo 03/12, Maestro 044742): a última mensagem, o próximo passo com a
 * data (o "objetivo": no sistema é a mesma tarefa aberta), troca/pagamento/entrada (os chips continuam editáveis), o
 * carro do anúncio -> o de interesse, os avisos (faltam N, sem tarefa/parado, carro indisponível, já vi), o menu de
 * ações e "Abrir o lead completo". SEM nota interna e SEM linha do tempo (quem quiser abre a conversa/o lead), e
 * nenhuma consulta a mais.
 * Onde não há dado: "—". No celular abre no toque; no PC, no clique (a dica aparece ao passar o mouse).
 *
 * Um layout só, responsivo: o mesmo cartão no celular e no PC.
 */
import { useContext, useState, type SyntheticEvent } from "react";

import { CorpoDoCartaoIavek, quandoFalou, rotuloDoResponsavel } from "@/components/iavek/CartaoIavek";
import { ConversaNoQuadroContext } from "@/components/iavek/conversa-no-quadro-contexto";
import { temAlvoParaAbrir } from "@/components/kanban/AbrirConversaDoLead";
import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";
import { MoverParaColuna } from "@/components/kanban/mover-no-quadro";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { semConversa } from "@/lib/iavek/filtro-nao-respondidos";
import { esperandoDesde } from "@/lib/iavek/ordem-do-quadro";
import type { CardInput } from "@/lib/kanban/card-state";
import type { Lead } from "@/lib/types/leads";
import { ChatCircle, Eye } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/** Os textos do cartão compacto num ponto só (o guardião de i18n lê `t(TEXTOS_DO_CARTAO.x)` desta tabela). */
export const TEXTOS_DO_CARTAO = {
  olhinho: "Ver a organização do lead",
  ultimaMensagem: "Última mensagem",
  carroDoAnuncio: "Carro do anúncio",
  abrirLead: "Abrir o lead completo ›",
  conversa: "Conversa",
  comecar: "Começar",
  semContato: "Sem contato",
  fechar: "toque fora para fechar",
} as const;

const parar = (e: SyntheticEvent) => e.stopPropagation();
/** O olhinho e o menu abrem em portal, mas o evento do React sobe pela árvore: sem parar, o toque abriria o dossiê
 *  por baixo, e o pointerdown começaria um arrasto do cartão. */
const PARAR_TUDO = {
  onClick: parar,
  onKeyDown: parar,
  onPointerDown: parar,
  onMouseDown: parar,
  onTouchStart: parar,
};

function textoOuTraco(v: unknown): string {
  return typeof v === "string" && v.trim() ? v.trim() : "—";
}

export function CartaoCompactoIavek({
  card,
  lead,
  pipelineId,
  isSelected,
  isSelecting,
  onSelect,
  decidirClique,
  onOpen,
}: {
  card: CardInput;
  lead: Lead;
  pipelineId: string;
  isSelected?: boolean;
  isSelecting?: boolean;
  onSelect?: (leadId: string, gesto: "alterna" | "intervalo") => void;
  decidirClique: (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => void;
  onOpen?: (leadId: string) => void;
}) {
  const t = useT();
  const idioma = useTagDeIdioma();
  const abrirNoQuadro = useContext(ConversaNoQuadroContext);
  const [olhinho, setOlhinho] = useState(false);
  const falou = quandoFalou(lead.conversa?.last_message_at ?? null, idioma, t);
  const espera = esperandoDesde(lead, card.stageName);
  const marcaSemConversa = lead.status === "open" && semConversa(lead);
  const podeAbrir = lead.conversa != null || temAlvoParaAbrir(lead.contact_id, lead.contact_phone);
  const naoLidas = espera !== null ? (lead.conversa?.nao_lidas ?? 0) : 0;
  const campos = (lead.custom_fields ?? {}) as Record<string, unknown>;

  return (
    <div className="flex items-stretch gap-2" data-testid="cartao-compacto" data-lead-id={lead.id}>
      <div className="min-w-0 flex-1">
        {/* 1ª linha: o nome + o olhinho */}
        <div className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={Boolean(isSelected)}
            aria-label={`${t("Selecionar")}: ${card.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelect?.(card.id, e.shiftKey ? "intervalo" : "alterna");
            }}
            onChange={() => {
              /* estado vem de `isSelected` */
            }}
            className={cn(
              "h-4 w-4 shrink-0 cursor-pointer accent-accent transition-opacity",
              "focus:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
              isSelected || isSelecting ? "opacity-100" : "opacity-0 group-hover:opacity-100",
              // no celular a caixa só aparece quando já há seleção: não rouba a largura do nome
              !(isSelected || isSelecting) && "max-md:hidden",
            )}
          />
          <h3 className="min-w-0 flex-1 truncate text-sm font-semibold leading-5 text-text">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                decidirClique(e);
              }}
              className="max-w-full truncate text-left hover:underline"
              title={card.title}
            >
              {card.title}
            </button>
          </h3>
          <Popover open={olhinho} onOpenChange={setOlhinho}>
            <PopoverTrigger asChild>
              <button
                type="button"
                // (Lupa 050103 o1) quem abre e fecha é SÓ o gatilho do Radix (onOpenChange); aqui só se para a propagação
                // (o clique não abre o dossiê do cartão nem começa arrasto)
                {...PARAR_TUDO}
                aria-label={t(TEXTOS_DO_CARTAO.olhinho)}
                title={t(TEXTOS_DO_CARTAO.olhinho)}
                data-testid="olhinho-do-lead"
                className={cn(
                  "grid h-7 w-7 shrink-0 place-items-center rounded-full border transition-colors",
                  olhinho ? "border-primary bg-primary text-primary-foreground" : "border-border text-text-muted hover:border-border-strong",
                )}
              >
                <Eye size={15} aria-hidden />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 max-w-[calc(100vw-24px)] p-3 text-xs" {...PARAR_TUDO} data-testid="olhinho-aberto">
              <div className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto">
                <p className="text-sm font-semibold text-text">{card.title}</p>
                <dl className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-1">
                  <dt className="text-text-muted">{t(TEXTOS_DO_CARTAO.ultimaMensagem)}</dt>
                  <dd className="break-words text-text" data-testid="olhinho-ultima-mensagem">
                    {textoOuTraco(lead.conversa?.preview)}
                    {falou ? <span className="text-text-muted"> · {falou}</span> : null}
                  </dd>
                  <dt className="text-text-muted">{t(TEXTOS_DO_CARTAO.carroDoAnuncio)}</dt>
                  <dd className="break-words text-text" data-testid="olhinho-carro-anuncio">{textoOuTraco(campos.carro_anuncio)}</dd>
                </dl>
                {/* o corpo de sempre (responsável, guardião, próximo passo, troca/pagamento, faltam N, avisos, carro) */}
                <CorpoDoCartaoIavek lead={lead} pipelineId={pipelineId} nomeDaEtapa={card.stageName} noOlhinho />
                <div className="mt-1 flex items-center justify-between gap-2 border-t border-border pt-2">
                  <span className="text-[11px] text-text-muted max-md:block md:hidden">{t(TEXTOS_DO_CARTAO.fechar)}</span>
                  <KanbanCardActions lead={lead} pipelineId={pipelineId} />
                  <button
                    type="button"
                    className="ml-auto font-semibold text-primary hover:underline"
                    data-testid="abrir-lead-completo"
                    onClick={() => {
                      setOlhinho(false);
                      onOpen?.(card.id);
                    }}
                  >
                    {t(TEXTOS_DO_CARTAO.abrirLead)}
                  </button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {/* 2ª linha: o responsável + a hora da última mensagem + "Conversa" */}
        <div className="mt-1.5 flex items-center gap-2 text-xs">
          <span className="min-w-0 truncate text-text" data-testid="responsavel-no-cartao">
            {rotuloDoResponsavel(card.owner, t)}
          </span>
          {falou && (
            <span
              className={cn("shrink-0 whitespace-nowrap tabular-nums", espera !== null ? "font-semibold text-amber-700" : "text-text-muted")}
              data-testid="ultimo-horario"
              data-esperando={espera !== null ? "true" : undefined}
            >
              {falou}
            </span>
          )}
          <button
            type="button"
            disabled={!podeAbrir || !abrirNoQuadro}
            onClick={(e) => {
              e.stopPropagation();
              abrirNoQuadro?.(lead.id);
            }}
            onPointerDown={parar}
            title={podeAbrir ? t("Abrir a conversa aqui, sem sair do quadro") : t("Este lead não tem contato: não há com quem conversar.")}
            className={cn(
              "ml-auto flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-semibold transition-colors",
              podeAbrir ? "bg-primary text-primary-foreground hover:bg-primary/90" : "cursor-not-allowed border border-dashed text-text-muted",
            )}
            data-testid="botao-abrir-conversa"
          >
            <ChatCircle size={14} aria-hidden />
            {podeAbrir ? (marcaSemConversa ? t(TEXTOS_DO_CARTAO.comecar) : t(TEXTOS_DO_CARTAO.conversa)) : t(TEXTOS_DO_CARTAO.semContato)}
            {naoLidas > 0 && (
              <span
                className="rounded-full bg-amber-500 px-1.5 text-[11px] font-bold text-white tabular-nums"
                aria-label={`${naoLidas} ${t("sem ler")}`}
                data-testid="nao-lidas"
              >
                {naoLidas}
              </span>
            )}
          </button>
        </div>
      </div>
      <MoverParaColuna lead={lead} lateral />
    </div>
  );
}
