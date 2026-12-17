-- A consulta recebe apenas o digest do convite e fica reservada ao servidor.
create function public.student_invitation_onboarding(code bytea)
returns jsonb language sql stable security definer set search_path='' as $$
  select case
    when i.used_at is not null then jsonb_build_object('state','used')
    when i.canceled_at is not null then jsonb_build_object('state','canceled')
    when least(i.valid_until,i.expires_at)<=statement_timestamp() then jsonb_build_object('state','expired')
    when public.student_profile_invitation(code) is not null then jsonb_build_object(
      'state','valid','name',s.first_name,'expiresAt',i.expires_at,
      'brand',jsonb_build_object('name',b.brand_name,'subtitle',b.subtitle,
        'light_palette',b.light_palette,'dark_palette',b.dark_palette),
      'logo',case when split_part(b.logo_path,'/',1)=s.trainer_id::text
        and split_part(b.logo_path,'/',2) ~ '^[a-f0-9-]{36}\.png$'
        and length(b.logo_path)=77 then b.logo_path end)
    else jsonb_build_object('state','unavailable')
  end
  from training_private.student_invitations i
  join public.students s on (s.trainer_id,s.id)=(i.trainer_id,i.student_id)
  left join public.brand_settings b on b.trainer_id=s.trainer_id
  where i.token_digest=code;
$$;

revoke all on function public.student_invitation_onboarding(bytea) from public, anon, authenticated;
grant execute on function public.student_invitation_onboarding(bytea) to service_role;
