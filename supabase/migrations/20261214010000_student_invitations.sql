create extension if not exists pgcrypto with schema extensions;

create table training_private.student_invitations (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  name text not null check (char_length(name) between 1 and 80),
  email text not null check (char_length(email) between 3 and 254 and email=lower(email)),
  token_digest bytea unique not null check (octet_length(token_digest)=32),
  signup_digest bytea not null check (octet_length(signup_digest)=32),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '72 hours'),
  oauth_until timestamptz,
  used_at timestamptz,
  access_id uuid unique references public.student_access(id) on delete cascade,
  initial_browser bytea check (octet_length(initial_browser)=32),
  decision text not null default 'pending' check (decision in ('pending','accepted','refused')),
  check ((used_at is null)=(access_id is null)),
  check ((used_at is not null) or (initial_browser is null and decision='pending'))
);
create index student_invites_trainer on training_private.student_invitations(trainer_id,created_at desc);
create index student_invites_email on training_private.student_invitations(email) where used_at is null;

create table training_private.student_browser_requests (
  access_id uuid primary key references public.student_access(id) on delete cascade,
  id uuid unique not null default gen_random_uuid(),
  browser_digest bytea not null check (octet_length(browser_digest)=32),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp()+interval '24 hours')
);
alter table training_private.student_invitations enable row level security;
alter table training_private.student_browser_requests enable row level security;
revoke all on training_private.student_invitations, training_private.student_browser_requests
  from public, anon, authenticated, service_role;

