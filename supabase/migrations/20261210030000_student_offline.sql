begin;

create table training_private.student_offline_status (
  access_id uuid primary key references public.student_access(id),
  access_revision bigint not null,
  browser_digest bytea not null,
  communicated_at timestamptz not null,
  authorized_until timestamptz not null,
  workout_id uuid not null references public.workouts(id),
  offered_version text not null,
  confirmed_version text,
  synchronized_at timestamptz,
  failure text
);
alter table training_private.student_offline_status enable row level security;
revoke all on training_private.student_offline_status from public,anon,authenticated,service_role;

create function public.student_offline_context(access_key uuid, learner uuid, browser bytea)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('expiresAt',a.expires_at,'revision',a.access_revision)
  from public.student_access a
  where a.id=access_key and a.student_id=public.resolve_student_access(access_key,learner,browser)
$$;

create function public.record_student_offline(access_key uuid, learner uuid, browser bytea,
  revision bigint, workout_key uuid, version text, until_at timestamptz, outcome text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  access_row public.student_access%rowtype;
begin
  select * into access_row from public.student_access where id=access_key for update;
  if not found or access_row.access_revision is distinct from revision
    or access_row.student_id is distinct from public.resolve_student_access(access_key,learner,browser)
    or outcome is null or outcome not in ('issued','complete','media','storage')
    or version is null or version !~ '^[0-9a-f]{64}$'
    or until_at is null or until_at<=clock_timestamp()
    or until_at>least(access_row.expires_at,clock_timestamp()+interval '24 hours')
    or not exists(select 1 from public.workouts w where w.id=workout_key
      and w.student_id=access_row.student_id and w.trainer_id=access_row.trainer_id and w.is_active) then
    return false;
  end if;
  if outcome='issued' then
    insert into training_private.student_offline_status(access_id,access_revision,browser_digest,communicated_at,authorized_until,workout_id,offered_version)
    values(access_key,revision,browser,clock_timestamp(),until_at,workout_key,version)
    on conflict(access_id) do update set
      confirmed_version=case when student_offline_status.access_revision=revision and student_offline_status.browser_digest=browser
        then student_offline_status.confirmed_version end,
      synchronized_at=case when student_offline_status.access_revision=revision and student_offline_status.browser_digest=browser
        then student_offline_status.synchronized_at end,
      failure=case when student_offline_status.offered_version=version and student_offline_status.access_revision=revision
        and student_offline_status.browser_digest=browser then student_offline_status.failure end,
      access_revision=revision,browser_digest=browser,communicated_at=clock_timestamp(),
      authorized_until=until_at,workout_id=workout_key,offered_version=version;
  else
    update training_private.student_offline_status set
      communicated_at=clock_timestamp(),
      confirmed_version=case when outcome='complete' then version else confirmed_version end,
      synchronized_at=case when outcome='complete' then clock_timestamp() else synchronized_at end,
      failure=case when outcome<>'complete' then outcome end
    where access_id=access_key and access_revision=revision and browser_digest=browser
      and offered_version=version;
    if not found then return false; end if;
  end if;
  return true;
end
$$;

create function public.student_offline_summary(actor_id uuid, access_key uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('published',w.id,'publishedAt',w.published_at,'offered',s.offered_version,
    'confirmed',s.confirmed_version,'communicatedAt',s.communicated_at,'synchronizedAt',s.synchronized_at,
    'expiresAt',s.authorized_until,'failure',s.failure,
    'pending',w.id is not null and (s.workout_id is distinct from w.id or s.offered_version is distinct from s.confirmed_version
      or s.confirmed_version is null or s.authorized_until<=statement_timestamp()))
  from public.student_access a
  left join public.workouts w on w.student_id=a.student_id and w.trainer_id=a.trainer_id and w.is_active
  left join training_private.student_offline_status s on s.access_id=a.id and s.access_revision=a.access_revision
  where a.id=access_key and a.trainer_id=training_private.backend_trainer_id(actor_id)
$$;

revoke all on function public.student_offline_context(uuid,uuid,bytea),
  public.record_student_offline(uuid,uuid,bytea,bigint,uuid,text,timestamptz,text),
  public.student_offline_summary(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.student_offline_context(uuid,uuid,bytea),
  public.record_student_offline(uuid,uuid,bytea,bigint,uuid,text,timestamptz,text),
  public.student_offline_summary(uuid,uuid) to service_role;
commit;
