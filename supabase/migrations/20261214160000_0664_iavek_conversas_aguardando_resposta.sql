-- manifest: ia.vek CRM-550 (0664) — o filtro "Não respondidas" da tela Conversas: a régua do quadro (a última mensagem é do cliente) como coluna calculada pelo banco, com índice parcial
--
-- POR QUÊ (Rodrigo, 27/11 e 14/12): Conversas para todos, com "Não respondidas" × "Todas". O quadro já tem a régua em
-- TypeScript (lib/iavek/filtro-nao-respondidos.ts, ultimaEhDoCliente); na lista paginada ela tem de estar no banco.
--
-- COMO: opção 1 da medida de 27/11 (crm550-opcoes-migration, 72da6e99): coluna gerada. A 2b (função sem 'set search_path')
-- era a escolhida, mas a trava do Security Advisor (0521) recusa função assim, e com o SET ela não usa o índice.
-- CUSTO: criar a coluna REESCREVE a tabela e trava leitura e escrita dela enquanto dura (menos de 1,1 s medido em 100 mil
-- conversas; a loja tinha 1.869 em 27/11). Por isso roda em horário de pouco uso, com lock_timeout no roteiro de aplicar.
-- A ordem do índice é a da lista: last_message_at desc nulls last, id desc.
-- ADITIVA: nenhum dado de antes muda. Rodar ANTES da imagem nova. Volta: voltar-0664.sql.

alter table public.conversations
  add column if not exists aguardando_resposta boolean
  generated always as (
    status not in ('closed', 'archived', 'resolved')
    and last_inbound_at is not null
    and last_inbound_at > coalesce(greatest(ultima_resposta_em, ultima_resposta_humana_em), '-infinity'::timestamptz)
  ) stored;
comment on column public.conversations.aguardando_resposta is
  'ia.vek CRM-550 (0664): calculada pelo banco. A última mensagem é do cliente (a régua ultimaEhDoCliente do quadro) e a conversa não terminou. É o filtro "Não respondidas" de Conversas.';

create index if not exists conversations_aguardando_resposta_idx
  on public.conversations (organization_id, last_message_at desc nulls last, id desc)
  where aguardando_resposta;

notify pgrst, 'reload schema';
