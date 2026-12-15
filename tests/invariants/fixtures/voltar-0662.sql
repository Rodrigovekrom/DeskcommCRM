-- VOLTA da 0662 (ia.vek CRM-492/526): só gerente e admin tiram do Vendido, como na 0608.
-- Ordem: a imagem anterior PRIMEIRO.
-- O que se PERDE: os avisos 'venda_desfeita' do sino. As linhas 'venda_desfeita' do histórico FICAM (data e valor).
begin;
drop trigger if exists trg_iavek_registra_venda_desfeita on public.crm_leads;
drop function if exists public.fn_iavek_registra_venda_desfeita();
create or replace function public.fn_iavek_venda_so_gerente_corrige()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Tirar de Vendido também conta: reabrir e vender de novo seria corrigir por fora.
  if auth.uid() is null or old.status <> 'won'
     or (new.status = 'won'
         and new.value_cents is not distinct from old.value_cents
         and new.closed_at is not distinct from old.closed_at) then
    return new;
  end if;
  if coalesce((select o.settings->'iavek'->'perfil'->>'nicho' from public.organizations o
                where o.id = new.organization_id), 'loja_de_carros') <> 'loja_de_carros' then
    return new;
  end if;
  if not (public.fn_role_at_least(new.organization_id, 'manager')
          or coalesce(public.fn_iavek_funcao_do_membro(new.organization_id, auth.uid()), '') in ('gerente', 'apoio')) then
    raise exception 'venda_so_gerente: só gerente e admin corrigem o valor e a data da venda'
      using errcode = 'PT403';
  end if;
  -- Gerente e admin podem reabrir; aí valor e data seguem as regras do lead aberto.
  if new.status <> 'won' then
    return new;
  end if;
  if coalesce(new.value_cents, 0) <= 0 or new.closed_at is null then
    raise exception 'venda_incompleta: informe o valor final e a data da venda';
  end if;
  if new.closed_at > now() + interval '1 minute' then
    raise exception 'venda_data_invalida: a data da venda não pode estar no futuro'
      using errcode = 'PT422';
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_iavek_venda_so_gerente_corrige() from public, anon, authenticated;
create or replace function public.fn_iavek_aviso_de_venda()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_carro uuid;
  v_nome text;
begin
  if coalesce((select o.settings->'iavek'->'perfil'->>'nicho' from public.organizations o
                where o.id = new.organization_id), 'loja_de_carros') <> 'loja_de_carros' then
    return null;
  end if;
  begin
    if new.custom_fields->>'carro_interesse' ~ '^[0-9a-fA-F-]{36}$' then
      update public.catalog_products p
         set aviso_da_loja_em = coalesce(p.aviso_da_loja_em, now())
       where p.id = (new.custom_fields->>'carro_interesse')::uuid
         and p.organization_id = new.organization_id
      returning p.id, p.nome into v_carro, v_nome;
    end if;
    insert into public.notificacoes (organization_id, user_id, tipo, ator_user_id, dados)
    select new.organization_id, uo.user_id, 'aviso_da_loja',
           coalesce(new.owner_user_id, auth.uid()),
           jsonb_build_object('evento', 'venda', 'carro_id', v_carro, 'carro_nome', v_nome)
      from public.user_organizations uo
     where uo.organization_id = new.organization_id
       and uo.revoked_at is null
       and uo.accepted_at is not null;
  exception when others then
    -- Um aviso que falha nunca desfaz a venda.
    raise warning 'aviso de venda falhou: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_aviso_de_venda() from public, anon, authenticated;
delete from public.notificacoes where tipo = 'venda_desfeita';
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
  'proposta_enviada_pelo_vendedor',
  -- ia.vek (Maestro 133859): a UNIÃO dos tipos do sino da 77 (0661/0662) e da 560 (0663); em qualquer ordem de publicação, nenhum pacote derruba os tipos do outro.
  'cliente_esperando'
));
notify pgrst, 'reload schema';
commit;
