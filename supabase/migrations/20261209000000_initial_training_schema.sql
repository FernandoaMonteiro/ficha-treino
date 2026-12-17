-- A identidade vem de auth.users. O navegador é validado no servidor.
create schema training_private;
revoke all on schema training_private from public, anon, authenticated;
grant usage on schema training_private to service_role;

create function training_private.valid_palette(palette jsonb)
returns boolean language sql immutable strict set search_path = '' as $$
  select jsonb_typeof(palette) = 'object'
    and palette ?& array['background','card','accent','text','muted','onAccent','outline']
    and palette - array['background','card','accent','text','muted','onAccent','outline'] = '{}'::jsonb
    and not exists (
      select 1 from jsonb_each(case when jsonb_typeof(palette) = 'object'
        then palette else '{}'::jsonb end) as color
      where jsonb_typeof(color.value) <> 'string'
        or (color.value #>> '{}') !~ '^#[0-9A-Fa-f]{6}$'
    );
$$;
-- A função de validação é usada pelas restrições ao gravar a marca.
grant usage on schema training_private to authenticated;
revoke all on function training_private.valid_palette(jsonb) from public, anon;
grant execute on function training_private.valid_palette(jsonb) to authenticated, service_role;

create table public.trainers (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.brand_settings (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null unique references public.trainers(id),
  brand_name text not null default 'TRAINING' check (length(btrim(brand_name)) between 1 and 80),
  subtitle text not null default 'Personal Trainer' check (length(btrim(subtitle)) between 1 and 100),
  trainer_display_name text not null check (length(btrim(trainer_display_name)) between 1 and 120),
  logo_path text check (length(btrim(logo_path)) between 1 and 512),
  light_palette jsonb not null default '{"background":"#F1F4EE","card":"#FFFFFF","accent":"#32590D","text":"#172015","muted":"#485546","onAccent":"#FFFFFF","outline":"#657363"}'
    check (training_private.valid_palette(light_palette)),
  dark_palette jsonb not null default '{"background":"#101318","card":"#20252C","accent":"#B6EE65","text":"#FFFFFF","muted":"#B8BEC7","onAccent":"#101318","outline":"#7F8998"}'
    check (training_private.valid_palette(dark_palette)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.students (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  first_name text not null check (length(btrim(first_name)) between 1 and 80),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trainer_id, id)
);

create table public.exercises (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  name text not null check (length(btrim(name)) between 1 and 150),
  instructions text check (length(btrim(instructions)) between 1 and 4000),
  demo_format text check (demo_format in ('gif', 'mp4')),
  demo_path text check (length(btrim(demo_path)) between 1 and 512),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trainer_id, id),
  check ((demo_format is null) = (demo_path is null))
);

create table public.workouts (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  student_id uuid not null,
  title text not null check (length(btrim(title)) between 1 and 150),
  goal text not null check (length(btrim(goal)) between 1 and 150),
  is_active boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trainer_id, id),
  foreign key (trainer_id, student_id) references public.students (trainer_id, id),
  check (not is_active or archived_at is null)
);
create index workouts_student_idx on public.workouts (trainer_id, student_id);
create unique index workouts_one_active_per_student on public.workouts (student_id) where is_active;

create table public.workout_days (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  workout_id uuid not null,
  weekday smallint not null check (weekday between 1 and 7),
  is_rest boolean not null default false,
  muscle_group text check (length(btrim(muscle_group)) between 1 and 150),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trainer_id, id, is_rest),
  unique (trainer_id, workout_id, weekday),
  foreign key (trainer_id, workout_id) references public.workouts (trainer_id, id),
  check (is_rest = (muscle_group is null))
);

