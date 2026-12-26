-- A customer must be able to stop a grant or resolve a pending debit before
-- any bank is disconnected or any receipt is removed. All three operations
-- take the same owner profile lock before creating new work.
create function public.account_deletion_service_blocker(p_user_id uuid)
returns text language sql stable set search_path = '' as $$
  select case
    when public.credit_report_deletion_blocked(p_user_id) then 'credit-session'
    when public.automated_savings_deletion_blocked(p_user_id) then 'savings-pending'
    end
$$;
revoke all on function public.account_deletion_service_blocker(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.preview_account_deletion(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'outcome', coalesce(request.outcome, scope.outcome),
    'blockedReason', case when request.database_completed_at is null then
      coalesce(scope.blocked_reason, public.account_deletion_service_blocker(p_user_id)) end,
    'ownedAccounts', scope.private_accounts,
    'connections', cardinality(scope.item_ids),
    'inProgress', request.user_id is not null
  )
  from public.account_deletion_scope(p_user_id) scope
  left join public.account_deletion_requests request on request.user_id = p_user_id
$$;

-- Preserve the existing household checks, lock order and resumable operation.
-- The old entry point is private, including to the service API.
alter function public.prepare_account_deletion(uuid) rename to prepare_household_deletion;
revoke all on function public.prepare_household_deletion(uuid) from public, anon, authenticated, service_role;

create function public.prepare_account_deletion(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reason text;
begin
  perform 1 from auth.users where id = p_user_id for key share;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;
  perform 1 from public.profiles where id = p_user_id for update;
  reason := public.preview_account_deletion(p_user_id) ->> 'blockedReason';
  if reason is not null then return jsonb_build_object('blockedReason', reason); end if;
  return public.prepare_household_deletion(p_user_id);
end;
$$;
revoke all on function public.prepare_account_deletion(uuid), public.preview_account_deletion(uuid)
  from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid), public.preview_account_deletion(uuid)
  to service_role;

create function public.guard_savings_before_deletion() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.profiles where id = new.user_id for update;
  if public.automated_savings_deletion_blocked(new.user_id) then
    raise exception 'A savings transfer is still being confirmed' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_savings_before_deletion() from public, anon, authenticated, service_role;
create trigger block_unresolved_savings before insert on public.account_deletion_requests
  for each row execute function public.guard_savings_before_deletion();

-- Remove private records with the database, even when the subsequent Auth
-- identity removal has to be retried. Unconfirmed connections never reach here.
create function mintea_credit.clear_deleted_data() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.credit_report_deletion_blocked(new.user_id) then
    raise exception 'Credit cleanup is still pending' using errcode = '55000';
  end if;
  delete from mintea_credit.entries where user_id = new.user_id;
  delete from mintea_credit.reviews where user_id = new.user_id;
  delete from mintea_credit.consents where user_id = new.user_id;
  delete from mintea_credit.testers where user_id = new.user_id;
  return new;
end;
$$;
revoke all on function mintea_credit.clear_deleted_data() from public, anon, authenticated, service_role;
create trigger clear_credit_data after update of database_completed_at on public.account_deletion_requests
  for each row when (old.database_completed_at is null and new.database_completed_at is not null)
  execute function mintea_credit.clear_deleted_data();

-- The processor tables already deny direct client grants. Match the
-- restrictive second-factor policy on all other public financial relations.
do $apply_mfa$
declare
  relation name;
begin
  for relation in select t.relname from pg_catalog.pg_class t
    join pg_catalog.pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relkind in ('r', 'p')
      and starts_with(t.relname, 'automated_savings_')
      and not exists (select 1 from pg_catalog.pg_policy p
        where p.polrelid = t.oid and p.polname = 'financial_mfa_gate' and not p.polpermissive)
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('create policy financial_mfa_gate on public.%I as restrictive for all to authenticated
      using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()))', relation);
  end loop;
end
$apply_mfa$;

notify pgrst, 'reload schema';
