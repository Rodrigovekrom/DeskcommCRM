-- manifest: ia.vek v1.9.74 (0657; decisão do Rodrigo de 08/12, Maestro 123412 e 140416) — o cartão e a conversa andam JUNTOS, nos dois sentidos e por QUALQUER caminho (painel da conversa, Transferir do cartão, arrastar/trocar dono, gerente, admin, rodízio, roteiro), em todo funil MENOS o Follow-up da esteira, que segue como hoje até o Rodrigo decidir
--
-- POR QUÊ (o caso de 07/12): a conversa foi do SDR ao gerente e do gerente ao vendedor; o gatilho da 0579 só levava o
-- cartão cujo dono era quem tinha a conversa ANTES. Os caminhos do servidor que trocam o dono do cartão levavam a conversa
-- (conversaSegueODono), mas não todos: o rodízio, a automação, o roteiro de dado e o gatilho não levavam. Medido em 08/12:
-- 229 cartões abertos com dono diferente de quem tem a conversa.
--
-- A MUDANÇA (só no banco, para pegar todo caminho):
--  1. fn_iavek_lead_segue_a_conversa (gatilho de conversations, AFTER UPDATE OF assigned_to_user_id): quando a conversa vai
--     a uma PESSOA, os cartões ABERTOS do contato vão a ela:
--       - fora do funil Follow-up da org (settings.esteira.followup.pipeline_id): TODOS, sem a condição "o dono era quem
--         tinha a conversa" (a regra nova);
--       - no Follow-up: a regra de antes, igual (só o sem dono e o do dono de antes da conversa).
--     Grava assigned_at e uma linha 'owner_changed' no histórico do cartão (antes não havia rastro desta troca).
--     MUDANÇA A DECIDIR COM O MAESTRO (Lupa 143054): fora do Follow-up, o cartão de um AGENTE (owner_agent_id) também vai à
--     pessoa (owner_agent_id = null); antes só ia o sem dono nenhum ou o do dono de antes da conversa.
--     Cada cartão num bloco próprio: se um gatilho de crm_leads recusar um cartão, só ele fica (aviso no log); a conversa
--     e os outros cartões seguem. Entram cartões de TODO funil aberto do contato menos o Follow-up.
--     VISÃO: o cartão vai à pessoa na etapa em que está. Ao VENDEDOR, a 0654 (para_atender) o leva à coluna de entrada
--     dele quando o funil tem settings.etapa_de_entrada_do_vendedor (só para a frente); sem essa chave no funil, o cartão
--     antes da 'Suporte IA' fica fora da tela Pipeline do vendedor (provado na sessão, os 2 casos).
--  2. fn_iavek_conversa_segue_o_cartao (NOVA; gatilho de crm_leads, AFTER UPDATE OF owner_user_id): o cartão ABERTO, fora
--     do Follow-up, que ganha uma PESSOA como dono leva a conversa do contato (a mais recente, de pessoa, não arquivada: a
--     mesma de passarAConversa) pela MESMA função da tela (fn_conversation_assign, motivo 'transfer'), com a linha
--     'conversation_transferred' no histórico. Só a conversa que JÁ está com uma pessoa, e outra (a regra de
--     conversaSegue): a que a IA atende ou está sem ninguém fica como está (a pergunta 3 ao Rodrigo).
--     Uma falha aqui NÃO desfaz a troca do cartão (aviso no log do banco), como já era no servidor.
--     A conversa 'closed' que segue o cartão volta a 'claimed' (fn_conversation_assign), IGUAL ao passarAConversa de hoje.
--  3. fn_iavek_responsavel_no_alcance: a conversa que segue o cartão passa mesmo se quem trocou o cartão não alcança a
--     conversa (o cartão ele já podia trocar), pelo sinal LOCAL da transação 'iavek.conversa_segue_o_cartao', que só a
--     função do item 2 liga e desliga em volta da troca. O resto da função é o corpo VIVO, igual.
-- O que NÃO muda: o guardião (gatilhos de crm_leads de sempre: o SDR que passou segue guardião); o Follow-up da esteira
-- (o SDR de follow-up dono do cartão e da conversa); a conversa da IA/sem dono; os avisos (lead_passado sai como sempre).
-- Sem laço: cada lado só age quando o outro está DIFERENTE ('is distinct from').
-- OS GATILHOS QUE CADA LADO ACORDA (lista viva, log 3aeec674 e ler-vivas-v1974 15833503, 08/12):
--  * o UPDATE da conversa pelo cartão (fn_conversation_assign muda assigned_to_user_id e status='claimed'):
--    BEFORE: conversations_updated_at, meet_minimize_runtime, reply_conversation_revision, iavek_responsavel_e_membro,
--    iavek_responsavel_no_alcance (passa pelo sinal), iavek_so_gerente_arquiva e service_stamp_status (status, não
--    'archived'); AFTER: fechar_avisos_do_jev_da_conversa, routing_assignment_changed, e iavek_lead_segue_a_conversa, que
--    roda o item 1: o cartão que disparou JÁ é de quem recebe ('is distinct from' o deixa de fora) e só os OUTROS cartões
--    abertos do contato fora do Follow-up vão junto; cada um acorda o item 2, que acha a conversa já com o dono e para.
--    service_reopened_routing NÃO (só de fechada para aberta sem dono). Nada de laço: no máximo 2 níveis.
--  * o UPDATE do cartão pela conversa (owner_user_id, owner_kind, owner_agent_id, assigned_at): os de crm_leads de sempre
--    numa troca de dono (guardiao_na_troca_de_dono, trava_dono_do_followup, para_atender_*, notifica_mudanca_do_lead,
--    zz_trava_guardiao_do_lead (sai cedo: pg_trigger_depth > 1), lead_so_liga_a_propria_empresa, updated_at,
--    emit_event_on_lead_change, venda_so_gerente_corrige, stamp_stage_changed_at) e o item 2, que acha a conversa já com
--    o dono e para.
--  * o INSERT em crm_lead_activities (actor_kind 'user' com autor ou 'rule' sem autor; nunca 'ai', que o CHECK
--    ai_needs_evidence barraria): validate_activity_lead_org (BEFORE, só confere a org do lead) e update_last_activity_at
--    (AFTER). Este SAI CEDO para os 2 tipos daqui: 'owner_changed' e 'conversation_transferred' não estão na lista
--    positiva dele (0235: ai_turn, note, lead_edited, stage_changed, next_action_approved, voice_call), então nenhum
--    UPDATE em crm_leads nasce dele. E mesmo um UPDATE de last_activity_at não acordaria o item 2 nem os gatilhos de
--    troca de dono: eles são 'UPDATE OF owner_user_id', e o Postgres só os dispara quando a coluna está no SET.
-- Referência do corpo VIVO antes desta migration (md5 do prosrc, 08/12 14:10Z): fn_iavek_lead_segue_a_conversa 37753c32,
-- fn_iavek_responsavel_no_alcance a8c38d3d (= o corpo da 0606), fn_conversation_assign 44b6af58 (não muda).
-- Sem org fixa: o funil Follow-up é lido de organizations.settings. Volta: voltar-0657.sql.