-- O Auth aceita novas contas apenas na presença de um convite válido para o mesmo e-mail.
create function training_private.student_before_signup(event jsonb)
returns jsonb language sql security definer set search_path='' as $$
  select case when exists (
    select 1 from training_private.student_invitations i
    join public.trainers t on t.id=i.trainer_id
    where i.email=lower(event#>>'{user,email}') and i.used_at is null
      and i.expires_at>clock_timestamp() and t.archived_at is null and t.auth_user_id is not null
      and (
        (event#>>'{user,app_metadata,provider}'='email'
          and i.signup_digest=extensions.digest(event#>>'{user,user_metadata,training_signup}', 'sha256'))
        or (event#>>'{user,app_metadata,provider}'='google' and i.oauth_until>clock_timestamp())
      )
  ) then '{}'::jsonb else '{"error":{"http_code":403,"message":"Cadastro indisponível."}}'::jsonb end;
$$;
revoke all on function training_private.student_before_signup(jsonb) from public, anon, authenticated, service_role;
grant usage on schema training_private to supabase_auth_admin;
grant execute on function training_private.student_before_signup(jsonb) to supabase_auth_admin;

create function public.issue_student_invitation(actor uuid, label text, mailbox text, code bytea, signup bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=training_private.backend_trainer_id(actor);
  result uuid;
begin
  if owner_id is null then raise exception 'Ação indisponível' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,221));
  if (select count(*) from training_private.student_invitations i where i.trainer_id=owner_id
      and i.created_at>clock_timestamp()-interval '1 hour')>=30 then
    raise exception 'Limite de convites' using errcode='22023';
  end if;
  insert into training_private.student_invitations(trainer_id,name,email,token_digest,signup_digest)
    values(owner_id,label,mailbox,code,signup) returning id into result;
  return result;
end;
$$;

create function public.prepare_student_invitation(code bytea, allow_oauth boolean)
returns text language plpgsql security definer set search_path='' as $$
declare mailbox text;
begin
  if allow_oauth then
    update training_private.student_invitations i set oauth_until=least(i.expires_at,clock_timestamp()+interval '10 minutes')
    from public.trainers t where t.id=i.trainer_id and t.archived_at is null and t.auth_user_id is not null
      and i.token_digest=code and i.used_at is null and i.expires_at>clock_timestamp()
    returning i.email into mailbox;
  else
    select i.email into mailbox from training_private.student_invitations i
    join public.trainers t on t.id=i.trainer_id
    where i.token_digest=code and i.used_at is null and i.expires_at>clock_timestamp()
      and t.archived_at is null and t.auth_user_id is not null;
  end if;
  return mailbox;
end;
$$;

create function public.redeem_student_invitation(code bytea, actor uuid, browser bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare invite training_private.student_invitations%rowtype;
  pupil uuid;
  link uuid;
begin
  select i.* into invite from training_private.student_invitations i
    join public.trainers t on t.id=i.trainer_id
    where i.token_digest=code and t.archived_at is null and t.auth_user_id is not null for update of i;
  if not found or invite.used_at is not null or invite.expires_at<=clock_timestamp()
      or browser is null or octet_length(browser)<>32 then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,222));
  if not exists (select 1 from auth.users u where u.id=actor and lower(u.email)=invite.email
      and u.email_confirmed_at is not null)
    or exists (select 1 from public.trainers t where t.auth_user_id=actor)
    or exists (select 1 from public.students s where s.auth_user_id=actor) then return null; end if;
  insert into public.students(trainer_id,auth_user_id,first_name) values(invite.trainer_id,actor,invite.name) returning id into pupil;
  insert into public.student_access(trainer_id,student_id,expires_at,blocked_at)
    values(invite.trainer_id,pupil,clock_timestamp(),clock_timestamp()) returning id into link;
  update training_private.student_invitations set used_at=clock_timestamp(), access_id=link, initial_browser=browser,
    oauth_until=null where id=invite.id;
  return link;
end;
$$;

create function public.student_account_access(actor uuid)
returns uuid language sql stable security definer set search_path='' as $$
  select a.id from public.student_access a
  join public.students s on (s.trainer_id,s.id)=(a.trainer_id,a.student_id)
  join public.trainers t on t.id=a.trainer_id
  where s.auth_user_id=actor and s.archived_at is null and t.archived_at is null and t.auth_user_id is not null;
$$;

create function public.student_auth_session_live(actor uuid, auth_session uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.sessions s where s.id=auth_session and s.user_id=actor
    and (s.not_after is null or s.not_after>statement_timestamp()));
$$;

create function training_private.student_access_state(a public.student_access, outcome text)
returns text language sql stable set search_path='' as $$
  select case when outcome='pending' then 'pending' when outcome='refused' then 'refused'
    when a.blocked_at is not null then 'blocked' when a.expires_at<=statement_timestamp() then 'expired' else 'active' end;
$$;

create function public.student_account_state(link uuid, actor uuid default null, browser bytea default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('managed', i.id is not null)
    || case when actor is not null and public.student_account_access(actor)=a.id
      then jsonb_build_object('state',training_private.student_access_state(a,i.decision),
        'requestPending',exists(select 1 from training_private.student_browser_requests r
          where r.access_id=a.id and r.browser_digest=browser and r.expires_at>statement_timestamp()))
      else '{}'::jsonb end
  from public.student_access a left join training_private.student_invitations i on i.access_id=a.id where a.id=link;
$$;

create function public.request_student_browser(link uuid, actor uuid, browser bytea)
returns boolean language plpgsql security definer set search_path='' as $$
declare access public.student_access%rowtype;
  existing training_private.student_browser_requests%rowtype;
begin
  if browser is null or octet_length(browser)<>32 or public.student_account_access(actor) is distinct from link then return false; end if;
  select a.* into access from public.student_access a where a.id=link for update;
  if not found or access.blocked_at is not null or access.expires_at<=clock_timestamp()
    or exists(select 1 from training_private.authorized_devices d where d.student_access_id=link
      and d.revoked_at is null and d.token_digest=browser) then return false; end if;
  select r.* into existing from training_private.student_browser_requests r where r.access_id=link;
  if found and existing.expires_at>clock_timestamp() then return existing.browser_digest=browser; end if;
  delete from training_private.student_browser_requests where access_id=link;
  insert into training_private.student_browser_requests(access_id,browser_digest) values(link,browser);
  return true;
end;
$$;

create function public.list_student_requests(actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(item) order by item.created desc),'[]'::jsonb) from (
    select i.id, i.name, i.email, i.created_at as created, i.expires_at as expires, i.access_id as link, a.student_id,
      case when i.access_id is not null then training_private.student_access_state(a,i.decision)
        when i.expires_at<=statement_timestamp() then 'expired' else 'invited' end as state
    from training_private.student_invitations i left join public.student_access a on a.id=i.access_id
    where i.trainer_id=training_private.backend_trainer_id(actor)
    order by i.created_at desc limit 100
  ) item;
$$;

create function public.list_student_browser_requests(actor uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'link',a.id,'name',s.first_name,'expires',r.expires_at)
    order by r.created_at desc),'[]'::jsonb)
  from training_private.student_browser_requests r join public.student_access a on a.id=r.access_id
  join public.students s on (s.trainer_id,s.id)=(a.trainer_id,a.student_id)
  where a.trainer_id=training_private.backend_trainer_id(actor) and r.expires_at>statement_timestamp();
$$;

