-- cenarios-0666.sql (CRM-534): roda numa transação SÓ, que o teste termina com ROLLBACK. Dados de teste próprios (2 orgs,
-- 2 pessoas, 1 funil); nada de dado real. Cada linha: cenário | esperado | obtido | OK/FALHOU.
-- O CONTROLE VERMELHO é o teste rodar ESTE MESMO arquivo depois da volta (fixtures/voltar-0666.sql: sem a função, nada
-- expira; pg_temp.expira devolve '{}' em vez de falhar, e as linhas do que devia expirar FALHAM).
set local client_min_messages = warning;
create temp table ids (k text primary key, v uuid not null default gen_random_uuid()) on commit drop;
insert into ids(k) select unnest(array['org','org2','u','g','ent','e1','ent2','e21']);
create function pg_temp.id(p text) returns uuid language sql as $$ select v from ids where k = p $$;
create function pg_temp.ve(cen text, esperado text, obtido text) returns text language sql as $$
  select cen || ' | esperado ' || coalesce(esperado,'(nulo)') || ' | obtido ' || coalesce(obtido,'(nulo)') || ' | ' ||
         case when esperado is not distinct from obtido then 'OK' else 'FALHOU' end $$;

insert into public.organizations (id, slug, legal_name, display_name)
  select pg_temp.id(k), 'prova-0666-' || k || '-' || substr(pg_temp.id(k)::text,1,8), 'Prova 0666', 'Prova 0666'
    from unnest(array['org','org2']) k;
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.id(k), 'prova-0666-' || k || '-' || substr(pg_temp.id(k)::text,1,8) || '@teste.invalid', jsonb_build_object('full_name', 'Prova 0666 ' || k)
    from unnest(array['u','g']) k;
insert into public.user_organizations (user_id, organization_id, role, interface_settings) values
  (pg_temp.id('u'), pg_temp.id('org'), 'agent', '{"preset":"completa","funcao":"vendedor"}'),
  (pg_temp.id('g'), pg_temp.id('org2'), 'agent', '{"preset":"completa","funcao":"vendedor"}');
insert into public.crm_pipelines (id, organization_id, name, slug) values
  (pg_temp.id('ent'), pg_temp.id('org'), 'Entrada (prova)', 'entrada-prova-0666'),
  (pg_temp.id('ent2'), pg_temp.id('org2'), 'Entrada (prova)', 'entrada-prova-0666');
insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
  (pg_temp.id('e1'), pg_temp.id('org'), pg_temp.id('ent'), 'Em atendimento', 'em-atendimento', 1),
  (pg_temp.id('e21'), pg_temp.id('org2'), pg_temp.id('ent2'), 'Em atendimento', 'em-atendimento', 1);

-- uma tarefa = um lead próprio (o gatilho da 0640 fecha as L anteriores do MESMO lead: lead separado não se mistura)
create function pg_temp.tarefa(k text, o text, kind text, status text, dias_vencida int, com_lead boolean default true) returns void language plpgsql as $$
declare v_org uuid := pg_temp.id(o); v_lead uuid;
begin
  insert into ids(k) values ('t_'||k), ('l_'||k), ('c_'||k);
  if com_lead then
    insert into public.contacts (id, organization_id) values (pg_temp.id('c_'||k), v_org);
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind, status)
      values (pg_temp.id('l_'||k), v_org, case when o = 'org' then pg_temp.id('ent') else pg_temp.id('ent2') end,
              case when o = 'org' then pg_temp.id('e1') else pg_temp.id('e21') end, 'prova 0666 '||k,
              pg_temp.id('c_'||k), case when o = 'org' then pg_temp.id('u') else pg_temp.id('g') end, 'user', 'open');
    v_lead := pg_temp.id('l_'||k);
  end if;
  insert into public.crm_tasks (id, organization_id, title, due_date, status, lead_id, contact_id, source_kind, assigned_to)
    values (pg_temp.id('t_'||k), v_org, 'Ligar ('||k||')',
            case when dias_vencida is null then null else now() - make_interval(days => dias_vencida) - interval '1 hour' end,
            status, v_lead, case when com_lead then pg_temp.id('c_'||k) end, kind,
            case when o = 'org' then pg_temp.id('u') else pg_temp.id('g') end);
end $$;
create function pg_temp.st(k text) returns text language sql as $$
  select status || coalesce(':' || cancelada_motivo, '') from public.crm_tasks where id = pg_temp.id('t_'||k) $$;
create function pg_temp.linha(k text) returns text language sql as $$
  select count(*)::text || coalesce(':' || string_agg(payload->>'status_antes', ','), '')
    from public.crm_lead_activities where source_id = pg_temp.id('t_'||k) and metadata->>'origem' = 'expira_0666' $$;

create function pg_temp.aviso(k text, o text, dias int, lida_ha int) returns void language plpgsql as $$
begin
  insert into ids(k) values ('n_'||k);
  insert into public.notificacoes (id, organization_id, user_id, tipo, dados, lida_em, created_at)
    values (pg_temp.id('n_'||k), pg_temp.id(o), case when o = 'org' then pg_temp.id('u') else pg_temp.id('g') end, 'tarefa_vencida',
            '{"titulo":"prova"}'::jsonb, case when lida_ha is null then null else now() - make_interval(days => lida_ha) end,
            now() - make_interval(days => dias) - interval '1 hour');
end $$;
create function pg_temp.sino(k text) returns text language sql as $$
  select case when lida_em is null then 'nao_lida' when lida_em > now() - interval '1 minute' then 'lida_agora' else 'lida_antes' end
         || case when dados ? 'expirou' then ':expirou' else '' end
    from public.notificacoes where id = pg_temp.id('n_'||k) $$;

