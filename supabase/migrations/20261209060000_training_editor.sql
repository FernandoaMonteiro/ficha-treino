begin;

create table public.exercise_demonstrations (
  trainer_id uuid not null,
  exercise_id uuid not null,
  position smallint not null check (position between 1 and 2),
  format text not null check (format in ('gif','mp4')),
  object_path text not null,
  title text check (length(title) <= 120),
  description text check (length(description) <= 500),
  primary key (trainer_id,exercise_id,position),
  foreign key (trainer_id,exercise_id) references public.exercises(trainer_id,id),
  check (object_path ~ ('^' || trainer_id::text || '/[a-f0-9-]{36}\.' || format || '$'))
);
alter table public.exercise_demonstrations enable row level security;
revoke all on public.exercise_demonstrations from public, anon, authenticated;
grant select on public.exercise_demonstrations to authenticated, service_role;
create policy trainer_demonstrations on public.exercise_demonstrations for select to authenticated
  using (trainer_id = (select training_private.current_trainer_id()));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('training-media','training-media',false,10485760,array['image/gif','video/mp4','image/png']);

create policy trainer_upload_demonstration on storage.objects for insert to authenticated
  with check (bucket_id='training-media' and (storage.foldername(name))[1]=
    (select training_private.current_trainer_id())::text
    and name ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}\.(gif|mp4|png)$');

alter table public.workout_exercises
  add column group_key uuid,
  add column demonstrations jsonb check (jsonb_typeof(demonstrations)='array');
create index workout_exercises_groups on public.workout_exercises(workout_day_id,group_key)
  where group_key is not null;

create function training_private.capture_workout_demos()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.demonstrations is null then
    select coalesce(jsonb_agg(jsonb_build_object('format', format, 'path', object_path,
      'title', title, 'description', description) order by position), '[]'::jsonb)
    into new.demonstrations from public.exercise_demonstrations
    where trainer_id=new.trainer_id and exercise_id=new.exercise_id;
  end if;
  return new;
end;
$$;
revoke all on function training_private.capture_workout_demos() from public, anon, authenticated, service_role;
create trigger capture_workout_demos before insert on public.workout_exercises
  for each row execute function training_private.capture_workout_demos();

create function training_private.check_published_groups()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.published_at is null and new.published_at is not null and exists (
    select 1 from public.workout_days as day
    join public.workout_exercises as item on item.workout_day_id=day.id
    where day.workout_id=new.id and item.group_key is not null
    group by day.id,item.group_key
    having count(*)<>2 or max(item.position)-min(item.position)<>1
  ) then
    raise exception 'Bi-set precisa de dois itens consecutivos' using errcode='22023';
  end if;
  return new;
end;
$$;
revoke all on function training_private.check_published_groups() from public, anon, authenticated, service_role;
create trigger check_published_groups before update of published_at on public.workouts
  for each row execute function training_private.check_published_groups();

create function public.save_library_exercise(exercise_key uuid, exercise_name text, notes text, media jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  result uuid;
begin
  if owner_id is null then raise exception 'Acesso indisponível' using errcode='42501'; end if;
  if jsonb_typeof(media) is distinct from 'array' or jsonb_array_length(media)>2 then
    raise exception 'Demonstrações inválidas' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_array_elements(media) item
    where not exists(select 1 from storage.objects object
      where object.bucket_id='training-media' and object.name=item->>'path')) then
    raise exception 'Demonstração indisponível' using errcode='22023';
  end if;
  if exercise_key is null then
    insert into public.exercises(trainer_id,name,instructions) values(owner_id,exercise_name,notes)
    returning id into result;
  else
    update public.exercises set name=exercise_name,instructions=notes
    where id=exercise_key and trainer_id=owner_id and archived_at is null returning id into result;
    if not found then raise exception 'Exercício indisponível' using errcode='42501'; end if;
  end if;
  delete from public.exercise_demonstrations where trainer_id=owner_id and exercise_id=result;
  insert into public.exercise_demonstrations(trainer_id,exercise_id,position,format,object_path,title,description)
  select owner_id,result,ordinality,value->>'format',value->>'path',value->>'title',value->>'description'
  from jsonb_array_elements(media) with ordinality;
  return result;
end;
$$;

