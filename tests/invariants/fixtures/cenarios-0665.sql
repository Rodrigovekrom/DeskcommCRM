-- cenarios-0665.sql (CRM-588; molde: juncao/prova-v1976/cenarios.sql cc609134, a prova de sessão da 0660 de 09/12): roda numa
-- transação SÓ que o teste termina com ROLLBACK. Dados de teste próprios (org, 6 pessoas, 2 funis); nada de dado real.
-- Cada linha: cenário | esperado | obtido | OK/FALHOU. Linhas 'VIS|...' levam ao teste, para a regra de lib/iavek/lados-do-funil.ts,
-- o dono do cartão, a função dele, a etapa, as etapas do funil e os lados (Maestro 153139 trava b: o novo dono x a etapa que ele vê).
-- O CONTROLE VERMELHO é o teste rodar ESTE MESMO arquivo depois da volta (fixtures/voltar-0665.sql = o corpo da 0657).
set local client_min_messages = warning;
create temp table ids (k text primary key, v uuid not null default gen_random_uuid()) on commit drop;
insert into ids(k) select unnest(array['org','s','g','va','vb','a','f','sess','ent','fu','e1','e2','f1']);
grant select on ids to authenticated;
create function pg_temp.id(p text) returns uuid language sql as $$ select v from ids where k = p $$;
create function pg_temp.como(p text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p is null then '' else json_build_object('sub', pg_temp.id(p), 'role', 'authenticated')::text end, true);
  perform set_config('request.jwt.claim.sub', case when p is null then '' else pg_temp.id(p)::text end, true);
end $$;
create function pg_temp.ve(cen text, esperado text, obtido text) returns text language sql as $$
  select cen || ' | esperado ' || coalesce(esperado,'(nulo)') || ' | obtido ' || coalesce(obtido,'(nulo)') || ' | ' ||
         case when esperado is not distinct from obtido then 'OK' else 'FALHOU' end $$;
create function pg_temp.quem(u uuid) returns text language sql as $$ select coalesce((select k from ids where v = u), case when u is null then null else '?' end) $$;
-- org, pessoas, canal, funis
insert into public.organizations (id, slug, legal_name, display_name)
  select pg_temp.id('org'), 'prova-0665-' || substr(pg_temp.id('org')::text,1,8), 'Prova 0665', 'Prova 0665';
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.id(k), 'prova-0665-' || k || '-' || substr(pg_temp.id(k)::text,1,8) || '@teste.invalid', jsonb_build_object('full_name', 'Prova 0665 ' || k)
    from unnest(array['s','g','va','vb','a','f']) k;
insert into public.user_organizations (user_id, organization_id, role, interface_settings)
  select pg_temp.id(k), pg_temp.id('org'), r, jsonb_build_object('preset', 'completa', 'funcao', fn)
    from (values ('s','agent','sdr'), ('g','manager','gerente'), ('va','agent','vendedor'), ('vb','agent','vendedor'),
                 ('a','admin','admin'), ('f','agent','sdr_followup')) x(k, r, fn);
insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
  select pg_temp.id('sess'), pg_temp.id('org'), 'prova-0665-' || substr(pg_temp.id('sess')::text,1,8), '\x00'::bytea;
insert into public.crm_pipelines (id, organization_id, name, slug) values
  (pg_temp.id('ent'), pg_temp.id('org'), 'Entrada (prova)', 'entrada-prova'),
  (pg_temp.id('fu'), pg_temp.id('org'), 'Follow-up (prova)', 'followup-prova');
insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
  (pg_temp.id('e1'), pg_temp.id('org'), pg_temp.id('ent'), 'Em atendimento', 'em-atendimento', 1),
  (pg_temp.id('e2'), pg_temp.id('org'), pg_temp.id('ent'), 'Negociando', 'negociando', 2),
  (pg_temp.id('f1'), pg_temp.id('org'), pg_temp.id('fu'), 'Follow-up', 'follow-up', 1);
update public.organizations set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('esteira', jsonb_build_object(
  'entrada', jsonb_build_object('pipeline_id', pg_temp.id('ent')), 'followup', jsonb_build_object('pipeline_id', pg_temp.id('fu'))))
 where id = pg_temp.id('org');
