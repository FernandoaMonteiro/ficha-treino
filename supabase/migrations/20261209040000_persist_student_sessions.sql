begin;

create table training_private.student_sessions (
  session_digest text primary key check (length(session_digest) = 66),
  access_id uuid not null references public.student_access(id) on delete cascade,
  encrypted_payload text not null check (length(encrypted_payload) between 1 and 16384),
  expires_at timestamptz not null,
  revision integer not null default 0
);
create index student_sessions_expiry_idx on training_private.student_sessions(expires_at);
create index student_sessions_access_idx on training_private.student_sessions(access_id);
alter table training_private.student_sessions enable row level security;
revoke all on training_private.student_sessions from public, anon, authenticated;
grant select, insert, update, delete on training_private.student_sessions to service_role;

create function public.store_student_session(
  operation text, session_key text, link_id uuid, payload text default null,
  expiry timestamptz default null, expected_revision integer default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  stored training_private.student_sessions%rowtype;
begin
  if operation = 'create' then
    -- Serialize the quota check, with a bounded table size.
    perform pg_catalog.pg_advisory_xact_lock(10739831);
    delete from training_private.student_sessions where expires_at <= now();
    if (select count(*) from training_private.student_sessions) >= 2000 then
      return null;
    end if;
    insert into training_private.student_sessions(session_digest, access_id, encrypted_payload, expires_at)
    values (session_key, link_id, payload, expiry)
    returning * into stored;
  elsif operation = 'get' then
    select * into stored from training_private.student_sessions
    where session_digest = session_key and access_id = link_id and expires_at > now();
  elsif operation = 'update' then
    update training_private.student_sessions
    set encrypted_payload = payload, expires_at = expiry, revision = revision + 1
    where session_digest = session_key and access_id = link_id
      and revision = expected_revision and expires_at > now()
    returning * into stored;
  elsif operation = 'delete' then
    delete from training_private.student_sessions
    where session_digest = session_key and access_id = link_id and revision = expected_revision
    returning * into stored;
  else
    raise exception 'Invalid session operation' using errcode = '22023';
  end if;
  if stored.session_digest is null then
    return null;
  end if;
  return jsonb_build_object('payload', stored.encrypted_payload, 'revision', stored.revision);
end;
$$;

revoke all on function public.store_student_session(text,text,uuid,text,timestamptz,integer)
  from public, anon, authenticated;
grant execute on function public.store_student_session(text,text,uuid,text,timestamptz,integer)
  to service_role;

create table training_private.student_login_attempts (
  bucket_key text primary key check (length(bucket_key) = 66),
  expires_at timestamptz not null,
  attempts integer not null check (attempts between 1 and 30)
);
create index student_login_attempts_expiry_idx on training_private.student_login_attempts(expires_at);
alter table training_private.student_login_attempts enable row level security;
revoke all on training_private.student_login_attempts from public, anon, authenticated;
grant select, insert, update, delete on training_private.student_login_attempts to service_role;

create function public.reserve_student_login(ip_key text, link_key text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_time_utc timestamptz := clock_timestamp();
begin
  if ip_key is null or link_key is null or ip_key = link_key then
    return false;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(10739832);
  delete from training_private.student_login_attempts where expires_at <= current_time_utc;
  if exists (
    select 1 from training_private.student_login_attempts
    where (bucket_key = ip_key and attempts >= 30) or (bucket_key = link_key and attempts >= 8)
  ) then
    return false;
  end if;
  if (select count(*) from training_private.student_login_attempts) >= 3999
    and (select count(*) from training_private.student_login_attempts where bucket_key in (ip_key,link_key)) < 2 then
    return false;
  end if;
  insert into training_private.student_login_attempts as bucket (bucket_key, expires_at, attempts)
  values (ip_key,current_time_utc + interval '10 minutes',1), (link_key,current_time_utc + interval '10 minutes',1)
  on conflict (bucket_key) do update set attempts = bucket.attempts + 1;
  return true;
end;
$$;

revoke all on function public.reserve_student_login(text,text) from public, anon, authenticated;
grant execute on function public.reserve_student_login(text,text) to service_role;

commit;
