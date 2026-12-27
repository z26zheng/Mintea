-- Check the review and transfer prerequisites at activation, after all locks.
create or replace function public.activate_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_preview_id uuid, p_terms_version integer, p_consent boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  offer public.automated_savings_previews%rowtype;
  rule public.automated_savings_rules%rowtype;
  zone text;
  now_at timestamptz;
  today date;
begin
  if p_consent is not true or p_terms_version is distinct from 1 then
    raise exception 'Accept the current transfer terms before activating.' using errcode = '22023';
  end if;
  -- A retry only acknowledges this exact mandate. It never reactivates a rule.
  select * into rule from public.automated_savings_rules
    where id = p_preview_id and goal_id = goal.id and owner_user_id = goal.owner_user_id and household_id = goal.household_id;
  if found then return public.automated_savings_rule_summary(rule); end if;

  select * into offer from public.automated_savings_previews
    where id = p_preview_id and goal_id = goal.id and owner_user_id = goal.owner_user_id and household_id = goal.household_id
    for update;
  if not found or offer.goal_revision is distinct from goal.revision or offer.terms_version is distinct from p_terms_version then
    raise exception 'This review expired or the goal changed. Review the schedule again.' using errcode = '40001';
  end if;

  -- The goal helper already holds profile, membership and goal locks. Decline
  -- contention on the other prerequisites because maintenance can lock the
  -- owner or household before those rows. Pin FK parents before writing.
  begin
    perform 1 from auth.users where id = goal.owner_user_id for key share nowait;
    select household.timezone into zone from public.households household
      where household.id = goal.household_id for share nowait;
    perform 1 from public.automated_savings_programs where household_id = goal.household_id for share nowait;
    perform 1 from public.accounts where id in (offer.source_id, offer.destination_id) order by id for share nowait;
    perform 1 from public.savings_goal_account_links where goal_id = goal.id for share nowait;
    perform 1 from public.automated_savings_bindings
      where account_id in (offer.source_id, offer.destination_id) order by account_id for share nowait;
  exception when lock_not_available then
    raise exception 'This transfer setup is being updated. Review the current schedule and accounts.' using errcode = '40001';
  end;

  now_at := clock_timestamp();
  if offer.expires_at <= now_at then
    raise exception 'This review expired or the goal changed. Review the schedule again.' using errcode = '40001';
  end if;

  today := (now_at at time zone zone)::date;
  if offer.timezone is distinct from zone or offer.start_on not between today + 1 and today + 90
      or exists (select 1 from public.automated_savings_rules where goal_id = goal.id and status in ('active', 'paused')) then
    raise exception 'The schedule changed. Review the latest dates and rule.' using errcode = '40001';
  end if;

  if not exists (
    select from public.savings_goal_account_links link
    join public.automated_savings_bindings source on source.account_id = offer.source_id
    join public.automated_savings_bindings destination on destination.account_id = offer.destination_id
    where link.goal_id = goal.id and link.owner_user_id = goal.owner_user_id and link.account_id = offer.destination_id
      and source.customer_reference = offer.customer_reference and destination.customer_reference = offer.customer_reference
      and source.funding_reference = offer.source_reference and destination.funding_reference = offer.destination_reference
      and public.automated_savings_bindings_ready(goal.household_id, goal.owner_user_id, offer.source_id,
        offer.destination_id, offer.provider, offer.source_verification_id, offer.destination_verification_id, now_at)
  ) then
    raise exception 'Transfer account verification changed. Review the current accounts.' using errcode = '40001';
  end if;

  insert into public.automated_savings_rules (
    id, goal_id, household_id, owner_user_id, timezone, provider, customer_reference,
    source_id, destination_id, source_reference, destination_reference, source_verification_id,
    destination_verification_id, amount_cents, reserve_cents, cap_cents, cadence,
    start_on, end_on, next_due_on, terms_version, accepted_at, accepted_session_id, changed_at
  ) values (
    offer.id, goal.id, goal.household_id, goal.owner_user_id, offer.timezone, offer.provider, offer.customer_reference,
    offer.source_id, offer.destination_id, offer.source_reference, offer.destination_reference,
    offer.source_verification_id, offer.destination_verification_id, offer.amount_cents, offer.reserve_cents, offer.cap_cents,
    offer.cadence, offer.start_on, offer.end_on, offer.start_on, offer.terms_version, now_at,
    nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid, now_at
  ) returning * into rule;
  insert into public.automated_savings_rule_events (rule_id, revision, action, recorded_at)
    values (rule.id, rule.revision, 'activated', now_at);
  delete from public.automated_savings_previews where id = offer.id;
  return public.automated_savings_rule_summary(rule);
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225171000', revision = null
    where singleton and contract = '20261225170000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
