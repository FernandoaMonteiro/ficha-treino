begin;

create or replace function public.save_workout_draft_core(target uuid, learner uuid, expected_update timestamptz,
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
  library_item public.exercises%rowtype;
  library_updates jsonb := '{}';
  instruction_text text;
  selected_media jsonb;
  change record;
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
      select * into library_item from public.exercises
      where id=library_key and trainer_id=owner_id and (archived_at is null or saved is not null);
      if not found then raise exception 'Exercício indisponível' using errcode='42501'; end if;
      instruction_text := case when item ? 'executionInstructions' then nullif(btrim(item->>'executionInstructions'),'')
        when saved is not null then saved->>'exercise_instructions' else library_item.instructions end;
      if length(instruction_text)>4000 then raise exception 'Instruções muito longas' using errcode='22023'; end if;
      if item->'updateLibrary' = 'true'::jsonb then
        if not library_item.is_reusable or library_item.archived_at is not null then
          raise exception 'Exercício indisponível na biblioteca' using errcode='42501';
        end if;
        if library_updates ? library_key::text and library_updates->>library_key::text is distinct from instruction_text then
          raise exception 'Use as mesmas instruções ao atualizar o mesmo exercício' using errcode='22023';
        end if;
        library_updates := library_updates || jsonb_build_object(library_key::text,instruction_text);
      end if;
      selected_media := case when item ? 'media' then item->'media' else nullif(saved->'demonstrations','null'::jsonb) end;
      if item ? 'media' then
        if jsonb_typeof(selected_media) is distinct from 'array' or jsonb_array_length(selected_media)>1 then
          raise exception 'Demonstração inválida' using errcode='22023';
        end if;
        if exists(select 1 from jsonb_array_elements(selected_media) entry
          where not coalesce(entry->>'format' in ('gif','mp4') and
            entry->>'path' ~ ('^'||owner_id::text||'/[a-f0-9-]{36}\.'||(entry->>'format')||'$'),false)
            or not exists(select 1 from storage.objects where bucket_id='training-media' and name=entry->>'path')) then
          raise exception 'Demonstração indisponível' using errcode='42501';
        end if;
      end if;
      insert into public.workout_exercises(trainer_id,workout_day_id,exercise_id,position,sets,reps_min,reps_max,
        rest_seconds,instructions,group_key,exercise_name,exercise_instructions,demo_format,demo_path,demonstrations)
      values(owner_id,day_key,library_key,item_position,(item->>'sets')::smallint,(item->>'repsMin')::smallint,
        (item->>'repsMax')::smallint,(item->>'restSeconds')::integer,item->>'instructions',(item->>'groupKey')::uuid,
        coalesce(nullif(btrim(item->>'name'),''),saved->>'exercise_name',library_item.name),instruction_text,
        case when not (item ? 'media') then case when saved is not null then saved->>'demo_format' else library_item.demo_format end end,
        case when not (item ? 'media') then case when saved is not null then saved->>'demo_path' else library_item.demo_path end end,
        selected_media);
    end loop;
  end loop;
  for change in select key,value from jsonb_each_text(library_updates) loop
    update public.exercises set instructions=change.value
    where id=change.key::uuid and trainer_id=owner_id and is_reusable and archived_at is null;
    if not found then raise exception 'Exercício indisponível na biblioteca' using errcode='42501'; end if;
  end loop;
  return draft;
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
          'observations', item.instructions, 'executionInstructions', item.exercise_instructions,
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
