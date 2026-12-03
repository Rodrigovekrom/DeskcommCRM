"use client";
import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useT } from "@/hooks/i18n/useT";
import { useBoard } from "@/hooks/kanban/useBoard";

function formatError(err: unknown, t: (texto: string) => string): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const obj = err as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
    if (typeof obj.message === "string") {
      const code = typeof obj.code === "string" ? ` [${obj.code}]` : "";
      return `${obj.message}${code}`;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return t("Erro desconhecido");
    }
  }
  return String(err);
}
import { KanbanBoard } from "@/components/kanban/KanbanBoard";
import { MostrarNaoRespondidos } from "@/components/iavek/MostrarNaoRespondidos";
import { aplicarMostrar } from "@/lib/iavek/filtro-nao-respondidos";
import { CartaoIavekContext } from "@/components/iavek/CartaoIavek";
import { FilterBar } from "@/components/kanban/FilterBar";
import { SeletorDeVendedor } from "@/components/kanban/SeletorDeVendedor";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { funcaoDaTela } from "@/lib/iavek/funcoes";
import { BulkActionBar } from "@/components/kanban/BulkActionBar";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";
import { Button } from "@/components/ui/button";
import { Plus } from "@/lib/ui/icons";
import type { LeadFilters } from "@/lib/kanban/filters";
import { applyFilters, filtersFromParams, filtersToParams } from "@/lib/kanban/filters";
import { categoriaDoMotivo } from "@/lib/leads/motivos-de-perda-do-funil";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { usePreferenciasDoPipeline, VistaDoPipeline } from "@/components/iavek/VistaDoPipeline";
import { usePreCarregarRespostas } from "@/hooks/inbox/useMessageTemplates";
import { SemRespostaPorVendedor, totalSemResposta } from "@/components/iavek/SemRespostaPorVendedor";
import {
  BotaoDoTopo,
  TopoRecolhivel,
  filtrosExtrasLigados,
  useNomeDoVendedorEscolhido,
  useTopoDoPipeline,
} from "@/components/iavek/TopoDoPipeline";
import { ResultadoDaBusca, useNomeDoCarroDaBusca } from "@/components/iavek/BuscaDoQuadro";

