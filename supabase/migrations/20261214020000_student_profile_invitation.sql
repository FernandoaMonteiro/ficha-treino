begin;

alter table training_private.student_invitations
  alter column email drop not null,
  add column student_id uuid,
  add column valid_until timestamptz,
  add column canceled_at timestamptz,
  add column registration_provider text,
  add foreign key (trainer_id,student_id) references public.students(trainer_id,id),
  add check ((student_id is null)=(valid_until is null)),
  add check (student_id is not null or email is not null),
  add check (registration_provider in ('email','google','apple')),
  add check (valid_until is null or isfinite(valid_until));

create unique index student_invites_one_open_per_student
on training_private.student_invitations(student_id)
where student_id is not null and used_at is null and canceled_at is null;

create function public.register_student_profile(actor uuid, label text, confirm_homonym boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=training_private.backend_trainer_id(actor);
  pupil uuid;
begin
  if owner_id is null then raise exception 'Ação indisponível' using errcode='42501'; end if;
  if label is null or length(btrim(label)) not between 1 and 80 then
    raise exception 'Nome inválido' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||lower(label),223));
  if not coalesce(confirm_homonym,false) and exists(select 1 from public.students s
    where s.trainer_id=owner_id and lower(s.first_name)=lower(label) and s.archived_at is null) then
    return '{"status":"homonym"}'::jsonb;
  end if;
  insert into public.students(trainer_id,first_name) values(owner_id,label) returning id into pupil;
  return jsonb_build_object('status','created','id',pupil);
end;
$$;

create function training_private.student_has_published_sheet(owner_id uuid, pupil uuid)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.workouts w where w.trainer_id=owner_id and w.student_id=pupil
    and w.is_active and w.published_at is not null);
$$;

create function public.issue_student_profile_invitation(actor uuid, pupil uuid, until_at timestamptz, code bytea, signup bytea)
returns jsonb language plpgsql security definer set search_path='' as $$
declare person public.students%rowtype;
  invite training_private.student_invitations%rowtype;
begin
  select s.* into person from public.students s where s.id=pupil and s.trainer_id=training_private.backend_trainer_id(actor)
    and s.archived_at is null for update;
  if not found then return '{"status":"unavailable"}'::jsonb; end if;
  if person.auth_user_id is not null or exists(select 1 from public.student_access a where a.student_id=pupil) then
    return '{"status":"linked"}'::jsonb;
  end if;
  if not training_private.student_has_published_sheet(person.trainer_id,pupil) then return '{"status":"sheet"}'::jsonb; end if;
  if until_at is null or not isfinite(until_at) or until_at<=clock_timestamp() then return '{"status":"date"}'::jsonb; end if;
  perform pg_advisory_xact_lock(hashtextextended(person.trainer_id::text,221));
  if (select count(*) from training_private.student_invitations i where i.trainer_id=person.trainer_id
      and i.created_at>clock_timestamp()-interval '1 hour')>=30 then return '{"status":"rate"}'::jsonb; end if;
  update training_private.student_invitations i set canceled_at=clock_timestamp()
    where i.student_id=pupil and i.used_at is null and i.canceled_at is null
      and least(i.valid_until,i.expires_at)<=clock_timestamp();
  if exists(select 1 from training_private.student_invitations i where i.student_id=pupil
    and i.used_at is null and i.canceled_at is null) then return '{"status":"existing"}'::jsonb; end if;
  insert into training_private.student_invitations(trainer_id,student_id,name,valid_until,token_digest,signup_digest)
    values(person.trainer_id,pupil,person.first_name,until_at,code,signup) returning * into invite;
  return jsonb_build_object('status','created','id',invite.id,'expiresAt',invite.expires_at,'validUntil',invite.valid_until,'name',person.first_name);
end;
$$;