-- ---- 1. a conversa leva o cartão ----
create or replace function public.fn_iavek_lead_segue_a_conversa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fu uuid;
  v_eu uuid := auth.uid();
  v_lead record;
begin
  if new.assigned_to_user_id is not null
     and new.assigned_to_user_id is distinct from old.assigned_to_user_id
     and new.contact_id is not null
     and coalesce(new.is_group, false) = false
  then
    select nullif(o.settings->'esteira'->'followup'->>'pipeline_id', '')::uuid into v_fu
      from public.organizations o where o.id = new.organization_id;
    for v_lead in
      select l.id, l.contact_id, l.owner_user_id, l.owner_agent_id
        from public.crm_leads l
       where l.organization_id = new.organization_id
         and l.contact_id = new.contact_id
         and l.status = 'open'
         and l.owner_user_id is distinct from new.assigned_to_user_id
         and (
           l.pipeline_id is distinct from v_fu
           or (l.owner_user_id is null and l.owner_agent_id is null)
           or l.owner_user_id = old.assigned_to_user_id
         )
       order by l.id
    loop
      -- um cartão que um gatilho de crm_leads recusa NÃO derruba a troca da conversa nem os outros cartões (aviso no log)
      begin
        update public.crm_leads l
           set owner_user_id = new.assigned_to_user_id,
               owner_agent_id = null,
               owner_kind = 'user',
               assigned_at = now()
         where l.id = v_lead.id
           and l.status = 'open'
           and l.owner_user_id is distinct from new.assigned_to_user_id;
        if found then
          insert into public.crm_lead_activities
            (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, performed_by_user_id, reason, payload, metadata, performed_at)
          values (new.organization_id, v_lead.id, v_lead.contact_id, 'iavek.junto', new.id, 'owner_changed',
                  case when v_eu is null then 'rule' else 'user' end, v_eu,
                  'Trocou o responsável junto com a conversa',
                  jsonb_build_object('from_user_id', v_lead.owner_user_id, 'from_agent_id', v_lead.owner_agent_id,
                                     'to_user_id', new.assigned_to_user_id, 'conversation_id', new.id),
                  jsonb_build_object('origem', 'gatilho_0657'), now());
        end if;
      exception when others then
        raise warning 'iavek 0657: o cartão % não seguiu a conversa %: %', v_lead.id, new.id, sqlerrm;
      end;
    end loop;
  end if;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_lead_segue_a_conversa() from public, anon, authenticated;
