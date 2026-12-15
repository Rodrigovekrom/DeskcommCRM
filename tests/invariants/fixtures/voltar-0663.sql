-- VOLTA da 0663 (ia.vek CRM-560): tira o aviso de cliente esperando.
-- Ordem: a imagem anterior PRIMEIRO (a nova chama a função a cada minuto; sem ela, a rotina só registra erro).
-- O que se PERDE: os avisos 'cliente_esperando' já gravados (o check de volta não os aceita). Nenhum lead, conversa ou mensagem muda.
begin;
drop function if exists public.fn_iavek_avisar_cliente_esperando(uuid, timestamptz, timestamptz, timestamptz, timestamptz);
delete from public.notificacoes where tipo = 'cliente_esperando';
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
  'resposta_de_outro'
));
notify pgrst, 'reload schema';
commit;
