-- manifest: ia.vek v1.9.75 (0659; regra do Rodrigo de 08/12 "só o responsável vê", Maestro 172928/182511) — depois da passagem, SÓ o DONO vê o cartão e a conversa; o guardião (sdr_user_id) deixa de ver, de mexer e de ser avisado; a SDR de follow-up vê só os seus
--
-- POR QUÊ (MEDIDO 08/12, log 41cf07e0): as SDRs viam 346 cartões só por serem guardiãs, todos com a conversa aberta (liam e
-- respondiam). A regra do Rodrigo: passou, saiu da tela de quem passou. Gerente e admin (e todo papel viewer/manager/admin)
-- seguem vendo tudo pela fn_iavek_visao_de_conversas (não muda). O lead SEM dono segue visível ao pool de SDRs (não muda).
--
-- A MUDANÇA (as políticas e funções VIVAS lidas em 08/12 18:26Z, log ler-vivas-v1975 6b4143f9; a volta as devolve):
--  1. crm_leads_select: sai o ramo 'sdr_user_id = eu' (guardião) e o ramo do funil Follow-up INTEIRO
--     (fn_iavek_followups_que_cuido). Ficam: admin da plataforma; quem vê tudo; o DONO; o SEM dono para quem vê sem dono.
--  2. crm_leads_update: no USING (quais cartões posso mexer) sai o guardião e o funil Follow-up inteiro. O WITH CHECK (como o
--     cartão pode ficar) fica IGUAL ao vivo: é ele que deixa a SDR PASSAR o lead pela sessão (o gatilho grava o guardião
--     ANTES da checagem); tirar dali quebraria a passagem.
--  3. conversations_select: sai o ramo fn_iavek_contatos_que_guardo (guardião) e o fn_iavek_contatos_do_followup (o Follow-up
--     inteiro da SDR de follow-up). messages_select herda (EXISTS na conversa).
--  4. crm_tasks_select: sai o ramo do funil Follow-up inteiro; e fn_iavek_leads_das_minhas_tarefas perde o 'sdr_user_id = eu'.
--  5. fn_iavek_responsavel_no_alcance: sai o ramo do guardião (o sinal da 0657 fica); entra a conversa SEM dono do contato
--     cujo lead aberto é de quem pede (a faixa de ajuda 0609; CI da 75).
--  6. Avisos: fn_iavek_notifica_mudanca_do_lead perde o bloco do guardião (guardiao_ganho, guardiao_perda, guardiao_etapa);
--     fn_iavek_notifica_tarefa_vencida perde o guardiao_tarefa_vencida. O 'lead_passado' e o 'tarefa_vencida' ficam.
--  7. fn_iavek_trocar_dono_do_lead (NOVA; Maestro 183731): a troca de dono pela tela, com a permissão conferida dentro dela.
-- REGRA NOVA além do guardião (proposta parte 7, item 8; na ordem do Maestro 172928/182511, itens 1-8): a SDR de follow-up
-- deixa de ver o funil Follow-up INTEIRO (fn_iavek_followups_que_cuido / fn_iavek_contatos_do_followup) e passa a ver só os
-- SEUS, como toda função 'own'.
-- Nota (Lupa 183237): o Transferir do cartão (transfer route :177-183) faz o UPDATE do dono com .select('id'); com a 0657 o
-- cartão já foi pelo gatilho e o filtro do dono de antes dá 0 linhas: sai 'dono_mudou_ou_sem_permissao', só cosmético.
-- RISCO a provar na sessão (P2b): UPDATE com RETURNING pela sessão exige que a linha NOVA passe no SELECT; a SDR que passa o
-- lead pela sessão deixa de ver a linha nova. O resultado decide a rota do PATCH (ver a prova).
-- O que NÃO muda: o campo sdr_user_id (segue gravado, como RASTRO de quem passou; a esteira e a reativação o usam como reserva
-- de dono pelo servidor); fn_iavek_visao_de_conversas, fn_iavek_modo_da_funcao e fn_can_view_lead; contacts; a 0657.
-- As travas de "antes" (md5 de cada política e prosrc de cada função) ficam no roteiro de aplicar, não aqui (o CI aplica o
-- baseline do zero). Sem org fixa. Volta: voltar-0659.sql (os textos e corpos vivos de 08/12).

