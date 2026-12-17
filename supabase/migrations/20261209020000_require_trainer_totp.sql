-- O backend provisionará a conta Auth e o vínculo do aluno. O navegador só edita perfis existentes.
revoke insert (trainer_id, first_name) on public.students from authenticated;

-- A sessão autenticada de um treinador só autoriza operações após TOTP.
create or replace function training_private.current_trainer_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select trainer.id
  from public.trainers as trainer
  where trainer.auth_user_id = (select auth.uid())
    and trainer.archived_at is null
    and (select auth.jwt()) ->> 'aal' = 'aal2'
    and (select auth.jwt()) -> 'amr' @> '[{"method":"totp"}]'::jsonb
    and exists (
      select 1 from auth.mfa_factors as factor
      where factor.user_id = trainer.auth_user_id
        and factor.factor_type = 'totp' and factor.status = 'verified'
    );
$$;

-- O cadastro inicial precisa saber se a conta é elegível, sem expor a tabela sob AAL1.
create function public.admin_access_status()
returns text language sql stable security definer set search_path = '' as $$
  select case
    when not exists (
      select 1 from public.trainers
      where auth_user_id = (select auth.uid()) and archived_at is null
    ) then 'denied'
    when (select training_private.current_trainer_id()) is not null then 'authorized'
    when exists (
      select 1 from auth.mfa_factors
      where user_id = (select auth.uid()) and factor_type = 'totp' and status = 'verified'
    ) then 'factor-required'
    else 'enrollment-required'
  end;
$$;
revoke all on function public.admin_access_status() from public, anon, authenticated, service_role;
grant execute on function public.admin_access_status() to authenticated;

-- Protege também chamadas diretas ao Auth. A recuperação exige arquivar o perfil antes.
create function training_private.keep_trainer_totp()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id = old.user_id and new.factor_type = old.factor_type and new.status = old.status then
      return new;
    end if;
  end if;
  if old.factor_type = 'totp' and old.status = 'verified' then
    perform pg_advisory_xact_lock(hashtextextended('training:trainer-totp:' || old.user_id::text, 0));
    if exists (select 1 from auth.users where id = old.user_id)
      and exists (
        select 1 from public.trainers where auth_user_id = old.user_id and archived_at is null
      ) and not exists (
        select 1 from auth.mfa_factors
        where user_id = old.user_id and id <> old.id
          and factor_type = 'totp' and status = 'verified'
      ) then
      raise exception 'O último TOTP de um treinador ativo não pode ser removido'
        using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function training_private.keep_trainer_totp() from public, anon, authenticated, service_role;
create trigger keep_trainer_totp before delete or update of user_id, factor_type, status on auth.mfa_factors
for each row execute function training_private.keep_trainer_totp();
