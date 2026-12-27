-- A narrowly scoped departure. The advisory key belongs to one household,
-- and financial writers take its shared side at the actual row operation.
create table public.family_exit_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  revision text not null,
  source_household_id uuid not null,
  personal_household_id uuid not null,
  primary key (user_id, revision)
);
alter table public.family_exit_receipts enable row level security;
revoke all on public.family_exit_receipts from public, anon, authenticated;

create function public.guard_family_exit_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_row jsonb;
  new_row jsonb;
  entry jsonb;
  scope uuid;
  actor uuid := auth.uid();
  subject uuid;
  reader uuid;
begin
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;

  -- Provider completions for previously recorded work and an intentional
  -- revocation do not create new access or start a delivery.
  if tg_table_name in ('notification_deliveries', 'native_push_deliveries') then
    if tg_op = 'DELETE' or new_row->>'status' in ('suppressed', 'sent', 'delivered') then
      if tg_op = 'DELETE' then return old; else return new; end if;
    end if;
    actor := null;
  end if;
  if tg_table_name = 'notifications' then actor := null; end if;
  if tg_table_name = 'native_push_devices' and tg_op = 'UPDATE'
    and new_row->>'revoked_at' is not null and new_row->>'token' is null then return new; end if;

  foreach entry in array array[old_row, new_row] loop
    if entry is null or (entry = old_row and entry = new_row and scope is not null) then continue; end if;
    if tg_nargs = 0 then
      scope := (entry->>'household_id')::uuid;
    else
      execute tg_argv[0] into scope using (entry->>tg_argv[1])::uuid;
    end if;
    if scope is null then continue; end if;

    if not pg_try_advisory_xact_lock_shared(hashtextextended('family exit:' || scope::text, 0)) then
      raise exception 'Family access is changing. Try again shortly.' using errcode = '40001';
    end if;

    subject := coalesce(
      entry->>'owner_user_id', entry->>'user_id', entry->>'recipient_user_id', entry->>'creator_id',
      entry->>'publisher_id', entry->>'editor_id', entry->>'reviewer_id', entry->>'member_user_id',
      entry->>'reviewer_user_id'
    )::uuid;
    if tg_table_name = 'native_push_deliveries' then
      select device.user_id into subject from public.native_push_devices device where device.id = (entry->>'device_id')::uuid;
    end if;

    for reader in select distinct value from unnest(array[actor, subject]) as candidate(value) where value is not null loop
      -- The locking read also prevents a repeatable-read transaction from
      -- writing with a membership deleted after its snapshot was established.
      perform 1 from public.household_members member
       where member.household_id = scope and member.user_id = reader for key share;
      if not found and exists (
        select 1 from public.family_exit_receipts receipt
         where receipt.user_id = reader and receipt.source_household_id = scope
      ) then
        raise exception 'Your Family access changed. Refresh and try again.' using errcode = '42501';
      end if;
    end loop;
  end loop;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.guard_family_exit_write() from public, anon, authenticated;

-- Membership and profile writes already lock the same concrete rows as
-- invitation acceptance and deletion. Between them the household row locks
-- role changes and settings. Data rows use the per-household advisory fence.
do $$
declare
  item record;
