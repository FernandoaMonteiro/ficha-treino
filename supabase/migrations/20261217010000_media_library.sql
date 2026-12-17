create table public.media_library (
  trainer_id uuid not null references public.trainers(id),
  source_name text not null,
  title text not null,
  muscle_group text,
  original_id text,
  source_terms text,
  credit text,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer not null check (bytes between 1 and 10485760),
  format text not null check (format in ('gif','mp4')),
  object_path text not null,
  primary key (trainer_id,source_name),
  check (object_path ~ ('^'||trainer_id::text||'/[a-f0-9-]{36}\.'||format||'$'))
);
create index media_library_object on public.media_library(trainer_id,object_path);
alter table public.media_library enable row level security;
revoke all on public.media_library from public,anon,authenticated;
grant select (trainer_id,title,muscle_group,original_id,source_terms,credit,format,object_path) on public.media_library to authenticated;
create policy media_library_owner on public.media_library for select to authenticated
  using (trainer_id=(select training_private.current_trainer_id()));

create table training_private.media_library_import_decisions (
  trainer_id uuid not null references public.trainers(id),
  catalog_code text not null,
  associated boolean not null,
  primary key (trainer_id,catalog_code)
);
alter table training_private.media_library_import_decisions enable row level security;
revoke all on training_private.media_library_import_decisions from public,anon,authenticated,service_role;

create function public.admin_media_page(search_text text, muscle text, page_offset integer)
returns jsonb language sql stable security invoker set search_path='' as $$
  with entries as (
    select object_path as path,format,title,muscle_group,original_id,source_terms,credit,0 as priority
    from public.media_library
    union all
    select d.object_path,d.format,coalesce(nullif(d.title,''),e.name),e.muscle_group,null,e.name,null,1
    from public.exercise_demonstrations d
    join public.exercises e on (d.trainer_id,d.exercise_id)=(e.trainer_id,e.id)
    where e.archived_at is null
      and not exists(select 1 from public.media_library m where m.trainer_id=d.trainer_id and m.object_path=d.object_path)
  ), matches as (
    select distinct on (path) path,format,title,muscle_group,credit
    from entries
    where (muscle is null or muscle_group=muscle)
      and not exists (
        select 1 from regexp_split_to_table(
          translate(lower(left(btrim(coalesce(search_text,'')),100)),
            'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'), '[[:space:]]+'
        ) as term
        where strpos(translate(lower(concat_ws(' ',title,original_id,source_terms,muscle_group)),
          'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'),term)=0
      )
    order by path,priority,title,muscle_group nulls last
  ), page as (
    select * from matches order by title,path limit 12 offset greatest(0,coalesce(page_offset,0))
  )
  select jsonb_build_object(
    'count',(select count(*) from matches),
    'groups',coalesce((select jsonb_agg(muscle_group order by muscle_group)
      from (select distinct muscle_group from entries where muscle_group is not null) groups),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(to_jsonb(page) order by title,path) from page),'[]'::jsonb)
  );
$$;
revoke all on function public.admin_media_page(text,text,integer) from public,anon;
grant execute on function public.admin_media_page(text,text,integer) to authenticated;
