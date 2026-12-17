create function public.admin_reusable_media(search_text text, muscle text, page_offset integer)
returns table(path text, format text, title text, muscle_group text)
language sql stable security invoker set search_path='' as $$
  select items.path,items.format,items.title,items.muscle_group
  from (
    select distinct on (d.object_path) d.object_path as path,d.format,
      coalesce(nullif(d.title,''),e.name) as title,e.muscle_group
    from public.exercise_demonstrations d
    join public.exercises e on (e.trainer_id,e.id)=(d.trainer_id,d.exercise_id)
    where e.archived_at is null
      and (muscle is null or e.muscle_group=muscle)
      and pg_catalog.strpos(
        pg_catalog.translate(pg_catalog.lower(pg_catalog.concat_ws(' ',d.title,e.name)),
          'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc'),
        pg_catalog.translate(pg_catalog.lower(pg_catalog.left(pg_catalog.btrim(coalesce(search_text,'')),100)),
          'áàãâäéèêëíìîïóòõôöúùûüç','aaaaaeeeeiiiiooooouuuuc')
      )>0
    order by d.object_path,e.name,e.id
  ) items
  order by items.title,items.path
  limit 13 offset greatest(0,least(coalesce(page_offset,0),12000));
$$;
revoke all on function public.admin_reusable_media(text,text,integer) from public,anon;
grant execute on function public.admin_reusable_media(text,text,integer) to authenticated;
