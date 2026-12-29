-- manifest: ia.vek CRM-534 (0667; o resumo semanal ao gerente, da proposta de 17/11 aprovada pelo Rodrigo com os prazos; Maestro 164310) — toda segunda de manhã, 1 aviso no sino a cada pessoa da gerência com quantas ligações expiraram na semana
--
-- POR QUÊ: a ligação que expira (0666) sai da lista de quem devia ligar; sem um sinal, o gerente perde de vista o lead
-- abandonado. A proposta de 17/11 (Maestro 201302), aprovada com os prazos: "o histórico fica no lead e o gerente recebe um
-- resumo semanal". Commit SEPARADO do 0666 (Maestro 164310): sai sozinho se o Rodrigo vetar na cópia de teste.
--
-- A MUDANÇA:
--  1. o sino ganha o tipo 'ligacoes_expiradas_semana' (a lista inteira da 0663 + ele: nenhum tipo de outro pacote cai);
--  2. fn_iavek_resumo_das_expiradas(org, desde, ate): conta as ligações que a 0666 expirou na janela [desde, ate) (as linhas
--     'expira_0666' da linha do tempo, uma por ligação) e, se houver ALGUMA, grava 1 aviso a cada pessoa da gerência (a mesma
--     régua da 0663: função gerente/apoio; sem ninguém assim, manager/admin que não é SDR/vendedor), com dados.quantidade e a
--     janela. Sem expiradas na janela = nenhum aviso. A mesma janela de novo não repete o aviso (dados.semana_de por pessoa).
--     Só aviso: nenhum push, nada ao cliente. Quem chama é /api/v1/cron/vencidas-resumo-semanal, segunda de manhã; a janela
--     são os 7 dias (UTC) antes do dia da rodada.
-- Sem org fixa. Idempotente. Volta: voltar-0667.sql (tira a função e devolve a lista da 0663, depois de apagar os avisos deste tipo).

-- ---- 1. o sino: a lista da 0663 e o tipo novo ----
alter table public.notificacoes drop constraint if exists notificacoes_tipo_check;
alter table public.notificacoes add constraint notificacoes_tipo_check check (tipo in (
  'lead_passado',
  'guardiao_etapa',
  'guardiao_ganho',
  'guardiao_perda',
  'guardiao_tarefa_vencida',
  'tarefa_vencida',
  'proposta_aguardando_aprovacao',
  'proposta_aprovada',
  'proposta_devolvida',
  'pedido_de_agendamento',
  'pedido_de_agendamento_confirmado',
  'pedido_de_agendamento_recusado',
  'ficha_enviada',
  'ficha_decidida',
  'agendamento_para_voce',
  'lead_devolvido',
  'lead_retirado',
  'lead_reativado',
  'aviso_da_loja',
  'ia_travou',
  'agendamento_no_seu_lead',
  'orientacao_da_loja',
  'novidade_da_versao',
  -- ia.vek CRM-434 (migration 0652): um gerente ou admin respondeu o cliente deste dono.
  'resposta_de_outro',
  -- ia.vek CRM-560 (migration 0663): o cliente espera resposta há 5 min (o responsável) ou 15 min (a gerência).
  'cliente_esperando',
  -- ia.vek (Maestro 133859): a UNIÃO dos tipos do sino da 77 (0661/0662) e da 560 (0663); em qualquer ordem de publicação, nenhum pacote derruba os tipos do outro.
  'proposta_enviada_pelo_vendedor',
  'venda_desfeita',
  -- ia.vek CRM-534 (migration 0667): o resumo semanal à gerência das ligações que expiraram (0666).
  'ligacoes_expiradas_semana'
));

-- ---- 2. o resumo de uma loja ----
create or replace function public.fn_iavek_resumo_das_expiradas(
  p_org uuid,
  p_desde timestamptz,
  p_ate timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer;
  v_gerencia uuid[];
  v_avisos integer := 0;
begin
  if p_org is null or p_desde is null or p_ate is null or p_ate <= p_desde then
    raise exception 'resumo_das_expiradas: org e janela [desde, ate) são obrigatórios';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('iavek_resumo_das_expiradas:' || p_org::text, 667)) then
    return jsonb_build_object('em_curso', true);
  end if;

  select count(distinct a.source_id) into v_n
    from public.crm_lead_activities a
   where a.organization_id = p_org
     and a.type = 'task_cancelled'
     and a.metadata->>'origem' = 'expira_0666'
     and a.performed_at >= p_desde and a.performed_at < p_ate;
  if v_n = 0 then
    return jsonb_build_object('expiradas', 0, 'avisos', 0);
  end if;

  -- a gerência: a mesma régua da 0663
  select array_agg(uo.user_id) into v_gerencia
    from public.user_organizations uo
   where uo.organization_id = p_org and uo.revoked_at is null
     and uo.interface_settings->>'funcao' in ('gerente', 'apoio');
  if v_gerencia is null then
    select array_agg(uo.user_id) into v_gerencia
      from public.user_organizations uo
     where uo.organization_id = p_org and uo.revoked_at is null
       and uo.role in ('manager', 'admin')
       and coalesce(uo.interface_settings->>'funcao', '') not in ('sdr', 'sdr_followup', 'suporte', 'vendedor', 'analista_ficha');
  end if;

  with novos as (
    insert into public.notificacoes (organization_id, user_id, tipo, dados)
    select p_org, g, 'ligacoes_expiradas_semana',
           jsonb_build_object('quantidade', v_n, 'semana_de', p_desde, 'semana_ate', p_ate)
      from unnest(coalesce(v_gerencia, '{}'::uuid[])) g
     where not exists (
       select 1 from public.notificacoes n
        where n.organization_id = p_org and n.user_id = g and n.tipo = 'ligacoes_expiradas_semana'
          and (n.dados->>'semana_de')::timestamptz = p_desde)
    returning 1
  )
  select count(*) into v_avisos from novos;
  return jsonb_build_object('expiradas', v_n, 'avisos', v_avisos);
end;
$$;
revoke execute on function public.fn_iavek_resumo_das_expiradas(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_iavek_resumo_das_expiradas(uuid, timestamptz, timestamptz) to service_role;
