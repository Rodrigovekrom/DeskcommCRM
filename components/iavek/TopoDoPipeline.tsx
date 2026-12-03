"use client";
import { ChevronDown } from "lucide-react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { marcadoresDoFiltro, type LeadFilters } from "@/lib/kanban/filters";
import { cn } from "@/lib/utils";

/**
 * ia.vek v1.9.66 (Rodrigo 03/12, via Maestro 002151): o topo do Kanban é UM bloco que abre e fecha, no celular E no
 * PC, e começa FECHADO sempre que se entra na tela (substitui o "lembrar a escolha" da CRM-549: nada é guardado no
 * aparelho). Abrir e fechar fica livre depois. As funções de dentro são as mesmas de antes; só ganham o ocultar.
 */
export function useTopoDoPipeline() {
  const [aberto, setAberto] = useState(false);
  const alternar = useCallback(() => setAberto((a) => !a), []);
  return { aberto, alternar };
}

/**
 * Para as partes do topo que moram DENTRO de cada quadro (o "Não respondidos | Todos", o Ordenar, o Colunas e o SEM
 * RESPOSTA de cada funil, na rota /app/pipeline): elas seguem o mesmo bloco. Fora de um provedor, aberto (nada muda).
 */
export const TopoAbertoContext = createContext(true);
export const useTopoAberto = () => useContext(TopoAbertoContext);

/**
 * Quantos filtros da barra (Status, Tag, Apenas atrasados, motivo, categoria, valor) estão ligados ALÉM do vendedor e
 * da busca, que a linha fechada já diz pelo nome.
 */
export function filtrosExtrasLigados(f: LeadFilters): number {
  let n = 0;
  if (f.status && f.status !== "all") n++;
  if (marcadoresDoFiltro(f.tag).length > 0) n++;
  if (f.overdueOnly) n++;
  if (f.lostReason) n++;
  if (f.lostCategory) n++;
  if (f.valueCentsMin != null || f.valueCentsMax != null) n++;
  return n;
}

/**
 * O nome do vendedor escolhido (o mesmo `filters.owner` do seletor e da barra), para a linha fechada (Lupa 111347, b).
 * Lê a MESMA consulta do SeletorDeVendedor (["team", "assignable"]): não há pedido a mais. Sem escolha: null.
 */
export function useNomeDoVendedorEscolhido(owner: string | undefined): string | null {
  const t = useT();
  const escolhido = owner && owner !== "any" ? owner : null;
  const { data: membros, isError } = useAssignableMembers(Boolean(escolhido));
  if (!escolhido) return null;
  if (escolhido === "unassigned") return t("Sem responsável");
  const membro = (membros ?? []).find((m) => m.user_id === escolhido);
  // Lupa 112440: se a lista falhar, o selo não fica em "…" para sempre.
  if (!membro) return membros || isError ? t("Outro responsável") : "…";
  return membro.full_name ?? t("Sem nome");
}

export interface ResumoDoTopo {
  /** O nome do vendedor escolhido, ou null. */
  vendedor: string | null;
  comBusca: boolean;
  /** O "Não respondidos" está ligado (o padrão da v1.9.50). */
  soNaoRespondidos: boolean;
  /** Filtros da barra ligados além do vendedor e da busca. */
  outrosFiltros: number;
  /** Total SEM RESPOSTA do que está no quadro; null enquanto carrega. */
  semResposta: number | null;
}

/**
 * A linha do bloco: o botão que abre e fecha (nos dois aparelhos) e, FECHADO, o resumo do que está filtrando e o
 * total SEM RESPOSTA, para o filtro ligado e o alerta não sumirem de vista (Maestro 002151, 3).
 */
export function BotaoDoTopo({ aberto, alternar, resumo }: { aberto: boolean; alternar: () => void; resumo: ResumoDoTopo }) {
  const t = useT();
  const selo = "max-w-32 truncate rounded-full bg-accent px-1.5 text-xs text-accent-foreground";
  return (
    <button
      type="button"
      onClick={alternar}
      aria-expanded={aberto}
      aria-controls="topo-do-pipeline"
      className="inline-flex min-w-0 max-w-full flex-wrap items-center self-start gap-1 rounded-md border bg-surface px-3 py-1.5 text-left text-sm font-medium"
      data-testid="botao-do-topo"
    >
      {t("Filtros e números")}
      <ChevronDown aria-hidden className={cn("size-4 shrink-0 transition-transform", aberto && "rotate-180")} />
      {!aberto && (
        <>
          {resumo.soNaoRespondidos && (
            <span className={selo} data-testid="topo-nao-respondidos">
              {t("Não respondidos")}
            </span>
          )}
          {resumo.vendedor && (
            <span className={selo} data-testid="topo-vendedor">
              {resumo.vendedor}
            </span>
          )}
          {resumo.comBusca && (
            <span className={selo} data-testid="topo-com-busca">
              {t("busca")}
            </span>
          )}
          {resumo.outrosFiltros > 0 && (
            <span className={selo} data-testid="topo-outros-filtros">
              +{resumo.outrosFiltros} {resumo.outrosFiltros === 1 ? t("filtro") : t("filtros")}
            </span>
          )}
          {(resumo.semResposta ?? 0) > 0 && (
            <span
              className="rounded-full bg-amber-100 px-1.5 text-xs font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-950 dark:text-amber-300"
              data-testid="topo-sem-resposta"
            >
              {t("Sem resposta")} <span className="tabular-nums">{resumo.semResposta}</span>
            </span>
          )}
        </>
      )}
    </button>
  );
}

/**
 * O bloco que abre e fecha. Fechado, some nos DOIS aparelhos (`hidden`, sem desmontar: a busca digitada e o resto do
 * estado dos filtros continuam como estavam). As faixas de sem dono, de pedidos de ajuda e da compra futura ficam
 * FORA dele, sempre visíveis (Lupa 111347 a, 112440 c).
 */
export function TopoRecolhivel({ aberto, className, children }: { aberto: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      id="topo-do-pipeline"
      className={cn("flex flex-col", className ?? "gap-3", !aberto && "hidden")}
      data-testid="topo-do-pipeline"
      data-aberto={aberto ? "" : undefined}
    >
      {children}
    </div>
  );
}
