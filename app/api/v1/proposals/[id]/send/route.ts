import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  AGUARDANDO_APROVACAO,
  aprovaProposta,
  exigirLeadProprio,
  podeSerEnviada,
} from "@/lib/iavek/proposta-do-vendedor";
import { avisarGestoresDoEnvio, avisarQuemPediuAprovacao } from "@/lib/iavek/avisos-da-proposta";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { checkDailyLimit, espacarEnvio } from "@/lib/automation/throttle";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { alocarNumero } from "@/lib/propostas/numeracao";
import { salvarPdfDaProposta } from "@/lib/propostas/storage";
import { montarPdfDaProposta } from "@/lib/propostas/pdf-da-proposta";
import { montarDocumentoDaProposta } from "@/lib/propostas/documento/documento-da-proposta";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { agendaRetornoNoCrm } from "@/lib/followup/retorno-crm";
import { buscarPadroesDaOrganizacao } from "@/lib/propostas/padroes-da-organizacao";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { traduzir } from "@/lib/i18n/dicionario";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import {
  acharMensagemDoEnvio,
  concluirEnvio,
  devolverARascunho,
  ENVIO_NAO_CONFIRMADO,
  resolverDesfecho,
  WHATSAPP_DESCONECTADO,
  type MensagemDaProposta,
} from "@/lib/propostas/desfecho-do-envio";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * N2 — traduz o código de recusa do agendamento em frase legível para a
 * timeline (`proposal_followup_skipped`). Códigos desconhecidos (futuros)
 * viajam crus em vez de virarem frase inventada.
 */
function motivoDaRecusa(codigo: string): string {
  if (codigo === "instante_fora_da_janela") return "a data calculada cai fora da janela de agendamento permitida";
  if (codigo === "instante_no_passado") return "a data calculada já passou";
  if (codigo === "instante_invalido") return "a data calculada é inválida";
  if (codigo === "negocio_nao_encontrado") return "o negócio não foi encontrado";
  if (codigo === "negocio_sem_contato") return "o negócio está sem contato vinculado";
  if (codigo === "cliente_nao_encontrado") return "o contato não foi encontrado";
  return codigo;
}

