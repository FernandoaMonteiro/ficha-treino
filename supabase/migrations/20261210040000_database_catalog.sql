begin;

alter table public.exercises
  add column catalog_code text check (catalog_code ~ '^BR-[0-9]{3}$'),
  add column muscle_group text,
  add column synonyms text[] not null default '{}',
  add constraint exercise_catalog_group check (catalog_code is null or muscle_group is not null),
  add constraint exercise_catalog_code unique (trainer_id,catalog_code);

create function public.retire_library_exercise(exercise_key uuid, expected_update timestamptz)
returns void language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
begin
  if owner_id is null then raise exception 'Acesso indisponível' using errcode='42501'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text,20261210));
  update public.exercises set is_reusable=false
  where id=exercise_key and trainer_id=owner_id and is_reusable and archived_at is null and updated_at=expected_update;
  if not found then raise exception 'Exercício indisponível ou desatualizado' using errcode='40001'; end if;
end;
$$;

revoke all on function public.retire_library_exercise(uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.retire_library_exercise(uuid,timestamptz) to authenticated;

commit;
