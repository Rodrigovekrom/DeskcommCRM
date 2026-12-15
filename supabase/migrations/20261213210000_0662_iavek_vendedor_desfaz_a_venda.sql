-- manifest: ia.vek CRM-492/526 (0662) — na loja de carros, o vendedor tira do Vendido o lead DELE, com motivo; a data e o valor da venda desfeita ficam no histórico; gerentes e admins ganham 1 aviso no sino
--
-- POR QUÊ (Rodrigo, 17/11: "vendido B" e "vendido: as recomendadas"; ordem do Maestro 193133 de 13/12). Muda a decisão de
-- 04/11 (só gerente e admin). Desenho v2 com o verde da Lupa (9b6ce9a1), com 3 diferenças:
--   - o guardião NÃO recebe o aviso, só gerentes e admins. Em 17/11 ele recebia; vale a regra mais nova, de 08/12
--     ("avisos ao guardião saem": decisão do Maestro, no princípio "só o responsável vê" do Rodrigo; Maestro 193551);
--   - por isso também não há o que calar na fn_iavek_notifica_mudanca_do_lead (a 0659 já tirou o 'guardiao_etapa');
--   - o gerente segue podendo reabrir sem motivo pelo BANCO (a tela já exige): o lote e as automações não mudam.
-- Só loja de carros (como a 0608); clínica não muda. Worker e chave de serviço seguem passando pela trava, mas a venda
-- desfeita por eles também fica no histórico.
-- ADITIVA nos dados: 1 tipo a mais no check do sino, 1 função e 1 gatilho novos, 2 funções reescritas. Nenhum dado muda.
-- Rodar ANTES da imagem nova. Volta: voltar-0662.sql (ops).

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
  -- ia.vek CRM-492 (migration 0662): o vendedor desfez uma venda dele; a gerência é avisada.
  'venda_desfeita',
  -- ia.vek (Maestro 133859): a UNIÃO dos tipos do sino da 77 (0661/0662) e da 560 (0663); em qualquer ordem de publicação, nenhum pacote derruba os tipos do outro.
  'cliente_esperando'
));

-- ---- 1. a trava: o DONO também tira do Vendido, só o lead dele e com motivo ----
-- ATENÇÃO à ordem: trg_zz_iavek_valor_do_carro (0600) roda ANTES desta; quando o lead reabre, o valor JÁ voltou ao preço
-- do estoque. Por isso o caminho do dono olha o STATUS saindo de won, nunca o valor.
create or replace function public.fn_iavek_venda_so_gerente_corrige()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_venda_mudou boolean := new.value_cents is distinct from old.value_cents
                        or new.closed_at is distinct from old.closed_at;
  v_dono_mudou boolean := new.owner_user_id is distinct from old.owner_user_id;
begin
  if auth.uid() is null or old.status <> 'won'
     or (new.status = 'won' and not v_venda_mudou and not v_dono_mudou) then
    return new;
  end if;
  if coalesce((select o.settings->'iavek'->'perfil'->>'nicho' from public.organizations o
                where o.id = new.organization_id), 'loja_de_carros') <> 'loja_de_carros' then
    return new;
  end if;
  if not (public.fn_role_at_least(new.organization_id, 'manager')
          or coalesce(public.fn_iavek_funcao_do_membro(new.organization_id, auth.uid()), '') in ('gerente', 'apoio')) then
    -- Sem isto, quem vê o lead vendido de um colega o passaria a si numa escrita e o reabriria "como dono" na seguinte.
    if v_dono_mudou then
      raise exception 'vendido_dono_so_gerente: só gerente e admin trocam o responsável de um lead vendido'
        using errcode = 'PT403';
    end if;
    if new.status = 'won' then
      raise exception 'venda_so_gerente: só gerente e admin corrigem o valor e a data da venda'
        using errcode = 'PT403';
    end if;
    if old.owner_user_id is distinct from auth.uid() then
      raise exception 'vendido_so_dono_tira: só o responsável pelo lead ou um gerente tira do Vendido'
        using errcode = 'PT403';
    end if;
    -- O motivo vem NA MESMA escrita: o texto da reabertura que MUDOU agora (o de uma reabertura antiga não vale), ou o
    -- motivo da perda, quando o destino é o Perdido.
    if not (
      (new.source_metadata->'motivo_reabertura' is distinct from old.source_metadata->'motivo_reabertura'
        and length(trim(coalesce(new.source_metadata->'motivo_reabertura'->>'texto', ''))) >= 3)
      or (new.status = 'lost' and length(trim(coalesce(new.lost_reason, ''))) > 0)
    ) then
      raise exception 'vendido_sem_motivo: escreva o motivo para tirar o lead do Vendido'
        using errcode = 'PT422';
    end if;
    return new;
  end if;
  -- Gerente e admin podem reabrir; aí valor e data seguem as regras do lead aberto. Trocar só o dono não é corrigir.
  if new.status <> 'won' or not v_venda_mudou then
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