create function public.cancel_student_profile_invitation(actor uuid, pupil uuid, invite_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.students s where s.id=pupil and s.trainer_id=training_private.backend_trainer_id(actor) for update;
  if not found then return false; end if;
  update training_private.student_invitations i set canceled_at=clock_timestamp(), oauth_until=null
    where i.id=invite_id and i.student_id=pupil and i.canceled_at is null and i.used_at is null;
  return found;
end;
$$;

create function public.student_profile_invitation(code bytea)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('name',s.first_name,'expiresAt',i.expires_at)
  from training_private.student_invitations i join public.students s on (s.trainer_id,s.id)=(i.trainer_id,i.student_id)
  join public.trainers t on t.id=i.trainer_id
  where i.token_digest=code and i.used_at is null and i.canceled_at is null
    and least(i.valid_until,i.expires_at)>statement_timestamp() and s.auth_user_id is null and s.archived_at is null
    and t.archived_at is null and t.auth_user_id is not null
    and training_private.student_has_published_sheet(i.trainer_id,i.student_id);
$$;

create function public.prepare_student_profile_invitation(code bytea, mailbox text, method text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if mailbox is null or mailbox='' or method not in ('email','google','apple') then return false; end if;
  update training_private.student_invitations i
    set email=mailbox, registration_provider=method, oauth_until=least(i.expires_at,i.valid_until,clock_timestamp()+
      case when method='email' then interval '30 minutes' else interval '10 minutes' end)
    where i.token_digest=code and i.used_at is null and i.canceled_at is null
      and (i.email=mailbox or i.email is null or i.oauth_until<=clock_timestamp())
      and public.student_profile_invitation(code) is not null;
  return found;
end;
$$;

create or replace function public.prepare_student_invitation(code bytea, allow_oauth boolean)
returns text language plpgsql security definer set search_path='' as $$
declare mailbox text;
begin
  if allow_oauth then
    update training_private.student_invitations i set oauth_until=least(i.expires_at,clock_timestamp()+interval '10 minutes')
    from public.trainers t where t.id=i.trainer_id and t.archived_at is null and t.auth_user_id is not null
      and i.student_id is null and i.token_digest=code and i.used_at is null and i.expires_at>clock_timestamp()
    returning i.email into mailbox;
  else
    select i.email into mailbox from training_private.student_invitations i join public.trainers t on t.id=i.trainer_id
    where i.student_id is null and i.token_digest=code and i.used_at is null and i.expires_at>clock_timestamp()
      and t.archived_at is null and t.auth_user_id is not null;
  end if;
  return mailbox;
end;
$$;

create or replace function training_private.student_before_signup(event jsonb)
returns jsonb language sql security definer set search_path='' as $$
  select case when exists (
    select 1 from training_private.student_invitations i
    join public.trainers t on t.id=i.trainer_id
    where i.email=lower(event#>>'{user,email}') and i.used_at is null and i.canceled_at is null
      and i.expires_at>clock_timestamp() and t.archived_at is null and t.auth_user_id is not null
      and (
        (i.student_id is null and (
          (event#>>'{user,app_metadata,provider}'='email'
            and i.signup_digest=extensions.digest(event#>>'{user,user_metadata,training_signup}', 'sha256'))
          or (event#>>'{user,app_metadata,provider}'='google' and i.oauth_until>clock_timestamp())))
        or (i.student_id is not null and i.oauth_until>clock_timestamp() and i.valid_until>clock_timestamp()
          and i.registration_provider=event#>>'{user,app_metadata,provider}'
          and (i.registration_provider in ('google','apple')
            or i.signup_digest=extensions.digest(event#>>'{user,user_metadata,training_signup}', 'sha256'))
          and public.student_profile_invitation(i.token_digest) is not null)
      )
  ) then '{}'::jsonb else '{"error":{"http_code":403,"message":"Cadastro indisponível."}}'::jsonb end;
$$;

alter function public.redeem_student_invitation(bytea,uuid,bytea) rename to redeem_student_invitation_legacy;
revoke all on function public.redeem_student_invitation_legacy(bytea,uuid,bytea) from service_role;
create function public.redeem_student_invitation(code bytea, actor uuid, browser bytea)
returns uuid language plpgsql security definer set search_path='' as $$
declare invite training_private.student_invitations%rowtype;
  person public.students%rowtype;
  verified_email text;
  link uuid;
begin
  select i.* into invite from training_private.student_invitations i where i.token_digest=code;
  if not found then return null; end if;
  if invite.student_id is null then return public.redeem_student_invitation_legacy(code,actor,browser); end if;
  select s.* into person from public.students s where (s.trainer_id,s.id)=(invite.trainer_id,invite.student_id) for update;
  if not found or person.auth_user_id is not null or person.archived_at is not null then return null; end if;
  select i.* into invite from training_private.student_invitations i where i.token_digest=code for update;
  if not found or invite.used_at is not null or invite.canceled_at is not null
    or least(invite.valid_until,invite.expires_at)<=clock_timestamp()
    or browser is null or octet_length(browser)<>32 or public.student_profile_invitation(code) is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,222));
  select lower(u.email) into verified_email from auth.users u where u.id=actor and u.email_confirmed_at is not null;
  if verified_email is null or (invite.oauth_until>clock_timestamp() and verified_email is distinct from invite.email)
    or exists(select 1 from public.trainers t where t.auth_user_id=actor)
    or exists(select 1 from public.students s where s.auth_user_id=actor)
    or exists(select 1 from public.student_access a where a.student_id=person.id) then return null; end if;
  update public.students set auth_user_id=actor where id=person.id;
  insert into public.student_access(trainer_id,student_id,expires_at)
    values(person.trainer_id,person.id,invite.valid_until) returning id into link;
  insert into training_private.authorized_devices(student_access_id,token_digest) values(link,browser);
  update training_private.student_invitations set used_at=clock_timestamp(),access_id=link,decision='accepted',
    email=verified_email,oauth_until=null where id=invite.id;
  return link;
end;
$$;

create function public.admin_student_profile(actor uuid, pupil uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',s.id,'name',s.first_name,'published',
      training_private.student_has_published_sheet(s.trainer_id,s.id),
    'linked',s.auth_user_id is not null, 'email',u.email, 'lastSignIn',u.last_sign_in_at,
    'providers',coalesce((select jsonb_agg(distinct x.provider) from auth.identities x where x.user_id=u.id),'[]'::jsonb),
    'state',case when legacy.decision is not null and legacy.decision<>'accepted' then legacy.decision
      when a.id is not null then training_private.student_access_state(a,null)
      when outstanding.id is not null then 'invited' else 'unlinked' end,
    'access',public.student_access_summary(actor,a.id),
    'invite',case when outstanding.id is not null then jsonb_build_object('id',outstanding.id,
       'expiresAt',outstanding.expires_at,'validUntil',outstanding.valid_until) end,
    'legacyPending',case when legacy.decision='pending' then legacy.id end,
    'legacy',s.auth_user_id is not null and (legacy.id is not null or paired.id is null),
    'browserRequest',case when requested.id is not null then jsonb_build_object('id',requested.id,'expiresAt',requested.expires_at) end)
  from public.students s
  left join auth.users u on u.id=s.auth_user_id
  left join public.student_access a on (a.trainer_id,a.student_id)=(s.trainer_id,s.id)
  left join training_private.student_invitations legacy on legacy.access_id=a.id and legacy.student_id is null
  left join training_private.student_invitations paired on paired.access_id=a.id and paired.student_id is not null
  left join training_private.student_browser_requests requested on requested.access_id=a.id and requested.expires_at>statement_timestamp()
  left join training_private.student_invitations outstanding on outstanding.student_id=s.id and outstanding.used_at is null
    and outstanding.canceled_at is null and least(outstanding.expires_at,outstanding.valid_until)>statement_timestamp()
  where s.id=pupil and s.trainer_id=training_private.backend_trainer_id(actor) and s.archived_at is null;
$$;

revoke all on function training_private.student_has_published_sheet(uuid,uuid),
  public.register_student_profile(uuid,text,boolean), public.issue_student_profile_invitation(uuid,uuid,timestamptz,bytea,bytea),
  public.cancel_student_profile_invitation(uuid,uuid,uuid), public.student_profile_invitation(bytea),
  public.prepare_student_profile_invitation(bytea,text,text), public.redeem_student_invitation(bytea,uuid,bytea),
  public.admin_student_profile(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.register_student_profile(uuid,text,boolean),
  public.issue_student_profile_invitation(uuid,uuid,timestamptz,bytea,bytea), public.cancel_student_profile_invitation(uuid,uuid,uuid),
  public.student_profile_invitation(bytea), public.prepare_student_profile_invitation(bytea,text,text),
  public.redeem_student_invitation(bytea,uuid,bytea), public.admin_student_profile(uuid,uuid) to service_role;

commit;
