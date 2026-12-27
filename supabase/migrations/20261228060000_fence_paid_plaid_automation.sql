-- Keep an initial paid opt-in from changing the lane of a Production
-- automation commit that already locked this household.
create function mintea_connect.lock_billing_opt_in_for_automation()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform 1 from public.households h where h.id = new.household_id for no key update nowait;
  return new;
end;
$$;

create trigger connect_automation_lock_billing_opt_in
before insert on mintea_billing.policy
for each row execute function mintea_connect.lock_billing_opt_in_for_automation();

create function mintea_connect.assert_plaid_automation_coverage(p_household_id uuid, p_item_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from mintea_connect.policy p where p.household_id = p_household_id and p.enabled)
    or coalesce(mintea_billing.bank_automation_ends_at(p_household_id, p_item_id) <= clock_timestamp(), true)
    or exists (select 1 from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
      and i.consent_expires_at <= clock_timestamp()) then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
end;
$$;

create function mintea_connect.lock_plaid_automation_commit(p_item_id uuid, p_household_id uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
      and i.plaid_environment = 'production') then return false; end if;

  -- Family changes and enrollment serialize on the parent. Billing delivery
  -- takes the same policy lock before changing paid coverage. Keep both policy
  -- rows ahead of the Item lock, matching Connect's existing writers.
  perform 1 from public.households h where h.id = p_household_id for share;
  perform 1 from mintea_billing.policy p where p.household_id = p_household_id for share;
  if not found then return false; end if;
  perform 1 from mintea_connect.policy p where p.household_id = p_household_id for share;

  -- A payer's profile or membership can move independently of the Item's
  -- owner. Do not wait on these rows behind the policy lock because billing
  -- delivery can acquire the payer rows first.
  perform 1 from mintea_billing.subjects subject
    join public.profiles profile on profile.id = subject.payer_id and profile.household_id = subject.household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = subject.household_id
    where subject.household_id = p_household_id
    order by subject.id for share of subject, profile, member nowait;

  perform 1 from mintea_billing.legacy_automation_items grant_item
    join public.profiles profile on profile.id = grant_item.owner_id and profile.household_id = grant_item.household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = grant_item.household_id
      and member.membership_token = grant_item.membership_token
    where grant_item.household_id = p_household_id and grant_item.item_id = p_item_id
    for share of profile, member nowait;

  perform 1 from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
    and i.disconnect_requested_at is null and i.status <> 'revoked' for update;
  if not found then return false; end if;
  perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id);
  return true;
end;
$$;

-- Wrap the existing worker signatures, including the entry points used
-- before the history and cached coverage receipts were added.
alter function public.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])
  set schema mintea_connect;
alter function public.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb) set schema mintea_connect;
alter function public.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text,timestamptz) set schema mintea_connect;

create function public.apply_reviewed_plaid_transaction_sync(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
declare
  managed boolean := mintea_connect.lock_plaid_automation_commit(p_item_id, p_household_id);
  result record;
begin
  select * into strict result from mintea_connect.apply_reviewed_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed);
  if managed then perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id); end if;
  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported, result.review_required;
end;
$$;

create or replace function public.apply_reviewed_plaid_transaction_sync_with_history(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[], p_initial_history_complete boolean
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
declare result record;
begin
  select * into strict result from public.apply_reviewed_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed);
  if result.applied and p_initial_history_complete is true then
    update public.plaid_items set initial_history_complete = true
      where id = p_item_id and household_id = p_household_id and not initial_history_complete;
    if mintea_billing.is_managed(p_household_id) and exists (select 1 from public.plaid_items i
        where i.id = p_item_id and i.household_id = p_household_id and i.plaid_environment = 'production') then
      perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id);
    end if;
  end if;
  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported, result.review_required;
end;
$$;

create function public.apply_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_realtime boolean, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer)
language plpgsql security definer set search_path = '' as $$
declare
  managed boolean := false;
  result record;
begin
  -- The explicitly claimed current-balance action owns its lease, coverage
  -- and final receipt in finish_connect_balance.
  if p_realtime is false then
    managed := mintea_connect.lock_plaid_automation_commit(p_item_id, p_household_id);
  end if;
  select * into strict result from mintea_connect.apply_plaid_balance_observation(
    p_item_id, p_household_id, p_started_at, p_realtime, p_accounts);
  if managed then perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id); end if;
  return query select result.applied, result.accounts_updated;
end;
$$;

create function public.finish_plaid_setup(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_accounts jsonb,
  p_institution_id text, p_institution_name text, p_institution_logo text,
  p_expected_updated_at timestamptz
)
returns table (accounts_linked integer, accounts_imported integer, setup_pending boolean, institution_name text)
language plpgsql security definer set search_path = '' as $$
declare
  managed boolean := mintea_connect.lock_plaid_automation_commit(p_item_id, p_household_id);
  result record;
begin
  select * into strict result from mintea_connect.finish_plaid_setup(p_item_id, p_household_id, p_owner_id, p_accounts,
    p_institution_id, p_institution_name, p_institution_logo, p_expected_updated_at);
  if managed then perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id); end if;
  return query select result.accounts_linked, result.accounts_imported, result.setup_pending, result.institution_name;
end;
$$;

revoke all on function mintea_connect.lock_billing_opt_in_for_automation(), mintea_connect.assert_plaid_automation_coverage(uuid,uuid),
  mintea_connect.lock_plaid_automation_commit(uuid,uuid),
  mintea_connect.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[]),
  mintea_connect.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb),
  mintea_connect.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text,timestamptz)
  from public, anon, authenticated, service_role;

revoke all on function public.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[]),
  public.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb),
  public.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[]),
  public.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb),
  public.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text,timestamptz) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228060000', revision = null
    where singleton and contract = '20261228050000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