-- a chamada; sem a função (o controle vermelho), '{}' e nada muda
create function pg_temp.expira(o text, dl int, ds int, lote int default 500) returns jsonb language plpgsql as $$
begin
  return public.fn_iavek_expirar_vencidas(pg_temp.id(o), dl, ds, lote);
exception when undefined_function then
  return '{}'::jsonb;
end $$;
create function pg_temp.conta(j jsonb) returns text language sql as $$
  select coalesce(j->>'ligacoes','-') || '/' || coalesce(j->>'linhas_do_tempo','-') || '/' || coalesce(j->>'sino','-') $$;

-- o cenário
select pg_temp.tarefa('l3_4d', 'org', 'ligacao:L3', 'pending', 4);             -- expira
select pg_temp.tarefa('l2_4d_andamento', 'org', 'ligacao:L2', 'in_progress', 4); -- expira (guarda o in_progress)
select pg_temp.tarefa('l4_2d', 'org', 'ligacao:L4', 'pending', 2);             -- no prazo: fica
select pg_temp.tarefa('quente_10d', 'org', 'ligacao:quente', 'pending', 10);   -- expira
select pg_temp.tarefa('feita_10d', 'org', 'ligacao:L5', 'done', 10);           -- feita: intocada
select pg_temp.tarefa('cancelada_10d', 'org', 'ligacao:L6', 'cancelled', 10);  -- já cancelada: intocada
select pg_temp.tarefa('outra_10d', 'org', 'manual', 'pending', 10);            -- não é ligação da esteira: intocada
select pg_temp.tarefa('sem_prazo', 'org', 'ligacao:L7', 'pending', null);      -- sem prazo: intocada
select pg_temp.tarefa('sem_lead_10d', 'org', 'ligacao:L3', 'pending', 10, false); -- sem lead: intocada
select pg_temp.tarefa('org2_10d', 'org2', 'ligacao:L3', 'pending', 10);        -- outra loja: intocada
select pg_temp.aviso('nl_8d', 'org', 8, null);    -- expira
select pg_temp.aviso('nl_6d', 'org', 6, null);    -- no prazo: fica
select pg_temp.aviso('lido_20d', 'org', 20, 15);  -- já lido: intocado
select pg_temp.aviso('org2_nl_8d', 'org2', 8, null); -- outra loja: intocado

-- E1 o prazo 0 DESLIGA: nada muda
select pg_temp.ve('E1 prazo 0/0: contas', '0/0/0', pg_temp.conta(pg_temp.expira('org', 0, 0)));
select pg_temp.ve('E1 prazo 0/0: a L3 vencida há 4 dias e o aviso de 8 dias seguem', 'pending/nao_lida', pg_temp.st('l3_4d') || '/' || pg_temp.sino('nl_8d'));
-- E2 o lote: com lote 1, uma ligação e um aviso por chamada
select pg_temp.ve('E2 lote 1: contas', '1/1/1', pg_temp.conta(pg_temp.expira('org', 3, 7, 1)));
-- E3 a rodada (3 dias e 7 dias, a decisão de 21/11): o resto do que venceu
select pg_temp.ve('E3 rodada 3/7: contas (o resto)', '2/2/0', pg_temp.conta(pg_temp.expira('org', 3, 7)));
select pg_temp.ve('E3 L3 vencida há 4 dias', 'cancelled:expirou', pg_temp.st('l3_4d'));
select pg_temp.ve('E3 L2 em andamento vencida há 4 dias', 'cancelled:expirou', pg_temp.st('l2_4d_andamento'));
select pg_temp.ve('E3 quente vencida há 10 dias', 'cancelled:expirou', pg_temp.st('quente_10d'));
select pg_temp.ve('E3 linhas do tempo, com o status de antes', '1:pending/1:in_progress/1:pending',
  pg_temp.linha('l3_4d') || '/' || pg_temp.linha('l2_4d_andamento') || '/' || pg_temp.linha('quente_10d'));
select pg_temp.ve('E3 aviso não lido de 8 dias', 'lida_agora:expirou', pg_temp.sino('nl_8d'));
-- E4 o que NÃO expira
select pg_temp.ve('E4 L4 vencida há 2 dias (no prazo)', 'pending', pg_temp.st('l4_2d'));
select pg_temp.ve('E4 feita / já cancelada / não é ligação / sem prazo / sem lead', 'done/cancelled/pending/pending/pending',
  pg_temp.st('feita_10d') || '/' || pg_temp.st('cancelada_10d') || '/' || pg_temp.st('outra_10d') || '/' || pg_temp.st('sem_prazo') || '/' || pg_temp.st('sem_lead_10d'));
select pg_temp.ve('E4 a outra loja (ligação e aviso)', 'pending/nao_lida', pg_temp.st('org2_10d') || '/' || pg_temp.sino('org2_nl_8d'));
select pg_temp.ve('E4 aviso de 6 dias / aviso já lido', 'nao_lida/lida_antes', pg_temp.sino('nl_6d') || '/' || pg_temp.sino('lido_20d'));
select pg_temp.ve('E4 nenhuma linha do tempo fora das 3', '0/0/0', pg_temp.linha('l4_2d') || '/' || pg_temp.linha('feita_10d') || '/' || pg_temp.linha('org2_10d'));
-- E5 de novo: nada mais a expirar
select pg_temp.ve('E5 segunda rodada: contas', '0/0/0', pg_temp.conta(pg_temp.expira('org', 3, 7)));