-- ---- 1. crm_leads_select ----
drop policy if exists "crm_leads_select" on public.crm_leads;
create policy "crm_leads_select" on public.crm_leads
  for select using (
    (select public.fn_is_platform_admin())
    or organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono) where v.ve_tudo)
    or (owner_user_id = (select auth.uid())
        and organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono)))
    or (owner_user_id is null
        and organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono) where v.ve_sem_dono)
        and created_at >= coalesce((((select public.fn_iavek_corte_sem_dono()) ->> (organization_id)::text))::timestamptz, '-infinity'::timestamptz))
  );

-- ---- 2. crm_leads_update (o WITH CHECK é o vivo, igual) ----
drop policy if exists "crm_leads_update" on public.crm_leads;
create policy "crm_leads_update" on public.crm_leads
  for update using (
    public.fn_is_platform_admin_full()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager') or public.fn_can_view_lead(organization_id, owner_user_id)))
  )
  with check ((fn_is_platform_admin_full() OR ((organization_id IN ( SELECT fn_user_org_ids() AS fn_user_org_ids)) AND fn_role_at_least(organization_id, 'agent'::text) AND (fn_role_at_least(organization_id, 'manager'::text) OR fn_can_view_lead(organization_id, owner_user_id) OR (sdr_user_id = auth.uid()))) OR ((organization_id, pipeline_id) IN ( SELECT f.org_id,
    f.pipeline_id
   FROM fn_iavek_followups_que_cuido() f(org_id, pipeline_id)))));

-- ---- 3. conversations_select ----
drop policy if exists "conversations_select" on public.conversations;
create policy "conversations_select" on public.conversations
  for select using (
    (select public.fn_is_platform_admin())
    or organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono) where v.ve_tudo)
    or (assigned_to_user_id = (select auth.uid())
        and organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono)))
    or (assigned_to_user_id is null
        and organization_id in (select v.org_id from public.fn_iavek_visao_de_conversas() v(org_id, ve_tudo, ve_sem_dono) where v.ve_sem_dono)
        and (contact_id is null
             or not ((organization_id, contact_id) in (select h.org_id, h.contato_id from public.fn_iavek_contatos_escondidos_da_sdr() h(org_id, contato_id)))))
  );

-- ---- 4. crm_tasks_select e as tarefas dos meus leads ----
drop policy if exists "crm_tasks_select" on public.crm_tasks;
create policy "crm_tasks_select" on public.crm_tasks
  for select using (
    (select public.fn_is_platform_admin())
    or organization_id in (select public.fn_iavek_orgs_com_todas_as_tarefas())
    or (organization_id in (select public.fn_user_org_ids())
        and (assigned_to = (select auth.uid())
             or created_by = (select auth.uid())
             or lead_id in (select public.fn_iavek_leads_das_minhas_tarefas())))
  );

create or replace function public.fn_iavek_leads_das_minhas_tarefas()
returns setof uuid
language sql
stable security definer
set search_path = public
as $$
  select l.id
    from public.fn_user_org_ids() as x(org)
    join public.crm_leads l on l.organization_id = x.org
   where public.fn_user_role_in_org(x.org) = 'agent'
     and (l.owner_user_id = auth.uid()
          or (l.owner_user_id is null and public.fn_iavek_funcao_na_org(x.org) = 'suporte'));
$$;
revoke execute on function public.fn_iavek_leads_das_minhas_tarefas() from public, anon;
grant execute on function public.fn_iavek_leads_das_minhas_tarefas() to authenticated, service_role;

