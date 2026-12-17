begin;

-- A associação é feita pelo operador depois de conferir a identidade em auth.identities.
-- Um único registro mantém o e-mail reservado antes do primeiro login definitivo.
create table training_private.admin_google_owner (
  singleton boolean primary key default true check (singleton),
  email text not null check (email=lower(btrim(email)) and position('@' in email)>1),
  user_id uuid unique references auth.users(id),
  google_subject text unique,
  check ((user_id is null) = (google_subject is null)),
  check (google_subject is null or char_length(google_subject) between 1 and 255)
);
alter table training_private.admin_google_owner enable row level security;
revoke all on training_private.admin_google_owner from public,anon,authenticated,service_role;

create function training_private.protect_admin_signup()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- O provedor vem dos metadados de aplicativo escritos pelo Auth. O cadastro
  -- de alunos via servidor usa outra via e nunca recebe a reserva do e-mail.
  if exists (
    select 1 from training_private.admin_google_owner o
    where (o.email=lower(btrim(new.email))) is distinct from
      coalesce(new.raw_app_meta_data->>'provider'='google',false)
  ) then
    raise exception 'Cadastro indisponível' using errcode='42501';
  end if;
  return new;
end;
$$;
revoke all on function training_private.protect_admin_signup() from public,anon,authenticated,service_role;
create trigger protect_admin_signup before insert on auth.users
for each row execute function training_private.protect_admin_signup();

create function training_private.admin_identity_allowed(account_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select not exists (
    select 1 from training_private.admin_google_owner o join auth.users u on u.id=account_id
    where o.user_id=account_id or o.email=lower(btrim(u.email))
  ) or (
    (select auth.jwt())->'amr' @> '[{"method":"oauth"}]'::jsonb
    and exists (
      select 1 from training_private.admin_google_owner o
      join auth.identities i on i.user_id=o.user_id
        and i.provider='google' and i.provider_id=o.google_subject
      where o.user_id=account_id
    )
  );
$$;
revoke all on function training_private.admin_identity_allowed(uuid) from public,anon,authenticated,service_role;

create or replace function training_private.current_trainer_id()
returns uuid language sql stable security definer set search_path='' as $$
  select trainer.id
  from public.trainers trainer
  where trainer.auth_user_id=(select auth.uid()) and trainer.archived_at is null
    and (select training_private.admin_auth_session_live())
    and (select auth.jwt())->>'aal'='aal2'
    and (select auth.jwt())->'amr' @> '[{"method":"totp"}]'::jsonb
    and (select training_private.admin_identity_allowed(auth.uid()))
    and exists (select 1 from auth.mfa_factors factor where factor.user_id=trainer.auth_user_id
      and factor.factor_type='totp' and factor.status='verified');
$$;

create or replace function public.admin_access_status()
returns text language sql stable security definer set search_path='' as $$
  select case
    when not exists (select 1 from public.trainers where auth_user_id=(select auth.uid()) and archived_at is null)
      or not coalesce(training_private.admin_identity_allowed(auth.uid()),false)
      then 'denied'
    when (select training_private.current_trainer_id()) is not null then 'authorized'
    when exists (select 1 from auth.mfa_factors where user_id=(select auth.uid())
      and factor_type='totp' and status='verified') then 'factor-required'
    else 'enrollment-required'
  end;
$$;

create function training_private.prevent_admin_student_link()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.auth_user_id is not null and exists (
    select 1 from training_private.admin_google_owner o join auth.users u on u.id=new.auth_user_id
    where o.user_id=u.id or o.email=lower(btrim(u.email))
  ) then
    raise exception 'Cadastro de aluno indisponível' using errcode='42501';
  end if;
  return new;
end;
$$;
revoke all on function training_private.prevent_admin_student_link() from public,anon,authenticated,service_role;
create trigger prevent_admin_student_link before insert or update of auth_user_id on public.students
for each row execute function training_private.prevent_admin_student_link();

commit;
