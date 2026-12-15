-- VOLTA da 0661 (ia.vek CRM-440): tira o aviso "o vendedor enviou a proposta".
-- Ordem: a imagem anterior PRIMEIRO (a nova continuaria enviando, só que sem conseguir gravar o aviso).
-- O que se PERDE: os avisos 'proposta_enviada_pelo_vendedor' já gravados. Nenhuma proposta nem mensagem muda.
begin;
delete from public.notificacoes where tipo = 'proposta_enviada_pelo_vendedor';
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
  'resposta_de_outro',
  -- ia.vek (Maestro 133859): a UNIÃO dos tipos do sino da 77 (0661/0662) e da 560 (0663); em qualquer ordem de publicação, nenhum pacote derruba os tipos do outro.
  'venda_desfeita',
  'cliente_esperando'
));
notify pgrst, 'reload schema';
commit;