-- ---- 5. o alcance da conversa: sai o guardião ----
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
  -- 0659: sem o ramo do guardião (fn_iavek_contatos_que_guardo): passou, saiu do alcance de quem passou.
  if public.fn_is_platform_admin()
     or exists (select 1 from public.fn_iavek_visao_de_conversas() v
                 where v.org_id = old.organization_id
                   and (v.ve_tudo
                        or old.assigned_to_user_id = auth.uid()
                        or (old.assigned_to_user_id is null and v.ve_sem_dono))) then
    return new;
  end if;
  -- 0659 (CI da 75, faixa de ajuda 0609): a conversa SEM dono de um contato cujo lead ABERTO é meu pode vir para mim (a
  -- regra 'só o responsável vê': a dona do cartão atende a conversa dele). Sem isto, o fn_iavek_assumir_da_faixa, que faz
  -- a SDR dona do lead e depois puxa a conversa, falhava com o recorte ligado (antes passava pelo ramo do guardião).
  if old.assigned_to_user_id is null
     and new.assigned_to_user_id = auth.uid()
     and exists (select 1 from public.crm_leads l
                  where l.organization_id = old.organization_id and l.contact_id = old.contact_id
                    and l.owner_user_id = auth.uid() and l.status = 'open') then
    return new;
  end if;
  raise exception 'conversa_fora_do_alcance' using errcode = 'PT404';
end;
$$;
revoke execute on function public.fn_iavek_responsavel_no_alcance() from public, anon, authenticated;

-- ---- 6. avisos: o guardião não é mais avisado ----
create or replace function public.fn_iavek_notifica_mudanca_do_lead()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ator uuid := auth.uid();
  v_passagem boolean;
begin
  -- ia.vek 0647 (CRM-497): a mudança ADMINISTRATIVA (o roteiro de dado) não avisa ninguém.
  if coalesce(current_setting('iavek.mudanca_administrativa', true), '') = 'sim' then
    return null;
  end if;
  -- Lead passado para alguém (que não foi quem passou para si mesmo).
  -- ia.vek v1.9.52.3 (0638): a PASSAGEM ao Follow-up fecha o original como 'moved_to_another_pipeline'. Isso não é
  -- perda (o Meus números já exclui) nem lead novo para trabalhar: o original fechado que muda de dono não avisa
  -- 'lead_passado' (o aviso vem do CLONE, que é o lead de verdade).
  v_passagem := coalesce(new.status = 'lost' and new.lost_reason = 'moved_to_another_pipeline', false);
  if new.owner_user_id is not null
     and new.owner_user_id is distinct from old.owner_user_id
     and new.owner_user_id is distinct from v_ator
     and not v_passagem
  then
    insert into public.notificacoes (organization_id, user_id, tipo, lead_id, ator_user_id)
    values (new.organization_id, new.owner_user_id, 'lead_passado', new.id, v_ator);
  end if;

  -- 0659 ("só o responsável vê"): o guardião NÃO é mais avisado (guardiao_ganho, guardiao_perda e guardiao_etapa saem).
  return null;
end;
$$;
revoke execute on function public.fn_iavek_notifica_mudanca_do_lead() from public, anon, authenticated;

create or replace function public.fn_iavek_notifica_tarefa_vencida()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task record;
  v_status_do_lead text;
begin
  select t.id, t.organization_id, t.assigned_to, t.lead_id, t.status, t.source_kind
    into v_task
    from public.crm_tasks t
   where t.id = new.entity_id
     and t.organization_id = new.organization_id;
  if not found then
    return null;
  end if;

  -- ia.vek 0621: tarefa que não está mais pendente não vence (cancelada ou feita)
  if v_task.status not in ('pending', 'in_progress') then
    return null;
  end if;

  if v_task.lead_id is not null then
    select l.status into v_status_do_lead
      from public.crm_leads l
     where l.id = v_task.lead_id and l.organization_id = v_task.organization_id;
    -- ia.vek 0621: tarefa de lead que não está 'open' (perdido, ganho ou em Compra futura) não avisa.
    -- ia.vek 0626: menos a ligação dos 7 dias antes da Compra futura, que nasce de propósito no lead 'future'.
    if v_status_do_lead is distinct from 'open'
       and not (v_status_do_lead = 'future' and v_task.source_kind = 'ligacao:compra_futura') then
      return null;
    end if;
  end if;

  if v_task.assigned_to is not null then
    insert into public.notificacoes (organization_id, user_id, tipo, lead_id, task_id)
    values (v_task.organization_id, v_task.assigned_to, 'tarefa_vencida', v_task.lead_id, v_task.id);
  end if;

  -- 0659 ("só o responsável vê"): sai o guardiao_tarefa_vencida.
  return null;
