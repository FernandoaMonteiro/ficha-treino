-- Vincula a reserva ao mesmo e-mail e sujeito Google na transação de consumo.
create function public.redeem_student_google_invitation(
  code bytea, actor uuid, browser bytea, mailbox text, subject text
)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  invite training_private.student_invitations%rowtype;
begin
  select i.* into invite from training_private.student_invitations i
    where i.token_digest=code and i.student_id is not null;
  if not found then return null; end if;

  -- Ordem igual à de redeem_student_invitation e do cancelamento.
  perform 1 from public.students s where (s.trainer_id,s.id)=(invite.trainer_id,invite.student_id) for update;
  if not found then return null; end if;
  select i.* into invite from training_private.student_invitations i where i.token_digest=code for update;
  if not found or invite.used_at is not null or invite.canceled_at is not null
    or invite.registration_provider is distinct from 'google'
    or invite.email is distinct from mailbox or invite.oauth_until is null
    or invite.oauth_until<=clock_timestamp() then return null; end if;

  -- A identidade criada pelo Auth deve ser a mesma verificada no retorno.
  if not exists (
    select 1 from auth.users u join auth.identities x on x.user_id=u.id
    where u.id=actor and u.email_confirmed_at is not null and lower(u.email)=mailbox
      and x.provider='google' and x.provider_id=subject
  ) then return null; end if;
  return public.redeem_student_invitation(code,actor,browser);
end;
$$;
revoke all on function public.redeem_student_google_invitation(bytea,uuid,bytea,text,text)
  from public, anon, authenticated;
grant execute on function public.redeem_student_google_invitation(bytea,uuid,bytea,text,text)
  to service_role;
