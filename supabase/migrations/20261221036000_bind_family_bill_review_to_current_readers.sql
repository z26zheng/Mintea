-- Only the owner of an eligible schedule can inspect its audience.
-- Bind the review to who can still read it. A reader's dismissal does
-- not change the share ID or membership token, but it must invalidate
-- an older review before it can accidentally restore their access.
create or replace function public.preview_family_bill_share(p_household_id uuid, p_plan_id uuid)
returns table (revision text, name text, amount_cents bigint, currency text, cadence text, next_due_on date, recipients jsonb)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select encode(sha256(convert_to(jsonb_build_array(plan.id, viewer.membership_token, plan.updated_at,
    plan.name, plan.amount_cents, plan.currency, plan.cadence, plan.anchor_date, plan.month_anchor_day,
    due.day, viewer.timezone, previous.id, audience.members)::text, 'UTF8')), 'hex'),
    plan.name, plan.amount_cents, plan.currency, plan.cadence, due.day, audience.members
  from public.family_bill_member(p_household_id) viewer
  join public.recurring_bill_plans plan on plan.id = p_plan_id
    and plan.user_id = viewer.user_id and plan.household_id = p_household_id
  left join public.family_bill_shares previous on previous.plan_id = plan.id
  cross join lateral (select public.family_bill_next_due(plan, (now() at time zone viewer.timezone)::date) as day) due
  cross join lateral (
    select coalesce(jsonb_agg(person.value || jsonb_build_object('already_shared', exists (
      select 1 from public.family_bill_share_readers receipt
      where receipt.share_id = previous.id and receipt.household_id = p_household_id
        and receipt.reader_id = (person.value->>'user_id')::uuid
        and receipt.membership_token = (person.value->>'membership_token')::uuid
        and previous.invalidated_at is null and previous.owner_membership_token = viewer.membership_token
        and previous.plan_revision = plan.updated_at and previous.reporting_timezone = viewer.timezone
    )) order by person.value->>'user_id'), '[]'::jsonb) as members
    from jsonb_array_elements(public.family_bill_roster(p_household_id)) person
  ) audience
  where viewer.role in ('owner', 'member') and public.family_bill_schedule_eligible(plan) and due.day is not null;
$$;

notify pgrst, 'reload schema';
