-- Older workers might have stored a provider Location hint before verifying
-- it against the mandate. Only verified transfer identifiers are exclusive.
alter table public.automated_savings_occurrences
  add column provider_id_verified boolean not null default false,
  add column credit_leg_seen boolean not null default false,
  add column review_required boolean not null default false,
  add column reconciliation_failures integer not null default 0 check (reconciliation_failures between 0 and 9),
  add check (not provider_id_verified or provider_transfer_id is not null),
  add check (not review_required or status = 'unknown');

update public.automated_savings_occurrences
  set provider_id_verified = provider_transfer_id is not null, review_required = status = 'unknown',
      credit_leg_seen = status in ('settled','unknown'),
      check_after = case when status = 'unknown' then null else check_after end
  where terminal_seen_at is not null and status in ('settled','returned','failed','unknown');

alter table public.automated_savings_occurrences
  drop constraint automated_savings_occurrences_provider_provider_transfer_id_key;
create unique index automated_savings_verified_transfer_id
  on public.automated_savings_occurrences(provider, provider_transfer_id) where provider_id_verified;

create table public.automated_savings_recovery_evidence (
  evidence_id uuid primary key,
  occurrence_id uuid not null references public.automated_savings_occurrences(id) on delete cascade,
  resolution text not null check (resolution in ('no-transfer', 'returned', 'recheck')),
  recorded_at timestamptz not null
);
alter table public.automated_savings_recovery_evidence enable row level security;
revoke all on public.automated_savings_recovery_evidence from public, anon, authenticated, service_role;

alter function public.claim_automated_savings(text) rename to claim_automated_savings_v1;
revoke all on function public.claim_automated_savings_v1(text) from public, anon, authenticated, service_role;

