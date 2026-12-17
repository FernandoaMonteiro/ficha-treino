create function training_private.notify_admin_factor_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  -- A remoção de um fator verificado é uma alteração sensível do acesso.
  if old.factor_type='totp' and old.status='verified' then
    select t.id into owner_id from public.trainers t where t.auth_user_id=old.user_id;
    if owner_id is not null then
      perform training_private.add_admin_notification(owner_id,null,null,'security','totp-removed:'||old.id::text);
    end if;
  end if;
  return old;
end;
$$;
revoke all on function training_private.notify_admin_factor_change() from public,anon,authenticated,service_role;
create trigger notify_admin_factor_change after delete on auth.mfa_factors
for each row execute function training_private.notify_admin_factor_change();
