-- manifest: ia.vek CRM-560 (0663) — cliente esperando resposta: aos 5 min avisa só o responsável no sino (sem responsável, direto a gerência), aos 15 min a gerência; desligado por padrão, por loja
--
-- POR QUÊ (Rodrigo, 14/12; Maestro 233017): o cliente escreve e ninguém responde. O aviso vai a quem cuida do lead e, se
-- ele não responder, ao gerente. Ninguém mais da esteira recebe, e o dono antigo nunca (o responsável é lido NA HORA).
--
-- A REGRA:
--   - quem espera: a conversa com aguardando_resposta (0664, a mesma régua de "Não respondidas"), de 1:1 (grupo não) e de
--     contato não pessoal. A espera começa em awaiting_since (0267): a 1ª mensagem do cliente sem resposta. Insistir não
--     recomeça a conta; fechar a conversa recomeça.
--   - o RESPONSÁVEL: o dono do negócio ATIVO do contato (o critério da 0652); sem negócio ativo com dono, a pessoa da
--     conversa. Só conta membro ATIVO da loja.
--   - 5 min: só o responsável. Sem responsável: direto a gerência. 15 min: a gerência.
--   - a GERÊNCIA: função 'gerente' ou 'apoio'; se a loja não tem nenhum, o papel gerente/admin. NUNCA quem tem função da
--     esteira (sdr, sdr_followup, suporte, vendedor, analista_ficha), mesmo com papel de gerente.
--   - cada pessoa ganha no máximo 1 aviso por espera. Trocou o responsável no meio: o novo ganha o dele, o antigo nada.
--   - só espera de mensagem que chegou DEPOIS de a loja ligar (p_desde), e de no máximo 7 dias: ligar não despeja o passado.
-- Os minutos são do horário da loja: quem conta é o app, que entrega os dois cortes prontos (p_corte_5, p_corte_15).
-- Só o SINO: sem push, sem mensagem ao cliente, sem mover lead, conversa ou tarefa. O aviso não leva nome nem texto.
-- LIMITE CONHECIDO: a resposta conta quando é ESCRITA, mesmo que o envio falhe depois (a régua da 0633; CRM-601).
-- ADITIVA: 1 função nova e o check do sino com as 24 de hoje (0652) mais 'cliente_esperando'. Nada roda sozinho: quem chama é
-- a rotina /api/v1/cron/cliente-esperando, e só para loja ligada. Volta: voltar-0663.sql.

-- ---- 1. o sino: as 24 da 0652 e o tipo novo ----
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
  'cliente_esperando'
));

