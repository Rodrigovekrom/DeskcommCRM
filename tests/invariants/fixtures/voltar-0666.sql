-- Volta da 0666 (CRM-534): tira a função. Rodar DEPOIS de tirar os prazos do ambiente (ou de voltar a imagem): sem a
-- função, a rota falha a rodada. O que ela já expirou volta pelo desfazer-0666.sql (dados), à parte.
drop function if exists public.fn_iavek_expirar_vencidas(uuid, integer, integer, integer);
