create table public.admin_digest_preferences (
  trainer_id uuid primary key references public.trainers(id) on delete cascade,
  enabled boolean not null default false,
  frequency text not null default 'daily' check (frequency in ('daily','weekly')),
  local_time time not null default '07:00',
  reminders integer[] not null default array[7,3,1]
    check (cardinality(reminders) between 1 and 10 and 1<=all(reminders) and 30>=all(reminders)
      and array_position(reminders,null) is null),
  categories text[] not null default array['student_created','student_activated','student_removed','student_blocked',
    'student_unblocked','workout_published','access_renewed','access_due','access_expired','browser_request']
    check (categories <@ array['student_created','student_activated','student_removed','student_blocked',
    'student_unblocked','workout_published','access_renewed','access_due','access_expired','browser_request'])
);
alter table public.admin_digest_preferences enable row level security;
revoke all on public.admin_digest_preferences from public,anon,authenticated;
grant select,insert on public.admin_digest_preferences to authenticated;
grant update(enabled,frequency,local_time,reminders,categories) on public.admin_digest_preferences to authenticated;
create policy digest_preferences_owner on public.admin_digest_preferences for all to authenticated
  using (trainer_id=(select training_private.current_trainer_id()))
  with check (trainer_id=(select training_private.current_trainer_id()));

create table training_private.admin_digest_delivery (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id) on delete cascade,
  slot text not null,
  critical boolean not null,
  payload jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  retry_at timestamptz not null default clock_timestamp(),
  lease uuid,
  attempts integer not null default 0,
  sent_at timestamptz,
  unique(trainer_id,slot,critical)
);
create table training_private.admin_digest_entries (
  event_id uuid primary key references public.admin_notifications(id) on delete cascade,
  delivery_id uuid not null references training_private.admin_digest_delivery(id) on delete cascade
);
alter table training_private.admin_digest_delivery enable row level security;
alter table training_private.admin_digest_entries enable row level security;
revoke all on training_private.admin_digest_delivery,training_private.admin_digest_entries from public,anon,authenticated,service_role;

create or replace function public.collect_admin_expirations()
returns void language sql security definer set search_path='' as $$
  with deadlines as (
    select s.trainer_id,s.id,s.first_name,a.id as access_id,a.expires_at,
      coalesce(p.reminders,array[7,3,1]) as reminders,
      ((a.expires_at-interval '1 microsecond') at time zone 'America/Sao_Paulo')::date as due_date,
      (statement_timestamp() at time zone 'America/Sao_Paulo')::date as today
    from public.student_access a join public.students s on s.id=a.student_id
    left join public.admin_digest_preferences p on p.trainer_id=s.trainer_id
    where s.archived_at is null and s.auth_user_id is not null and a.blocked_at is null
  )
  insert into public.admin_notifications(trainer_id,student_id,student_name,category,event_key)
  select trainer_id,id,first_name,
    case when expires_at<=statement_timestamp() then 'access_expired' else 'access_due' end,
    access_id::text||':'||extract(epoch from expires_at)::text||':'||
      case when expires_at<=statement_timestamp() then 'expired' else (due_date-today)::text end
  from deadlines
  where expires_at<=statement_timestamp() or (due_date-today)=any(reminders)
  on conflict (trainer_id,event_key) do nothing;
$$;

