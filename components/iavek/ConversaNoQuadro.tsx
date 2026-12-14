"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { DadosDaCompraNoCard, DadosDaCompraNoCardContext } from "@/components/iavek/DadosDaCompraNoCard";
import { IncompletosNoCardContext } from "@/components/iavek/CamposObrigatorios";
import { PedirAgendamento } from "@/components/iavek/PedirAgendamento";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { funcaoDaTela } from "@/lib/iavek/funcoes";
import { esperandoDesde, tempoDeEspera } from "@/lib/iavek/ordem-do-quadro";
import { BuscaNaConversa } from "@/components/inbox/BuscaNaConversa";
import { ChatThread } from "@/components/inbox/ChatThread";
import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";
import { Composer, type ComposerHandle } from "@/components/inbox/Composer";
import { ConversationHeader } from "@/components/inbox/ConversationHeader";
import { SeloCronometro72h } from "@/components/inbox/SeloCronometro72h";
import { JanelaFechadaAviso } from "@/components/inbox/JanelaFechadaAviso";
import { NumeroForaDoAr } from "@/components/inbox/NumeroForaDoAr";
import { useProximoPassoObrigatorio } from "@/components/inbox/ProximoPassoObrigatorio";
import { RetentionNotice } from "@/components/inbox/RetentionNotice";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { isNotFound, RECARGA_DA_CONVERSA_MS } from "@/hooks/inbox/useConversation";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { useMarkAsRead } from "@/hooks/inbox/useMarkAsRead";
import { useLeituraDaConversa } from "@/hooks/iavek/useAberturaDaConversa";
import { NomesDaEquipeProvider } from "@/components/iavek/NomesDaEquipe";
import { OpenConversationProvider } from "@/hooks/notifications/OpenConversationContext";
import { apiClient } from "@/lib/api/client";
import { roleAtLeast } from "@/lib/auth/types";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { estadoDaJanela } from "@/lib/channels/janela";
import { motivoDaJanelaFechada, motivoDoContato } from "@/lib/inbox/motivo-do-envio-bloqueado";
import { podeAssumirConversa } from "@/lib/inbox/pode-assumir";
import type { Lead } from "@/lib/types/leads";
import type { Message as ConversationMensagem } from "@/lib/types/messaging";
import { CaretLeft, ChatCircle } from "@/lib/ui/icons";

/**
 * ia.vek v1.8.1 — a CONVERSA DENTRO DO QUADRO.
 *
 * Pedido do Rodrigo: no Kanban, abrir a conversa NÃO leva para a Entrada; abre
 * uma janela central (v1.8.2; na v1.8.1 era gaveta) por cima do quadro só com a conversa, e dá para atender ali — o
 * vendedor fica na tela do funil, focado nos leads.
 *
 * ─── Mesmo atendimento, nenhum caminho novo ─────────────────────────────────
 *
 * A gaveta MONTA as peças da conversa da Entrada (`ConversationHeader`,
 * `ChatThread`, `Composer`, avisos de janela, número fora do ar e retenção) e
 * calcula o bloqueio pelas MESMAS funções (`estadoDaJanela`,
 * `motivoDaJanelaFechada`, `motivoDoContato`). Enviar é o `Composer` de sempre,
 * pela rota de sempre (`sent_via = crm`) — conta no Padrão da loja igual. Quem
 * pode assumir, transferir, pausar a IA ou fechar continua decidido pelo
 * cabeçalho e pelo servidor, por papel e por dono.
 *
 * ─── O quadro fica onde estava ──────────────────────────────────────────────
 *
 * A gaveta é sobreposta: o quadro continua montado embaixo, então fechar (X,
 * Esc, clique fora ou "Voltar" no celular) devolve a mesma rolagem, os mesmos
 * filtros e as mesmas colunas.
 */

export { ConversaNoQuadroContext } from "@/components/iavek/conversa-no-quadro-contexto";

