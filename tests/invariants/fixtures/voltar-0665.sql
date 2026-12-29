-- voltar-0665.sql (CRM-588; era o voltar-0660.sql da v1.9.76 antiga, Maestro 153139): devolve fn_iavek_conversa_segue_o_cartao ao corpo da 0657 (com a exceção do Follow-up).
create or replace function public.fn_iavek_conversa_segue_o_cartao()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_fu uuid;
  v_eu uuid := auth.uid();
  v_conv record;
begin
  if new.owner_user_id is null
     or new.owner_user_id is not distinct from old.owner_user_id
     or new.status <> 'open'
     or new.contact_id is null
  then
    return null;
  end if;
  select nullif(o.settings->'esteira'->'followup'->>'pipeline_id', '')::uuid into v_fu
    from public.organizations o where o.id = new.organization_id;
  if new.pipeline_id is not distinct from v_fu then
    return null;
  end if;
  select c.id, c.assigned_to_user_id into v_conv
    from public.conversations c
   where c.organization_id = new.organization_id
     and c.contact_id = new.contact_id
     and coalesce(c.is_group, false) = false
     and c.status <> 'archived'
   order by c.last_message_at desc nulls last
   limit 1;
  if v_conv.id is null
     or v_conv.assigned_to_user_id is null
     or v_conv.assigned_to_user_id = new.owner_user_id
  then
    return null;
  end if;
  begin
    perform set_config('iavek.conversa_segue_o_cartao', 'on', true);
    perform public.fn_conversation_assign(new.organization_id, v_conv.id, new.owner_user_id, 'transfer');
    perform set_config('iavek.conversa_segue_o_cartao', '', true);
    insert into public.crm_lead_activities
      (organization_id, lead_id, contact_id, source_module, source_id, type, actor_kind, performed_by_user_id, reason, payload, metadata, performed_at)
    values (new.organization_id, new.id, new.contact_id, 'iavek.junto', v_conv.id, 'conversation_transferred',
            case when v_eu is null then 'rule' else 'user' end, v_eu,
            'Transferiu a conversa junto com o responsável do negócio',
            jsonb_build_object('from_user_id', v_conv.assigned_to_user_id, 'to_user_id', new.owner_user_id, 'conversation_id', v_conv.id),
            jsonb_build_object('origem', 'gatilho_0657'), now());
  exception when others then
    perform set_config('iavek.conversa_segue_o_cartao', '', true);
    raise warning 'iavek 0657: a conversa % não seguiu o cartão %: %', v_conv.id, new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.fn_iavek_conversa_segue_o_cartao() from public, anon, authenticated;