-- ---- 2. a rodada de uma loja ----
create or replace function public.fn_iavek_avisar_cliente_esperando(
  p_org uuid,
  p_desde timestamptz,
  p_corte_5 timestamptz,
  p_corte_15 timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c record;
  v_gerencia uuid[];
  v_padrao uuid;
  v_dono uuid;
  v_lead uuid;
  v_empate integer;
  v_resp uuid;
  v_comeco timestamptz;
  v_marco timestamptz;
  v_destinos uuid[];
  v_n integer;
  v_esperando integer := 0;
  v_ao_responsavel integer := 0;
  v_a_gerencia integer := 0;
  v_falhas integer := 0;
begin
  if p_org is null or p_desde is null or p_corte_5 is null or p_corte_15 is null or p_corte_15 > p_corte_5 then
    raise exception 'cliente_esperando: cortes inválidos' using errcode = '22023';
  end if;
  -- uma rodada por loja de cada vez: duas juntas dariam o aviso em dobro.
  if not pg_try_advisory_xact_lock(hashtextextended('iavek_cliente_esperando:' || p_org::text, 663)) then
    return jsonb_build_object('em_curso', true);
  end if;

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
  v_gerencia := coalesce(v_gerencia, '{}'::uuid[]);

  select p.id into v_padrao
    from public.crm_pipelines p
   where p.organization_id = p_org and p.is_default = true and p.is_archived = false
   limit 1;

  for c in
    select v.id, v.contact_id, v.assigned_to_user_id, v.service_closed_at,
           greatest(coalesce(v.awaiting_since, v.last_inbound_at), p_desde) as comeco,
           greatest(v.ultima_resposta_em, v.ultima_resposta_humana_em, v.service_closed_at) as marco
      from public.conversations v
      join public.contacts k on k.id = v.contact_id and k.organization_id = v.organization_id
     where v.organization_id = p_org
       and v.aguardando_resposta
       and not v.is_group
       and k.is_personal is not true
       and v.last_inbound_at >= p_desde
       and greatest(coalesce(v.awaiting_since, v.last_inbound_at), p_desde) <= p_corte_5
       and coalesce(v.awaiting_since, v.last_inbound_at) > now() - interval '7 days'
     order by coalesce(v.awaiting_since, v.last_inbound_at), v.id
  loop
    begin
      v_esperando := v_esperando + 1;
      v_comeco := c.comeco;
      -- o que já foi avisado DESTA espera: nada antes da última resposta (ou do último fechamento) conta.
      v_marco := coalesce(c.marco, '-infinity'::timestamptz);

      -- o negócio ativo do contato (o critério da 0652): abertos; os do funil padrão se houver, senão todos; o de maior atividade.
      v_dono := null; v_lead := null; v_empate := 0;
      with abertos as (
        select l.id, l.owner_user_id, l.pipeline_id, coalesce(l.last_activity_at, l.created_at) as atividade
          from public.crm_leads l
         where l.organization_id = p_org and l.contact_id = c.contact_id and l.status = 'open'
      ), pool as (
        select a.* from abertos a
         where v_padrao is null
            or a.pipeline_id = v_padrao
            or not exists (select 1 from abertos b where b.pipeline_id = v_padrao)
      )
      select p.id, p.owner_user_id, (select count(*) from pool q where q.atividade is not distinct from p.atividade)
        into v_lead, v_dono, v_empate
        from pool p
       order by p.atividade desc nulls last, p.id
       limit 1;
      if v_empate > 1 then v_dono := null; end if;

      select uo.user_id into v_resp
        from public.user_organizations uo
       where uo.organization_id = p_org and uo.revoked_at is null
         and uo.user_id = coalesce(v_dono, c.assigned_to_user_id);

      if v_resp is not null then
        insert into public.notificacoes (organization_id, user_id, tipo, lead_id, dados)
        select p_org, v_resp, 'cliente_esperando', v_lead,
               jsonb_build_object('conversation_id', c.id, 'minutos', 5, 'para', 'responsavel')
         where not exists (
           select 1 from public.notificacoes n
            where n.user_id = v_resp and n.organization_id = p_org and n.created_at > v_marco
              and n.tipo = 'cliente_esperando' and n.dados->>'conversation_id' = c.id::text);
        get diagnostics v_n = row_count;
        v_ao_responsavel := v_ao_responsavel + v_n;
      end if;

      -- a gerência: aos 15 min; ou já aos 5, quando ninguém cuida.
      if v_resp is null or v_comeco <= p_corte_15 then
        v_destinos := array_remove(v_gerencia, v_resp);
        insert into public.notificacoes (organization_id, user_id, tipo, lead_id, dados)
        select p_org, g.u, 'cliente_esperando', v_lead,
               jsonb_build_object('conversation_id', c.id, 'minutos', case when v_comeco <= p_corte_15 then 15 else 5 end,
                                  'para', 'gerencia', 'sem_responsavel', v_resp is null)
          from unnest(v_destinos) as g(u)
         where not exists (
           select 1 from public.notificacoes n
            where n.user_id = g.u and n.organization_id = p_org and n.created_at > v_marco
              and n.tipo = 'cliente_esperando' and n.dados->>'conversation_id' = c.id::text);
        get diagnostics v_n = row_count;
        v_a_gerencia := v_a_gerencia + v_n;
      end if;
    exception when others then
      -- uma conversa com problema não cala as outras. Sem dado de cliente: só o código do erro e o id da conversa.
      v_falhas := v_falhas + 1;
      raise warning 'fn_iavek_avisar_cliente_esperando (0663): SQLSTATE % (conversa %)', sqlstate, c.id;
    end;
  end loop;

  return jsonb_build_object('esperando', v_esperando, 'ao_responsavel', v_ao_responsavel,
                            'a_gerencia', v_a_gerencia, 'falhas', v_falhas, 'gerentes', cardinality(v_gerencia));
end;
$$;
revoke execute on function public.fn_iavek_avisar_cliente_esperando(uuid, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_iavek_avisar_cliente_esperando(uuid, timestamptz, timestamptz, timestamptz) to service_role;

notify pgrst, 'reload schema';