create function public.claim_admin_digest(owner_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  local_now timestamp := statement_timestamp() at time zone 'America/Sao_Paulo';
  prefs public.admin_digest_preferences%rowtype;
  candidate training_private.admin_digest_delivery%rowtype;
  period text;
  is_critical boolean;
  items jsonb;
  counts jsonb;
  event_ids uuid[];
  job uuid;
begin
  -- Um único destinatário autorizado por implantação, vinculado ao treinador configurado.
  if owner_id is null or not exists(select from public.trainers t where t.id=owner_id and t.archived_at is null and t.auth_user_id is not null)
  then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,2026121603));
  perform public.collect_admin_expirations();
  select * into prefs from public.admin_digest_preferences where trainer_id=owner_id;
  foreach is_critical in array array[true,false] loop
    if is_critical then
      period:=pg_catalog.date_trunc('hour',local_now)::text;
    else
      if not coalesce(prefs.enabled,false) or local_now::time<prefs.local_time then continue; end if;
      period:=case when prefs.frequency='weekly' then 'weekly:'||pg_catalog.date_trunc('week',local_now)::date
        else 'daily:'||local_now::date end;
    end if;
    if exists(select from training_private.admin_digest_delivery d
      where d.trainer_id=owner_id and d.slot=period and d.critical=is_critical) then continue; end if;
    select array_agg(n.id order by n.occurred_at),jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'category',n.category,
      'student',case when not is_critical then n.student_name end,
      'dueDate',case when n.category='access_due' then ((a.expires_at-interval '1 microsecond') at time zone 'America/Sao_Paulo')::date end,
      'days',case when n.category='access_due' then ((a.expires_at-interval '1 microsecond') at time zone 'America/Sao_Paulo')::date-local_now::date end
    )) order by n.occurred_at)
    into event_ids,items
    from public.admin_notifications n
    left join public.student_access a on a.student_id=n.student_id and n.category='access_due'
    where n.trainer_id=owner_id
      and (case when is_critical then n.category='security' else n.category=any(prefs.categories) end)
      and (n.category<>'access_due' or a.expires_at>statement_timestamp())
      and not exists(select from training_private.admin_digest_entries e where e.event_id=n.id);
    if event_ids is null then continue; end if;
    select jsonb_build_object('total',count(*),'active',count(*) filter(where a.blocked_at is null and a.expires_at>statement_timestamp()),
      'due',count(*) filter(where a.blocked_at is null and a.expires_at>statement_timestamp() and
        ((a.expires_at-interval '1 microsecond') at time zone 'America/Sao_Paulo')::date-local_now::date<=7),
      'expired',count(*) filter(where a.blocked_at is null and a.expires_at<=statement_timestamp()))
    into counts
    from public.students s left join public.student_access a on a.student_id=s.id
    where s.trainer_id=owner_id and s.archived_at is null;
    insert into training_private.admin_digest_delivery(trainer_id,slot,critical,payload)
    values(owner_id,period,is_critical,jsonb_build_object('events',items,'summary',counts,'brand',
      (select b.brand_name from public.brand_settings b where b.trainer_id=owner_id)))
    returning id into job;
    insert into training_private.admin_digest_entries(event_id,delivery_id)
    select n,job from unnest(event_ids) n;
  end loop;
  select * into candidate from training_private.admin_digest_delivery d
  where d.trainer_id=owner_id and d.sent_at is null and d.retry_at<=clock_timestamp()
    and d.attempts<5 and d.created_at>clock_timestamp()-interval '23 hours'
  order by d.critical desc,d.created_at for update skip locked limit 1;
  if not found then return null; end if;
  update training_private.admin_digest_delivery set attempts=attempts+1,lease=gen_random_uuid(),
    retry_at=clock_timestamp()+interval '5 minutes'
    where id=candidate.id returning * into candidate;
  return jsonb_build_object('id',candidate.id,'lease',candidate.lease,'critical',candidate.critical,'payload',candidate.payload);
end;
$$;

create function public.finish_admin_digest(job uuid, receipt uuid, delivered boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update training_private.admin_digest_delivery set lease=null,
    sent_at=case when delivered then clock_timestamp() else null end,
    retry_at=clock_timestamp()+make_interval(mins=>10*attempts)
  where id=job and lease=receipt and sent_at is null;
  return found;
end;
$$;
revoke all on function public.claim_admin_digest(uuid),public.finish_admin_digest(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.claim_admin_digest(uuid),public.finish_admin_digest(uuid,uuid,boolean) to service_role;