create function public.decide_student_invitation(actor uuid, invite_id uuid, approve boolean, valid_until timestamptz)
returns boolean language plpgsql security definer set search_path='' as $$
declare invite training_private.student_invitations%rowtype;
begin
  select i.* into invite from training_private.student_invitations i
    where i.id=invite_id and i.trainer_id=training_private.backend_trainer_id(actor) for update;
  if not found or invite.access_id is null or invite.decision<>'pending' or approve is null then return false; end if;
  if approve and (valid_until is null or not isfinite(valid_until) or valid_until<=clock_timestamp()) then return false; end if;
  perform 1 from public.student_access where id=invite.access_id for update;
  if approve then
    insert into training_private.authorized_devices(student_access_id,token_digest) values(invite.access_id,invite.initial_browser);
    update public.student_access set expires_at=valid_until, blocked_at=null, access_revision=access_revision+1 where id=invite.access_id;
  end if;
  update training_private.student_invitations set decision=case when approve then 'accepted' else 'refused' end,
    initial_browser=null where id=invite_id;
  return true;
end;
$$;

create function public.decide_student_browser(actor uuid, link uuid, request_id uuid, approve boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare access public.student_access%rowtype;
  requested training_private.student_browser_requests%rowtype;
begin
  select a.* into access from public.student_access a
    where a.id=link and a.trainer_id=training_private.backend_trainer_id(actor) for update;
  if not found or approve is null then return false; end if;
  select r.* into requested from training_private.student_browser_requests r
    where r.access_id=link and r.id=request_id and r.expires_at>clock_timestamp();
  if not found then return false; end if;
  if approve then
    if access.blocked_at is not null or access.expires_at<=clock_timestamp() then return false; end if;
    update training_private.authorized_devices set revoked_at=clock_timestamp() where student_access_id=link and revoked_at is null;
    insert into training_private.authorized_devices(student_access_id,token_digest) values(link,requested.browser_digest)
      on conflict (token_digest) do update set revoked_at=null
      where training_private.authorized_devices.student_access_id=excluded.student_access_id;
    if not found then raise exception 'Navegador incompatível' using errcode='22023'; end if;
    update public.student_access set access_revision=access_revision+1, device_claim_digest=null,
      device_claim_expires_at=null where id=link;
  end if;
  delete from training_private.student_browser_requests where access_id=link;
  return true;
end;
$$;

alter function public.manage_student_access(uuid,uuid,bigint,text,timestamptz,bytea) rename to manage_student_access_legacy;
revoke all on function public.manage_student_access_legacy(uuid,uuid,bigint,text,timestamptz,bytea) from service_role;
create function public.manage_student_access(actor_id uuid, access_id uuid, expected_revision bigint, operation text,
  valid_until timestamptz default null, claim_digest bytea default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  perform 1 from public.student_access a where a.id=access_id and a.trainer_id=training_private.backend_trainer_id(actor_id) for update;
  if not found or exists(select 1 from training_private.student_invitations i where i.access_id=manage_student_access.access_id
    and (i.decision<>'accepted' or operation='replace')) then
    raise exception 'Ação indisponível' using errcode='42501';
  end if;
  result:=public.manage_student_access_legacy(actor_id,access_id,expected_revision,operation,valid_until,claim_digest);
  if operation in ('block','revoke','replace') then
    delete from training_private.student_browser_requests r where r.access_id=manage_student_access.access_id;
  end if;
  return result;
end;
$$;

revoke all on function training_private.student_access_state(public.student_access,text) from public, anon, authenticated, service_role;
revoke all on function public.issue_student_invitation(uuid,text,text,bytea,bytea),
  public.prepare_student_invitation(bytea,boolean), public.redeem_student_invitation(bytea,uuid,bytea),
  public.student_account_access(uuid), public.student_auth_session_live(uuid,uuid),
  public.student_account_state(uuid,uuid,bytea), public.request_student_browser(uuid,uuid,bytea),
  public.list_student_requests(uuid), public.list_student_browser_requests(uuid),
  public.decide_student_invitation(uuid,uuid,boolean,timestamptz), public.decide_student_browser(uuid,uuid,uuid,boolean),
  public.manage_student_access(uuid,uuid,bigint,text,timestamptz,bytea)
  from public, anon, authenticated, service_role;
grant execute on function public.issue_student_invitation(uuid,text,text,bytea,bytea),
  public.prepare_student_invitation(bytea,boolean), public.redeem_student_invitation(bytea,uuid,bytea),
  public.student_account_access(uuid), public.student_auth_session_live(uuid,uuid),
  public.student_account_state(uuid,uuid,bytea), public.request_student_browser(uuid,uuid,bytea),
  public.list_student_requests(uuid), public.list_student_browser_requests(uuid),
  public.decide_student_invitation(uuid,uuid,boolean,timestamptz), public.decide_student_browser(uuid,uuid,uuid,boolean),
  public.manage_student_access(uuid,uuid,bigint,text,timestamptz,bytea) to service_role;
