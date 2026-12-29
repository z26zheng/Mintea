create or replace function public.record_automated_savings_observation(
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
  monitor_until timestamptz;
  final_check_pending boolean;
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

  -- Preserve a settled status through inconclusive observations. Completing
  -- the return monitor still requires a matching settlement on a final check.
  if occurrence.provider = 'dwolla-sandbox' and recorded_status = 'settled' then
    monitor_until := occurrence.authorized_at + interval '65 days';
  end if;
  final_check_pending := monitor_until is not null and now_at >= monitor_until
    and (p_status <> 'settled' or not matching_id);
  failures := case when recorded_status = 'unknown' or final_check_pending
    then least(occurrence.reconciliation_failures + 1, 9) else 0 end;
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
      when recorded_status = 'unknown' or final_check_pending then now_at + least(interval '6 hours', interval '5 minutes' * power(2, failures - 1))
      when recorded_status = 'pending' then now_at + interval '5 minutes'
      when now_at < monitor_until then least(now_at + interval '1 day', monitor_until)
      -- A check scheduled before the cutoff may finish after it. Still
      -- schedule the final read at or after the cutoff.
      when occurrence.check_after < monitor_until then monitor_until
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261227004500', revision = null
    where singleton and contract = '20261227003000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