export function ConversaNoQuadro({
  lead,
  nomeDaEtapa,
  pipelineId,
  onFechar: fecharAJanela,
  aoSair,
}: {
  lead: Lead;
  nomeDaEtapa: string;
  pipelineId: string;
  onFechar: () => void;
  /** CRM-563: avisa, sem travar, quem sai sem próximo passo. Mora no quadro: o aviso vive depois de a janela fechar. */
  aoSair?: (conversa: ConversationWithContact) => void;
}) {
  const ehVendedor = funcaoDaTela(useAuth().activeOrg?.interface_settings?.funcao) === "vendedor";
  const t = useT();
  // A conversa que a gaveta mostra: a do quadro, ou a que acabou de ser iniciada
  // aqui, ou a outra que a aba "Número" do Transferir mandou abrir.
  const [conversaEscolhida, setConversaEscolhida] = useState<string | null>(null);
  const conversaId = conversaEscolhida ?? lead.conversa?.id ?? null;
  const telefone = lead.contact_phone ? phoneForDisplay(lead.contact_phone) : null;
  const espera = esperandoDesde(lead, nomeDaEtapa);
  const [agoraDaAbertura] = useState(() => Date.now());
  const conversaAberta = useRef<ConversationWithContact | null>(null);
  const lembrarConversa = useCallback((c: ConversationWithContact | null) => {
    conversaAberta.current = c;
  }, []);
  const onFechar = () => {
    if (conversaAberta.current) aoSair?.(conversaAberta.current);
    fecharAJanela();
  };

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      {/* v1.8.2: janela CENTRAL grande (~80% da tela) no desktop; tela cheia no
          celular. Era gaveta lateral na v1.8.1. */}
      <DialogContent
        aria-describedby={undefined}
        // O Esc de dentro da busca fecha a busca (ela mesma cuida), não a janela.
        onEscapeKeyDown={(e) => {
          if (e.target instanceof Element && e.target.closest("[data-busca-na-conversa]")) e.preventDefault();
        }}
        className="flex h-[100dvh] max-h-none w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:rounded-none md:h-[80dvh] md:max-h-[80dvh] md:w-[80vw] md:max-w-[80vw] md:rounded-lg"
        data-testid="conversa-no-quadro"
      >
        <div className="flex flex-col gap-1 border-b border-border px-3 py-2 pr-12">
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-9 gap-1 px-2 md:hidden"
              onClick={onFechar}
              data-testid="voltar-ao-quadro"
            >
              <CaretLeft size={16} aria-hidden />
              {t("Quadro")}
            </Button>
            <DialogTitle className="min-w-0 truncate text-base font-semibold">{lead.title}</DialogTitle>
          </div>
          <p className="text-xs text-muted-foreground" data-testid="conversa-no-quadro-linha">
            {telefone ? `${telefone} · ` : ""}
            {t("Etapa")}: <strong className="font-medium text-foreground">{nomeDaEtapa}</strong>
            {!lead.owner_user_id && (
              <span className="ml-1.5 rounded-full border px-1.5 text-[11px]" data-testid="etiqueta-sem-dono">
                {t("sem dono")}
              </span>
            )}
            {espera !== null && (
              <span className="ml-1.5 rounded-full border border-amber-500/50 px-1.5 text-[11px] text-amber-700 dark:text-amber-400" data-testid="etiqueta-espera">
                {t("sem resposta há")} {tempoDeEspera(agoraDaAbertura - espera)}
              </span>
            )}
            {conversaId && !ehVendedor && (
              <>
                {" · "}
                <Link
                  href={`/app/inbox?id=${conversaId}`}
                  className="underline underline-offset-2 hover:text-foreground"
                  data-testid="abrir-na-entrada"
                >
                  {t("abrir na Entrada")}
                </Link>
              </>
            )}
          </p>
        </div>

        {conversaId ? (
          <PainelDaConversa key={conversaId} lead={lead} pipelineId={pipelineId} conversaId={conversaId} onAbrirConversa={setConversaEscolhida} aoCarregar={lembrarConversa} />
        ) : (
          <SemConversa lead={lead} onIniciada={setConversaEscolhida} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** O intervalo que pega a troca de dono feita por outra pessoa, sem tempo real próprio. */

function PainelDaConversa({
  lead,
  pipelineId,
  conversaId,
  onAbrirConversa,
  aoCarregar,
}: {
  lead: Lead;
  pipelineId: string;
  conversaId: string;
  onAbrirConversa: (id: string) => void;
  /** A conversa carregada, para a janela saber de quem a pessoa está saindo. */
  aoCarregar: (conversa: ConversationWithContact | null) => void;
}) {
  const t = useT();
  const { user } = useAuth();
  const supportReadonly = user.support?.access_mode === "support_readonly";
  // A chave começa por "conversations": toda ação do cabeçalho (assumir,
  // devolver, pausar a IA, fechar) já invalida essa família, e a gaveta
  // acompanha sem precisar conhecer cada uma.
  const q = useQuery({
    queryKey: ["conversations", "no-quadro", conversaId],
    retry: false,
    refetchInterval: RECARGA_DA_CONVERSA_MS,
    queryFn: () =>
      apiClient.get<{ data: ConversationWithContact }>(`/api/v1/conversations/${conversaId}`).then((r) => r.data),
  });
  // ia.vek CRM-592 (Lupa 160748): depois de um 404 o react-query ainda guarda a conversa antiga; quem a passou não a vê mais.
  const conversa = isNotFound(q.error) ? null : (q.data ?? null);
  useEffect(() => {
    aoCarregar(conversa);
  }, [conversa, aoCarregar]);
  // CRM-563: a busca dentro da conversa, a mesma da Entrada (`null` = fechada).
  const [busca, setBusca] = useState<string | null>(null);
  const botaoBuscaRef = useRef<HTMLButtonElement | null>(null);
  const fecharBusca = () => {
    setBusca(null);
    botaoBuscaRef.current?.focus();
  };
  const composerRef = useRef<ComposerHandle | null>(null);
  const [respondendo, setRespondendo] = useState<ConversationMensagem | null>(null);
  const { garantir, dialogo } = useProximoPassoObrigatorio();
  // ia.vek v1.9.18: abre só com o chat; ações e painel abrem por botão, a cada abertura.
  const [painelAberto, setPainelAberto] = useState(false);
  const { activeOrg } = useAuth();
  const ehVendedor = funcaoDaTela(activeOrg?.interface_settings?.funcao) === "vendedor";
  const podeAtender = roleAtLeast(activeOrg?.role, "agent") && !supportReadonly;
  const assumir = useClaimConversation();
  const faltam = useContext(IncompletosNoCardContext)?.[lead.id] ?? [];

  // ia.vek v1.9.53: só o RESPONSÁVEL zera o contador; admin, gestor e guardião só visualizam.
  useMarkAsRead(conversa?.id ?? null, conversa?.unread_count_for_assignee ?? 0, conversa?.assigned_to_user_id ?? null);
  // CRM-244 (Fase 2): a leitura DESTA pessoa (não zera a de mais ninguém).
  useLeituraDaConversa(conversa?.id ?? null);

  // A janela vence sozinha com a gaveta aberta — o mesmo relógio da Entrada.
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setAgora(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  if (!conversa) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
        {q.isPending
          ? t("Carregando…")
          : isNotFound(q.error)
            ? t("Conversa não encontrada ou fora do seu acesso.")
            : t("Não foi possível abrir a conversa.")}
      </div>
    );
  }

  const provider = conversa.channel_sessions?.provider ?? null;
  const janela = estadoDaJanela(provider, conversa.last_inbound_at ?? null, agora);
  const motivoDaJanela = motivoDaJanelaFechada(janela, conversa.channel_sessions?.provider, t);
  const blockedReason = motivoDoContato(conversa.contacts, t);

  return (
    <NomesDaEquipeProvider>
    <OpenConversationProvider conversationId={conversa.id}>
      {/* v1.8.2: a conversa à esquerda e a barra lateral enxuta à direita (a
          MESMA da Entrada). No celular a barra abre por "Ficha", no lugar da conversa. */}
      {faltam.length > 0 && (
        <button
          type="button"
          className="shrink-0 border-b border-amber-500/40 bg-amber-500/10 px-3 py-1 text-left text-xs font-medium text-amber-800 dark:text-amber-300"
          onClick={() => setPainelAberto(true)}
          data-testid="faixa-faltam-dados"
        >
          {t("faltam")} {faltam.length} {t("dados")}
        </button>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
        <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => setPainelAberto((v) => !v)} aria-expanded={painelAberto} data-testid="alternar-ficha-celular">
          {painelAberto ? t("Voltar à conversa") : t("Dados do lead")}
        </Button>
        {!ehVendedor && podeAssumirConversa(conversa) && (
          <Button
            size="sm"
            className="h-11 md:h-8"
            disabled={assumir.isPending}
            onClick={() => assumir.mutate({ conversation_id: conversa.id, expected_assignee: null })}
            data-testid="assumir-na-conversa"
          >
            {t("Assumir")}
          </Button>
        )}
        {/* CRM-536 (decisão 3A): o relógio das 72h É o "Manter por mais 72h" (clicável para quem pode manter). */}
        {!conversa.is_group && conversa.contacts?.id && (
          <SeloCronometro72h contactId={conversa.contacts.id} clicavel />
        )}
        {/* CRM-536: "Agendar horário" para TODOS que atendem (antes, só a função vendedor). Quem marca direto e quem
            pede é a rota que decide; quem só visualiza e o suporte em leitura não veem o botão. */}
        {podeAtender && conversa.contacts?.id && (
          <PedirAgendamento rotulo={t("Agendar horário")} contactId={conversa.contacts.id} conversationId={conversa.id} leadId={lead.id} />
        )}
      </div>
      <div className="flex min-h-0 flex-1">
      <div className={painelAberto ? "hidden min-h-0 flex-1 flex-col lg:flex" : "flex min-h-0 flex-1 flex-col"}>
        {/* CRM-536: sem "Ações": as ações do cabeçalho ficam à vista, sem os 5 que a barra de cima já mostra. */}
        <ConversationHeader
          conversation={conversa}
          onAbrirConversa={onAbrirConversa}
          antesDeEncerrar={(acao) => garantir(conversa, acao)}
          modo="no-quadro"
          leadId={lead.id}
          onBuscar={() => (busca === null ? setBusca("") : fecharBusca())}
          buscaAberta={busca !== null}
          botaoBuscaRef={botaoBuscaRef}
        />
        {busca !== null && <BuscaNaConversa termo={busca} onTermo={setBusca} onFechar={fecharBusca} />}
        <div className="min-h-0 flex-1 overflow-hidden">
          <ChatThread
            conversationId={conversa.id}
            searchTerm={busca ?? ""}
            provider={provider}
            onResponder={setRespondendo}
            dono={{ userId: conversa.assigned_to_user_id ?? null, nome: conversa.assigned_to_user_name ?? null }}
            contatoId={conversa.contacts?.id ?? null}
          />
        </div>
        <RetentionNotice conversationId={conversa.id} />
        {conversa.contacts?.id && (
          <NumeroForaDoAr
            conversationId={conversa.id}
            channelSessionId={conversa.channel_session_id}
            contactId={conversa.contacts.id}
            contactPhone={conversa.contacts.phone_number ?? null}
            onAbrirConversa={onAbrirConversa}
          />
        )}
        {motivoDaJanela && (
          <JanelaFechadaAviso conversationId={conversa.id} provider={provider} motivo={motivoDaJanela} />
        )}
        <Composer
          ref={composerRef}
          conversationId={conversa.id}
          blockedReason={supportReadonly ? "Acompanhamento somente leitura" : blockedReason}
          janelaFechada={motivoDaJanela}
          disabled={conversa.status === "closed"}
          contactName={conversa.contacts?.name ?? null}
          respondendo={respondendo}
          onCancelarResposta={() => setRespondendo(null)}
          currentContactId={conversa.contact_id}
          rascunho={null}
          initialDraft=""
        />
      </div>
      <div
        className={painelAberto ? "flex min-h-0 w-full flex-col overflow-y-auto lg:w-[22rem] lg:shrink-0" : "hidden"}
        data-testid="barra-lateral-da-janela"
      >
        <DadosDaCompraNoCardContext.Provider value={{ ligado: true }}>
          <div className="px-3 pt-2">
            <DadosDaCompraNoCard lead={lead} pipelineId={pipelineId} />
          </div>
        </DadosDaCompraNoCardContext.Provider>
        <CRMSidePanel conversation={conversa} noQuadro />
      </div>
      </div>
      {dialogo}
    </OpenConversationProvider>
    </NomesDaEquipeProvider>
  );
}

/**
 * Lead sem conversa: a gaveta diz isso e oferece iniciar pela MESMA rota do
 * "Abrir conversa" de sempre (`open-with-contact`), que reaproveita a conversa
 * do contato quando existe e só cria a que falta. Quando não dá, diz por quê.
 */
function SemConversa({ lead, onIniciada }: { lead: Lead; onIniciada: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [iniciando, setIniciando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const telefone = lead.contact_phone?.trim() ?? "";

  let motivo: string | null = null;
  if (!lead.contact_id && !telefone) motivo = t("Este lead não tem contato: não há com quem conversar.");
  else if (!telefone) motivo = t("Sem telefone no contato: cadastre um telefone para abrir a conversa.");

  async function iniciar() {
    if (motivo || iniciando) return;
    setIniciando(true);
    setErro(null);
    try {
      const r = await apiClient.post<{ data: { conversation_id: string } }>("/api/v1/conversations/open-with-contact", {
        contact_id: lead.contact_id || undefined,
        phone_number: telefone,
      });
      await qc.invalidateQueries({ queryKey: ["board"] });
      onIniciada(r.data.conversation_id);
    } catch (e) {
      setErro(e instanceof Error && e.message ? t(e.message) : t("Não foi possível abrir a conversa."));
    } finally {
      setIniciando(false);
    }
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-testid="sem-conversa">
      <ChatCircle size={36} weight="thin" className="text-text-subtle" aria-hidden />
      <p className="text-sm font-medium">{t("Este lead ainda não tem conversa.")}</p>
      {motivo ? (
        <p className="text-xs text-muted-foreground" data-testid="motivo-sem-conversa">
          {motivo}
        </p>
      ) : (
        <Button size="sm" onClick={() => void iniciar()} disabled={iniciando} data-testid="iniciar-conversa">
          {iniciando ? t("Abrindo…") : t("Iniciar conversa")}
        </Button>
      )}
      {erro && (
        <p className="text-xs text-destructive" role="alert" data-testid="erro-iniciar-conversa">
          {erro}
        </p>
      )}
    </div>
  );
}