-- o gatilho trg_iavek_lead_segue_a_conversa (0579) segue o mesmo: AFTER UPDATE OF assigned_to_user_id ON conversations.

-- ---- 2. o cartão leva a conversa ----
create or replace function public.fn_iavek_conversa_segue_o_cartao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fu uuid;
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
  select nullif(o.settings->'esteira'->'followup'->>'pipeline_id', '')::uuid into v_fu
    from public.organizations o where o.id = new.organization_id;
  if new.pipeline_id is not distinct from v_fu then
    return null;
  end if;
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
            jsonb_build_object('origem', 'gatilho_0657'), now());
  exception when others then
    perform set_config('iavek.conversa_segue_o_cartao', '', true);
    raise warning 'iavek 0657: a conversa % não seguiu o cartão %: %', v_conv.id, new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_conversa_segue_o_cartao() from public, anon, authenticated;

drop trigger if exists trg_iavek_conversa_segue_o_cartao on public.crm_leads;
create trigger trg_iavek_conversa_segue_o_cartao
  after update of owner_user_id on public.crm_leads
  for each row execute function public.fn_iavek_conversa_segue_o_cartao();

-- ---- 3. a conversa que segue o cartão passa pelo alcance ----
create or replace function public.fn_iavek_responsavel_no_alcance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or new.assigned_to_user_id is not distinct from old.assigned_to_user_id then
    return new;
  end if;
  -- 0657: a conversa que SEGUE o cartão (fn_iavek_conversa_segue_o_cartao liga o sinal só em volta da troca; e só vale
  -- dentro de gatilho: uma sessão que ligasse o sinal à mão num UPDATE direto não passa).
  if coalesce(current_setting('iavek.conversa_segue_o_cartao', true), '') = 'on' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if public.fn_is_platform_admin()
     or exists (select 1 from public.fn_iavek_visao_de_conversas() v
                 where v.org_id = old.organization_id
                   and (v.ve_tudo
                        or old.assigned_to_user_id = auth.uid()
                        or (old.assigned_to_user_id is null and v.ve_sem_dono)))
     or exists (select 1 from public.fn_iavek_contatos_que_guardo() g
                 where g.org_id = old.organization_id and g.contato_id = old.contact_id) then
    return new;
  end if;
  raise exception 'conversa_fora_do_alcance' using errcode = 'PT404';
end;
$$;
revoke execute on function public.fn_iavek_responsavel_no_alcance() from public, anon, authenticated;