begin
  for item in
    select relation.relname as name from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    join pg_attribute attr on attr.attrelid = relation.oid and attr.attname = 'household_id' and not attr.attisdropped
    where namespace.nspname = 'public' and relation.relkind = 'r'
      and relation.relname not in ('profiles', 'household_members')
  loop
    execute format('create trigger guard_family_exit before insert or update or delete on public.%I
      for each row execute function public.guard_family_exit_write()', item.name);
  end loop;

  for item in select * from (values
    ('account_alert_rules', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('investment_cash_flows', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('investment_disposals', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('investment_holdings', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('investment_holding_import_receipts', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('ledger_merchant_undos', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('transaction_category_corrections', 'account_id', 'select household_id from public.accounts where id = $1'),
    ('investment_holding_prices', 'holding_id', 'select account.household_id from public.investment_holdings holding join public.accounts account on account.id = holding.account_id where holding.id = $1'),
    ('investment_open_lot_journals', 'holding_id', 'select account.household_id from public.investment_holdings holding join public.accounts account on account.id = holding.account_id where holding.id = $1'),
    ('budget_irregular_target_months', 'target_id', 'select household_id from public.budget_irregular_targets where id = $1'),
    ('family_savings_goal_members', 'goal_id', 'select household_id from public.family_savings_goals where id = $1'),
    ('family_savings_goal_contributions', 'goal_id', 'select household_id from public.family_savings_goals where id = $1'),
    ('savings_goal_account_links', 'goal_id', 'select household_id from public.savings_goals where id = $1'),
    ('savings_goal_contributions', 'goal_id', 'select household_id from public.savings_goals where id = $1'),
    ('savings_goal_transfer_receipts', 'goal_id', 'select household_id from public.savings_goals where id = $1'),
    ('savings_contribution_plans', 'goal_id', 'select household_id from public.savings_goals where id = $1'),
    ('savings_contribution_plan_entries', 'goal_id', 'select household_id from public.savings_goals where id = $1'),
    ('recurring_bill_occurrences', 'bill_id', 'select household_id from public.recurring_bill_plans where id = $1'),
    ('receipt_upload_requests', 'receipt_id', 'select household_id from public.transaction_receipts where id = $1'),
    ('transaction_rule_tag_removals', 'transaction_id', 'select household_id from public.transactions where id = $1'),
    ('notification_deliveries', 'notification_id', 'select household_id from public.notifications where id = $1'),
    ('native_push_deliveries', 'device_id', 'select household_id from public.native_push_devices where id = $1')
  ) as child(name, parent_column, lookup)
  loop
    execute format('create trigger guard_family_exit before insert or update or delete on public.%I
      for each row execute function public.guard_family_exit_write(%L, %L)', item.name, item.lookup, item.parent_column);
  end loop;
end;
$$;

-- The inventory remains useful for affected members who cannot leave. The
-- additional blockers include historical records and dependencies whose
-- removal would otherwise cascade or invalidate somebody else's history.
create function public.preview_family_exit(p_household_id uuid)
returns table (
  status text, revision text, blockers text[],
  currency text, timezone text, pending_alerts bigint, device_registrations bigint
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  family public.households%rowtype;
  membership public.household_members%rowtype;
  inventory record;
  roster jsonb;
begin
  select * into strict inventory from public.read_family_separation_review(p_household_id);
  select * into strict family from public.households where id = p_household_id;
  select * into strict membership from public.household_members member
    where member.household_id = p_household_id and member.user_id = reader;

  if (select count(*) from public.household_members member where member.user_id = reader) <> 1 then
    raise exception 'Could not verify a single current Family membership.' using errcode = '42501';
  end if;

  blockers := array_remove(array[
    case when membership.role <> 'member' then 'owner' end,
    case when not exists (select 1 from public.household_members member where member.household_id = p_household_id
      and member.user_id <> reader and member.role = 'owner') then 'continuity' end,
    case when greatest(inventory.active_accounts, inventory.hidden_accounts, inventory.removed_accounts, inventory.merged_accounts,
      inventory.owned_transfer_entries, inventory.investment_sales) > 0 then 'accounts' end,
    case when greatest(inventory.bank_connections, inventory.unfinished_bank_work) > 0
      or exists (select 1 from public.plaid_exchange_requests request where request.owner_user_id = reader
        and request.household_id = p_household_id and request.local_item_id is null and request.closed_at is null)
      then 'banks' end,
    case when inventory.saved_searches is null or inventory.irregular_funding_checks is null
      then 'unverified' end,
    case when greatest(inventory.private_goals, inventory.saved_reports, inventory.saved_searches, inventory.bill_schedules,
      inventory.tag_plans, inventory.irregular_funding_checks, inventory.contribution_plans, inventory.reviewed_contribution_dates) > 0
      then 'personal_records' end,
    case when greatest(inventory.receipt_records, inventory.transfer_evidence, inventory.manual_activity_records,
      inventory.pending_ledger_work) > 0
      or exists (select 1 from public.family_account_visibility_history history
        where history.owner_user_id = reader and history.household_id = p_household_id)
      or exists (select 1 from public.investment_disposals sale join public.accounts account on account.id = sale.account_id
        where sale.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.investment_holding_import_receipts receipt join public.accounts account on account.id = receipt.account_id
        where receipt.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.investment_open_lot_journals journal
        join public.investment_holdings holding on holding.id = journal.holding_id
        join public.accounts account on account.id = holding.account_id
        where journal.owner_user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.transaction_category_corrections correction
        join public.accounts account on account.id = correction.account_id
        where correction.user_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.ledger_bulk_undos undo where undo.editor_id = reader and undo.household_id = p_household_id)
      or exists (select 1 from public.ledger_merchant_undos undo
        join public.accounts account on account.id = undo.account_id
        where undo.editor_id = reader and account.household_id = p_household_id)
      or exists (select 1 from public.transaction_rule_history_reviews review where review.reviewer_id = reader
        and review.household_id = p_household_id)
      then 'activity_records' end,
    case when greatest(inventory.family_goals, inventory.published_reports, inventory.reports_shared_with_me,
      inventory.attributed_entries, inventory.assigned_reviews) > 0
      or exists (select 1 from public.family_savings_goals goal where goal.creator_id = reader and goal.household_id = p_household_id)
      or exists (select 1 from public.family_savings_goal_members participant join public.family_savings_goals goal on goal.id = participant.goal_id
        where participant.user_id = reader and goal.household_id = p_household_id)
      then 'shared_work' end,
    case when exists (select 1 from public.account_alert_rules rule join public.accounts account on account.id = rule.account_id
      where rule.user_id = reader and account.household_id = p_household_id) then 'account_alerts' end,
    case when inventory.alerts_in_delivery > 0 then 'delivery' end,
    case when exists (select 1 from public.account_deletion_requests request
      where request.household_id = p_household_id and request.database_completed_at is null) then 'membership_change' end
  ], null);

  select count(*) into pending_alerts from public.notification_deliveries delivery
    join public.notifications notice on notice.id = delivery.notification_id
    where notice.household_id = p_household_id and notice.recipient_user_id = reader and delivery.status in ('pending', 'failed');
  select count(*) + pending_alerts into pending_alerts from public.native_push_deliveries delivery
    join public.native_push_devices device on device.id = delivery.device_id
    where device.household_id = p_household_id and device.user_id = reader and delivery.status = 'pending';
  select count(*) into device_registrations from public.native_push_devices
    where household_id = p_household_id and user_id = reader and revoked_at is null;
  select jsonb_agg(jsonb_build_array(member.user_id, member.role, member.membership_token) order by member.user_id)
    into roster from public.household_members member where member.household_id = p_household_id;
  status := case when cardinality(blockers) = 0 then 'ready' else 'blocked' end;
  revision := case when status = 'ready' then encode(sha256(convert_to(jsonb_build_array(
    reader, membership.membership_token, family.id, family.default_currency, family.timezone,
    family.plaid_environment, roster, pending_alerts, device_registrations
  )::text, 'UTF8')), 'hex') end;
  currency := family.default_currency;
  timezone := family.timezone;
  return next;
end;
$$;

create function public.commit_family_exit(p_household_id uuid, p_revision text)
returns table (household_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  source public.households%rowtype;
  current_home uuid;
  receipt public.family_exit_receipts%rowtype;
  reviewed record;
  personal uuid;
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to leave Family.' using errcode = '42501';
  end if;
  if p_household_id is null or p_revision is null or p_revision !~ '^[0-9a-f]{64}$' then
    raise exception 'Review the separation again before leaving.' using errcode = '22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('family exit:' || p_household_id::text, 0)) then
    raise exception 'Family activity is still being updated. Try again shortly.' using errcode = '40001';
  end if;

  select profile.household_id into current_home from public.profiles profile where profile.id = reader for update nowait;
  select * into receipt from public.family_exit_receipts result where result.user_id = reader and result.revision = p_revision;
  if found and receipt.source_household_id = p_household_id and receipt.personal_household_id = current_home
    and exists (select 1 from public.household_members member where member.user_id = reader
      and member.household_id = current_home and member.role = 'owner')
    and (select count(*) from public.household_members member where member.user_id = reader) = 1 then
    return query select receipt.personal_household_id;
    return;
  end if;

  if current_home is distinct from p_household_id then
    raise exception 'Your Family changed. Open a new separation review.' using errcode = '42501';
  end if;
  -- Keep the invitation and deletion profile, membership and household order.
  perform 1 from public.household_members member where member.user_id = reader order by member.household_id for update nowait;
  select * into strict source from public.households family where family.id = p_household_id for update nowait;
  select * into strict reviewed from public.preview_family_exit(p_household_id);
  if reviewed.status <> 'ready' or reviewed.revision is distinct from p_revision then
    raise exception 'Your separation review changed. Review your current records before retrying.' using errcode = '40001';
  end if;

  update public.notification_deliveries delivery set status = 'suppressed'
    from public.notifications notice where notice.id = delivery.notification_id
      and notice.household_id = p_household_id and notice.recipient_user_id = reader
      and delivery.status in ('pending', 'failed');
  update public.native_push_deliveries delivery set status = 'suppressed'
    from public.native_push_devices device where device.id = delivery.device_id
      and device.household_id = p_household_id and device.user_id = reader and delivery.status = 'pending';
  update public.native_push_devices set revoked_at = statement_timestamp(), token = null
    where user_id = reader and native_push_devices.household_id = p_household_id and revoked_at is null;

  insert into public.households (name, timezone, default_currency, plaid_environment)
    values ('My Household', source.timezone, source.default_currency, source.plaid_environment) returning id into personal;
  perform public.seed_default_categories(personal);
  delete from public.household_members member where member.user_id = reader and member.household_id = p_household_id;
  insert into public.household_members (user_id, household_id, role) values (reader, personal, 'owner');
  update public.profiles profile set household_id = personal where profile.id = reader;

  insert into public.family_exit_receipts (user_id, revision, source_household_id, personal_household_id)
    values (reader, p_revision, p_household_id, personal);
  return query select personal;
exception when lock_not_available then
  raise exception 'Family activity is still being updated. Try again shortly.' using errcode = '40001';
end;
$$;

revoke all on function public.preview_family_exit(uuid), public.commit_family_exit(uuid, text) from public, anon, authenticated;
grant execute on function public.preview_family_exit(uuid), public.commit_family_exit(uuid, text) to authenticated;
notify pgrst, 'reload schema';
