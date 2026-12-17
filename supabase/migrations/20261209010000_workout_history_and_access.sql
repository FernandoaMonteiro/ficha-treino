-- Prescrições guardam a descrição da biblioteca no momento da inclusão.
alter table public.workouts add column published_at timestamptz;
update public.workouts set published_at = created_at where is_active or archived_at is not null;
alter table public.workouts add constraint workout_publication_state check (
  (published_at is null and not is_active and archived_at is null)
  or (published_at is not null and (is_active = (archived_at is null)))
);

alter table public.workout_exercises
  add column exercise_name text,
  add column exercise_instructions text,
  add column demo_format text,
  add column demo_path text;
update public.workout_exercises as item
set exercise_name = library.name, exercise_instructions = library.instructions,
    demo_format = library.demo_format, demo_path = library.demo_path
from public.exercises as library
where (library.trainer_id, library.id) = (item.trainer_id, item.exercise_id);
alter table public.workout_exercises alter column exercise_name set not null;

revoke insert (trainer_id, student_id, title, goal, is_active),
  update (title, goal, is_active, archived_at) on public.workouts from authenticated;
revoke insert, update on public.workouts, public.workout_days, public.workout_exercises from service_role;
grant insert (trainer_id, student_id, title, goal), update (title, goal)
  on public.workouts to authenticated, service_role;
grant insert (trainer_id, workout_id, weekday, is_rest, muscle_group),
  update (weekday, is_rest, muscle_group) on public.workout_days to service_role;
grant insert (trainer_id, workout_day_id, exercise_id, position, sets, reps_min, reps_max, rest_seconds, instructions),
  update (position, sets, reps_min, reps_max, rest_seconds, instructions) on public.workout_exercises to service_role;
grant delete on public.workout_days, public.workout_exercises to authenticated;
-- Mesmo roles privilegiados da aplicação passam pelas restrições dos gatilhos.

create function training_private.guard_workout()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.published_at is not null then
      raise exception 'Fichas publicadas não podem ser excluídas' using errcode = '55000';
    end if;
    return old;
  end if;
  if old.published_at is not null and (
    old.archived_at is not null or new.is_active or new.archived_at is null
    or (to_jsonb(new) - array['is_active','archived_at'])
       <> (to_jsonb(old) - array['is_active','archived_at'])
  ) then
    raise exception 'Crie uma revisão em vez de editar uma ficha publicada' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger guard_workout before update or delete on public.workouts
for each row execute function training_private.guard_workout();

create function training_private.guard_workout_content()
returns trigger language plpgsql set search_path = '' as $$
declare
  record_owner uuid;
  parent_workout uuid;
  publication timestamptz;
  library_item record;
begin
  if tg_op = 'DELETE' then
    record_owner := old.trainer_id;
  else
    record_owner := new.trainer_id;
  end if;
  if tg_table_name = 'workout_days' then
    if tg_op = 'DELETE' then
      parent_workout := old.workout_id;
    else
      parent_workout := new.workout_id;
    end if;
  else
    if tg_op = 'DELETE' then
      select workout_id into parent_workout from public.workout_days
      where trainer_id = record_owner and id = old.workout_day_id;
    else
      select workout_id into parent_workout from public.workout_days
      where trainer_id = record_owner and id = new.workout_day_id;
    end if;
  end if;
  select published_at into publication from public.workouts
  where trainer_id = record_owner and id = parent_workout for share;
  if publication is not null then
    raise exception 'Conteúdo publicado não pode ser alterado' using errcode = '55000';
  end if;
  if tg_op = 'INSERT' and tg_table_name = 'workout_exercises' then
    if new.exercise_name is null then
      select name, instructions, demo_format, demo_path into library_item
      from public.exercises where trainer_id = record_owner and id = new.exercise_id
        and archived_at is null;
      if not found then
        raise exception 'Exercício indisponível para esta ficha' using errcode = '23503';
      end if;
      new.exercise_name := library_item.name;
      new.exercise_instructions := library_item.instructions;
      new.demo_format := library_item.demo_format;
      new.demo_path := library_item.demo_path;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger guard_workout_days before insert or update or delete on public.workout_days
for each row execute function training_private.guard_workout_content();
create trigger guard_workout_exercises before insert or update or delete on public.workout_exercises
for each row execute function training_private.guard_workout_content();

create function public.duplicate_workout(source_id uuid)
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
       instructions, exercise_name, exercise_instructions, demo_format, demo_path)
    select owner_id, day_id, exercise_id, position, sets, reps_min, reps_max, rest_seconds,
      instructions, exercise_name, exercise_instructions, demo_format, demo_path
    from public.workout_exercises where trainer_id = owner_id and workout_day_id = original_day.id;
  end loop;
  return draft_id;
end;
$$;

