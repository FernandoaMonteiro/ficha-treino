-- A troca de navegador exige um código de uso único emitido pelo servidor.
alter table public.student_access
  add column device_claim_digest bytea,
  add column device_claim_expires_at timestamptz,
  add column access_revision bigint not null default 0,
  add constraint student_device_claim_pair check (
    (device_claim_digest is null) = (device_claim_expires_at is null)
    and (device_claim_digest is null or octet_length(device_claim_digest) = 32)
  );
revoke select, insert (trainer_id, student_id, expires_at), update (expires_at, blocked_at)
  on public.student_access from authenticated;
grant select (id, trainer_id, student_id, expires_at, blocked_at, created_at, updated_at, access_revision)
  on public.student_access to authenticated;

-- Todas as chamadas abaixo são reservadas ao backend, que verifica o JWT do ator.
create function training_private.backend_trainer_id(actor_id uuid)
returns uuid language sql stable security invoker set search_path = '' as $$
  select trainer.id from public.trainers as trainer
  where trainer.auth_user_id = actor_id and trainer.archived_at is null
    and exists (select 1 from auth.mfa_factors as factor where factor.user_id = actor_id
      and factor.factor_type = 'totp' and factor.status = 'verified');
$$;
revoke all on function training_private.backend_trainer_id(uuid) from public, anon, authenticated, service_role;

create function public.student_login_target(access_id uuid)
returns uuid language sql stable security invoker set search_path = '' as $$
  select pupil.auth_user_id from public.student_access as access
  join public.students as pupil on (pupil.trainer_id, pupil.id) = (access.trainer_id, access.student_id)
  join public.trainers as trainer on trainer.id = access.trainer_id
  where access.id = access_id and access.blocked_at is null
    and access.expires_at > statement_timestamp() and pupil.archived_at is null
    and trainer.archived_at is null and trainer.auth_user_id is not null;
$$;

create function public.provision_student_access(
  actor_id uuid, new_user_id uuid, student_name text, valid_until timestamptz, claim_digest bytea
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := training_private.backend_trainer_id(actor_id);
  pupil_id uuid;
  link_id uuid;
begin
  if owner_id is null then raise exception 'Ação indisponível' using errcode = '42501'; end if;
  if valid_until is null or not isfinite(valid_until) or valid_until <= statement_timestamp()
    or claim_digest is null or octet_length(claim_digest) <> 32 then
    raise exception 'Dados ausentes ou inválidos' using errcode = '22023';
  end if;
  if new_user_id is null or exists (select 1 from public.trainers where auth_user_id = new_user_id) then
    raise exception 'Conta indisponível' using errcode = '42501';
  end if;
  insert into public.students(trainer_id,auth_user_id,first_name)
  values (owner_id,new_user_id,student_name) returning id into pupil_id;
  insert into public.student_access(trainer_id,student_id,expires_at,device_claim_digest,device_claim_expires_at)
  values (owner_id,pupil_id,valid_until,claim_digest,statement_timestamp()+interval '24 hours')
  returning id into link_id;
  return link_id;
end;
$$;

create function public.claim_student_device(
  access_id uuid, verified_user_id uuid, claim_digest bytea, browser_digest bytea
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  access public.student_access%rowtype;
begin
  select item.* into access from public.student_access as item
  where item.id=access_id for update;
  if not found or claim_digest is null or browser_digest is null
    or octet_length(browser_digest) <> 32
    or access.device_claim_digest is distinct from claim_digest
    or access.device_claim_expires_at <= clock_timestamp()
    or access.expires_at <= clock_timestamp()
    or public.student_login_target(access_id) is distinct from verified_user_id
    or verified_user_id is null
    or exists (select 1 from training_private.authorized_devices
      where student_access_id=access_id and revoked_at is null) then
    return false;
  end if;
  insert into training_private.authorized_devices(student_access_id,token_digest) values (access_id,browser_digest);
  update public.student_access set device_claim_digest=null, device_claim_expires_at=null,
    access_revision=access_revision+1 where id=access_id;
  return true;
end;
$$;

create function public.student_access_summary(actor_id uuid, access_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', access.id, 'name', pupil.first_name,
    'expiresAt', access.expires_at, 'blocked', access.blocked_at is not null,
    'revision', access.access_revision,
    'browserAuthorized', exists (select 1 from training_private.authorized_devices
      where student_access_id=access.id and revoked_at is null))
  from public.student_access as access
  join public.students as pupil on (pupil.trainer_id,pupil.id)=(access.trainer_id,access.student_id)
  where access.id=access_id and access.trainer_id=training_private.backend_trainer_id(actor_id);
$$;

create function public.manage_student_access(
  actor_id uuid, access_id uuid, expected_revision bigint, operation text,
  valid_until timestamptz default null, claim_digest bytea default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  access public.student_access%rowtype;
begin
  select item.* into access from public.student_access as item
  where item.id=access_id and item.trainer_id=training_private.backend_trainer_id(actor_id) for update;
  if not found then raise exception 'Acesso indisponível' using errcode='42501'; end if;
  if expected_revision is distinct from access.access_revision then
    raise exception 'Acesso alterado. Atualize antes de repetir.' using errcode='40001';
  end if;
  case operation
    when 'renew' then
      if valid_until is null or not isfinite(valid_until) or valid_until <= clock_timestamp() then
        raise exception 'Validade inválida' using errcode='22023';
      end if;
      update public.student_access set expires_at=valid_until,access_revision=access_revision+1 where id=access_id;
    when 'block' then
      update public.student_access set blocked_at=clock_timestamp(),access_revision=access_revision+1 where id=access_id;
    when 'unblock' then
      update public.student_access set blocked_at=null,access_revision=access_revision+1 where id=access_id;
    when 'revoke', 'replace' then
      if operation='replace' and (claim_digest is null or octet_length(claim_digest)<>32) then
        raise exception 'Código inválido' using errcode='22023';
      end if;
      update training_private.authorized_devices set revoked_at=clock_timestamp()
        where student_access_id=access_id and revoked_at is null;
      update public.student_access
      set device_claim_digest=case when operation='replace' then claim_digest else null end,
        device_claim_expires_at=case when operation='replace' then clock_timestamp()+interval '24 hours' else null end,
        access_revision=access_revision+1 where id=access_id;
    else raise exception 'Operação inválida' using errcode='22023';
  end case;
  return public.student_access_summary(actor_id,access_id);
end;
$$;

revoke all on function public.student_login_target(uuid),
  public.provision_student_access(uuid,uuid,text,timestamptz,bytea),
  public.claim_student_device(uuid,uuid,bytea,bytea),
  public.student_access_summary(uuid,uuid),
  public.manage_student_access(uuid,uuid,bigint,text,timestamptz,bytea)
  from public, anon, authenticated, service_role;
grant execute on function public.student_login_target(uuid),
  public.provision_student_access(uuid,uuid,text,timestamptz,bytea),
  public.claim_student_device(uuid,uuid,bytea,bytea),
  public.student_access_summary(uuid,uuid),
  public.manage_student_access(uuid,uuid,bigint,text,timestamptz,bytea)
  to service_role;
