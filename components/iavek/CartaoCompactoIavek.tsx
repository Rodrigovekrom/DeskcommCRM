"use client";
/**
 * ia.vek v1.9.70 — o CARTÃO DO QUADRO, desenho novo (Rodrigo 03/12; Maestro 182816). Só a apresentação: os dados, as
 * rotas e as regras são os da v1.9.68 (o D1b), que este arquivo substitui na tela.
 *
 *   topo:  o nome do lead INTEIRO (até 2 linhas, quebra em vez de cortar) + o OLHINHO no canto superior direito
 *          (o mesmo de antes: abre a organização do lead). Não há menu de 3 pontinhos;
 *   meio:  o carro de interesse · o valor; o dono (ou "Sem dono") · há quanto tempo foi a última mensagem;
 *          a etiqueta do lead (a 1ª, e "+N" se houver mais);
 *   baixo: MOVER à esquerda, na horizontal (◀ ▶ são só enfeite; o botão abre o MESMO menu das colunas REAIS do funil)
 *          e ABRIR CONVERSA à direita, discreto (a MESMA ação do "Conversa" de antes, com as não lidas).
 * SEM o relógio das 72h (ele fica dentro da conversa, com o MANTER ATIVO) e SEM termômetro.
 *
 * A "última mensagem" é `conversations.last_message_at` — o MESMO campo que o cartão já mostrava ("hoje 14:32"):
 * a última mensagem da conversa, de qualquer lado (do lead ou nossa). Agora relativa ("há 2 h"); a hora exata fica
 * no `title`.
 *
 * O OLHINHO (v1.9.68, sem mudança) mostra o que não está no cartão: a última mensagem, o próximo passo com a data,
 * troca/pagamento/entrada, o carro do anúncio, os avisos, o menu de ações e "Abrir o lead completo".
 * No celular abre no toque; no PC, no clique. Um layout só, responsivo: o mesmo cartão no celular e no PC.
 */
import { useContext, useState, type SyntheticEvent } from "react";

import { CorpoDoCartaoIavek, quandoFalou, rotuloDoResponsavel } from "@/components/iavek/CartaoIavek";
import { ConversaNoQuadroContext } from "@/components/iavek/conversa-no-quadro-contexto";
import { temAlvoParaAbrir } from "@/components/kanban/AbrirConversaDoLead";
import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";
import { useNomeDoCarro } from "@/components/contacts/CampoDoCatalogo";
import { MoverParaColuna } from "@/components/kanban/mover-no-quadro";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { semConversa } from "@/lib/iavek/filtro-nao-respondidos";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";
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
  conversa: "Abrir conversa",
  semDono: "Sem dono",
  outroCartao: "Outro cartão aberto",
  outroCartaoTitulo: "Este cliente tem outro cartão aberto",
  com: "com",
  comecar: "Começar",
  semContato: "Sem contato",
  fechar: "toque fora para fechar",
  agora: "agora",
  haTempo: "há {tempo}",
} as const;

/**
 * "agora", "há 5 min", "há 2 h", "há 3 d" — o tempo desde `iso` (a última mensagem). `null` sem data válida.
 * Puro (o `agora` entra por parâmetro) para o teste não depender do relógio.
 */