-- um caso = um contato, uma conversa (com quem), N cartões ('funil:dono[:etapa]')
create function pg_temp.caso(c text, conv_com text, cartoes text[]) returns void language plpgsql as $$
declare x text; i int := 0;
begin
  perform pg_temp.como(null);  -- os dados de teste nascem SEM sessão (como um roteiro); o cenário liga a sessão depois
  insert into ids(k) values ('ct_'||c), ('cv_'||c);
  insert into public.contacts (id, organization_id) values (pg_temp.id('ct_'||c), pg_temp.id('org'));
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, assigned_to_user_id, status, last_message_at)
    values (pg_temp.id('cv_'||c), pg_temp.id('org'), pg_temp.id('ct_'||c), pg_temp.id('sess'), pg_temp.id(conv_com),
            case when conv_com is null then 'open' else 'claimed' end, now());
  foreach x in array cartoes loop
    i := i + 1;
    insert into ids(k) values ('l'||i||'_'||c);
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind, status)
      values (pg_temp.id('l'||i||'_'||c), pg_temp.id('org'), pg_temp.id(split_part(x,':',1)),
              pg_temp.id(coalesce(nullif(split_part(x,':',3),''), case when split_part(x,':',1) = 'fu' then 'f1' else 'e1' end)), 'prova '||c,
              pg_temp.id('ct_'||c), pg_temp.id(split_part(x,':',2)), 'user', 'open');
  end loop;
end $$;
create function pg_temp.dono(k text) returns text language sql as $$ select pg_temp.quem(owner_user_id) from public.crm_leads where id = pg_temp.id(k) $$;
create function pg_temp.conv(c text) returns text language sql as $$ select pg_temp.quem(assigned_to_user_id) from public.conversations where id = pg_temp.id('cv_'||c) $$;
create function pg_temp.trocas(c text) returns text language sql as $$ select count(*)::text from public.conversation_assignment_events where conversation_id = pg_temp.id('cv_'||c) $$;
create function pg_temp.ativ(k text, t text) returns text language sql as $$
  select count(*)::text || coalesce(':' || string_agg(distinct actor_kind, ','), '') from public.crm_lead_activities where lead_id = pg_temp.id(k) and type = t and source_module = 'iavek.junto' $$;
create function pg_temp.atribuir(c text, para text) returns void language sql as $$
  select null from public.fn_conversation_assign(pg_temp.id('org'), pg_temp.id('cv_'||c), pg_temp.id(para), 'transfer') $$;
create function pg_temp.trocar_dono(k text, para text) returns void language sql as $$
  update public.crm_leads set owner_user_id = pg_temp.id(para), owner_kind = 'user', owner_agent_id = null, assigned_at = now() where id = pg_temp.id(k) $$;


-- a visão MEDIDA pela RLS: a sessão vira a da pessoa (claims + role authenticated) e conta a linha
create function pg_temp.conta(quem text, tabela text, coluna text, k text) returns text language plpgsql as $f$
declare n int; v uuid := pg_temp.id(k);
begin
  perform pg_temp.como(quem);
  execute 'set local role authenticated';
  execute format('select count(*) from public.%I where %I = $1', tabela, coluna) into n using v;
  execute 'reset role';
  return n::text;
end $f$;
-- a SDR passa o lead PELA SESSÃO (RLS real no UPDATE): quantas linhas mudaram
create function pg_temp.passa_como(quem text, k text, para text) returns text language plpgsql as $f$
declare n int; v uuid := pg_temp.id(k); w uuid := pg_temp.id(para);
begin
  perform pg_temp.como(quem);
  execute 'set local role authenticated';
  update public.crm_leads set owner_user_id = w, owner_kind = 'user', owner_agent_id = null, assigned_at = now() where id = v;
  get diagnostics n = row_count;
  execute 'reset role';
  return n::text;
end $f$;
create function pg_temp.avisos(quem text, k text, tipo text) returns text language sql as $f$
  select count(*)::text from public.notificacoes where user_id = pg_temp.id(quem) and lead_id = pg_temp.id(k) and tipo = $3 $f$;

create function pg_temp.troca_como(quem text, k text, para text) returns text language plpgsql as $f$
declare v uuid := pg_temp.id(k); w uuid := pg_temp.id(para); o uuid := pg_temp.id('org'); antes uuid; j jsonb;
begin
  select owner_user_id into antes from public.crm_leads where id = v;
  perform pg_temp.como(quem);
  execute 'set local role authenticated';
  begin
    j := public.fn_iavek_trocar_dono_do_lead(o, v, antes, w);
    execute 'reset role';
    return coalesce(j->>'ok', '?') || coalesce(':' || (j->>'motivo'), '');
  exception when others then
    execute 'reset role';
    return 'recusado: ' || sqlerrm;
  end;
end $f$;

-- a SDR de follow-up / o gerente na SESSÃO: a conversa trocada pela tela (fn_conversation_assign), com o erro capturado
create function pg_temp.atribuir_como(quem text, c text, para text) returns text language plpgsql as $f$
begin
  perform pg_temp.como(quem);
  begin
    perform public.fn_conversation_assign(pg_temp.id('org'), pg_temp.id('cv_'||c), pg_temp.id(para), 'transfer');
    perform pg_temp.como(null);
    return 'passou';
  exception when others then
    perform pg_temp.como(null);
    return 'recusado: ' || sqlerrm;
  end;
