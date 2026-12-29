"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { apiClient } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { Bell } from "@/lib/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDepoisDoQuadro } from "@/lib/iavek/vez-do-quadro";

/**
 * ia.vek v1.7: o sino PESSOAL — "o que aconteceu com os meus leads".
 *
 * Lê `GET /api/v1/iavek/notificacoes` (só as minhas, pela RLS) e escuta o
 * tempo real da tabela `notificacoes` filtrado por mim. Abrir o sino marca
 * tudo como lido. A Central de avisos da IA continua no outro ícone.
 */
export interface NotificacaoDoSino {
  id: string;
  tipo: string;
  lida: boolean;
  created_at: string;
  dados: Record<string, unknown>;
  lead_id: string | null;
  lead_titulo: string | null;
  contato_nome: string | null;
  tarefa_titulo: string | null;
  ator_nome: string | null;
  conversation_id: string | null;
}

const CHAVE = ["iavek", "notificacoes"] as const;

/** Dia e hora do aviso, no idioma do navegador (nunca um idioma fixo). */
function quandoDoAviso(v: unknown): string {
  const d = typeof v === "string" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

/** A frase de cada aviso (o `t` traduz o molde; os nomes entram depois). */
export function fraseDaNotificacao(n: NotificacaoDoSino, t: (s: string) => string): string {
  // v1.9.3: o aviso do SDR para o vendedor traz o nome do cliente nos dados
  // (o lead segue do SDR e o vendedor não o lê).
  const doAviso = typeof n.dados.contato_nome === "string" ? n.dados.contato_nome : null;
  const quem = n.contato_nome ?? n.lead_titulo ?? doAviso ?? t("um lead");
  const ator = n.ator_nome ?? t("Alguém");
  const troca = (molde: string) =>
    t(molde)
      .replace("{lead}", quem)
      .replace("{who}", ator)
      .replace("{stage}", String(n.dados.para ?? "—"))
      .replace("{reason}", String(n.dados.motivo ?? t("motivo não informado")))
      .replace("{task}", n.tarefa_titulo ?? t("tarefa"));
  switch (n.tipo) {
    case "lead_passado":
      return troca("{who} passou {lead} para você");
    case "guardiao_etapa":
      return troca("{lead} foi para {stage}");
    case "guardiao_ganho":
      return troca("{lead} comprou");
    case "guardiao_perda":
      return troca("{lead} não comprou · {reason}");
    case "guardiao_tarefa_vencida":
      return troca("O próximo passo de {lead} venceu: {task}");
    case "tarefa_vencida":
      return troca("Sua tarefa venceu: {task} ({lead})");
    // ia.vek v1.7.6: aprovação de proposta e pedido de agendamento.
    case "proposta_aguardando_aprovacao":
      return troca("{who} pediu aprovação da proposta de {lead}");
    case "proposta_aprovada":
      return troca("{who} aprovou e enviou a proposta de {lead}");
    case "proposta_devolvida":
      return troca("{who} devolveu a proposta de {lead}: {reason}");
    // ia.vek CRM-440 (0661): o vendedor enviou direto ao cliente; a gerência só fica sabendo.
    case "proposta_enviada_pelo_vendedor":
      return troca("{who} enviou a proposta de {lead} ao cliente");
    case "pedido_de_agendamento":
      return troca("{who} pediu um agendamento para {lead}");
    case "pedido_de_agendamento_confirmado":
      return troca("{who} confirmou o agendamento de {lead}");
    case "pedido_de_agendamento_recusado":
      return troca("{who} recusou o pedido de agendamento de {lead}: {reason}");
    // ia.vek v1.9.4: o trajeto das 72h.
    case "lead_devolvido":
      return troca("{who} devolveu {lead} para você: {reason}");
    case "lead_retirado":
      return troca("{who} passou {lead} para outro vendedor: {reason}");
    case "lead_reativado":
      return troca("{lead} voltou a falar e voltou para você (novo ciclo de 72h)");
    // ia.vek v1.9.3: o SDR marcou direto para este vendedor.
    case "agendamento_para_voce":
      return troca("{who} marcou um agendamento de {lead} para você: {when}").replace(
        "{when}",
        quandoDoAviso(n.dados.quando),
      );
    // ia.vek v1.9.48 (0629): alguém agendou no lead desta pessoa; o lead segue dela.
    case "agendamento_no_seu_lead":
      return troca("{who} agendou {what} no seu lead {lead}, para {when}")
        .replace("{what}", typeof n.dados.titulo === "string" && n.dados.titulo ? `“${n.dados.titulo}”` : t("um compromisso"))
        .replace("{when}", quandoDoAviso(n.dados.quando));
    // ia.vek v1.9.13: a IA travou, com o motivo (o canal de orientação, 0601).
    case "ia_travou":
      return troca("A IA travou em {lead}: {reason}");
    // ia.vek v1.9.12: aviso a toda a loja, só com o carro (nunca lead nem cliente).
    case "aviso_da_loja":
      // v1.9.19.2: a esteira parou de rodar; sem depender de ler registro.
      if (n.dados.evento === "esteira_parada") {
        return t("A esteira de leads parou. Passagens e ligações estão atrasando: avise o suporte.");
      }
      if (n.dados.evento === "esteira_voltou") {
        return t("A esteira de leads voltou a rodar.");
      }
      // v1.9.73: um lead passou das 72h e não há SDR de Follow-up ativo (ficou com o guardião).
      if (n.dados.evento === "sem_sdr_followup") {
        return t("Leads estão indo ao Follow-up sem SDR de Follow-up ativo: ficam com o SDR de entrada. Marque a função na Equipe.");
      }
      // v1.9.22: o aviso do grupo (Guardião Leads).
      if (n.dados.evento === "aviso_de_ajuda_entregue") {
        return t("Pediram ajuda: {nome} é seu agora.").replace("{nome}", String(n.dados.nome ?? t("um cliente")));
      }
      // v1.9.60 (CRM-422): pediram ajuda num lead que já tem dono; o lead segue com o dono.
      if (n.dados.evento === "aviso_de_ajuda_lead_com_dono") {
        return t("Pediram ajuda no seu lead {nome}: ele segue com o dono.").replace("{nome}", String(n.dados.nome ?? t("um cliente")));
      }
      if (n.dados.evento === "aviso_de_ajuda_nao_reconhecido") {
        return t("Aviso do grupo sem lead reconhecido: {nome}. O lead segue em IA Atendendo.").replace(
          "{nome}",
          String(n.dados.nome ?? t("sem nome")),
        );
      }
      // v1.9.20: o registro do pop-up de venda, sem cliente e sem valor.
      if (n.dados.evento === "venda") {
        return t("{who} vendeu {carro}")
          .replace("{who}", quem)
          .replace("{carro}", String(n.dados.carro_nome ?? t("um carro")));
      }
      if (n.dados.evento === "carros_sairam") {
        return t("{n} carros saíram do estoque").replace("{n}", String(n.dados.quantidade ?? "—"));
      }
      return t("{carro} saiu do estoque").replace("{carro}", String(n.dados.carro_nome ?? t("Um carro")));
    // ia.vek CRM-492 (0662): o vendedor desfez uma venda dele (só a gerência recebe).
    case "venda_desfeita":
      return troca("{who} desfez a venda de {lead}: {reason}");
    // ia.vek CRM-434 (0652): um gerente ou admin respondeu o cliente deste dono (sem o texto da mensagem).
    case "resposta_de_outro":
      return troca("{who} respondeu o seu cliente {lead}");
    // ia.vek CRM-560 (0663): o cliente espera resposta. Ao responsável aos 5 min; à gerência aos 15 (ou já aos 5, sem responsável).
    case "cliente_esperando": {
      const minutos = String(n.dados.minutos ?? "—");
      // as esperas de antes da abertura: 1 aviso só por pessoa, sem nome de cliente.
      if (Array.isArray(n.dados.conversas)) {
        return t(n.dados.para !== "gerencia"
          ? "{n} clientes esperam a sua resposta desde antes da abertura"
          : "{n} clientes esperam resposta desde antes da abertura").replace("{n}", String(n.dados.quantidade ?? n.dados.conversas.length));
      }
      if (n.dados.para !== "gerencia") return troca("{lead} espera a sua resposta há mais de {min} min").replace("{min}", minutos);
      return troca(
        n.dados.sem_responsavel === true
          ? "{lead} espera resposta há mais de {min} min e está sem responsável"
          : "{lead} espera resposta há mais de {min} min",
      ).replace("{min}", minutos);
    }
    // ia.vek CRM-534 (0667): o resumo semanal à gerência das ligações que expiraram sem registro (só a contagem).
    case "ligacoes_expiradas_semana": {
      const q = Number(n.dados.quantidade ?? 0);
      return q === 1
        ? t("1 ligação expirou sem registro na semana passada")
        : t("{n} ligações expiraram sem registro na semana passada").replace("{n}", String(q));
    }
    // ia.vek CRM-439 (0651): a orientação da gerência e a novidade da versão (o texto mora no comunicado).
    case "orientacao_da_loja":
      return t("Orientação da loja: {titulo}").replace("{titulo}", String(n.dados.titulo ?? "—"));
    case "novidade_da_versao":
      return t("Novidade da versão {versao}: {titulo}")
        .replace("{versao}", String(n.dados.versao ?? "—"))
        .replace("{titulo}", String(n.dados.titulo ?? "—"));
    default:
      return quem;
  }
}

export function SinoPessoal() {
  const t = useT();
  const qc = useQueryClient();
  const { user, activeOrg } = useAuth();
  const [aberto, setAberto] = useState(false);
  const depoisDoQuadro = useDepoisDoQuadro(); // v1.9.26: espera o board na tela de quadro
  const { data } = useQuery({
    queryKey: CHAVE,
    queryFn: () =>
      apiClient
        .get<{ data: { notificacoes: NotificacaoDoSino[]; nao_lidas: number } }>(
          "/api/v1/iavek/notificacoes",
        )
        .then((r) => r.data),
    enabled: Boolean(activeOrg) && depoisDoQuadro,
    refetchInterval: 120_000,
  });
  const recarregar = useCallback(() => void qc.invalidateQueries({ queryKey: CHAVE }), [qc]);
  useRealtimeChannel({
    name: `notificacoes:${user.id}:${activeOrg?.orgId ?? "-"}`,
    enabled: Boolean(activeOrg) && !user.support,
    postgresChanges: { event: "INSERT", table: "notificacoes", filter: `user_id=eq.${user.id}` },
    onChange: recarregar,
  });

  if (!activeOrg) return null;
  const naoLidas = data?.nao_lidas ?? 0;
  const lista = data?.notificacoes ?? [];

  return (
    <Popover
      open={aberto}
      onOpenChange={(v) => {
        setAberto(v);
        if (v && naoLidas > 0 && !user.support) {
          void apiClient
            .patch("/api/v1/iavek/notificacoes", {})
            .then(recarregar)
            .catch(() => {});
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="sino-pessoal"
          aria-label={
            naoLidas > 0
              ? `${t("Notificações")} — ${naoLidas} ${t("não lidas")}`
              : t("Notificações")
          }
          className="relative inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:h-9 lg:w-9"
        >
          <Bell size={18} aria-hidden />
          {naoLidas > 0 ? (
            <span
              data-testid="sino-pessoal-contagem"
              className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold text-destructive-foreground"
            >
              {naoLidas > 99 ? "99+" : naoLidas}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,92vw)] p-0">
        <div className="border-b border-border px-3 py-2 text-sm font-semibold">
          {t("Notificações")}
        </div>
        {lista.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {t("Nada novo por aqui. Quando algo acontecer com os seus leads, aparece neste sino.")}
          </p>
        ) : (
          <ul
            className="max-h-96 divide-y divide-border overflow-y-auto"
            data-testid="sino-pessoal-lista"
          >
            {lista.map((n) => {
              // ia.vek v1.7.6: aviso de proposta abre a proposta; de pedido de
              // agendamento abre o Meu dia (onde o admin confirma).
              const href =
                typeof n.dados.conversa_id === "string"
                  ? `/app/inbox?id=${n.dados.conversa_id}`
                  : // ia.vek CRM-434 (0652): a conversa EXATA em que a gerência respondeu.
                    typeof n.dados.conversation_id === "string"
                    ? `/app/inbox?id=${n.dados.conversation_id}`
                    : // ia.vek CRM-560: o aviso de antes da abertura abre as Não respondidas.
                      Array.isArray(n.dados.conversas)
                      ? "/app/inbox"
                      : typeof n.dados.proposta_id === "string"
                  ? `/app/proposals/${n.dados.proposta_id}`
                  : typeof n.dados.pedido_id === "string"
                    ? "/app/meu-dia"
                    : typeof n.dados.comunicado_id === "string"
                      ? `/app/manual-da-loja#comunicado-${n.dados.comunicado_id}`
                      : n.conversation_id
                        ? `/app/inbox?id=${n.conversation_id}`
                        : null;
              const conteudo = (
                <>
                  <span className={cn("block text-sm", !n.lida && "font-medium")}>
                    {fraseDaNotificacao(n, t)}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {new Date(n.created_at).toLocaleString(undefined, {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </>
              );
              return (
                <li key={n.id} className={cn(!n.lida && "bg-accent/5")}>
                  {href ? (
                    <Link
                      href={href}
                      onClick={() => setAberto(false)}
                      className="block px-3 py-2 hover:bg-surface-elevated"
                    >
                      {conteudo}
                    </Link>
                  ) : (
                    <div className="px-3 py-2">{conteudo}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
