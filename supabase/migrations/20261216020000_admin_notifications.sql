create table public.admin_notifications (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id) on delete cascade,
  category text not null check (category in (
    'student_created','student_activated','student_removed','student_blocked','student_unblocked',
    'workout_published','access_renewed','access_due','access_expired','browser_request','security'
  )),
  event_key text not null,
  student_id uuid,
  student_name text,
  occurred_at timestamptz not null default clock_timestamp(),
  read_at timestamptz,
  unique (trainer_id,event_key)
);
create index admin_notifications_recent on public.admin_notifications(trainer_id,occurred_at desc);
create index admin_notifications_unread on public.admin_notifications(trainer_id) where read_at is null;
alter table public.admin_notifications enable row level security;
revoke all on public.admin_notifications from public,anon,authenticated;
grant select,update(read_at) on public.admin_notifications to authenticated;
create policy notifications_select on public.admin_notifications for select to authenticated
  using (trainer_id=(select training_private.current_trainer_id()));
create policy notifications_read on public.admin_notifications for update to authenticated
  using (trainer_id=(select training_private.current_trainer_id()))
  with check (trainer_id=(select training_private.current_trainer_id()));

create function training_private.add_admin_notification(
  owner_id uuid, pupil uuid, label text, kind text, source_key text
) returns void language sql set search_path='' as $$
  insert into public.admin_notifications(trainer_id,student_id,student_name,category,event_key)
  values (owner_id,pupil,label,kind,kind||':'||source_key)
  on conflict (trainer_id,event_key) do nothing;
$$;
revoke all on function training_private.add_admin_notification(uuid,uuid,text,text,text)
  from public,anon,authenticated,service_role;

create function training_private.notify_student_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then
    perform training_private.add_admin_notification(old.trainer_id,old.id,old.first_name,'student_removed',old.id::text);
    return old;
  elsif tg_op='INSERT' then
    perform training_private.add_admin_notification(new.trainer_id,new.id,new.first_name,'student_created',new.id::text);
  else
    if old.auth_user_id is null and new.auth_user_id is not null then
      perform training_private.add_admin_notification(new.trainer_id,new.id,new.first_name,'student_activated',new.id::text);
    end if;
    if old.archived_at is null and new.archived_at is not null then
      perform training_private.add_admin_notification(new.trainer_id,new.id,new.first_name,'student_removed',new.id::text);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function training_private.notify_student_change() from public,anon,authenticated,service_role;
create trigger notify_student_change after insert or update or delete on public.students
for each row execute function training_private.notify_student_change();

create function training_private.notify_student_access_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  label text;
  source_key text := new.id::text||':'||new.access_revision::text;
begin
  select first_name into label from public.students where id=new.student_id;
  if old.blocked_at is distinct from new.blocked_at then
    perform training_private.add_admin_notification(new.trainer_id,new.student_id,label,
      case when new.blocked_at is null then 'student_unblocked' else 'student_blocked' end,source_key);
  end if;
  if new.expires_at>old.expires_at then
    perform training_private.add_admin_notification(new.trainer_id,new.student_id,label,'access_renewed',source_key);
  end if;
  return new;
end;
$$;
revoke all on function training_private.notify_student_access_change() from public,anon,authenticated,service_role;
create trigger notify_student_access_change after update of blocked_at,expires_at on public.student_access
for each row execute function training_private.notify_student_access_change();

create function training_private.notify_workout_publication()
returns trigger language plpgsql security definer set search_path='' as $$
declare label text;
begin
  if old.published_at is null and new.published_at is not null then
    select first_name into label from public.students where id=new.student_id;
    perform training_private.add_admin_notification(new.trainer_id,new.student_id,label,'workout_published',new.id::text);
  end if;
  return new;
end;
$$;
revoke all on function training_private.notify_workout_publication() from public,anon,authenticated,service_role;
create trigger notify_workout_publication after update of published_at on public.workouts
for each row execute function training_private.notify_workout_publication();

create function training_private.notify_browser_request()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.admin_notifications(trainer_id,student_id,student_name,category,event_key)
  select s.trainer_id,s.id,s.first_name,'browser_request','browser_request:'||new.id::text
  from public.student_access a join public.students s on s.id=a.student_id where a.id=new.access_id
  on conflict (trainer_id,event_key) do nothing;
  return new;
end;
$$;
revoke all on function training_private.notify_browser_request() from public,anon,authenticated,service_role;
create trigger notify_browser_request after insert or update of id on training_private.student_browser_requests
for each row execute function training_private.notify_browser_request();

create function public.collect_admin_expirations()
returns void language sql security definer set search_path='' as $$
  with deadlines as (
    select s.trainer_id,s.id,s.first_name,a.id as access_id,a.expires_at,
      ((a.expires_at-interval '1 microsecond') at time zone 'America/Sao_Paulo')::date -
        (statement_timestamp() at time zone 'America/Sao_Paulo')::date as days
    from public.student_access a join public.students s on s.id=a.student_id
    where s.archived_at is null and s.auth_user_id is not null and a.blocked_at is null
  )
  insert into public.admin_notifications(trainer_id,student_id,student_name,category,event_key)
  select trainer_id,id,first_name,
    case when expires_at<=statement_timestamp() then 'access_expired' else 'access_due' end,
    access_id::text||':'||extract(epoch from expires_at)::text||':'||
      case when expires_at<=statement_timestamp() then 'expired' else days::text end
  from deadlines
  where expires_at<=statement_timestamp() or days in (7,3,1)
  on conflict (trainer_id,event_key) do nothing;
$$;
revoke all on function public.collect_admin_expirations() from public,anon,authenticated;
grant execute on function public.collect_admin_expirations() to service_role;