export function PipelinePageClient({
  pipelineId,
  initialName,
  role,
}: {
  pipelineId: string;
  initialName: string;
  role: Role;
}) {
  const t = useT();
  const { data, isLoading, error, pulses, realtimeStatus, seguranca, atualizandoAoVoltar, aindaAtualizando } = useBoard(pipelineId);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const filters = useMemo(() => filtersFromParams(searchParams), [searchParams]);
  const setFilters = useCallback(
    (next: LeadFilters) => {
      const qs = filtersToParams(next);
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );
  // ia.vek v1.7.5: o gerente (e o "apoio", apelido dele) tem o seletor de
  // vendedor no topo. A função é a VISTA (inclui o "Ver como").
  const ehGerente = funcaoDaTela(useActiveOrg()?.interface_settings?.funcao) === "gerente";
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // CRM-244 (decisão 2): a ordem "Última mensagem do lead" é o padrão também aqui, e a vista
  // (ordem, colunas) é a MESMA de cada pessoa no Pipeline; as outras ordens seguem como opção.
  const { prefs, gravar } = usePreferenciasDoPipeline();
  // CRM-244 (Fase 3): as respostas do "/" prontas antes de abrir a conversa.
  usePreCarregarRespostas();
  const [newOpen, setNewOpen] = useState(false);

  /**
   * Motivo e categoria da perda (#1537): a categoria NÃO vem no lead — ela é
   * `settings.lost_reasons` do funil, que o payload do quadro já traz. O
   * resolvedor é o MESMO que o relatório usa (`categoriaDoMotivo`), para o
   * filtro e o relatório nunca dizerem coisas diferentes.
   */
  const categoriaDo = useMemo(() => {
    const settings = data?.pipeline.settings;
    return (motivo: string) => categoriaDoMotivo(motivo, settings);
  }, [data?.pipeline.settings]);
  // CRM-244 (Fase 4): a busca acha por nome, telefone e carro (o catálogo só é lido quando há busca).
  const nomeDoCarro = useNomeDoCarroDaBusca(Boolean(filters.search?.trim()));
  const filteredLeads = data ? applyFilters(data.leads, filters, { categoriaDo, nomeDoCarro }) : [];
  // v1.9.50 (Rodrigo): o padrão é mostrar só os NÃO RESPONDIDOS; "Todos" é a escolha de cada pessoa.
  const vista = aplicarMostrar(filteredLeads, prefs.mostrar);
  // v1.9.66 (Rodrigo 03/12): tudo o que fica acima do quadro é UM bloco que abre e fecha, no celular e no PC, e nasce
  // FECHADO ao entrar. Fechado, a linha diz o que está filtrando e o total SEM RESPOSTA (a mesma conta da faixa).
  const topo = useTopoDoPipeline();
  const vendedorEscolhido = useNomeDoVendedorEscolhido(filters.owner);
  const semRespostaDaTela = data ? totalSemResposta(filteredLeads, data.stages) : null;
  // NÃO é a conta do FilterBar: o seletor de filtro lista as três caixas
  // (`marcadoresDoCard`: negócio, contato e conversa), e esta lista, a da tag em
  // lote, só `lead.tags` — é lá que a ação em lote grava (#852). O `useMemo` é o
  // mesmo cuidado de lá: solta no corpo, a conta roda em toda renderização
  // e devolve um array NOVO a cada vez. E esta página re-renderiza a cada tecla
  // da busca (o debounce do FilterBar mexe na query string) e a cada mudança de
  // seleção de card.
  const tagsDoQuadro = useMemo(
    () => [...new Set((data?.leads ?? []).flatMap((l) => l.tags))].sort(),
    [data?.leads],
  );

  return (
    <div
      // O QUADRO CABE NA TELA. A página rolava com a janela: o quadro media o
      // que media a coluna mais comprida, e a barra de rolagem horizontal ficava
      // no pé dele — com uma etapa cheia, era preciso descer até o fim para
      // conseguir andar para o lado, e no caminho o nome da etapa sumia do alto.
      // Com a altura da área visível (100dvh menos a barra do topo, h-14, e o
      // padding do <main>), quem rola é o quadro: a barra horizontal fica sempre
      // no pé da tela e o cabeçalho de cada etapa fica preso em cima. O piso de
      // 28rem é para tela baixa demais, onde a página volta a rolar.
      //
      // ⚠️ A PARCELA DE BAIXO VEM DO CONTRATO, e era um `3rem` literal.
      //
      // Aquele literal era a segunda metade do `p-6` do `<main>` escrita à mão,
      // e ela não sabia de nenhuma peça fixa no rodapé. Com a barra de abas do
      // celular (`components/shell/BarraInferior.tsx`, 56px mais a área segura),
      // o quadro media 48px a mais do que tinha e o fim dele — justamente onde
      // mora a barra de rolagem horizontal, a razão desta linha existir —
      // passava a correr POR BAIXO das abas.
      //
      // `max(var(--space-6), var(--rodape-ocupado, 0px))` é a mesma fórmula do
      // `components/inbox/InboxLayout.tsx`, e é o que o gate
      // `tests/unit/altura-fixa-le-a-reserva-do-rodape.test.ts` cobra: altura
      // fixa não desconta número próprio, lê a reserva.
      className="flex h-[calc(100dvh-3.5rem-var(--space-6)-max(var(--space-6),var(--rodape-ocupado,0px)))] min-h-[28rem] flex-col gap-4"
      // OBSERVÁVEL de propósito, e é a razão de existir desta linha: "a
      // assinatura morreu" e "nada aconteceu" produzem o MESMO silêncio na
      // tela, e sem este valor nem o produto nem o teste conseguem separar as
      // duas famílias de causa. Com ele, quem investiga olha DURANTE a rodada
      // que falha: `subscribed` manda procurar a montante (entrega, filtro, ou
      // o evento nunca saiu); `channel_error`/`timed_out`/`closed` já é a
      // resposta.
      //
      // Ainda NÃO religa — religar é desenho e merece bloco próprio. Isto aqui
      // é só parar de descartar o que já era calculado.
      data-realtime-status={realtimeStatus.toLowerCase()}
      // A rede de segurança fica OBSERVÁVEL pelo mesmo motivo do status do
      // canal: "a entrega morreu" e "nada aconteceu" têm a mesma aparência, que
      // é silêncio. Aqui o número de divergências é a diferença entre os dois —
      // e é o sinal que faltava para uma verificação poder APROVAR, e não só
      // reprovar.
      data-refetch-divergencias={seguranca.divergencias}
      data-refetch-em={seguranca.ultimaVerificacao ?? ""}
    >
      {/* `flex-col` no mobile: nome de funil comprido (é texto livre, sem
          limite curto) + botão na mesma linha sem quebra empurrava o botão pra
          fora da viewport em telas estreitas. De `sm:` pra cima volta a ser
          uma linha só, como sempre foi. */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">
          {data?.pipeline.name ?? initialName}
        </h1>
        <Button onClick={() => setNewOpen(true)} disabled={!data} className="shrink-0">
          <Plus size={16} className="mr-2" /> {t("Novo Lead")}
        </Button>
      </header>
      <BotaoDoTopo
        aberto={topo.aberto}
        alternar={topo.alternar}
        resumo={{
          vendedor: vendedorEscolhido,
          comBusca: Boolean(filters.search?.trim()),
          soNaoRespondidos: prefs.mostrar === "nao_respondidos",
          outrosFiltros: filtrosExtrasLigados(filters),
          semResposta: semRespostaDaTela,
        }}
      />
      {data && (
        <NewLeadDialog
          open={newOpen}
          onOpenChange={setNewOpen}
          pipelineId={pipelineId}
          stages={data.stages}
          // #1751: o quadro é a lista que o diálogo confere ANTES de criar —
          // é ela que faz o aviso de negócio duplicado existir sem rede.
          leads={data.leads}
        />
      )}
      <TopoRecolhivel aberto={topo.aberto} className="gap-4">
      {ehGerente && <SeletorDeVendedor filters={filters} onChange={setFilters} />}
      {filters.search?.trim() && data && (
        <ResultadoDaBusca encontrados={filteredLeads.length} onLimpar={() => setFilters({ ...filters, search: undefined })} />
      )}
      {data && (
        <MostrarNaoRespondidos
          mostrar={prefs.mostrar}
          naoRespondidos={vista.naoRespondidos}
          todos={vista.todos}
          onMudar={(mostrar) => gravar({ ...prefs, mostrar })}
        />
      )}
      {data && <VistaDoPipeline etapas={data.stages} prefs={prefs} gravar={gravar} />}
      {data && <SemRespostaPorVendedor leads={filteredLeads} stages={data.stages} />}
      <FilterBar
        filters={filters}
        onChange={setFilters}
        leads={data?.leads ?? []}
        settings={data?.pipeline.settings}
      />
      </TopoRecolhivel>
      {error ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm">
          {t("Não consegui carregar este funil:")} {formatError(error, t)}
        </div>
      ) : isLoading || !data ? (
        <div className="flex flex-1 animate-pulse items-center justify-center text-muted-foreground">
          {t("Carregando…")}
        </div>
      ) : (
        // ia.vek v1.8.2: o mesmo cartão do vendedor no Funil (gerente e admin).
        <CartaoIavekContext.Provider value={true}>
        <KanbanBoard
          pipelineId={pipelineId}
          stages={data.stages}
          leads={vista.visiveis}
          leadsDosTotais={data.leads}
          pulses={pulses}
          pipeline={data.pipeline}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          leadInicial={searchParams.get("lead")}
          podeRenomearEtapa={ROLE_RANK[role] >= ROLE_RANK.admin}
          ordem={prefs.ordem}
          etapasOcultas={new Set(prefs.ocultas)}
          etapasRecolhidas={new Set(prefs.recolhidas)}
          onAbrirEtapa={(id) => gravar({ ...prefs, recolhidas: prefs.recolhidas.filter((x) => x !== id) })}
          atualizando={atualizandoAoVoltar}
          aindaAtualizando={aindaAtualizando}
        />
        </CartaoIavekContext.Provider>
      )}
      <BulkActionBar
        selectedIds={selectedIds}
        stages={data?.stages ?? []}
        pipelineId={pipelineId}
        vocabulary={data?.pipeline.vocabulary ?? null}
        tagsExistentes={tagsDoQuadro}
        onClear={() => setSelectedIds([])}
      />
    </div>
  );
}
