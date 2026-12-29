-- manifest: ia.vek CRM-534 (0666; decisão do Rodrigo de 21/11, 'expirar: 3 dias, sino 7 dias'; desenho Maestro 164217) — a ligação vencida sem registro EXPIRA e o aviso velho do sino também
--
-- POR QUÊ: nada expirava. Medido pela Lupa em 17/11 (só leitura): 741 ligações vencidas abertas (183 até 3 dias, 333 de 4 a
-- 10, 225 de 11 a 30) e 3.141 avisos no sino, 76% não lidos, ~314 por dia; a poda só tira o aviso JÁ LIDO com mais de 90
-- dias (data-retention, D7). O Rodrigo (17/11): "vencidas sempre deve ser apagadas"; (21/11): 3 dias e 7 dias.
--
-- A MUDANÇA (só uma função; quem chama é a rota /api/v1/cron/vencidas-expiram, 1x por dia, de madrugada, por loja):
--  fn_iavek_expirar_vencidas(org, dias da ligação, dias do sino, lote):
--   1. A LIGAÇÃO: a tarefa da esteira (source_kind 'ligacao:%', com lead) AINDA ABERTA ('pending'/'in_progress') cujo
--      due_date passou há mais de N dias vira 'cancelled' com cancelada_motivo = 'expirou' (a coluna da 0639; NÃO há status novo: o check do
--      crm_tasks tem só 4, e 'feita' é só de quem registrou). Cada uma ganha 1 linha 'task_cancelled' na linha do tempo do
--      lead (o mesmo formato da 0640, origem 'expira_0666', com o status de antes): o histórico fica. Seleciona POR TAREFA, não por lead: a
--      fn_iavek_cancela_ligacoes da 0640 fecharia também a ligação mais nova do mesmo lead, ainda no prazo.
--   2. O SINO: o aviso NÃO LIDO criado há mais de M dias ganha lida_em = now() e dados.expirou = true. Sai da contagem e da
--      lista de não lidos; NÃO é apagado (a poda dos lidos de 90 dias segue igual e o leva depois).
--  Dias 0 (ou nulo) = aquela parte DESLIGADA: não lê nem muda nada. O lote limita cada parte (1 a 5000); a rota repete até
--  drenar, com teto. 'for update skip locked': uma rodada nunca espera nem trava a tela de quem está mexendo na tarefa.
-- O QUE NÃO MUDA: tarefa sem prazo, feita ou cancelada; tarefa que não é ligação da esteira; aviso já lido; a esteira (não
--  recria a ligação: a ligação expirada não chama a próxima, como o card avisa); as funções da 0640.
-- A VOLTA É EXATA pela marca: voltar-0666.sql tira a função; o roteiro de dados à parte reabre só o que ela fechou
--  (cancelada_motivo = 'expirou' -> o status_antes da linha do tempo; dados.expirou -> lida_em nula) e apaga as linhas
--  de origem 'expira_0666'.
-- A imagem sai DESLIGADA (os dias vêm do ambiente, padrão 0): a 1ª rodada pega o acúmulo inteiro, então liga só de
-- madrugada, com ordem e com a medida antes. Sem org fixa. Idempotente (create or replace).

create or replace function public.fn_iavek_expirar_vencidas(
  p_org uuid,
  p_ligacao_dias integer,
  p_sino_dias integer,
  p_lote integer default 500
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lote integer := least(greatest(coalesce(p_lote, 500), 1), 5000);
  v_ligacoes integer := 0;
  v_linhas integer := 0;
  v_sino integer := 0;
begin
  if p_org is null then
    raise exception 'expirar_vencidas: p_org é obrigatório';
  end if;

  if coalesce(p_ligacao_dias, 0) > 0 then
    with alvo as (
      select t.id, t.status
        from public.crm_tasks t
       where t.organization_id = p_org
         and t.status in ('pending', 'in_progress')
         and t.source_kind like 'ligacao:%'
         and t.lead_id is not null
         and t.due_date is not null
         and t.due_date < now() - make_interval(days => p_ligacao_dias)
       order by t.due_date
       limit v_lote
       for update skip locked
    ), expiradas as (
      update public.crm_tasks t
         set status = 'cancelled',
             cancelada_motivo = 'expirou'
        from alvo
       where t.id = alvo.id
      returning t.id, t.organization_id, t.lead_id, t.contact_id, t.title, t.source_kind, t.due_date, alvo.status as status_antes
    ), log as (
      insert into public.crm_lead_activities
        (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, reason, payload, metadata, performed_at)
      select e.organization_id, e.lead_id, e.contact_id, 'tarefas', e.id, 'task_cancelled', 'rule',
             'Ligação expirou: vencida há mais de ' || p_ligacao_dias || ' dias sem registro',
             jsonb_build_object('motivo', 'expirou', 'ligacao', e.source_kind, 'titulo', left(e.title, 200), 'vencia_em', e.due_date,
                                'status_antes', e.status_antes),
             jsonb_build_object('origem', 'expira_0666'), now()
        from expiradas e
      returning 1
    )
    select (select count(*) from expiradas), (select count(*) from log) into v_ligacoes, v_linhas;
  end if;

  if coalesce(p_sino_dias, 0) > 0 then
    with alvo as (
      select n.id
        from public.notificacoes n
       where n.organization_id = p_org
         and n.lida_em is null
         and n.created_at < now() - make_interval(days => p_sino_dias)
       order by n.created_at
       limit v_lote
       for update skip locked
    ), expirados as (
      update public.notificacoes n
         set lida_em = now(),
             dados = coalesce(n.dados, '{}'::jsonb) || jsonb_build_object('expirou', true)
        from alvo
       where n.id = alvo.id
      returning 1
    )
    select count(*) into v_sino from expirados;
  end if;

  return jsonb_build_object('ligacoes', v_ligacoes, 'linhas_do_tempo', v_linhas, 'sino', v_sino, 'lote', v_lote);
end;
$$;
revoke execute on function public.fn_iavek_expirar_vencidas(uuid, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.fn_iavek_expirar_vencidas(uuid, integer, integer, integer) to service_role;
