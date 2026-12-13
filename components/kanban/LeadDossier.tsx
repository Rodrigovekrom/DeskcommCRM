"use client";

import { SeloCarroIndisponivel } from "@/components/iavek/SeloCarroIndisponivel";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useContext, useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { IncompletosNoCardContext } from "@/components/iavek/CamposObrigatorios";

import { useT } from "@/hooks/i18n/useT";
import { useActiveOrg, useUser } from "@/hooks/auth/AuthProvider";
import { ROLE_RANK } from "@/lib/auth/types";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useLeadTimeline } from "@/hooks/leads/useLeadTimeline";
import type { Lead } from "@/lib/types/leads";
import { ContatoDoNegocio } from "./ContatoDoNegocio";
import { ConversaNoDossie } from "./ConversaNoDossie";
import { LeadFieldsForm } from "./LeadFieldsForm";
import { CorrigirVenda } from "@/components/iavek/CorrigirVenda";
import { ScoreSlot } from "./ScoreSlot";
import { LeadTimeline } from "./LeadTimeline";
import { PropostasDoNegocio } from "./PropostasDoNegocio";
import { PassarFicha } from "@/components/iavek/PassarFicha";
import { VoltarPara72h } from "@/components/iavek/VoltarPara72h";
import { OwnerBadge } from "./OwnerBadge";
import { resolveLeadOwner } from "@/lib/kanban/owner";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";
import { BotaoLigar } from "@/components/ligar/BotaoLigar";
import type { CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { usePerfilDaEmpresa } from "@/hooks/iavek/usePerfilDaEmpresa";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  lead: Lead;
  pipelineId: string;
  fieldDefs?: CustomFieldDef[];
  stageName: string;
  ownerNames?: Map<string, string | null>;
  /** ia.vek v1.8.3: abre já rolado até os campos (vindo da janela da trava). */
  focarCampos?: boolean;
}

function formatValor(cents: number | null, currency: string | null): string {
  // Mesma régua e mesmo locale do card e do total da coluna (`formatValorDoNegocio`).
  if (cents === null) return "—";
  return formatValorDoNegocio(cents, currency ?? MOEDA_PADRAO, { semCentavos: true });
}

/**
 * O dossiê do negócio: cabeçalho vivo → timeline → campos.
 *
 * A ORDEM É a mudança em relação ao diálogo de edição: quem abre um lead quer
 * primeiro saber O QUE ACONTECEU, e só depois mexer. O formulário íntegro fica
 * por último, e o cabeçalho tem um atalho para ele — ordem preservada, custo de
 * rolagem resolvido.
 *
 * SALVAR NÃO FECHA. Quem edita precisa ver a atividade que acabou de gerar
 * entrar na timeline; fechar esconderia o registro justamente de quem o
 * produziu, e a funcionalidade que prova "sua ação fica registrada" provaria
 * isso para todo mundo menos para o autor.
 */