create table public.workout_exercises (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  workout_day_id uuid not null,
  exercise_id uuid not null,
  day_is_rest boolean generated always as (false) stored,
  position smallint not null check (position > 0),
  sets smallint not null check (sets > 0),
  reps_min smallint not null check (reps_min > 0),
  reps_max smallint not null check (reps_max >= reps_min),
  rest_seconds integer not null check (rest_seconds >= 0),
  instructions text check (length(btrim(instructions)) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (trainer_id, workout_day_id, position) deferrable initially immediate,
  foreign key (trainer_id, workout_day_id, day_is_rest) references public.workout_days (trainer_id, id, is_rest),
  foreign key (trainer_id, exercise_id) references public.exercises (trainer_id, id)
);
create index workout_exercises_library_idx on public.workout_exercises (trainer_id, exercise_id);

create table public.student_access (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.trainers(id),
  student_id uuid not null unique,
  expires_at timestamptz not null check (isfinite(expires_at)),
  blocked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (trainer_id, student_id) references public.students (trainer_id, id)
);
create index student_access_trainer_idx on public.student_access (trainer_id);

create table training_private.authorized_devices (
  id uuid primary key default gen_random_uuid(),
  student_access_id uuid not null references public.student_access(id),
  token_digest bytea not null unique check (octet_length(token_digest) = 32),
  revoked_at timestamptz check (revoked_at >= created_at),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index authorized_devices_access_idx on training_private.authorized_devices (student_access_id);
create unique index authorized_devices_one_current on training_private.authorized_devices (student_access_id)
  where revoked_at is null;

create function training_private.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := statement_timestamp();
  return new;
end;
$$;
revoke all on function training_private.set_updated_at() from public, anon, authenticated;

-- A conta do treinador só é associada por provisionamento privilegiado.
create function training_private.current_trainer_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.trainers
  where auth_user_id = (select auth.uid()) and archived_at is null;
$$;
revoke all on function training_private.current_trainer_id() from public, anon;
grant execute on function training_private.current_trainer_id() to authenticated;

do $$
declare
  table_name text;
begin
  foreach table_name in array array['trainers','brand_settings','students','exercises',
    'workouts','workout_days','workout_exercises','student_access']
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
    execute format('grant select, insert, update on public.%I to service_role', table_name);
    execute format('create trigger touch_updated_at before update on public.%I
      for each row execute function training_private.set_updated_at()', table_name);
    if table_name = 'trainers' then
      execute 'create policy own_trainer on public.trainers for select to authenticated
        using (id = (select training_private.current_trainer_id()))';
    else
      execute format('create policy trainer_owns_row on public.%I for all to authenticated
        using (trainer_id = (select training_private.current_trainer_id()))
        with check (trainer_id = (select training_private.current_trainer_id()))', table_name);
    end if;
  end loop;
end;
$$;

grant insert (trainer_id, brand_name, subtitle, trainer_display_name, logo_path, light_palette, dark_palette),
  update (brand_name, subtitle, trainer_display_name, logo_path, light_palette, dark_palette)
  on public.brand_settings to authenticated;
grant insert (trainer_id, first_name), update (first_name, archived_at) on public.students to authenticated;
grant insert (trainer_id, name, instructions, demo_format, demo_path),
  update (name, instructions, demo_format, demo_path, archived_at) on public.exercises to authenticated;
grant insert (trainer_id, student_id, title, goal, is_active),
  update (title, goal, is_active, archived_at) on public.workouts to authenticated;
grant insert (trainer_id, workout_id, weekday, is_rest, muscle_group),
  update (weekday, is_rest, muscle_group) on public.workout_days to authenticated;
grant insert (trainer_id, workout_day_id, exercise_id, position, sets, reps_min, reps_max, rest_seconds, instructions),
  update (position, sets, reps_min, reps_max, rest_seconds, instructions)
  on public.workout_exercises to authenticated;
grant insert (trainer_id, student_id, expires_at), update (expires_at, blocked_at)
  on public.student_access to authenticated;

alter table training_private.authorized_devices enable row level security;
revoke all on training_private.authorized_devices from public, anon, authenticated, service_role;
grant select, insert, update (revoked_at) on training_private.authorized_devices to service_role;
create trigger touch_updated_at before update on training_private.authorized_devices
  for each row execute function training_private.set_updated_at();

-- Somente o servidor chama esta função com a identidade Auth já verificada.
-- O link identifica o acesso. O digest comprova a posse do token do navegador.
create function public.resolve_student_access(
  access_id uuid,
  verified_user_id uuid,
  device_digest bytea
)
returns uuid language sql stable security invoker set search_path = '' as $$
  select student.id
  from public.student_access as access
  join public.students as student on student.id = access.student_id
  join public.trainers as trainer on trainer.id = access.trainer_id
  join training_private.authorized_devices as device on device.student_access_id = access.id
  where access.id = access_id
    and student.auth_user_id = verified_user_id
    and student.archived_at is null
    and trainer.archived_at is null
    and trainer.auth_user_id is not null
    and access.blocked_at is null
    and access.expires_at > statement_timestamp()
    and device.revoked_at is null
    and device.token_digest = device_digest;
$$;
revoke all on function public.resolve_student_access(uuid, uuid, bytea) from public, anon, authenticated;
grant execute on function public.resolve_student_access(uuid, uuid, bytea) to service_role;
