-- manifest: ia.vek CRM-588 (0665, era a 0660 da v1.9.76 antiga, renumerada sobre a v1.9.79 — Maestro 153139; decisão do Rodrigo de 09/12, Maestro 013910) — no FOLLOW-UP da esteira também, o cartão e a conversa se juntam no DONO DO CARTÃO (o SDR de follow-up); ele segue todas as regras do SDR
--
-- POR QUÊ: a 0657 (v1.9.74) juntou cartão e conversa em todo funil MENOS o Follow-up, "até o Rodrigo decidir". Medido em
-- 08/12: ~186 cartões do Follow-up com a conversa no vendedor. A decisão (09/12): no Follow-up a conversa vai ao dono do
-- cartão, e o SDR de follow-up segue as regras do SDR (só o responsável vê e não troca o dono de lead alheio, ambas já na
-- 0659/v1.9.75; passa o PRÓPRIO lead pela fn_iavek_trocar_dono_do_lead, também já na 0659).
--
-- A MUDANÇA (só uma função, o corpo da 0657 sem o bloco do Follow-up):
--  fn_iavek_conversa_segue_o_cartao (gatilho de crm_leads, AFTER UPDATE OF owner_user_id): o cartão ABERTO que ganha uma
--  PESSOA como dono leva a conversa do contato em TODO funil, INCLUSIVE o Follow-up. Caminhos que passam a levar a conversa
--  no Follow-up: a passagem 72h -> Follow-up da esteira (a escrita única muda funil e dono juntos; o gatilho vê o cartão
--  novo já no Follow-up), a troca de dono pela tela (gerente/admin, ou o SDR de follow-up passando o PRÓPRIO lead pela
--  fn_iavek_trocar_dono_do_lead), o arrastar/rodízio/roteiro que troque o dono. O resto da função é IGUAL ao da 0657: só a
--  conversa mais recente, de pessoa, não arquivada, que JÁ está com uma PESSOA e outra (a da IA ou sem dono fica: a
--  reconciliação da esteira segue cuidando da sem dono quando a loja não tem IA), pela fn_conversation_assign ('transfer'),
--  com o sinal da 0657 para o alcance e a linha 'conversation_transferred' no histórico (origem 'gatilho_0665').
-- O QUE NÃO MUDA (de propósito; o dono do CARTÃO é a âncora no Follow-up): fn_iavek_lead_segue_a_conversa (o outro
--  sentido). No Follow-up a conversa que vai a uma pessoa só leva o cartão sem dono ou o do dono de antes da conversa
--  (a regra de sempre). Assim um rodízio/atribuição automática de uma conversa a outra pessoa NÃO tira o cartão do SDR de
--  follow-up; e a passagem que o SDR de follow-up faz pela conversa (a conversa é dele = o cartão é dele) leva o cartão.
--  Também não mudam: os caminhos do servidor da esteira (passarParaFollowup segue chamando conversaSegueODono depois da
--  escrita; com o gatilho a conversa JÁ está com o SDR e ele não faz nada), 'Voltar para 72h' e a volta automática (mudam
--  o funil, não o dono: o gatilho, que é UPDATE OF owner_user_id, não dispara), a Reativação, a trava
--  fn_iavek_trava_dono_do_followup (0635), as políticas da 0659.
-- Os DADOS de hoje (os cartões do Follow-up com a conversa em outra pessoa) NÃO mudam aqui: o gatilho só age numa troca
-- de dono. O acerto é um roteiro de dado à parte, com ordem (fora desta migration: roteiro separado, de madrugada, com ordem e a conferência do novo dono x etapa).
-- Referência do corpo VIVO antes: o da 0657 (fn_iavek_conversa_segue_o_cartao). Sem org fixa. Volta: voltar-0665.sql
-- (o corpo da 0657, com a exceção do Follow-up).

create or replace function public.fn_iavek_conversa_segue_o_cartao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_eu uuid := auth.uid();
  v_conv record;
begin
  if new.owner_user_id is null
     or new.owner_user_id is not distinct from old.owner_user_id
     or new.status <> 'open'
     or new.contact_id is null
  then
    return null;
  end if;
  -- (0665) SEM a exceção do Follow-up: no Follow-up também a conversa vai ao DONO DO CARTÃO (o SDR de follow-up).
  select c.id, c.assigned_to_user_id into v_conv
    from public.conversations c
   where c.organization_id = new.organization_id
     and c.contact_id = new.contact_id
     and coalesce(c.is_group, false) = false
     and c.status <> 'archived'
   order by c.last_message_at desc nulls last
   limit 1;
  if v_conv.id is null
     or v_conv.assigned_to_user_id is null
     or v_conv.assigned_to_user_id = new.owner_user_id
  then
    return null;
  end if;
  begin
    perform set_config('iavek.conversa_segue_o_cartao', 'on', true);
    perform public.fn_conversation_assign(new.organization_id, v_conv.id, new.owner_user_id, 'transfer');
    perform set_config('iavek.conversa_segue_o_cartao', '', true);
    insert into public.crm_lead_activities
      (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, performed_by_user_id, reason, payload, metadata, performed_at)
    values (new.organization_id, new.id, new.contact_id, 'iavek.junto', v_conv.id, 'conversation_transferred',
            case when v_eu is null then 'rule' else 'user' end, v_eu,
            'Transferiu a conversa junto com o responsável do negócio',
            jsonb_build_object('from_user_id', v_conv.assigned_to_user_id, 'to_user_id', new.owner_user_id, 'conversation_id', v_conv.id),
            jsonb_build_object('origem', 'gatilho_0665'), now());
  exception when others then
    perform set_config('iavek.conversa_segue_o_cartao', '', true);
    raise warning 'iavek 0665: a conversa % não seguiu o cartão %: %', v_conv.id, new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_conversa_segue_o_cartao() from public, anon, authenticated;
-- o gatilho trg_iavek_conversa_segue_o_cartao (0657) segue o mesmo: AFTER UPDATE OF owner_user_id ON crm_leads.
