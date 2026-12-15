-- manifest: ia.vek CRM-440 (0661) — o vendedor envia a proposta do próprio lead direto ao cliente; gerentes e admins ganham 1 aviso no sino
--
-- POR QUÊ (Rodrigo, 17/11, "proposta: liberar"; ordem do Maestro 193133 de 13/12): nada trava, só registro. A liberação
-- mora no código (POST /proposals/[id]/send); o banco só precisa aceitar o tipo novo do aviso.
-- ADITIVA: o check do sino recriado com os 24 tipos de hoje (0652) mais 'proposta_enviada_pelo_vendedor'. Nenhum dado
-- muda. Rodar ANTES da imagem nova: sem o tipo, a proposta sai do mesmo jeito, mas o aviso à gerência se perde.
-- Volta: voltar-0661.sql (ops).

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
  -- ia.vek CRM-440 (migration 0661): o vendedor enviou a proposta direto ao cliente; a gerência é avisada.
  'proposta_enviada_pelo_vendedor',
  -- ia.vek (Maestro 133859): a UNIÃO dos tipos do sino da 77 (0661/0662) e da 560 (0663); em qualquer ordem de publicação, nenhum pacote derruba os tipos do outro.
  'venda_desfeita',
  'cliente_esperando'
));
