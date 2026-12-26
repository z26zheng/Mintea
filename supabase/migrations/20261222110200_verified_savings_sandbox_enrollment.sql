-- A verified provider customer is separate from our authenticated user.
-- Record the operator's already completed check of the legal-owner match as
-- an opaque audit receipt before allowing any funding-source enrollment.
create table public.automated_savings_verified_customers (
  customer_reference uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  attestation_reference uuid not null,
  verified_until timestamptz not null,
  revoked_at timestamptz,
  unique (household_id, owner_user_id)
);

create table public.automated_savings_customer_attestations (
  attestation_reference uuid primary key,
  customer_reference uuid not null references public.automated_savings_verified_customers(customer_reference) on delete cascade,
  recorded_at timestamptz not null
);

alter table public.automated_savings_bindings add column verified_bank_type text
  check (verified_bank_type in ('checking', 'savings'));

alter table public.automated_savings_verified_customers enable row level security;
alter table public.automated_savings_customer_attestations enable row level security;
revoke all on public.automated_savings_verified_customers, public.automated_savings_customer_attestations
  from public, anon, authenticated, service_role;

-- Match account deletion and mandate eligibility's current workspace locks.
-- Lock the existing program row so operator changes take effect before any
-- subsequent worker authorization, including when an occurrence is leased.
create function public.lock_automated_savings_sandbox_owner(p_household_id uuid, p_owner_user_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.profiles where id = p_owner_user_id and household_id = p_household_id for share;
  if not found then
    raise exception 'The test owner is not in this workspace.' using errcode = '42501';
  end if;
  perform 1 from public.households where id = p_household_id and plaid_environment = 'sandbox' for update;
  if not found then
    raise exception 'An enrolled Sandbox workspace is required.' using errcode = '42501';
  end if;
  perform 1 from public.household_members where user_id = p_owner_user_id and household_id = p_household_id for share;
  if not found or exists (select 1 from public.account_deletion_requests request
      where request.user_id = p_owner_user_id or (request.household_id = p_household_id
        and request.database_completed_at is null)) then
    raise exception 'The test owner or workspace is unavailable.' using errcode = '42501';
  end if;
  perform 1 from public.automated_savings_programs where household_id = p_household_id for update;
end;
$$;

create function public.record_automated_savings_customer_attestation(
  p_household_id uuid, p_owner_user_id uuid, p_customer_reference uuid,
  p_attestation_reference uuid, p_same_legal_owner_confirmed boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  existing public.automated_savings_verified_customers%rowtype;
  proof public.automated_savings_customer_attestations%rowtype;
  now_at timestamptz := statement_timestamp();
begin
  if p_customer_reference is null or p_attestation_reference is null or p_same_legal_owner_confirmed is not true then
    raise exception 'A verified Sandbox customer and an independent same-owner attestation are required.' using errcode = '22023';
  end if;
  perform public.lock_automated_savings_sandbox_owner(p_household_id, p_owner_user_id);
  select * into existing from public.automated_savings_verified_customers
    where customer_reference = p_customer_reference for update;
  if found and (existing.household_id is distinct from p_household_id or existing.owner_user_id is distinct from p_owner_user_id) then
    raise exception 'The verified customer already has an owner binding.' using errcode = '42501';
  end if;
  select * into proof from public.automated_savings_customer_attestations where attestation_reference = p_attestation_reference;
  if found then
    if existing.attestation_reference = proof.attestation_reference and existing.customer_reference = proof.customer_reference
        and existing.verified_until > now_at and existing.revoked_at is null then
      return true;
    end if;
    raise exception 'Record a new same-owner attestation for this verified customer.' using errcode = '40001';
  end if;

  insert into public.automated_savings_verified_customers (
    customer_reference, household_id, owner_user_id, attestation_reference, verified_until
  ) values (p_customer_reference, p_household_id, p_owner_user_id, p_attestation_reference, now_at + interval '30 days')
  on conflict (customer_reference) do update
    set attestation_reference = excluded.attestation_reference, verified_until = excluded.verified_until, revoked_at = null
    where automated_savings_verified_customers.household_id = excluded.household_id
      and automated_savings_verified_customers.owner_user_id = excluded.owner_user_id;
  if not found then
    raise exception 'The verified customer already has an owner binding.' using errcode = '42501';
  end if;
  insert into public.automated_savings_customer_attestations (attestation_reference, customer_reference, recorded_at)
    values (p_attestation_reference, p_customer_reference, now_at);
  return true;
exception when unique_violation then
  raise exception 'The owner or attestation already belongs to a different verified customer.' using errcode = '42501';
end;
$$;

create function public.check_automated_savings_customer_attestation(
  p_household_id uuid, p_owner_user_id uuid, p_customer_reference uuid, p_attestation_reference uuid
)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.automated_savings_verified_customers customer
    join public.households household on household.id = customer.household_id
    join public.profiles profile on profile.id = customer.owner_user_id and profile.household_id = household.id
    join public.household_members member on member.user_id = profile.id and member.household_id = household.id
    where customer.household_id = p_household_id and customer.owner_user_id = p_owner_user_id
      and customer.customer_reference = p_customer_reference and customer.attestation_reference = p_attestation_reference
      and customer.verified_until > statement_timestamp() and customer.revoked_at is null
      and household.plaid_environment = 'sandbox'
      and not exists (select 1 from public.account_deletion_requests request
        where request.user_id = p_owner_user_id or (request.household_id = p_household_id
          and request.database_completed_at is null))
  );
$$;

-- The server operator has just verified both opaque provider funding sources.
-- Use existing Mintea accounts. An unclassified manual cash account acquires
-- the verified role only within the transfer binding, never in the ledger.
create function public.configure_automated_savings_sandbox_enrollment(
  p_household_id uuid, p_owner_user_id uuid, p_customer_reference uuid, p_attestation_reference uuid,
  p_checking_account_id uuid, p_savings_account_id uuid, p_checking_funding_reference uuid,
  p_savings_funding_reference uuid, p_record boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  existing public.automated_savings_bindings%rowtype;
  deadline timestamptz;
  now_at timestamptz := statement_timestamp();
begin
  if p_checking_account_id is null or p_savings_account_id is null
      or p_checking_funding_reference is null or p_savings_funding_reference is null
      or p_checking_account_id = p_savings_account_id or p_checking_funding_reference = p_savings_funding_reference
      or p_record is null then
    raise exception 'Choose two different existing test accounts and funding sources.' using errcode = '22023';
  end if;
  perform public.lock_automated_savings_sandbox_owner(p_household_id, p_owner_user_id);
  if not public.check_automated_savings_customer_attestation(p_household_id, p_owner_user_id,
      p_customer_reference, p_attestation_reference) then
    raise exception 'Record and verify the same-owner customer attestation before enrollment.' using errcode = '42501';
  end if;

  perform 1 from public.accounts account where account.id in (p_checking_account_id, p_savings_account_id)
    order by account.id for share;
  if (select count(*) from public.accounts account
      where account.id in (p_checking_account_id, p_savings_account_id)
        and account.owner_user_id = p_owner_user_id and account.household_id = p_household_id
        and account.is_manual and account.plaid_item_id is null and account.plaid_account_id is null
        and account.type = 'depository' and account.is_asset and account.currency = 'USD'
        and account.deleted_at is null and account.merged_into_account_id is null and not account.is_hidden
        and (nullif(btrim(account.subtype), '') is null
          or (account.id = p_checking_account_id and lower(btrim(account.subtype)) = 'checking')
          or (account.id = p_savings_account_id and lower(btrim(account.subtype)) = 'savings'))) <> 2 then
    raise exception 'Both existing manual USD accounts must be owned by this user and match the verified bank types.' using errcode = '42501';
  end if;
  if exists (select 1 from public.automated_savings_programs
      where household_id = p_household_id and provider <> 'dwolla-sandbox') then
    raise exception 'This workspace already has a different transfer test program.' using errcode = '40001';
  end if;

  for existing in select binding.* from public.automated_savings_bindings binding
    where binding.account_id in (p_checking_account_id, p_savings_account_id)
       or (binding.provider = 'dwolla-sandbox' and binding.funding_reference in
          (p_checking_funding_reference::text, p_savings_funding_reference::text))
    order by binding.account_id for update
  loop
    -- Require the same pairing on retries and renewals. An existing local
    -- history stays bound to its original provider and funding identity.
    if existing.household_id <> p_household_id or existing.owner_user_id <> p_owner_user_id
        or existing.provider <> 'dwolla-sandbox' or existing.customer_reference <> p_customer_reference::text
        or not ((existing.account_id = p_checking_account_id
            and existing.funding_reference = p_checking_funding_reference::text
            and existing.verified_bank_type = 'checking')
          or (existing.account_id = p_savings_account_id
            and existing.funding_reference = p_savings_funding_reference::text
            and existing.verified_bank_type = 'savings')) then
      raise exception 'An account or funding source is already bound to a different enrollment.' using errcode = '40001';
    end if;
  end loop;
  if not p_record then return true; end if;

  select verified_until into strict deadline from public.automated_savings_verified_customers
    where customer_reference = p_customer_reference;
  insert into public.automated_savings_programs (household_id, provider, active)
    values (p_household_id, 'dwolla-sandbox', true) on conflict (household_id) do nothing;
  -- An operator's existing program pause is deliberately preserved on re-enrollment.
  if not exists (select 1 from public.automated_savings_programs
      where household_id = p_household_id and provider = 'dwolla-sandbox') then
    raise exception 'This workspace already has a different transfer test program.' using errcode = '40001';
  end if;
  insert into public.automated_savings_bindings (
    account_id, household_id, owner_user_id, provider, customer_reference, funding_reference, verified_until, verified_bank_type
  ) values
      (p_checking_account_id, p_household_id, p_owner_user_id, 'dwolla-sandbox',
        p_customer_reference::text, p_checking_funding_reference::text, deadline, 'checking'),
      (p_savings_account_id, p_household_id, p_owner_user_id, 'dwolla-sandbox',
        p_customer_reference::text, p_savings_funding_reference::text, deadline, 'savings')
    on conflict (account_id) do update set
      verified_until = excluded.verified_until, revoked_at = null,
      verification_id = case when automated_savings_bindings.revoked_at is not null
          or automated_savings_bindings.verified_until <= now_at then excluded.verification_id
        else automated_savings_bindings.verification_id end
    where automated_savings_bindings.household_id = excluded.household_id
      and automated_savings_bindings.owner_user_id = excluded.owner_user_id
      and automated_savings_bindings.provider = excluded.provider
      and automated_savings_bindings.customer_reference = excluded.customer_reference
      and automated_savings_bindings.funding_reference = excluded.funding_reference
      and automated_savings_bindings.verified_bank_type = excluded.verified_bank_type;
  if (select count(*) from public.automated_savings_bindings binding
      where binding.account_id in (p_checking_account_id, p_savings_account_id)
        and binding.customer_reference = p_customer_reference::text
        and binding.verified_until = deadline and binding.revoked_at is null) <> 2 then
    raise exception 'Account verification changed during enrollment.' using errcode = '40001';
  end if;
  return true;
exception when unique_violation then
  raise exception 'A funding source is already bound to a different enrollment.' using errcode = '40001';
end;
$$;

create function public.revoke_automated_savings_sandbox_enrollment(
  p_household_id uuid, p_owner_user_id uuid, p_customer_reference uuid, p_attestation_reference uuid
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  now_at timestamptz;
begin
  -- Revocation also works if the owner's profile or household environment
  -- changed. It can only remove permission from the exact original binding.
  perform 1 from public.households where id = p_household_id for update;
  perform 1 from public.automated_savings_programs where household_id = p_household_id for update;
  now_at := clock_timestamp();
  update public.automated_savings_verified_customers set revoked_at = coalesce(revoked_at, now_at)
    where customer_reference = p_customer_reference and household_id = p_household_id
      and owner_user_id = p_owner_user_id and attestation_reference = p_attestation_reference;
  if not found then raise exception 'The Sandbox customer binding changed or is unavailable.' using errcode = '40001'; end if;
  update public.automated_savings_bindings set revoked_at = coalesce(revoked_at, now_at)
    where provider = 'dwolla-sandbox' and customer_reference = p_customer_reference::text
      and household_id = p_household_id and owner_user_id = p_owner_user_id;
  return true;
end;
$$;

create or replace function public.automated_savings_bindings_ready(
  p_household_id uuid, p_user_id uuid, p_source_id uuid, p_destination_id uuid,
  p_provider text, p_source_generation uuid, p_destination_generation uuid,
  p_now timestamptz
)
returns boolean language sql stable set search_path = '' as $$
  select p_source_id <> p_destination_id and exists (
    select 1 from public.automated_savings_programs program
    join public.households household on household.id = program.household_id
    join public.automated_savings_worker_health worker on worker.provider = program.provider
    join public.profiles profile on profile.id = p_user_id and profile.household_id = household.id
    join public.household_members member on member.user_id = profile.id and member.household_id = household.id
    join public.automated_savings_bindings source on source.account_id = p_source_id
    join public.automated_savings_bindings dest on dest.account_id = p_destination_id
    join public.accounts source_account on source_account.id = source.account_id
    join public.accounts dest_account on dest_account.id = dest.account_id
    where program.household_id = p_household_id and program.provider = p_provider and program.active
      and household.plaid_environment = 'sandbox'
      and worker.last_seen_at between p_now - interval '15 minutes' and p_now
      and source.provider = program.provider and dest.provider = program.provider
      and source.customer_reference = dest.customer_reference and source.funding_reference <> dest.funding_reference
      and not exists (select 1 from public.automated_savings_bindings conflict
        where conflict.provider = program.provider and conflict.customer_reference = source.customer_reference
          and (conflict.owner_user_id <> p_user_id or conflict.household_id <> p_household_id))
      and source.owner_user_id = p_user_id and dest.owner_user_id = p_user_id
      and source.household_id = p_household_id and dest.household_id = p_household_id
      and source.revoked_at is null and dest.revoked_at is null
      and source.verified_until > p_now and dest.verified_until > p_now
      and source.verification_id = p_source_generation and dest.verification_id = p_destination_generation
      and source_account.owner_user_id = p_user_id and dest_account.owner_user_id = p_user_id
      and source_account.household_id = p_household_id and dest_account.household_id = p_household_id
      and source_account.is_manual and dest_account.is_manual
      and source_account.plaid_item_id is null and dest_account.plaid_item_id is null
      and source_account.plaid_account_id is null and dest_account.plaid_account_id is null
      and source_account.type = 'depository' and dest_account.type = 'depository'
      and (
        (p_provider = 'simulator' and lower(btrim(source_account.subtype)) = 'checking'
          and lower(btrim(dest_account.subtype)) = 'savings')
        or (p_provider = 'dwolla-sandbox'
          and source.verified_bank_type = 'checking' and dest.verified_bank_type = 'savings'
          and coalesce(nullif(lower(btrim(source_account.subtype)), ''), 'checking') = 'checking'
          and coalesce(nullif(lower(btrim(dest_account.subtype)), ''), 'savings') = 'savings'
          and exists (select 1 from public.automated_savings_verified_customers customer
            where customer.customer_reference::text = source.customer_reference and customer.owner_user_id = p_user_id
              and customer.household_id = p_household_id and customer.revoked_at is null and customer.verified_until > p_now))
      )
      and source_account.currency = 'USD' and dest_account.currency = 'USD'
      and source_account.is_asset and dest_account.is_asset
      and source_account.deleted_at is null and dest_account.deleted_at is null
      and source_account.merged_into_account_id is null and dest_account.merged_into_account_id is null
      and not source_account.is_hidden and not dest_account.is_hidden
      and not exists (select 1 from public.account_deletion_requests request
        where request.user_id = p_user_id or (request.household_id = p_household_id
          and request.database_completed_at is null))
  );
$$;

create or replace function public.automated_savings_rule_summary(p_rule public.automated_savings_rules)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_rule.id, 'revision', p_rule.revision, 'status', p_rule.status, 'reason', p_rule.reason,
    'ready', public.automated_savings_rule_ready(p_rule, statement_timestamp()),
    'provider', p_rule.provider, 'acceptedAt', p_rule.accepted_at, 'cadence', p_rule.cadence,
    'startOn', p_rule.start_on, 'endOn', p_rule.end_on, 'nextOn', p_rule.next_due_on,
    'timezone', p_rule.timezone, 'amountCents', p_rule.amount_cents, 'reserveCents', p_rule.reserve_cents,
    'capCents', p_rule.cap_cents, 'committedCents', p_rule.committed_cents,
    'sourceName', (select name from public.accounts where id = p_rule.source_id
      and owner_user_id = p_rule.owner_user_id and household_id = p_rule.household_id and deleted_at is null),
    'destinationName', (select name from public.accounts where id = p_rule.destination_id
      and owner_user_id = p_rule.owner_user_id and household_id = p_rule.household_id and deleted_at is null)
  );
$$;

create function public.guard_automated_savings_goal_move()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (new.household_id, new.owner_user_id) is distinct from (old.household_id, old.owner_user_id)
      and exists (select 1 from public.automated_savings_rules rule
        join public.automated_savings_occurrences occurrence on occurrence.rule_id = rule.id
        where rule.goal_id = old.id and occurrence.status in ('submitting', 'pending', 'unknown')) then
    raise exception 'A savings transfer is still being confirmed. Check its outcome before moving this goal.' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger guard_automated_savings_goal_move before update of household_id, owner_user_id on public.savings_goals
  for each row execute function public.guard_automated_savings_goal_move();

alter function public.read_automated_savings(uuid, uuid, date, uuid) rename to read_automated_savings_v1;
revoke all on function public.read_automated_savings_v1(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;

create function public.read_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_before_on date default null, p_before_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  snapshot jsonb;
  viewer uuid := auth.uid();
  eligible_savings_names jsonb := '[]'::jsonb;
begin
  -- The original read verifies the current workspace, the goal and MFA.
  snapshot := public.read_automated_savings_v1(p_household_id, p_goal_id, p_before_on, p_before_id);
  if p_before_on is null and snapshot -> 'setup' = 'null'::jsonb then
    select coalesce(jsonb_agg(candidate.name order by candidate.name, candidate.id), '[]'::jsonb)
      into eligible_savings_names from (
      select distinct account.id, account.name from public.automated_savings_bindings source
      join public.automated_savings_bindings dest on dest.household_id = source.household_id
        and dest.owner_user_id = source.owner_user_id and dest.provider = source.provider
        and dest.customer_reference = source.customer_reference
      join public.accounts account on account.id = dest.account_id
      where source.household_id = p_household_id and source.owner_user_id = viewer
        and not exists (select 1 from public.savings_goal_account_links already_linked
          where already_linked.account_id = dest.account_id and already_linked.owner_user_id = viewer
            and already_linked.goal_id <> p_goal_id)
        and public.automated_savings_bindings_ready(p_household_id, viewer, source.account_id, dest.account_id,
          source.provider, source.verification_id, dest.verification_id, statement_timestamp())
      order by account.name, account.id limit 5
    ) candidate;
  end if;
  return snapshot || jsonb_build_object('eligibleSavingsNames', eligible_savings_names);
end;
$$;

revoke all on function public.lock_automated_savings_sandbox_owner(uuid, uuid),
  public.record_automated_savings_customer_attestation(uuid, uuid, uuid, uuid, boolean),
  public.check_automated_savings_customer_attestation(uuid, uuid, uuid, uuid),
  public.configure_automated_savings_sandbox_enrollment(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, boolean),
  public.revoke_automated_savings_sandbox_enrollment(uuid, uuid, uuid, uuid),
  public.guard_automated_savings_goal_move(),
  public.read_automated_savings(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_automated_savings_customer_attestation(uuid, uuid, uuid, uuid, boolean),
  public.check_automated_savings_customer_attestation(uuid, uuid, uuid, uuid),
  public.configure_automated_savings_sandbox_enrollment(uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, boolean),
  public.revoke_automated_savings_sandbox_enrollment(uuid, uuid, uuid, uuid)
  to service_role;
grant execute on function public.read_automated_savings(uuid, uuid, date, uuid) to authenticated;
notify pgrst, 'reload schema';
