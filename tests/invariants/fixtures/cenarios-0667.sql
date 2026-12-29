-- cenarios-0667.sql (CRM-534, o resumo semanal ao gerente): roda numa transação SÓ, que o teste termina com ROLLBACK. Dados
-- de teste próprios (3 orgs); nada de dado real. As expiradas nascem pela PRÓPRIA 0666 (fn_iavek_expirar_vencidas).
-- Cada linha: cenário | esperado | obtido | OK/FALHOU. O CONTROLE VERMELHO é este arquivo depois de fixtures/voltar-0667.sql:
-- sem a função, pg_temp.resumo devolve '{}' e as linhas do aviso FALHAM; as de 'sem expiradas = sem aviso' seguem OK.
set local client_min_messages = warning;
create temp table ids (k text primary key, v uuid not null default gen_random_uuid()) on commit drop;
insert into ids(k) select unnest(array['org','org2','org3','g','a','v','ad','g2','ad3','v3','ent','e1','ent2','e21','ent3','e31']);
create function pg_temp.id(p text) returns uuid language sql as $$ select v from ids where k = p $$;
create function pg_temp.ve(cen text, esperado text, obtido text) returns text language sql as $$
  select cen || ' | esperado ' || coalesce(esperado,'(nulo)') || ' | obtido ' || coalesce(obtido,'(nulo)') || ' | ' ||
         case when esperado is not distinct from obtido then 'OK' else 'FALHOU' end $$;

insert into public.organizations (id, slug, legal_name, display_name)
  select pg_temp.id(k), 'prova-0667-' || k || '-' || substr(pg_temp.id(k)::text,1,8), 'Prova 0667', 'Prova 0667'
    from unnest(array['org','org2','org3']) k;
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.id(k), 'prova-0667-' || k || '-' || substr(pg_temp.id(k)::text,1,8) || '@teste.invalid', jsonb_build_object('full_name', 'Prova 0667 ' || k)
    from unnest(array['g','a','v','ad','g2','ad3','v3']) k;
insert into public.user_organizations (user_id, organization_id, role, interface_settings) values
  (pg_temp.id('g'), pg_temp.id('org'), 'manager', '{"preset":"completa","funcao":"gerente"}'),
  (pg_temp.id('a'), pg_temp.id('org'), 'manager', '{"preset":"completa","funcao":"apoio"}'),
  (pg_temp.id('v'), pg_temp.id('org'), 'agent', '{"preset":"completa","funcao":"vendedor"}'),
  (pg_temp.id('ad'), pg_temp.id('org'), 'admin', '{"preset":"completa"}'),
  (pg_temp.id('g2'), pg_temp.id('org2'), 'manager', '{"preset":"completa","funcao":"gerente"}'),
  (pg_temp.id('ad3'), pg_temp.id('org3'), 'admin', '{"preset":"completa"}'),
  (pg_temp.id('v3'), pg_temp.id('org3'), 'agent', '{"preset":"completa","funcao":"vendedor"}');
insert into public.crm_pipelines (id, organization_id, name, slug) values
  (pg_temp.id('ent'), pg_temp.id('org'), 'Entrada (prova)', 'entrada-prova-0667'),
  (pg_temp.id('ent2'), pg_temp.id('org2'), 'Entrada (prova)', 'entrada-prova-0667'),
  (pg_temp.id('ent3'), pg_temp.id('org3'), 'Entrada (prova)', 'entrada-prova-0667');
insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
  (pg_temp.id('e1'), pg_temp.id('org'), pg_temp.id('ent'), 'Em atendimento', 'em-atendimento', 1),
  (pg_temp.id('e21'), pg_temp.id('org2'), pg_temp.id('ent2'), 'Em atendimento', 'em-atendimento', 1),
  (pg_temp.id('e31'), pg_temp.id('org3'), pg_temp.id('ent3'), 'Em atendimento', 'em-atendimento', 1);

-- uma ligação vencida há 5 dias, com lead próprio, do vendedor da loja
create function pg_temp.ligacao(k text, o text) returns void language plpgsql as $$
declare v_org uuid := pg_temp.id(o);
        v_pip uuid := pg_temp.id(case o when 'org' then 'ent' when 'org2' then 'ent2' else 'ent3' end);
        v_st uuid := pg_temp.id(case o when 'org' then 'e1' when 'org2' then 'e21' else 'e31' end);
        v_dono uuid := pg_temp.id(case o when 'org3' then 'v3' else 'v' end);
