begin;

create function training_private.admin_auth_session_live()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions as session
    where session.id = case when (select auth.jwt()->>'session_id')
      ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      then (select (auth.jwt()->>'session_id')::uuid) end
      and session.user_id = (select auth.uid())
      and (session.not_after is null or session.not_after > statement_timestamp())
  );
$$;
revoke all on function training_private.admin_auth_session_live() from public, anon, authenticated, service_role;

create or replace function training_private.current_trainer_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select trainer.id
  from public.trainers as trainer
  where trainer.auth_user_id = (select auth.uid())
    and trainer.archived_at is null
    and (select training_private.admin_auth_session_live())
    and (select auth.jwt()) ->> 'aal' = 'aal2'
    and (select auth.jwt()) -> 'amr' @> '[{"method":"totp"}]'::jsonb
    and exists (
      select 1 from auth.mfa_factors as factor
      where factor.user_id = trainer.auth_user_id
        and factor.factor_type = 'totp' and factor.status = 'verified'
    );
$$;

commit;