export function haQuanto(
  iso: string | null | undefined,
  t: (s: string) => string = (s) => s,
  agora: Date = new Date(),
): string | null {
  if (!iso) return null;
  const quando = new Date(iso).getTime();
  if (!Number.isFinite(quando)) return null;
  const min = Math.max(0, Math.floor((agora.getTime() - quando) / 60_000));
  if (min < 1) return t(TEXTOS_DO_CARTAO.agora);
  const tempo = min < 60 ? `${min} min` : min < 24 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / (24 * 60))} d`;
  return t(TEXTOS_DO_CARTAO.haTempo).replace("{tempo}", tempo);
}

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
  const ha = haQuanto(lead.conversa?.last_message_at ?? null, t);
  const espera = esperandoDesde(lead, card.stageName);
  const marcaSemConversa = lead.status === "open" && semConversa(lead);
  const podeAbrir = lead.conversa != null || temAlvoParaAbrir(lead.contact_id, lead.contact_phone);
  const naoLidas = espera !== null ? (lead.conversa?.nao_lidas ?? 0) : 0;
  const campos = (lead.custom_fields ?? {}) as Record<string, unknown>;
  const carro = useNomeDoCarro(campos.carro_interesse);
  const valor =
    card.valueCents == null ? null : formatValorDoNegocio(card.valueCents, card.currency ?? MOEDA_PADRAO, { semCentavos: true });
  const [etiqueta, ...outrasEtiquetas] = card.tags ?? [];

  return (
    <div className="flex flex-col gap-1.5" data-testid="cartao-compacto" data-lead-id={lead.id}>
      {/* topo: o nome INTEIRO (até 2 linhas) + o olhinho no canto superior direito */}
      <div className="flex items-start gap-1.5">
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
              "mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent transition-opacity",
              "focus:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
              isSelected || isSelecting ? "opacity-100" : "opacity-0 group-hover:opacity-100",
              // no celular a caixa só aparece quando já há seleção: não rouba a largura do nome
              !(isSelected || isSelecting) && "max-md:hidden",
            )}
          />
          <h3 className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-semibold leading-5 text-text" data-testid="nome-do-lead">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                decidirClique(e);
              }}
              className="text-left hover:underline"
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

      {/* meio: o carro de interesse · o valor */}
      <p className="flex min-w-0 items-center gap-1.5 text-xs leading-5" data-testid="carro-e-valor">
        <span className="min-w-0 truncate text-text" data-testid="carro-no-cartao" title={carro ?? undefined}>
          {carro ?? "—"}
        </span>
        <span aria-hidden className="text-text-muted">·</span>
        <span className={cn("shrink-0 font-medium tabular-nums", valor ? "text-text" : "text-text-muted")} data-testid="valor-no-cartao">
          {valor ?? "—"}
        </span>
      </p>

      {/* meio: o dono · há quanto tempo foi a última mensagem (a de sempre: last_message_at, de qualquer lado) */}
      <div className="flex min-w-0 items-center gap-2 text-xs leading-5">
        <span className="min-w-0 truncate text-text" data-testid="responsavel-no-cartao">
          {rotuloDoResponsavel(card.owner, t)}
        </span>
        {ha && (
          <span
            className={cn(
              "ml-auto shrink-0 whitespace-nowrap tabular-nums",
              espera !== null ? "font-semibold text-amber-700" : "text-text-muted",
            )}
            data-testid="ultimo-horario"
            data-esperando={espera !== null ? "true" : undefined}
            title={falou ? `${t(TEXTOS_DO_CARTAO.ultimaMensagem)}: ${falou}` : undefined}
            aria-label={falou ? `${t(TEXTOS_DO_CARTAO.ultimaMensagem)}: ${falou}` : undefined}
          >
            {ha}
          </span>
        )}
      </div>

      {/* meio: a etiqueta do lead (a 1ª; o resto no "+N" e no title) */}
      {etiqueta && (
        <div className="flex min-w-0 items-center gap-1 text-[11px] leading-4" data-testid="etiqueta-no-cartao" title={card.tags.join(", ")}>
          <span className="min-w-0 truncate rounded-full border border-border px-1.5 text-text-muted">{etiqueta}</span>
          {outrasEtiquetas.length > 0 && (
            <span className="shrink-0 tabular-nums text-text-muted" data-testid="etiquetas-a-mais">
              +{outrasEtiquetas.length}
            </span>
          )}
        </div>
      )}

      {/* v1.9.71: "um cartão por cliente": o cliente tem OUTRO cartão aberto (o problema fica à vista, não escondido) */}
      {lead.outro_cartao_aberto && (
        <div
          className="flex min-w-0 items-center gap-1 text-[11px] leading-4 text-amber-700 dark:text-amber-400"
          data-testid="outro-cartao-aberto"
          title={
            lead.outro_cartao_aberto.dono_nome
              ? `${t(TEXTOS_DO_CARTAO.outroCartaoTitulo)} (${t(TEXTOS_DO_CARTAO.com)} ${lead.outro_cartao_aberto.dono_nome})`
              : t(TEXTOS_DO_CARTAO.outroCartaoTitulo)
          }
        >
          <span className="min-w-0 truncate rounded-full border border-amber-500/60 px-1.5">{t(TEXTOS_DO_CARTAO.outroCartao)}</span>
        </div>
      )}

      {/* baixo: MOVER à esquerda (horizontal) e ABRIR CONVERSA à direita (discreto) */}
      <div className="mt-0.5 flex items-center justify-between gap-2">
        <MoverParaColuna lead={lead} horizontal />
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
            "flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
            podeAbrir ? "border-border text-primary hover:border-primary/60 hover:bg-primary/5" : "cursor-not-allowed border-dashed text-text-muted",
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
  );
}