end $f$;
-- a passagem 72h -> Follow-up como a ESTEIRA faz (servidor, sem sessão): uma escrita só (funil, etapa, dono, guardião)
create function pg_temp.passagem(k text, para text) returns void language sql as $$
  update public.crm_leads set pipeline_id = pg_temp.id('fu'), stage_id = pg_temp.id('f1'), owner_user_id = pg_temp.id(para),
         owner_kind = 'user', owner_agent_id = null, sdr_user_id = pg_temp.id(para), assigned_at = now(), esteira_passou_em = now()
   where id = pg_temp.id(k) $$;

-- F1 a passagem da esteira: o lead do vendedor com a conversa dele vai ao Follow-up do SDR de follow-up: a conversa vai junto
select pg_temp.caso('f1', 'va', array['ent:va']);
select pg_temp.como(null); select pg_temp.passagem('l1_f1', 'f');
select pg_temp.ve('F1 passagem 72h->Follow-up: dono do cartão / da conversa', 'f/f', pg_temp.dono('l1_f1') || '/' || pg_temp.conv('f1'));
select pg_temp.ve('F1 o rastro conversation_transferred (regra, sem pessoa)', '1:rule', pg_temp.ativ('l1_f1', 'conversation_transferred'));
select pg_temp.ve('F1 a SDR de follow-up vê cartão/conversa; o vendedor não', '1/1/0/0',
  pg_temp.conta('f', 'crm_leads', 'id', 'l1_f1') || '/' || pg_temp.conta('f', 'conversations', 'id', 'cv_f1') || '/' ||
  pg_temp.conta('va', 'crm_leads', 'id', 'l1_f1') || '/' || pg_temp.conta('va', 'conversations', 'id', 'cv_f1'));
-- F2 o legado dividido (cartão do SDR de follow-up, conversa no vendedor): o gerente troca o dono e os dois se juntam
select pg_temp.caso('f2', 'va', array['fu:f']);
select pg_temp.ve('F2 gerente troca o dono no Follow-up', 'true', pg_temp.troca_como('g', 'l1_f2', 'vb'));
select pg_temp.ve('F2 depois: dono do cartão / da conversa', 'vb/vb', pg_temp.dono('l1_f2') || '/' || pg_temp.conv('f2'));
-- F3 a SDR de follow-up passa o PRÓPRIO lead (como o SDR): cartão e conversa vão ao vendedor e ela deixa de ver
select pg_temp.caso('f3', 'f', array['fu:f']);
select pg_temp.ve('F3 SDR de follow-up passa o PRÓPRIO lead pela função', 'true', pg_temp.troca_como('f', 'l1_f3', 'va'));
select pg_temp.ve('F3 depois: dono / conversa / ela vê o cartão / ela vê a conversa', 'va/va/0/0',
  pg_temp.dono('l1_f3') || '/' || pg_temp.conv('f3') || '/' || pg_temp.conta('f', 'crm_leads', 'id', 'l1_f3') || '/' || pg_temp.conta('f', 'conversations', 'id', 'cv_f3'));
-- F4 a SDR de follow-up NÃO troca o dono de lead ALHEIO (como o SDR)
select pg_temp.caso('f4', 'vb', array['fu:vb']);
select pg_temp.ve('F4 SDR de follow-up passa lead ALHEIO (recusa)', 'recusado: trocar_dono: só o SDR dono do lead, o gerente e o admin trocam o responsável', pg_temp.troca_como('f', 'l1_f4', 'va'));
select pg_temp.ve('F4 depois: dono / conversa', 'vb/vb', pg_temp.dono('l1_f4') || '/' || pg_temp.conv('f4'));
-- F5 a conversa da IA / sem dono NÃO é puxada pela passagem (a regra da 0657, igual)
select pg_temp.caso('f5', null, array['ent:va']);
select pg_temp.como(null); select pg_temp.passagem('l1_f5', 'f');
select pg_temp.ve('F5 passagem com a conversa sem dono: dono / conversa', 'f/(nulo)', pg_temp.dono('l1_f5') || '/' || coalesce(pg_temp.conv('f5'), '(nulo)'));
-- F6 a ÂNCORA: a conversa SEM dono atribuída a outra pessoa (roteador) NÃO tira o cartão do SDR de follow-up (a regra de sempre)
select pg_temp.caso('f6', null, array['fu:f']);
select pg_temp.como(null); select pg_temp.atribuir('f6', 'vb');
select pg_temp.ve('F6 âncora: dono do cartão / da conversa', 'f/vb', pg_temp.dono('l1_f6') || '/' || pg_temp.conv('f6'));
-- F7 a SDR de follow-up passa PELA CONVERSA: o cartão dela vai junto (a regra de sempre: o dono era quem tinha a conversa)
select pg_temp.caso('f7', 'f', array['fu:f']);
select pg_temp.ve('F7 SDR de follow-up transfere a conversa dela', 'passou', pg_temp.atribuir_como('f', 'f7', 'va'));
select pg_temp.ve('F7 depois: dono do cartão / da conversa', 'va/va', pg_temp.dono('l1_f7') || '/' || pg_temp.conv('f7'));
-- F8 'Voltar para 72h' (só o funil muda, o dono não): o gatilho é UPDATE OF owner_user_id e não dispara
select pg_temp.caso('f8', 'va', array['fu:f']);
select pg_temp.como(null);
update public.crm_leads set pipeline_id = pg_temp.id('ent'), stage_id = pg_temp.id('e1') where id = pg_temp.id('l1_f8');
select pg_temp.ve('F8 voltar para 72h: dono / conversa (nada muda)', 'f/va', pg_temp.dono('l1_f8') || '/' || pg_temp.conv('f8'));

