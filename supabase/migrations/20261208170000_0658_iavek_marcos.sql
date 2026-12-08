-- manifest: ia.vek v1.9.74 (0658; decisão do Rodrigo de 08/12 ~17:20Z, Maestro 171147) — a HORA em que a versão entra (o marco 'novo_para_voce_desde'), para o "novo para você" valer só para os cartões recebidos DEPOIS da troca
--
-- POR QUÊ: o Rodrigo decidiu que o cartão passado fica nos "Não respondidos" do NOVO dono até ele responder, LIGADO por
-- padrão, com o "desde" = a hora da troca (sem acender cartão antigo). A hora da troca não se sabe no código: ela é a
-- hora em que esta migration é aplicada. Sem config de loja e sem org fixa.
-- O QUE MUDA: uma tabela pequena de MARCOS do sistema (chave -> instante) e a linha 'novo_para_voce_desde' com now().
-- 'on conflict do nothing': reaplicar (o baseline numa atualização) NÃO move a hora; ela fica a da 1ª aplicação.
-- EXCLUSIVA do servidor: RLS ligada, zero policies, grants revogados de anon/authenticated (como a 0643). Só números/datas.
-- ADITIVA. Volta: voltar-0658.sql (drop table). O disjuntor é a variável IAVEK_NOVO_PARA_VOCE=desligado (sem migration).

create table if not exists public.iavek_marcos (
  chave text primary key check (length(chave) between 1 and 60),
  em timestamptz not null default now()
);
comment on table public.iavek_marcos is
  'ia.vek v1.9.74 (0658): marcos do sistema (chave -> instante), gravados uma vez. novo_para_voce_desde = a hora em que a 0658 entrou. Só do servidor; sem dado de cliente.';

alter table public.iavek_marcos enable row level security;
revoke all on public.iavek_marcos from public, anon, authenticated;
grant select, insert, update, delete on public.iavek_marcos to service_role;

insert into public.iavek_marcos (chave, em) values ('novo_para_voce_desde', now()) on conflict (chave) do nothing;

notify pgrst, 'reload schema';
