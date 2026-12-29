-- Desfazer os DADOS da 0666 (CRM-534): reabre EXATAMENTE o que a fn_iavek_expirar_vencidas fechou, pela marca dela.
--  - a ligação com cancelada_motivo = 'expirou' volta ao status de antes (o status_antes da linha 'expira_0666');
--  - a linha 'expira_0666' da linha do tempo sai;
--  - o aviso do sino com dados.expirou = true volta a não lido, sem a marca.
-- Não toca no que outra regra cancelou (outro motivo) nem no aviso que a pessoa leu (sem a marca).
with linhas as (
  select a.source_id as task_id, a.payload->>'status_antes' as status_antes
    from public.crm_lead_activities a
   where a.metadata->>'origem' = 'expira_0666' and a.type = 'task_cancelled'
), reabertas as (
  update public.crm_tasks t
     set status = case when l.status_antes in ('pending', 'in_progress') then l.status_antes else 'pending' end,
         cancelada_motivo = null
    from linhas l
   where t.id = l.task_id and t.status = 'cancelled' and t.cancelada_motivo = 'expirou'
  returning t.id
)
delete from public.crm_lead_activities a
 where a.metadata->>'origem' = 'expira_0666' and a.type = 'task_cancelled'
   and a.source_id in (select id from reabertas);
update public.notificacoes
   set lida_em = null, dados = dados - 'expirou'
 where dados ? 'expirou' and (dados->>'expirou') = 'true';