-- (trava b) a visão do NOVO DONO: o cartão, a função dele, a etapa e o funil; o teste aplica a regra da tela
create function pg_temp.vis(c text, k text) returns text language sql as $$
  select 'VIS|' || c || '|' || coalesce(pg_temp.quem(l.owner_user_id), '(nulo)') || '|' ||
         coalesce((select uo.interface_settings->>'funcao' from public.user_organizations uo where uo.user_id = l.owner_user_id and uo.organization_id = l.organization_id), '') || '|' ||
         l.stage_id::text || '|' ||
         (case when (select assigned_to_user_id from public.conversations where id = pg_temp.id('cv_'||c)) is not distinct from l.owner_user_id then 'conversa-com-o-dono' else 'conversa-com-outro' end) || '|' ||
         coalesce((select p.settings from public.crm_pipelines p where p.id = l.pipeline_id), '{}'::jsonb)::text || '|' ||
         (select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'position', s.position) order by s.position) from public.crm_stages s where s.pipeline_id = l.pipeline_id and not s.is_archived)::text
    from public.crm_leads l where l.id = pg_temp.id(k) $$;
select pg_temp.vis('f1', 'l1_f1');
select pg_temp.vis('f2', 'l1_f2');
select pg_temp.vis('f3', 'l1_f3');
select pg_temp.vis('f7', 'l1_f7');
-- F9 o Follow-up com LADOS (a etapa Follow-up só do lado do SDR): o gerente dá o cartão a um vendedor; a conversa vai junto (0665),
-- mas o vendedor NÃO vê a etapa. É o caso que a conferência do novo dono x etapa tem de pegar (não é a 0665 que o cria: o cartão
-- já estava lá; ela só junta a conversa).
select pg_temp.caso('f9', 'f', array['fu:f']);
update public.crm_pipelines set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('iavek_lados', jsonb_build_object(pg_temp.id('f1')::text, 'sdr'))
 where id = pg_temp.id('fu');
select pg_temp.ve('F9 gerente dá o cartão do Follow-up (com lados) a um vendedor', 'true', pg_temp.troca_como('g', 'l1_f9', 'vb'));
select pg_temp.ve('F9 depois: dono do cartão / da conversa', 'vb/vb', pg_temp.dono('l1_f9') || '/' || pg_temp.conv('f9'));
select pg_temp.vis('f9', 'l1_f9');
-- F10 a régua do vendedor com a etapa 'Suporte IA' no funil (ele vê só as de posição MAIOR); sem lados
update public.crm_pipelines set settings = settings - 'iavek_lados' where id = pg_temp.id('fu');
insert into ids(k) values ('f_sup'), ('f_req');
insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values
  (pg_temp.id('f_sup'), pg_temp.id('org'), pg_temp.id('fu'), 'Suporte IA', 'suporte-ia-prova', 2),
  (pg_temp.id('f_req'), pg_temp.id('org'), pg_temp.id('fu'), 'Reaquecer', 'reaquecer-prova', 3);
select pg_temp.caso('f10', 'f', array['fu:f:f1']);
select pg_temp.ve('F10 gerente dá ao vendedor o cartão ANTES do Suporte IA', 'true', pg_temp.troca_como('g', 'l1_f10', 'va'));
select pg_temp.ve('F10 depois: dono do cartão / da conversa', 'va/va', pg_temp.dono('l1_f10') || '/' || pg_temp.conv('f10'));
select pg_temp.vis('f10', 'l1_f10');
select pg_temp.caso('f11', 'f', array['fu:f:f_req']);
select pg_temp.ve('F11 gerente dá ao vendedor o cartão DEPOIS do Suporte IA', 'true', pg_temp.troca_como('g', 'l1_f11', 'vb'));
select pg_temp.ve('F11 depois: dono do cartão / da conversa', 'vb/vb', pg_temp.dono('l1_f11') || '/' || pg_temp.conv('f11'));
select pg_temp.vis('f11', 'l1_f11');