create function public.save_workout_draft(target uuid, learner uuid, expected_update timestamptz,
  draft_title text, draft_goal text, days jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  draft uuid;
  day_key uuid;
  day jsonb;
  item jsonb;
  previous jsonb := '{}'::jsonb;
  saved jsonb;
  library_key uuid;
  item_position integer;
begin
  if owner_id is null then raise exception 'Acesso indisponível' using errcode='42501'; end if;
  if jsonb_typeof(days) is distinct from 'array' or jsonb_array_length(days)>7 then
    raise exception 'Dias inválidos' using errcode='22023';
  end if;
  perform 1 from public.students where id=learner and trainer_id=owner_id and archived_at is null for share;
  if not found then raise exception 'Aluno indisponível' using errcode='42501'; end if;
  if target is null then
    insert into public.workouts(trainer_id,student_id,title,goal) values(owner_id,learner,draft_title,draft_goal)
    returning id into draft;
  else
    update public.workouts set title=draft_title,goal=draft_goal
    where id=target and trainer_id=owner_id and student_id=learner
      and published_at is null and updated_at=expected_update returning id into draft;
    if not found then raise exception 'Rascunho desatualizado ou indisponível' using errcode='40001'; end if;
    select coalesce(jsonb_object_agg(i.id::text,to_jsonb(i)),'{}'::jsonb) into previous
    from public.workout_exercises i join public.workout_days d on d.id=i.workout_day_id
    where d.workout_id=draft and d.trainer_id=owner_id;
    delete from public.workout_exercises where trainer_id=owner_id and workout_day_id in
      (select id from public.workout_days where trainer_id=owner_id and workout_id=draft);
    delete from public.workout_days where trainer_id=owner_id and workout_id=draft;
  end if;
  for day in select value from jsonb_array_elements(days) loop
    if jsonb_typeof(day->'items') is distinct from 'array' or jsonb_array_length(day->'items')>40 then
      raise exception 'Itens inválidos' using errcode='22023';
    end if;
    insert into public.workout_days(trainer_id,workout_id,weekday,is_rest,muscle_group)
    values(owner_id,draft,(day->>'weekday')::smallint,(day->>'rest')::boolean,day->>'muscleGroup')
    returning id into day_key;
    item_position := 0;
    for item in select value from jsonb_array_elements(day->'items') loop
      item_position := item_position + 1;
      library_key := (item->>'exerciseId')::uuid;
      saved := previous->(item->>'id');
      if saved->>'exercise_id' is distinct from library_key::text then saved := null; end if;
      insert into public.workout_exercises(trainer_id,workout_day_id,exercise_id,position,sets,reps_min,reps_max,
        rest_seconds,instructions,group_key,exercise_name,exercise_instructions,demo_format,demo_path,demonstrations)
      values(owner_id,day_key,library_key,item_position,(item->>'sets')::smallint,(item->>'repsMin')::smallint,
        (item->>'repsMax')::smallint,(item->>'restSeconds')::integer,item->>'instructions',(item->>'groupKey')::uuid,
        saved->>'exercise_name',saved->>'exercise_instructions',saved->>'demo_format',saved->>'demo_path',
        nullif(saved->'demonstrations','null'::jsonb));
    end loop;
  end loop;
  return draft;
end;
$$;

revoke all on function public.save_library_exercise(uuid,text,text,jsonb),
  public.save_workout_draft(uuid,uuid,timestamptz,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_library_exercise(uuid,text,text,jsonb),
  public.save_workout_draft(uuid,uuid,timestamptz,text,text,jsonb) to authenticated;


create or replace function public.duplicate_workout(source_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  source public.workouts%rowtype;
  original_day public.workout_days%rowtype;
  draft_id uuid;
  day_id uuid;
begin
  select * into source from public.workouts where id = source_id
    and trainer_id = owner_id and published_at is not null for share;
  if not found then
    raise exception 'Ficha indisponível' using errcode = '42501';
  end if;
  insert into public.workouts (trainer_id, student_id, title, goal)
  values (owner_id, source.student_id, source.title, source.goal) returning id into draft_id;
  for original_day in
    select * from public.workout_days where trainer_id = owner_id and workout_id = source_id
  loop
    insert into public.workout_days (trainer_id, workout_id, weekday, is_rest, muscle_group)
    values (owner_id, draft_id, original_day.weekday, original_day.is_rest, original_day.muscle_group)
    returning id into day_id;
    insert into public.workout_exercises
      (trainer_id, workout_day_id, exercise_id, position, sets, reps_min, reps_max, rest_seconds,
       instructions, exercise_name, exercise_instructions, demo_format, demo_path, group_key, demonstrations)
    select owner_id, day_id, exercise_id, position, sets, reps_min, reps_max, rest_seconds,
      instructions, exercise_name, exercise_instructions, demo_format, demo_path, group_key, demonstrations
    from public.workout_exercises where trainer_id = owner_id and workout_day_id = original_day.id;
  end loop;
  return draft_id;
end;
$$;

create or replace function public.read_authorized_workout(access_id uuid, verified_user_id uuid, device_digest bytea)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'studentName', student.first_name, 'workoutId', workout.id, 'trainerId', workout.trainer_id, 'title', workout.title, 'goal', workout.goal,
    'brand', (select jsonb_build_object('name', brand.brand_name, 'subtitle', brand.subtitle,
      'trainerName', brand.trainer_display_name, 'logoPath', brand.logo_path,
      'lightPalette', brand.light_palette, 'darkPalette', brand.dark_palette)
      from public.brand_settings as brand where brand.trainer_id = workout.trainer_id),
    'days', coalesce((select jsonb_agg(jsonb_build_object('weekday', day.weekday, 'isRest', day.is_rest,
      'muscleGroup', day.muscle_group, 'exercises', coalesce((
        select jsonb_agg(jsonb_build_object('name', item.exercise_name, 'position', item.position,
          'sets', item.sets, 'repsMin', item.reps_min, 'repsMax', item.reps_max, 'restSeconds', item.rest_seconds,
          'instructions', coalesce(item.instructions, item.exercise_instructions),
          'demoFormat', item.demo_format, 'demoPath', item.demo_path, 'groupKey', item.group_key,
          'demonstrations', coalesce(item.demonstrations,'[]'::jsonb)) order by item.position)
        from public.workout_exercises as item where item.workout_day_id = day.id), '[]'::jsonb)
      ) order by day.weekday) from public.workout_days as day where day.workout_id = workout.id), '[]'::jsonb)
  )
  from public.students as student
  join public.workouts as workout on (workout.trainer_id, workout.student_id) = (student.trainer_id, student.id)
  where student.id = public.resolve_student_access(access_id, verified_user_id, device_digest)
    and workout.is_active;
$$;

commit;
