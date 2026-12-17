create function public.register_library_media(object_key text, content_hash text, file_name text, media_format text)
returns void language plpgsql security definer set search_path='' as $$
declare
  owner_id uuid := training_private.current_trainer_id();
  expected_key text;
  byte_count integer;
begin
  if owner_id is null or content_hash is null or content_hash !~ '^[a-f0-9]{64}$'
    or media_format is null or media_format not in ('gif','mp4')
    or coalesce(length(btrim(file_name)),0) not between 1 and 255 then
    raise exception 'Mídia indisponível' using errcode='42501';
  end if;
  expected_key := owner_id::text||'/'||substr(content_hash,1,8)||'-'||substr(content_hash,9,4)||'-'||
    substr(content_hash,13,4)||'-'||substr(content_hash,17,4)||'-'||substr(content_hash,21,12)||'.'||media_format;
  if object_key is distinct from expected_key then
    raise exception 'Mídia indisponível' using errcode='42501';
  end if;
  select (o.metadata->>'size')::integer into byte_count from storage.objects o
    where o.bucket_id='training-media' and o.name=expected_key
      and o.metadata->>'mimetype'=case media_format when 'gif' then 'image/gif' else 'video/mp4' end;
  if byte_count is null or byte_count not between 1 and 10485760 then
    raise exception 'Mídia indisponível' using errcode='42501';
  end if;
  insert into public.media_library(trainer_id,source_name,title,sha256,bytes,format,object_path)
  select owner_id,'envio:'||content_hash,regexp_replace(btrim(file_name),'\.(gif|mp4)$','','i'),
    content_hash,byte_count,media_format,expected_key
  where not exists(select from public.media_library m where m.trainer_id=owner_id and m.object_path=expected_key)
  on conflict (trainer_id,source_name) do nothing;
end;
$$;
revoke all on function public.register_library_media(text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.register_library_media(text,text,text,text) to authenticated;