export function LeadDossier({
  open,
  onOpenChange,
  lead,
  pipelineId,
  fieldDefs = [],
  stageName,
  ownerNames,
  focarCampos = false,
}: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const { lojaDeCarros } = usePerfilDaEmpresa();
  const campos = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open || !focarCampos) return;
    // Depois da animação de abrir: antes dela o painel ainda não tem altura.
    const id = window.setTimeout(() => campos.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 250);
    return () => window.clearTimeout(id);
  }, [open, focarCampos, lead.id]);
  const timeline = useLeadTimeline(open ? lead.id : null, lead.contact_id);
  const owner = resolveLeadOwner(lead, ownerNames);
  const score = lead.score ?? null;
  // N1 — o atalho "Nova proposta" é manager+ (mesmo gate do envio, mesma
  // régua do BulkActionBar). O dossiê não tinha nenhuma checagem de papel;
  // esta é a primeira, no padrão já estabelecido do kanban.
  const user = useUser();
  const activeOrg = useActiveOrg();
  // ia.vek v1.7.6: o vendedor/SDR cria a proposta do PRÓPRIO lead (CRM-440: e
  // envia direto ao cliente); gerente e admin, de qualquer lead.
  const ehDono =
    (lead as { owner_user_id?: string | null }).owner_user_id != null &&
    (lead as { owner_user_id?: string | null }).owner_user_id === user.id;
  const podeCriarProposta =
    user.is_platform_admin ||
    (activeOrg != null &&
      (ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager ||
        (ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent && ehDono))) ||
    false;

  // ia.vek v1.9.39 (CRM-282): o que falta para a trava, do mesmo mapa que pinta o selo do cartão.
  const mapaDosIncompletos = useContext(IncompletosNoCardContext);
  const faltam = (lojaDeCarros && mapaDosIncompletos?.[lead.id]) || [];
  const irParaOsCampos = () => campos.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const blocoDosCampos = (
    <div
      ref={campos}
      className={lojaDeCarros ? "border-t border-border py-3" : "border-t border-border pt-3"}
      data-testid="dados-do-negocio"
    >
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">
        {t("Dados do negócio")}
      </h3>
      <CorrigirVenda lead={lead} />
      <LeadFieldsForm lead={lead} pipelineId={pipelineId} fieldDefs={fieldDefs} />
    </div>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md"
        // Observável pelo mesmo motivo do board: "a assinatura morreu" e "nada
        // aconteceu" têm a mesma aparência, que é silêncio.
        data-realtime-status={timeline.realtimeStatus.toLowerCase()}
        // Observável como no board: "a entrega morreu" e "nada aconteceu"
        // têm a mesma aparência, e no dossiê a segunda é ainda mais crível —
        // negócio sem novidade é um estado normal.
        data-refetch-divergencias={timeline.seguranca.divergencias}
      >
        <SheetHeader className="pb-3">
          <SheetTitle className="text-base leading-6">{lead.title}</SheetTitle>
          {/* ia.vek CRM-532: o discador do celular, com o número do cadastro; o registro cai NESTE negócio */}
          {lead.contact_id && (
            <div>
              <BotaoLigar contatoId={lead.contact_id} telefone={lead.contact_phone} leadId={lead.id} />
            </div>
          )}
          {/* ia.vek v1.9.72: o lead do Follow-up volta para o funil de 72h (só aparece quando o servidor deixa). */}
          {open && lead.status === "open" && (
            <div>
              <VoltarPara72h leadId={lead.id} aoVoltar={() => onOpenChange(false)} />
            </div>
          )}
        </SheetHeader>

        {/* ① cabeçalho vivo */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border pb-3 text-xs">
          <span className="font-medium tabular-nums text-text">
            {formatValor(lead.value_cents, lead.currency)}
          </span>
          <span className="text-text-muted">{stageName}</span>
          {lojaDeCarros && (
            <SeloCarroIndisponivel
              valor={(lead.custom_fields as Record<string, unknown> | null)?.carro_interesse}
              status={lead.status}
            />
          )}
          <OwnerBadge
            ownerKind={owner.kind}
            ownerName={owner.name}
            agentVersion={owner.agentVersion}
          />
          {score && (
            // O MESMO componente do card, não uma cópia do medidor.
            // "Superfície nova herda as decisões da antiga" só vale como
            // mecanismo: herdar por cópia é como as duas listas do evidence —
            // funciona hoje e diverge no mês em que alguém mudar um dos dois.
            // De brinde, o rótulo honesto da âncora ("registro que sustenta",
            // nunca "momento da conversa") vem junto, sem eu reescrever nada.
            <ScoreSlot
              probability={score.probability}
              band={score.band}
              reason={score.reason}
              factors={score.factors.slice(0, 3)}
            />
          )}

          {/* ia.vek v1.9.39 (CRM-282): na loja, um botão de verdade, com quantos campos faltam. */}
          {lojaDeCarros ? (
            <Button
              type="button"
              onClick={irParaOsCampos}
              size="sm"
              variant={faltam.length ? "default" : "outline"}
              className="ml-auto h-7 px-2.5 text-xs"
              title={faltam.length ? faltam.join(" · ") : undefined}
              data-testid="editar-campos"
            >
              {t("Editar campos")}
              {faltam.length > 0 && (
                <span className="ml-1.5 rounded-full bg-background/25 px-1.5 tabular-nums" data-testid="campos-que-faltam">
                  {t("faltam")} {faltam.length}
                </span>
              )}
            </Button>
          ) : (
            <button
              type="button"
              onClick={() => campos.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="ml-auto text-text-muted underline-offset-2 hover:text-text hover:underline"
            >
              {t("Editar campos")}
            </button>
          )}
        </div>

        {/* O score NÃO aparece na timeline: recálculo é telemetria e não emite
            atividade (silêncio para telemetria, pulso para mudança de estado).
            Sem esta linha, quem visse o número mudando no cabeçalho e nunca na
            timeline concluiria que a timeline está incompleta. */}
        {score?.at && (
          <p className="pt-2 text-[11px] text-text-muted">
            {t("Probabilidade recalculada automaticamente")} ·{" "}
            {new Date(score.at).toLocaleString(tagDoIdioma)}
          </p>
        )}

        <ConversaNoDossie
          conversa={lead.conversa}
          contactId={lead.contact_id}
          phone={lead.contact_phone}
          leadId={lead.id}
        />

        {/* Os dados do CLIENTE: telefone e e-mail numa aba, links (Instagram,
            site, Google Meu Negócio…) na outra. Vêm do contato, não do lead. */}
        <section className="border-b border-border py-3">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">
            {t("Contato")}
          </h3>
          <ContatoDoNegocio
            contactId={lead.contact_id}
            pipelineId={pipelineId}
            leadId={lead.id}
          />
        </section>

        {/* ③ campos. ia.vek v1.9.39 (CRM-282): na loja, ANTES da linha do tempo, porque é
            ali que o vendedor trabalha; fora da loja, por último, como sempre foi. */}
        {lojaDeCarros && blocoDosCampos}

        {/* ② timeline */}
        <section className="flex-1 py-3">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">
            {t("Linha do tempo")}
          </h3>
          <LeadTimeline
            itens={timeline.itens}
            chegouAoVivo={timeline.chegouAoVivo}
            isLoading={timeline.isLoading}
            isError={timeline.isError}
          />
        </section>

        {!lojaDeCarros && blocoDosCampos}

        {/* N1 — seção "Propostas", depois de "Dados do negócio". Some sozinha
            (null) quando a capacidade está desligada — ver PropostasDoNegocio. */}
        <PropostasDoNegocio
          leadId={lead.id}
          pipelineId={pipelineId}
          podeCriar={podeCriarProposta}
        />

        {/* ia.vek v1.7.8 — Passar Ficha: o dono do lead envia; o gerente vê o status. */}
        {lojaDeCarros && (
          <div className="border-t border-border pt-3">
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">{t("Ficha de crédito")}</h3>
            <PassarFicha leadId={lead.id} donoDoLead={lead.owner_user_id ?? null} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