create function public.publish_workout(draft_id uuid, expected_active_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  destination_student uuid;
  previous_id uuid;
  publication_time timestamptz;
begin
  select student_id into destination_student from public.workouts
  where id = draft_id and trainer_id = owner_id and published_at is null;
  if not found then raise exception 'Rascunho indisponível' using errcode = '42501'; end if;
  perform 1 from public.students where id = destination_student and trainer_id = owner_id
    and archived_at is null for update;
  if not found then raise exception 'Aluno indisponível' using errcode = '42501'; end if;
  perform 1 from public.workouts where id = draft_id and trainer_id = owner_id
    and published_at is null for update;
  if not found then raise exception 'O rascunho já foi publicado' using errcode = '40001'; end if;
  select id into previous_id from public.workouts where trainer_id = owner_id
    and student_id = destination_student and is_active;
  if previous_id is distinct from expected_active_id then
    raise exception 'A ficha ativa mudou. Atualize antes de publicar.' using errcode = '40001';
  end if;
  publication_time := clock_timestamp();
  update public.workouts set is_active = false, archived_at = publication_time where id = previous_id;
  update public.workouts set is_active = true, published_at = publication_time where id = draft_id;
  return draft_id;
end;
$$;

revoke all on function training_private.guard_workout(), training_private.guard_workout_content() from public, anon, authenticated, service_role;
revoke all on function public.duplicate_workout(uuid), public.publish_workout(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.duplicate_workout(uuid), public.publish_workout(uuid, uuid) to authenticated;

revoke insert, update (revoked_at) on training_private.authorized_devices from service_role;

create function public.replace_authorized_device(
  access_id uuid, verified_trainer_user_id uuid, expected_device_id uuid, new_digest bytea
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  previous_id uuid;
  replacement_id uuid;
begin
  if new_digest is not null and octet_length(new_digest) <> 32 then
    raise exception 'Digest inválido' using errcode = '22023';
  end if;
  perform 1 from public.student_access as access
  join public.trainers as trainer on trainer.id = access.trainer_id
  join public.students as student on student.id = access.student_id
  where access.id = access_id and trainer.auth_user_id = verified_trainer_user_id
    and trainer.archived_at is null and student.archived_at is null
    for update of access;
  if not found then raise exception 'Acesso indisponível' using errcode = '42501'; end if;
  select id into previous_id from training_private.authorized_devices
  where student_access_id = access_id and revoked_at is null;
  if previous_id is distinct from expected_device_id then
    raise exception 'O navegador autorizado mudou' using errcode = '40001';
  end if;
  update training_private.authorized_devices set revoked_at = clock_timestamp() where id = previous_id;
  if new_digest is null then return null; end if;
  insert into training_private.authorized_devices (student_access_id, token_digest)
  values (access_id, new_digest) returning id into replacement_id;
  return replacement_id;
end;
$$;

create function public.read_authorized_workout(access_id uuid, verified_user_id uuid, device_digest bytea)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'studentName', student.first_name, 'workoutId', workout.id, 'title', workout.title, 'goal', workout.goal,
    'brand', (select jsonb_build_object('name', brand.brand_name, 'subtitle', brand.subtitle,
      'trainerName', brand.trainer_display_name, 'logoPath', brand.logo_path,
      'lightPalette', brand.light_palette, 'darkPalette', brand.dark_palette)
      from public.brand_settings as brand where brand.trainer_id = workout.trainer_id),
    'days', coalesce((select jsonb_agg(jsonb_build_object('weekday', day.weekday, 'isRest', day.is_rest,
      'muscleGroup', day.muscle_group, 'exercises', coalesce((
        select jsonb_agg(jsonb_build_object('name', item.exercise_name, 'position', item.position,
          'sets', item.sets, 'repsMin', item.reps_min, 'repsMax', item.reps_max, 'restSeconds', item.rest_seconds,
          'instructions', coalesce(item.instructions, item.exercise_instructions),
          'demoFormat', item.demo_format, 'demoPath', item.demo_path) order by item.position)
        from public.workout_exercises as item where item.workout_day_id = day.id), '[]'::jsonb)
      ) order by day.weekday) from public.workout_days as day where day.workout_id = workout.id), '[]'::jsonb)
  )
  from public.students as student
  join public.workouts as workout on (workout.trainer_id, workout.student_id) = (student.trainer_id, student.id)
  where student.id = public.resolve_student_access(access_id, verified_user_id, device_digest)
    and workout.is_active;
$$;
revoke all on function public.replace_authorized_device(uuid, uuid, uuid, bytea),
  public.read_authorized_workout(uuid, uuid, bytea) from public, anon, authenticated, service_role;
grant execute on function public.replace_authorized_device(uuid, uuid, uuid, bytea),
  public.read_authorized_workout(uuid, uuid, bytea) to service_role;