create function public.claim_automated_savings(p_provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  work jsonb := public.claim_automated_savings_v1(p_provider);
  verified boolean;
begin
  if work is null then return null; end if;
  select provider_id_verified into strict verified from public.automated_savings_occurrences
    where id = (work -> 'intent' ->> 'id')::uuid;
  return work || jsonb_build_object('providerIdVerified', verified);
end;
$$;

create function public.record_automated_savings_observation(
  p_id uuid, p_lease uuid, p_status text, p_transfer_id text, p_requires_review boolean, p_linked_credit_seen boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  occurrence public.automated_savings_occurrences%rowtype;
  recorded_status text;
  transfer_id text;
  verified_id boolean;
  matching_id boolean;
  review_needed boolean;
  failures integer;
  now_at timestamptz;
begin
  select * into occurrence from public.automated_savings_occurrences where id = p_id for update;
  now_at := clock_timestamp();
  if not found or p_lease is null or occurrence.lease_token is distinct from p_lease
      or occurrence.lease_until <= now_at or occurrence.authorized_at is null
      or occurrence.status not in ('submitting', 'pending', 'unknown', 'settled')
      or p_status is null or p_status not in ('pending', 'settled', 'failed', 'returned', 'unknown') then
    return false;
  end if;

  recorded_status := p_status;
  transfer_id := occurrence.provider_transfer_id;
  verified_id := occurrence.provider_id_verified;
  matching_id := p_transfer_id is not null and length(p_transfer_id) <= 256 and p_transfer_id ~ '^[a-zA-Z0-9_-]+$'
    and (not verified_id or p_transfer_id is not distinct from transfer_id);
  if matching_id and (p_status <> 'unknown' or p_requires_review is true) then
    transfer_id := p_transfer_id;
    verified_id := true;
  elsif (p_transfer_id is not null and not matching_id)
      or (p_status in ('pending','settled','returned') and p_transfer_id is null) then
    recorded_status := 'unknown';
  end if;

  -- A provider conflict is stronger than an ordinary timeout or stale snapshot.
  -- A late report about one leg cannot resolve a known inconsistent two-leg
  -- transfer. Preserve the reservation until an operator verifies disposition.
  review_needed := occurrence.review_required or (
    occurrence.provider = 'dwolla-sandbox' and matching_id and (
      (p_requires_review is true and p_status = 'unknown')
      or (occurrence.credit_leg_seen and p_status in ('failed','returned'))
    )
  );
  if review_needed then
    recorded_status := 'unknown';
  elsif occurrence.status = 'settled' and recorded_status <> 'returned' then
    recorded_status := 'settled';
  end if;

  failures := case when recorded_status = 'unknown' then least(occurrence.reconciliation_failures + 1, 9) else 0 end;
  update public.automated_savings_occurrences set status = recorded_status,
    provider_transfer_id = transfer_id, provider_id_verified = verified_id,
    credit_leg_seen = credit_leg_seen or (matching_id and (p_linked_credit_seen is true or recorded_status = 'settled')),
    review_required = review_needed, reconciliation_failures = failures,
    updated_at = now_at, lease_token = null, lease_until = null,
    terminal_seen_at = case when recorded_status in ('settled','failed','returned') and recorded_status <> status
      then now_at else terminal_seen_at end,
    reason = case when recorded_status in ('failed','returned') then 'provider' end,
    check_after = case
      when review_needed then null
      when recorded_status = 'unknown' then now_at + least(interval '6 hours', interval '5 minutes' * power(2, failures - 1))
      when recorded_status = 'pending' then now_at + interval '5 minutes'
      when recorded_status = 'settled' and occurrence.provider = 'dwolla-sandbox'
        and now_at < occurrence.authorized_at + interval '65 days' then
          least(now_at + interval '1 day', occurrence.authorized_at + interval '65 days')
    end where id = p_id;
  return true;
exception when unique_violation then
  -- A duplicate provider identity is ambiguous and cannot close a debit.
  update public.automated_savings_occurrences set lease_token = null, lease_until = null,
    status = case when status = 'settled' then 'settled' else 'unknown' end,
    reconciliation_failures = least(reconciliation_failures + 1, 9),
    check_after = case when review_required then null
      else now_at + least(interval '6 hours', interval '5 minutes' * power(2, reconciliation_failures)) end,
    updated_at = now_at
    where id = p_id and lease_token = p_lease;
  return false;
end;
$$;

create or replace function public.record_automated_savings_observation(
  p_id uuid, p_lease uuid, p_status text, p_transfer_id text, p_requires_review boolean default false
)
returns boolean language sql security definer set search_path = '' as $$
  select public.record_automated_savings_observation(p_id, p_lease, p_status, p_transfer_id, p_requires_review, false);
$$;

create function public.automated_savings_review_queue()
returns table(occurrence_id uuid, due_on date, status text, verified_provider_id boolean,
  operator_review_required boolean, next_check_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select work.id, work.due_on, work.status, work.provider_id_verified, work.review_required, work.check_after
    from public.automated_savings_occurrences work
    where work.provider = 'dwolla-sandbox' and work.status in ('submitting','pending','unknown')
    order by work.review_required desc, work.authorized_at, work.id limit 50;
$$;

create function public.record_automated_savings_recovery(
  p_occurrence_id uuid, p_evidence_id uuid, p_resolution text, p_provider_evidence_confirmed boolean
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  work public.automated_savings_occurrences%rowtype;
  evidence public.automated_savings_recovery_evidence%rowtype;
  now_at timestamptz;
begin
  if p_evidence_id is null or p_resolution is null or p_resolution not in ('no-transfer','returned','recheck')
      or p_provider_evidence_confirmed is not true then
    raise exception 'Independent provider evidence is required.' using errcode = '22023';
  end if;

  select * into work from public.automated_savings_occurrences where id = p_occurrence_id for update;
  if not found or work.provider <> 'dwolla-sandbox' then return false; end if;
  select * into evidence from public.automated_savings_recovery_evidence where evidence_id = p_evidence_id;
  if found then
    return evidence.occurrence_id = work.id and evidence.resolution = p_resolution;
  end if;
  now_at := clock_timestamp();
  if work.authorized_at is null or work.status not in ('unknown','pending')
      or work.lease_until > now_at
      or (p_resolution = 'recheck' and not work.review_required)
      or (p_resolution = 'returned' and not work.provider_id_verified)
      or (p_resolution = 'no-transfer' and (work.review_required or work.provider_id_verified or work.status <> 'unknown')) then
    return false;
  end if;

  insert into public.automated_savings_recovery_evidence (evidence_id, occurrence_id, resolution, recorded_at)
    values(p_evidence_id, work.id, p_resolution, now_at);
  update public.automated_savings_occurrences set
    status = case p_resolution when 'recheck' then 'unknown' when 'returned' then 'returned' else 'failed' end,
    reason = case when p_resolution <> 'recheck' then 'provider' end,
    terminal_seen_at = case when p_resolution <> 'recheck' then now_at else terminal_seen_at end,
    check_after = case when p_resolution = 'recheck' then now_at end,
    review_required = false, reconciliation_failures = 0,
    provider_transfer_id = case when p_resolution = 'no-transfer' then null else provider_transfer_id end,
    lease_token = null, lease_until = null, updated_at = now_at
    where id = work.id;
  return true;
exception when unique_violation then
  return false;
end;
$$;

alter function public.read_automated_savings(uuid, uuid, date, uuid) rename to read_automated_savings_v2;
revoke all on function public.read_automated_savings_v2(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;

create function public.read_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_before_on date default null, p_before_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  snapshot jsonb := public.read_automated_savings_v2(p_household_id, p_goal_id, p_before_on, p_before_id);
  reviewed_history jsonb;
begin
  -- Only decorate the occurrence IDs already authorized by the private goal
  -- read. Opaque provider references and operator audit evidence remain private.
  select coalesce(jsonb_agg(
    entry.value || jsonb_build_object('requiresReview', work.review_required) order by entry.ordinality
  ), '[]'::jsonb) into reviewed_history
  from jsonb_array_elements(snapshot -> 'history') with ordinality entry
  join public.automated_savings_occurrences work on work.id = (entry.value ->> 'id')::uuid;
  return jsonb_set(snapshot, '{history}', reviewed_history);
end;
$$;

revoke all on function public.claim_automated_savings(text), public.automated_savings_review_queue(),
  public.record_automated_savings_recovery(uuid, uuid, text, boolean), public.read_automated_savings(uuid, uuid, date, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.record_automated_savings_observation(uuid, uuid, text, text, boolean, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_automated_savings(text), public.automated_savings_review_queue(),
  public.record_automated_savings_recovery(uuid, uuid, text, boolean),
  public.record_automated_savings_observation(uuid, uuid, text, text, boolean, boolean)
  to service_role;
grant execute on function public.read_automated_savings(uuid, uuid, date, uuid) to authenticated;
notify pgrst, 'reload schema';