end;
$$;
revoke execute on function public.fn_iavek_notifica_tarefa_vencida() from public, anon, authenticated;

-- ---- 7. a troca de dono PELA TELA (Maestro 183731): uma função que confere quem pede e grava sem a RLS ----
-- A prova de 08/12 (log 9f074dd4) mostrou: com o guardião fora do SELECT, a SDR que passa o PRÓPRIO lead pela sessão é
-- RECUSADA pelo Postgres (o UPDATE com WHERE exige que a linha NOVA também passe no SELECT, e ela deixa de ver o lead).
-- Esta função faz a troca de dono para OUTRA pessoa, com a permissão conferida AQUI DENTRO:
--   - gerente, admin (papel manager/admin) e admin da plataforma (full): podem;
--   - o DONO do lead, com função sdr ou sdr_followup, passando o PRÓPRIO lead: pode;
--   - o resto, recusa: SDR com lead de OUTRO, vendedor, quem se atribui um lead que não é dele, sessão sem pessoa, o dono
--     novo que não é membro ativo da loja (Lupa 184012) e, fora da gestão, o lead que não está aberto.
-- O auth.uid() da sessão segue valendo dentro dela: os gatilhos (guardião, avisos, 0657) e o histórico ficam com o AUTOR real.
-- Trava otimista: o dono de agora tem de ser o p_dono_anterior que a tela leu. Sem SQL montado por texto; search_path fixo.
create or replace function public.fn_iavek_trocar_dono_do_lead(
  p_org uuid,
  p_lead uuid,
  p_dono_anterior uuid,
  p_dono uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_eu uuid := auth.uid();
  v_lead record;
  v_gestao boolean;
begin
  if v_eu is null then
    raise exception 'trocar_dono: só uma pessoa da loja troca o dono por aqui' using errcode = '42501';
  end if;
  if p_dono is null then
    raise exception 'trocar_dono: o dono novo é obrigatório' using errcode = '22023';
  end if;
  if not public.fn_role_at_least(p_org, 'agent') then
    raise exception 'trocar_dono: sem acesso a esta loja' using errcode = '42501';
  end if;
  -- (Lupa 184012) a função pula a RLS: o dono novo tem de ser MEMBRO ATIVO desta loja (agent+), nunca um uuid de fora.
  if not exists (select 1 from public.user_organizations uo
                  where uo.organization_id = p_org and uo.user_id = p_dono and uo.revoked_at is null
                    and uo.role in ('agent', 'manager', 'admin')) then
    raise exception 'trocar_dono: o dono novo não é membro ativo desta loja' using errcode = '42501';
  end if;
  select l.id, l.status, l.owner_user_id into v_lead
    from public.crm_leads l
   where l.organization_id = p_org and l.id = p_lead
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'lead_nao_encontrado');
  end if;
  if v_lead.owner_user_id is distinct from p_dono_anterior then
    return jsonb_build_object('ok', false, 'motivo', 'dono_mudou');
  end if;
  if v_lead.owner_user_id is not distinct from p_dono then
    return jsonb_build_object('ok', true, 'motivo', 'ja_era_dele');
  end if;
  v_gestao := public.fn_is_platform_admin_full() or public.fn_role_at_least(p_org, 'manager');
  if not v_gestao then
    if p_dono = v_eu then
      raise exception 'trocar_dono: só a gerência atribui a si um lead de outra pessoa' using errcode = '42501';
    end if;
    if v_lead.status is distinct from 'open' then
      raise exception 'trocar_dono: lead fechado só a gerência troca o dono' using errcode = '42501';
    end if;
    if v_lead.owner_user_id is distinct from v_eu
       or coalesce(public.fn_iavek_funcao_do_membro(p_org, v_eu), '') not in ('sdr', 'sdr_followup') then
      raise exception 'trocar_dono: só o SDR dono do lead, o gerente e o admin trocam o responsável' using errcode = '42501';
    end if;
  end if;
  update public.crm_leads
     set owner_user_id = p_dono, owner_kind = 'user', owner_agent_id = null, assigned_at = now()
   where organization_id = p_org and id = p_lead;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function public.fn_iavek_trocar_dono_do_lead(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_iavek_trocar_dono_do_lead(uuid, uuid, uuid, uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