-- ---- 2. o histórico: a data e o valor da venda desfeita nunca somem (CRM-526) ----
-- Ao reabrir, o closed_at é apagado (0620) e o valor volta ao preço do estoque (0600). Esta linha guarda os dois, por
-- QUALQUER caminho (tela, gerente, roteiro). O registro NÃO fica num bloco protegido de propósito: sem ele, a venda não
-- se desfaz. O aviso no sino fica: se falhar, não desfaz nada.
create or replace function public.fn_iavek_registra_venda_desfeita()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_eu uuid := auth.uid();
  v_papel text;
  v_motivo text;
  v_carro text := old.custom_fields->>'carro_interesse';
  v_carro_nome text;
begin
  if coalesce((select o.settings->'iavek'->'perfil'->>'nicho' from public.organizations o
                where o.id = new.organization_id), 'loja_de_carros') <> 'loja_de_carros' then
    return null;
  end if;
  v_papel := case
    when v_eu is null then 'sistema'
    when public.fn_role_at_least(new.organization_id, 'manager')
      or coalesce(public.fn_iavek_funcao_do_membro(new.organization_id, v_eu), '') in ('gerente', 'apoio') then 'gerente'
    else 'dono' end;
  if new.source_metadata->'motivo_reabertura' is distinct from old.source_metadata->'motivo_reabertura' then
    v_motivo := nullif(trim(new.source_metadata->'motivo_reabertura'->>'texto'), '');
  end if;
  if v_motivo is null and new.status = 'lost' then
    v_motivo := new.lost_reason;
  end if;
  insert into public.crm_lead_activities
    (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, performed_by_user_id, reason, payload, metadata, performed_at)
  values (new.organization_id, new.id, new.contact_id, 'iavek.venda', new.id, 'venda_desfeita',
          case when v_eu is null then 'rule' else 'user' end, v_eu,
          left('Venda desfeita: era de R$ '
            || translate(to_char(coalesce(old.value_cents, 0) / 100.0, 'FM999,999,999,990.00'), ',.', '.,')
            || coalesce(', em ' || to_char(old.closed_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'), '')
            || coalesce('. Motivo: ' || v_motivo, ''), 700),
          jsonb_build_object('valor_cents', old.value_cents, 'vendido_em', old.closed_at, 'motivo_da_venda', old.won_reason,
                             'carro', v_carro, 'motivo', v_motivo, 'papel', v_papel, 'para_status', new.status),
          jsonb_build_object('origem', 'gatilho_0662'), now());

  if v_papel = 'dono' then
    begin
      if v_carro ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        select p.nome into v_carro_nome from public.catalog_products p
         where p.id = v_carro::uuid and p.organization_id = new.organization_id;
      end if;
      insert into public.notificacoes (organization_id, user_id, tipo, lead_id, ator_user_id, dados)
      select new.organization_id, uo.user_id, 'venda_desfeita', new.id, v_eu,
             jsonb_build_object('carro_nome', v_carro_nome, 'valor_cents', old.value_cents, 'motivo', v_motivo)
        from public.user_organizations uo
       where uo.organization_id = new.organization_id
         and uo.revoked_at is null
         and (uo.role in ('manager', 'admin') or uo.interface_settings->>'funcao' in ('gerente', 'apoio'))
         and uo.user_id <> v_eu;
    exception when others then
      raise warning 'iavek 0662: o aviso da venda desfeita do lead % falhou: %', new.id, sqlstate;
    end;
  end if;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_registra_venda_desfeita() from public, anon, authenticated;

drop trigger if exists trg_iavek_registra_venda_desfeita on public.crm_leads;
create trigger trg_iavek_registra_venda_desfeita
  after update on public.crm_leads
  for each row
  when (old.status = 'won' and new.status is distinct from 'won')
  execute function public.fn_iavek_registra_venda_desfeita();

-- ---- 3. o pop-up da venda não se repete quando o MESMO lead vende de novo o MESMO carro (venda corrigida) ----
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
    -- ia.vek CRM-492 (0662): a venda deste carro neste lead já foi avisada e desfeita; é a mesma venda corrigida.
    if v_carro is not null and exists (
      select 1 from public.crm_lead_activities a
       where a.organization_id = new.organization_id
         and a.lead_id = new.id
         and a.type = 'venda_desfeita'
         and lower(a.payload->>'carro') = v_carro::text
    ) then
      return null;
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
