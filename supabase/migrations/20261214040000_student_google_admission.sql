-- O BFF chama após confirmar a identidade com o Google por canal de servidor.
create function public.student_google_admission(code bytea, mailbox text, subject text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  existing uuid;
begin
  if mailbox is null or mailbox<>lower(mailbox) or subject is null or subject='' then return false; end if;
  select u.id into existing from auth.users u where lower(u.email)=mailbox and not u.is_sso_user;
  if existing is not null then
    if exists(select 1 from public.trainers where auth_user_id=existing)
      or not exists(select 1 from auth.identities where user_id=existing and provider='google' and provider_id=subject)
      then return false; end if;
    if code is null then
      return exists(select 1 from public.students where auth_user_id=existing and archived_at is null);
    end if;
    if exists(select 1 from public.students where auth_user_id=existing) then return false; end if;
  end if;
  if code is null then return false; end if;
  return public.prepare_student_profile_invitation(code,mailbox,'google');
end;
$$;
revoke all on function public.student_google_admission(bytea,text,text) from public, anon, authenticated;
grant execute on function public.student_google_admission(bytea,text,text) to service_role;
