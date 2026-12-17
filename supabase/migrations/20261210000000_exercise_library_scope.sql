begin;

alter table public.exercises add column is_reusable boolean not null default true;

alter function public.save_workout_draft(uuid,uuid,timestamptz,text,text,jsonb)
  rename to save_workout_draft_core;
revoke all on function public.save_workout_draft_core(uuid,uuid,timestamptz,text,text,jsonb)
  from public, anon, authenticated, service_role;

create function public.save_workout_draft(target uuid, learner uuid, expected_update timestamptz,
  draft_title text, draft_goal text, days jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  day jsonb;
  item jsonb;
  entry jsonb;
  media jsonb;
  item_list jsonb;
  resolved jsonb := '[]';
  key uuid;
  label text;
  notes text;
  reusable boolean;
begin
  if owner_id is null then raise exception 'Acesso indisponível' using errcode='42501'; end if;
  if not exists(select 1 from public.students where id=learner and trainer_id=owner_id and archived_at is null) then
    raise exception 'Aluno indisponível' using errcode='42501';
  end if;
  if jsonb_typeof(days) is distinct from 'array' or jsonb_array_length(days)>7 then
    raise exception 'Dias inválidos' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(owner_id::text, 20261210));
  for day in select value from jsonb_array_elements(days) loop
    if jsonb_typeof(day->'items') is distinct from 'array' or jsonb_array_length(day->'items')>40 then
      raise exception 'Itens inválidos' using errcode='22023';
    end if;
    item_list := '[]';
    for item in select value from jsonb_array_elements(day->'items') loop
      entry := item->'newExercise';
      if entry is not null then
        label := btrim(entry->>'name');
        notes := nullif(btrim(entry->>'notes'),'');
        media := entry->'media';
        reusable := (entry->>'reusable')::boolean;
        if label is null or reusable is null or jsonb_typeof(media) is distinct from 'array'
          or jsonb_array_length(media)>1 then
          raise exception 'Exercício inválido' using errcode='22023';
        end if;
        if exists(select 1 from jsonb_array_elements(media) object
          where object->>'path' is null or split_part(object->>'path','/',1)<>owner_id::text) then
          raise exception 'Demonstração indisponível' using errcode='42501';
        end if;
        key := null;
        if reusable then
          select e.id into key from public.exercises e
          where e.trainer_id=owner_id and e.is_reusable and e.archived_at is null
            and lower(e.name)=lower(label) and e.instructions is not distinct from notes
            and coalesce((select jsonb_agg(jsonb_build_object(
              'path',d.object_path,'format',d.format,'title',d.title,'description',d.description) order by d.position)
              from public.exercise_demonstrations d where d.trainer_id=owner_id and d.exercise_id=e.id),'[]'::jsonb)=media
          order by e.created_at,e.id limit 1;
        end if;
        if key is null then
          key := public.save_library_exercise(null,label,notes,media);
          if not reusable then update public.exercises set is_reusable=false where id=key and trainer_id=owner_id; end if;
        end if;
        item := (item-'newExercise') || jsonb_build_object('exerciseId',key);
      end if;
      item_list := item_list || jsonb_build_array(item);
    end loop;
    resolved := resolved || jsonb_build_array(jsonb_set(day,'{items}',item_list));
  end loop;
  return public.save_workout_draft_core(target,learner,expected_update,draft_title,draft_goal,resolved);
end;
$$;

revoke all on function public.save_workout_draft(uuid,uuid,timestamptz,text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_workout_draft(uuid,uuid,timestamptz,text,text,jsonb) to authenticated;

commit;
