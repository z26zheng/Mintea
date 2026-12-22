-- Departed members must remain deletable and be able to receive and
-- dismiss fresh alerts in their new household. Keep old writes fenced.
create or replace function public.guard_family_exit_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_row jsonb;
  new_row jsonb;
  entry jsonb;
  scope uuid;
  actor uuid := auth.uid();
  subject uuid;
  reader uuid;
  checked_scope uuid;
  checked_subject uuid;
  maintenance boolean := false;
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
  -- The service role has no user JWT. Retiring a notice never authorizes
  -- changing its recipient, content or scope, or opening it for delivery.
  -- This also lets the migration retire records from previous exits.
  if actor is null then
    maintenance := (tg_op = 'DELETE' and tg_table_name in ('notifications', 'notification_states', 'native_push_devices'))
      or (tg_op = 'UPDATE' and tg_table_name = 'notifications' and new_row->>'resolved_at' is not null
        and new_row->>'notification_key' in (old_row->>'notification_key', 'retired:' || (old_row->>'id'))
        and (new_row - 'resolved_at' - 'updated_at' - 'notification_key')
          = (old_row - 'resolved_at' - 'updated_at' - 'notification_key'));
  end if;
  if tg_table_name = 'notifications' and tg_op <> 'DELETE' then actor := null; end if;
  if tg_table_name = 'native_push_devices' and tg_op = 'UPDATE'
    and new_row->>'revoked_at' is not null and new_row->>'token' is null then return new; end if;

  foreach entry in array array[old_row, new_row] loop
    if entry is null then continue; end if;
    if tg_nargs = 0 then
      scope := (entry->>'household_id')::uuid;
    else
      execute tg_argv[0] into scope using (entry->>tg_argv[1])::uuid;
    end if;
    if scope is null then continue; end if;

    subject := coalesce(
      entry->>'owner_user_id', entry->>'user_id', entry->>'recipient_user_id', entry->>'creator_id',
      entry->>'publisher_id', entry->>'editor_id', entry->>'reviewer_id', entry->>'member_user_id',
      entry->>'reviewer_user_id'
    )::uuid;
    if tg_table_name = 'native_push_deliveries' then
      select device.user_id into subject from public.native_push_devices device where device.id = (entry->>'device_id')::uuid;
    end if;

    -- The actor is fixed for this trigger invocation. Check both sides
    -- of a real move, but take each unchanged scope and subject only once.
    if checked_scope = scope and checked_subject is not distinct from subject then continue; end if;
    checked_scope := scope;
    checked_subject := subject;
    if not pg_try_advisory_xact_lock_shared(hashtextextended('family exit:' || scope::text, 0)) then
      raise exception 'Family access is changing. Try again shortly.' using errcode = '40001';
    end if;
    if maintenance then continue; end if;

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

-- notification_key is unique per user across households, including
-- generic conditions such as connection health. Preserve the original
-- notice and channel history under its ID. Weekly keys already include
-- the household and must match the weekly-review shape constraint.
create function public.retire_family_exit_alerts(p_household_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.notification_states state
    where state.household_id = p_household_id and state.user_id = p_user_id;
  update public.notifications notice set
    resolved_at = coalesce(notice.resolved_at, statement_timestamp()),
    notification_key = case when notice.notification_kind = 'weekly-review' then notice.notification_key
      else 'retired:' || notice.id::text end
    where notice.household_id = p_household_id and notice.recipient_user_id = p_user_id;
end;
$$;
revoke all on function public.retire_family_exit_alerts(uuid, uuid) from public, anon, authenticated, service_role;

-- A returned member can have current notices, so only retire a previous
-- departure if the member is still absent from that specific household.
do $$
declare
  departed record;
begin
  for departed in
    select distinct receipt.source_household_id, receipt.user_id from public.family_exit_receipts receipt
    where not exists (select 1 from public.household_members member
      where member.household_id = receipt.source_household_id and member.user_id = receipt.user_id)
  loop
    perform public.retire_family_exit_alerts(departed.source_household_id, departed.user_id);
  end loop;
end;
$$;

create or replace function public.commit_family_exit(p_household_id uuid, p_revision text)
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

  -- Run under the reviewed original membership. This also covers
  -- repeat departures after a new invitation to the same household.
  perform public.retire_family_exit_alerts(p_household_id, reader);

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

notify pgrst, 'reload schema';