export async function POST(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // ia.vek CRM-440 (Rodrigo 17/11, "proposta: liberar"): o vendedor também envia, só no PRÓPRIO lead (abaixo).
  const authz = await requireRole("agent", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;
  const admin = createAdminClient();

  const { data: proposta } = await admin
    .from("crm_proposals")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!proposta) return fail("not_found", t("Proposta não encontrada."), 404, { requestId });
  const doLeadProprio = await exigirLeadProprio({
    db: admin,
    orgId: authz.org.orgId,
    leadId: proposta.lead_id as string | null,
    contatoDaProposta: proposta.contact_id as string | null,
    userId: authz.user.id,
    role: authz.org.role,
    requestId,
    idioma: authz.user.idioma,
  });
  if (doLeadProprio) return doLeadProprio;

  // A chamada vale pelo efeito de validação: lança para qualquer status que
  // não seja `rascunho`, e o catch abaixo vira o 409 (o valor de retorno não
  // é mais usado — só rascunho chega até aqui).
  // ia.vek v1.7.6: "aprovar e enviar" — além do rascunho (gerente enviando
  // direto), a proposta que o vendedor deixou aguardando aprovação.
  const statusLido = String(proposta.status);
  if (!podeSerEnviada(statusLido)) {
    return fail("proposal_context_stale", t("Esta proposta não pode ser enviada neste estado."), 409, { requestId });
  }
  const aguardavaAprovacao = statusLido === AGUARDANDO_APROVACAO;
  // Os avisos do sino só depois que a proposta saiu de verdade (CRM-599).
  const avisarDoEnvio = async () => {
    // ia.vek v1.7.6: quem pediu a aprovação fica sabendo que ela saiu.
    if (aguardavaAprovacao) {
      await avisarQuemPediuAprovacao(admin, {
        orgId: authz.org.orgId,
        proposta: proposta as never,
        atorId: authz.user.id,
        tipo: "proposta_aprovada",
      });
    }
    // ia.vek CRM-440: o vendedor enviou sem esperar; a gerência é avisada e corrige depois (nova versão), se precisar.
    if (!aprovaProposta(authz.org.role)) {
      await avisarGestoresDoEnvio(admin, {
        orgId: authz.org.orgId,
        proposta: proposta as never,
        atorId: authz.user.id,
      });
    }
  };

  const { data: itens } = await admin
    .from("crm_proposal_items")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("proposal_id", id)
    .order("position");
  if (!itens || itens.length === 0) {
    return fail("validation_failed", t("A proposta não tem itens."), 422, { requestId });
  }

  // §5.2 — enviar com qualquer item sem preço é recusado, com a lista.
  if (proposta.pricing_status === "missing") {
    const semPreco = itens
      .filter((it) => (it as { preco_unitario_cents: number | null }).preco_unitario_cents === null)
      .map((it) => (it as { descricao: string }).descricao);
    return fail(
      "validation_failed",
      t(`Item sem preço definido: ${semPreco.join(", ")}. Defina o preço antes de enviar.`),
      422,
      { requestId },
    );
  }

  // C1 da spec de 27/09 — sem modelo CONFIRMADO não há documento. Antes a
  // proposta seguia e caía no PDF legado (`renderPropostaPdf`), que não tem as
  // seções do modelo: o cliente recebia um arquivo diferente do que a tela
  // mostrava, e a diferença era invisível. Mesma frase da prévia
  // (`lib/propostas/pdf-da-proposta.ts`).
  if (!proposta.template_slug) {
    return fail("validation_failed", t("Escolha e confirme o modelo da proposta antes de enviar."), 422, { requestId });
  }

  // §7 item 2 da spec — enviar com o documento cheio de "[a definir]" é pior
  // que não enviar: o cliente recebe o PDF com a pendência que a tela já
  // avisava e ninguém tinha bloqueado.
  // D1 da spec de 26/09: o documento é calculado num lugar só, e é o MESMO
  // objeto que trava, congela no snapshot e vira o PDF abaixo.
  //
  // ⚠️ A checada de pendência fica AQUI, e não só dentro de
  // `montarPdfDaProposta`: ela precisa acontecer ANTES de alocar número, e a
  // função compartilhada só roda depois dele (o número vai impresso no PDF). A
  // MONTAGEM do arquivo, essa sim, é a função — a prévia da tela monta o PDF
  // por ela e não diverge por construção.
  const { data: contatoParaDoc } = proposta.template_slug && proposta.contact_id
    ? await admin
        .from("contacts")
        .select("name, display_name")
        .eq("organization_id", authz.org.orgId)
        .eq("id", proposta.contact_id)
        .maybeSingle()
    : { data: null };
  const documento = await montarDocumentoDaProposta(admin, authz.org.orgId, proposta as never, contatoParaDoc ?? null);
  if (documento && documento.camposFaltando.length > 0) {
    return fail(
      "validation_failed",
      t("Faltam {n} campo(s) do documento antes de enviar: {lista}. Abra a proposta e preencha.")
        .replace("{n}", String(documento.camposFaltando.length))
        .replace("{lista}", documento.camposFaltando.map((c) => t(c.rotulo)).join(", ")),
      422,
      { requestId },
    );
  }

  // D5, último item da tabela: a proposta grava a conversa do turno que a
  // originou (Task 7) — o envio prefere ESSA conversa, e só cai no fallback
  // "mais recente do contato" para propostas manuais antigas sem o campo.
  // `contact_id` entra no filtro (revisão C3): sem ele, uma referência
  // gravada errada (outro contato) seria usada do mesmo jeito, mandando o
  // PDF/preços desta proposta no WhatsApp de um contato que não é o dela.
  const { data: conversa } = proposta.conversation_id
    ? await admin
        .from("conversations")
        .select("id, channel_session_id")
        .eq("organization_id", authz.org.orgId)
        .eq("id", proposta.conversation_id)
        .eq("contact_id", proposta.contact_id)
        .maybeSingle()
    : await admin
        .from("conversations")
        .select("id, channel_session_id")
        .eq("organization_id", authz.org.orgId)
        .eq("contact_id", proposta.contact_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
  if (!conversa) return fail("validation_failed", t("Nenhuma conversa com este contato para enviar."), 422, { requestId });

  // ia.vek CRM-599: com a conexão DESTA conversa fora do ar a proposta não sai. Dizer já, antes de gastar número e PDF.
  // O status gravado pode estar atrasado: o desfecho lá embaixo trata a conexão que cai no meio.
  const { data: conexao, error: erroDaConexao } = await admin
    .from("channel_sessions")
    .select("status")
    .eq("organization_id", authz.org.orgId)
    .eq("id", conversa.channel_session_id)
    .maybeSingle();
  if (erroDaConexao) return fail("internal_error", erroDaConexao.message, 500, { requestId });
  if (conexao?.status !== "WORKING") return fail("state_conflict", t(WHATSAPP_DESCONECTADO), 409, { requestId });

  // ─── THROTTLE PRIMEIRO — antes de gastar numero ou gerar PDF (correção 1/2) ───
  const foraDaJanela = await adiarAteAJanelaAbrir(admin, authz.org.orgId, conversa.channel_session_id);
  if (foraDaJanela) {
    return fail("validation_failed", t("Fora do horário de envio configurado. Tente novamente mais tarde."), 422, { requestId });
  }
  const limiteDiario = await checkDailyLimit(admin, authz.org.orgId, conversa.channel_session_id);
  if (!limiteDiario.allowed) {
    return fail("validation_failed", t("Limite diário de mensagens desta conexão foi atingido."), 422, { requestId });
  }

  // `maybeSingle` — D10: proposta órfã (lead_id/contact_id nulos) não pode
  // derrubar o envio de uma v2 com um erro de "linha não encontrada".
  const { data: lead } = proposta.lead_id
    ? await admin
        .from("crm_leads")
        .select("id, contact_id, value_cents")
        .eq("organization_id", authz.org.orgId)
        .eq("id", proposta.lead_id)
        .maybeSingle()
    : { data: null };
  const { data: contato } = await admin
    .from("contacts")
    .select("name, display_name, email, phone_number")
    .eq("organization_id", authz.org.orgId)
    .eq("id", proposta.contact_id)
    .maybeSingle();

  // C4/D4: só chega até aqui quem está em `rascunho` (decidirVersao lança
  // para qualquer outro status, virando 409 acima). Criar a v2 é
  // responsabilidade exclusiva da rota de revisão — o envio nunca mais cria
  // versão: `propostaAlvo` é sempre a própria proposta.
  const propostaAlvo = proposta;

  // ─── Entra em `enviando` e aloca numero (D3+D9) — número reservado ao
  // entrar em `enviando`, não ao confirmar entrega ───
  let numeroEAno: { numero: number; ano: number };
  if (propostaAlvo.numero != null && propostaAlvo.ano != null) {
    // Reenvio depois de uma falha anterior (D3): o número já foi reservado e
    // RETIDO na volta a rascunho — chamar o contador de novo gastaria outro
    // número a cada tentativa e o UPDATE de alocarNumero (que exige
    // `numero is null`) nunca casaria, sempre lançando.
    numeroEAno = { numero: propostaAlvo.numero, ano: propostaAlvo.ano };
  } else {
    numeroEAno = await alocarNumero(admin, { orgId: authz.org.orgId, propostaId: propostaAlvo.id });
  }
  const destinatarioNome = rotuloDoContato(contato, t);

  // M5 — snapshot do modelo/documento usados nesta emissão (spec §5.5:
  // TEMPLATE, PROPOSTA e DOCUMENTO são 3 coisas — o que congela aqui nunca
  // muda depois, mesmo que o modelo evolua). Best-effort: falha ao montar isto
  // nunca pode impedir o envio (mesmo padrão do follow-up, abaixo neste
  // arquivo).
  const templateSnapshot: unknown = documento ? documento.modelo : null;
  const renderedSnapshot: unknown = documento
    ? { secoes: documento.secoes, variaveisFaltando: documento.pendencias }
    : null;

  // ia.vek CRM-440 (Lupa 195251): só entra em `enviando` quem ainda acha o status que leu. Dois cliques juntos (ou o
  // reenvio depois de uma falha, quando o número já existe) não mandam o mesmo PDF duas vezes ao cliente.
  const { data: entrouEmEnvio, error: erroAoEntrar } = await admin
    .from("crm_proposals")
    .update({
      status: "enviando", ultima_falha_envio: null,
      // CRM-599: a mensagem de uma tentativa anterior não vale para esta; e o que o cron precisa para concluir, se o
      // servidor cair no meio, já fica gravado.
      // Quem enviou também: é por ele que o Meu dia acha a proposta em envio ou devolvida.
      message_id: null, sent_by_user_id: authz.user.id, destinatario_nome: destinatarioNome,
      template_snapshot: templateSnapshot, rendered_snapshot: renderedSnapshot,
    })
    .eq("organization_id", authz.org.orgId)
    .eq("id", propostaAlvo.id)
    .eq("status", statusLido)
    .select("id")
    .maybeSingle();
  if (erroAoEntrar) return fail("internal_error", erroAoEntrar.message, 500, { requestId });
  if (!entrouEmEnvio) {
    return fail("proposal_context_stale", t("Esta proposta não pode ser enviada neste estado."), 409, { requestId });
  }

  // ─── PDF, upload e envio: qualquer EXCEÇÃO aqui (não só um desfecho de
  // mensagem) também é "falha em qualquer passo" (D3, ponto 3) — sem este
  // try/catch a proposta ficava presa em `enviando` até o cron
  // `proposta-travada` agir, 5 minutos depois, por um erro que já era
  // conhecido no mesmo request. ───
  const daProposta = { orgId: authz.org.orgId, propostaId: propostaAlvo.id };
  const comoEstaAgora = async () => {
    const { data } = await admin
      .from("crm_proposals").select("*").eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id).maybeSingle();
    return ok(data, { requestId });
  };
  let pdfPath: string | null = null;
  /** Quando a mensagem pode ter nascido (hora do banco). `null` = nada foi mandado ainda. */
  let mandadaDesde: string | null = null;
  let mensagem: MensagemDaProposta;
  try {
    // A montagem do PDF é a MESMA função que a prévia da tela chama
    // (`lib/propostas/pdf-da-proposta.ts`): uma diferença entre o arquivo que
    // o gestor confere e o que o cliente recebe é defeito por construção.
    // Recusa aqui é o caso degenerado que a trava de pendência acima já
    // desarmou — e cai no mesmo "falha em qualquer passo" de sempre, com a
    // proposta voltando a rascunho e o motivo escrito em `ultima_falha_envio`.
    const montagem = await montarPdfDaProposta(admin, authz.org.orgId, propostaAlvo, {
      numero: numeroEAno.numero,
      ano: numeroEAno.ano,
      t,
    });
    if (!montagem.ok) throw new Error(montagem.motivo);
    const pdfBuffer = montagem.buffer;
    const salvo = await salvarPdfDaProposta(admin, {
      orgId: authz.org.orgId, propostaId: propostaAlvo.id, buffer: pdfBuffer,
    });
    pdfPath = salvo.path;
    const signedUrl = salvo.signedUrl;

    await espacarEnvio(conversa.channel_session_id);

    const { data: prontaParaMandar, error: erroAoGravarPdf } = await admin
      .from("crm_proposals")
      .update({ pdf_path: pdfPath })
      .eq("organization_id", authz.org.orgId)
      .eq("id", propostaAlvo.id)
      .eq("status", "enviando")
      .select("id, updated_at")
      .maybeSingle();
    if (erroAoGravarPdf) throw new Error(erroAoGravarPdf.message);
    // Saiu de `enviando` enquanto o PDF era montado (o cron devolveu): não manda.
    if (!prontaParaMandar) return await comoEstaAgora();
    mandadaDesde = prontaParaMandar.updated_at as string;

    mensagem = await sendMessageHandler(
      admin,
      { organization_id: authz.org.orgId, actor: { type: "user", id: authz.user.id }, requestId, idioma: authz.user.idioma },
      { conversation_id: conversa.id, type: "document", media_url: signedUrl, media_mime: "application/pdf", metadata: { proposal_id: propostaAlvo.id } },
    );

    // O clique no anexo depois (GET /api/v1/messages/[id]/media) só reaproveita
    // uma URL assinada quando a mensagem tem `media_storage_path` — é o único
    // campo que a rota sabe reler. `sendMessageHandler` não aceita esse campo
    // aqui: o PDF vive fora da conversa (bucket `propostas`, não
    // `<org>/<conversationId>/…`), e a checagem de posse dele é para arquivo
    // que UM USUÁRIO anexou de dentro da própria conversa. Por isso é uma
    // segunda escrita, direto na linha, depois que ela já existe.
    await admin.from("messages").update({ media_storage_path: pdfPath }).eq("id", mensagem.id);
  } catch (erro) {
    // CRM-599: a exceção pode vir DEPOIS de o WhatsApp aceitar. Se a mensagem existe, é ela que decide.
    let achada: MensagemDaProposta | null = null;
    let motivo = erro instanceof Error ? erro.message : "Falha desconhecida ao enviar.";
    if (mandadaDesde) {
      try {
        achada = await acharMensagemDoEnvio(admin, {
          ...daProposta, contactId: proposta.contact_id as string, desde: mandadaDesde,
        });
      } catch {
        motivo = ENVIO_NAO_CONFIRMADO;
      }
    }
    if (!achada) {
      const revertida = await devolverARascunho(admin, { ...daProposta, motivo });
      return revertida ? ok(revertida, { requestId }) : await comoEstaAgora();
    }
    mensagem = achada;
  }

  // ─── Desfecho decidido pelo status DEVOLVIDO pela mensagem, nunca pela
  // ausência de exceção (D3 — "pior do que parece"), e pela MESMA régua do
  // cron `proposta-travada` (CRM-599) ───
  const desfecho = await resolverDesfecho(admin, authz.org.orgId, mensagem).catch(() => ({ tipo: "aguardar" as const }));
  if (desfecho.tipo === "rascunho") {
    const revertida = await devolverARascunho(admin, {
      ...daProposta, motivo: desfecho.motivo, campos: { message_id: mensagem.id },
    });
    return revertida ? ok(revertida, { requestId }) : await comoEstaAgora();
  }
  if (desfecho.tipo === "aguardar") {
    // Ainda saindo: o cron confere daqui a 5 min. Ninguém é avisado de um envio que não se confirmou.
    await admin
      .from("crm_proposals").update({ message_id: mensagem.id })
      .eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id).eq("status", "enviando");
    return await comoEstaAgora();
  }

  // sent | delivered | read → enviada de verdade.
  const concluida = await concluirEnvio(admin, {
    orgId: authz.org.orgId,
    proposta: {
      id: propostaAlvo.id, lead_id: proposta.lead_id, contact_id: proposta.contact_id,
      substitui_id: propostaAlvo.substitui_id, numero: numeroEAno.numero, ano: numeroEAno.ano,
    },
    campos: { sent_at: new Date().toISOString(), sent_by_user_id: authz.user.id, message_id: mensagem.id },
    actor: { type: "user", id: authz.user.id },
  });
  if (!concluida) return await comoEstaAgora();
  const { proposta: enviada, retornoDaAnterior: retornoHerdadoDaV1 } = concluida;

  const totalDoLead = propostaAlvo.total_cents;
  const valorAntes = lead?.value_cents ?? null;
  if (proposta.lead_id) {
    await admin.from("crm_leads").update({ value_cents: totalDoLead }).eq("organization_id", authz.org.orgId).eq("id", proposta.lead_id);
    await emitLeadActivity(admin, {
      organizationId: authz.org.orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
      type: "proposal_value_changed", sourceModule: "proposals", sourceId: propostaAlvo.id,
      actor: { type: "user", id: authz.user.id },
      reason: `Valor do negócio atualizado de ${valorAntes ?? "—"} para ${totalDoLead} centavos (proposta enviada)`,
    });

    // N2 — ao enviar, agenda o retorno automático (nunca bloqueia o envio:
    // qualquer recusa/erro do agendamento é fire-and-forget).
    try {
      const padroes = await buscarPadroesDaOrganizacao(admin, authz.org.orgId);
      const promessa = `Retomar a proposta ${numeroEAno.numero}/${numeroEAno.ano}`;
      const prometidoPara = new Date(Date.now() + padroes.followupDias * 24 * 60 * 60 * 1000).toISOString();
      // nunca depois da validade da proposta.
      const dentroDaValidade = !propostaAlvo.valid_until || prometidoPara.slice(0, 10) <= propostaAlvo.valid_until;
      if (dentroDaValidade) {
        const resultado = await agendaRetornoNoCrm(
          { admin, orgId: authz.org.orgId, actor: { type: "api_token", id: "proposal:send" } },
          { leadId: proposta.lead_id },
          { motivo: promessa, prometidoPara, promessa },
        );
        if (resultado.ok) {
          await admin.from("crm_proposals").update({ retorno_id: resultado.retorno.id }).eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id);
        } else if (resultado.codigo === "ja_existe_retorno" && retornoHerdadoDaV1) {
          // O retorno que já existe é o da v1 que acabamos de substituir: a
          // v2 herda o ponteiro, para o decide poder cancelá-lo quando o
          // cliente decidir sobre ELA (sem herança, R1 dispararia depois).
          await admin.from("crm_proposals").update({ retorno_id: retornoHerdadoDaV1 }).eq("organization_id", authz.org.orgId).eq("id", propostaAlvo.id);
        } else if (resultado.codigo !== "ja_existe_retorno") {
          // `ja_existe_retorno`: o negócio já tem retorno (serve, e ele tem
          // atividade própria) — nada a registrar. Qualquer OUTRA recusa é um
          // follow-up que não virá e ninguém saberá: a timeline registra que
          // não agendou e por quê (N2: nunca em silêncio).
          await emitLeadActivity(admin, {
            organizationId: authz.org.orgId, leadId: proposta.lead_id, contactId: proposta.contact_id,
            type: "proposal_followup_skipped", sourceModule: "proposals", sourceId: propostaAlvo.id,
            actor: { type: "user", id: authz.user.id },
            reason: `Follow-up automático não agendado: ${motivoDaRecusa(resultado.codigo)}.`,
          });
        }
      }
    } catch (erro) {
      // Best-effort de verdade: o WhatsApp já entregou, a proposta já é
      // `enviada` — um erro inesperado aqui (banco instável no meio do
      // request) não pode transformar o envio feito num 500.
      logger.warn("proposal.send: follow-up automático falhou sem bloquear o envio", {
        organizationId: authz.org.orgId, propostaId: propostaAlvo.id,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
    }
  }
  // Proposta órfã (lead_id nulo — D10): não há negócio para atualizar nem
  // atividade para gravar; a proposta ainda vira `enviada` normalmente.

  void audit({
    action: "proposal.sent", actorUserId: authz.user.id, organizationId: authz.org.orgId,
    resourceType: "crm_proposals", resourceId: propostaAlvo.id, requestId,
    metadata: { numero: numeroEAno.numero, ano: numeroEAno.ano },
  });

  await avisarDoEnvio();
  return ok(enviada, { requestId });
}
