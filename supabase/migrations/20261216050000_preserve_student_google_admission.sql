-- O Google de alunos também gera identidades com provider=google no Auth.
-- A reserva protege o e-mail administrativo sem interromper o fluxo de convites.
create or replace function training_private.protect_admin_signup()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.raw_app_meta_data->>'provider' is distinct from 'google'
    and exists (
      select 1 from training_private.admin_google_owner o where o.email=lower(btrim(new.email))
    ) then
    raise exception 'Cadastro indisponível' using errcode='42501';
  end if;
  return new;
end;
$$;

-- Mantém o endereço do hook existente e delega as admissões por convite.
alter function training_private.student_before_signup(jsonb) rename to student_signup_by_invitation;
revoke all on function training_private.student_signup_by_invitation(jsonb) from
  public,anon,authenticated,service_role,supabase_auth_admin;

create function training_private.student_before_signup(event jsonb)
returns jsonb language sql security definer set search_path='' as $$
  select case
    when exists (select 1 from training_private.admin_google_owner o
      where o.email=lower(btrim(event#>>'{user,email}')))
    then case when event#>>'{user,app_metadata,provider}'='google'
      and exists (select 1 from training_private.admin_google_owner o
        where o.email=lower(btrim(event#>>'{user,email}')) and o.user_id is null)
      then '{}'::jsonb
      else '{"error":{"http_code":403,"message":"Cadastro indisponível."}}'::jsonb end
    else training_private.student_signup_by_invitation(event)
  end;
$$;
revoke all on function training_private.student_before_signup(jsonb) from public,anon,authenticated,service_role;
grant execute on function training_private.student_before_signup(jsonb) to supabase_auth_admin;