begin
  insert into ids(k) values ('t_'||k), ('l_'||k), ('c_'||k);
  insert into public.contacts (id, organization_id) values (pg_temp.id('c_'||k), v_org);
  insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind, status)
    values (pg_temp.id('l_'||k), v_org, v_pip, v_st, 'prova 0667 '||k, pg_temp.id('c_'||k), v_dono, 'user', 'open');
  insert into public.crm_tasks (id, organization_id, title, due_date, status, lead_id, contact_id, source_kind, assigned_to)
    values (pg_temp.id('t_'||k), v_org, 'Ligar ('||k||')', now() - interval '5 days', 'pending', pg_temp.id('l_'||k),
            pg_temp.id('c_'||k), 'ligacao:L3', v_dono);
end $$;

-- a janela: os 7 dias antes de agora (com folga de 1 min para frente)
create function pg_temp.resumo(o text) returns jsonb language plpgsql as $$
begin
  return public.fn_iavek_resumo_das_expiradas(pg_temp.id(o), now() - interval '7 days', now() + interval '1 minute');
exception when undefined_function then
  return '{}'::jsonb;
end $$;
create function pg_temp.conta(j jsonb) returns text language sql as $$
  select coalesce(j->>'expiradas','-') || '/' || coalesce(j->>'avisos','-') $$;
create function pg_temp.quem_recebeu(o text) returns text language sql as $$
  select coalesce(string_agg(i.k || ':' || (n.dados->>'quantidade'), ',' order by i.k), '(ninguém)')
    from public.notificacoes n join ids i on i.v = n.user_id
   where n.organization_id = pg_temp.id(o) and n.tipo = 'ligacoes_expiradas_semana' $$;

-- R1 sem expiradas na semana = sem aviso (a loja 2 e, antes de expirar, a loja 1)
select pg_temp.resumo('org'); select pg_temp.resumo('org2');
select pg_temp.ve('R1 sem expiradas na semana: ninguém recebe (loja 1, loja 2)', '(ninguém) | (ninguém)',
  pg_temp.quem_recebeu('org') || ' | ' || pg_temp.quem_recebeu('org2'));

-- uma expirada ANTIGA (fora da janela): a linha da 0666 de 10 dias atrás não conta
select pg_temp.ligacao('velha', 'org');
select public.fn_iavek_expirar_vencidas(pg_temp.id('org'), 3, 0);
update public.crm_lead_activities set performed_at = now() - interval '10 days'
 where source_id = pg_temp.id('t_velha') and metadata->>'origem' = 'expira_0666';
select pg_temp.resumo('org');
select pg_temp.ve('R2 só a expirada de 10 dias atrás: ninguém recebe', '(ninguém)', pg_temp.quem_recebeu('org'));

-- duas expiram nesta semana (pela 0666) na loja 1, uma na loja 3
select pg_temp.ligacao('l1', 'org'); select pg_temp.ligacao('l2', 'org'); select pg_temp.ligacao('l3', 'org3');
select pg_temp.ve('R3 a 0666 expira 2 na loja 1 e 1 na loja 3', '2/1',
  (public.fn_iavek_expirar_vencidas(pg_temp.id('org'), 3, 0)->>'ligacoes') || '/' || (public.fn_iavek_expirar_vencidas(pg_temp.id('org3'), 3, 0)->>'ligacoes'));
select pg_temp.ve('R4 loja 1: 2 expiradas, 2 avisos (gerente e apoio)', '2/2', pg_temp.conta(pg_temp.resumo('org')));
select pg_temp.ve('R4 loja 1: quem recebeu e a contagem (nem vendedor nem admin)', 'a:2,g:2', pg_temp.quem_recebeu('org'));
select pg_temp.ve('R5 a mesma semana de novo não repete', '2/0 a:2,g:2', pg_temp.conta(pg_temp.resumo('org')) || ' ' || pg_temp.quem_recebeu('org'));
select pg_temp.ve('R6 loja 3 sem gerente: vai ao admin, não ao vendedor', '1/1 ad3:1', pg_temp.conta(pg_temp.resumo('org3')) || ' ' || pg_temp.quem_recebeu('org3'));
select pg_temp.resumo('org2');
select pg_temp.ve('R7 a loja 2 segue sem aviso', '(ninguém)', pg_temp.quem_recebeu('org2'));
