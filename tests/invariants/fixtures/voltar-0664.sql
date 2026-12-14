-- Volta da 0664 (CRM-550). Rodar DEPOIS de voltar a imagem: a tela nova pede este campo.
drop index if exists public.conversations_aguardando_resposta_idx;
alter table public.conversations drop column if exists aguardando_resposta;
notify pgrst, 'reload schema';
