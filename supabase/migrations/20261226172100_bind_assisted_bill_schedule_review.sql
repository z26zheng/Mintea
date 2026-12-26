-- Provider outcomes stay in private history. A scheduled change can only
-- start from the exact bill and membership authorized on the request.
create or replace function bill_concierge.owner_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'bill_id',case when c.household_id = (
      select p.household_id from public.profiles p where p.id = c.user_id
    ) then c.bill_id end,
    'schedule_review_revision', case when c.status = 'closed' and c.bill_id = c.reviewed_bill_id
      and ((c.kind = 'cancel' and c.resolution->>'action' = 'confirmed_cancelled')
        or (c.kind = 'negotiate' and c.resolution->>'action' = 'confirmed_offer'))
      and bill_concierge.current_scope(c.user_id, c.household_id, c.bill_id, c.bill_revision, c.membership_token, c.kind)
      then c.bill_revision end,
    'provider',c.provider,'reference',bill_concierge.reference(c),'kind',c.kind,'currency',c.currency,
    'baseline_monthly_cents',c.baseline_monthly_cents,'consent_version',c.consent_version,
    'created_at',c.created_at,'expires_at',c.expires_at,'revision',c.revision,
    'status',case when c.status = 'working' and not bill_concierge.assignment_is_current(c) then 'queued' else c.status end,
    'authorized',c.status in ('queued','working','ready') and bill_concierge.scope_is_current(c),
    'service_paused',not bill_concierge.is_enabled(),
    'result',c.result,'resolution',c.resolution,
    'history', (select jsonb_agg(jsonb_build_object('revision',e.revision,'action',e.action,'occurred_at',e.occurred_at)
       order by e.revision) from bill_concierge.events e where e.case_id = c.id));
$$;

revoke all on function bill_concierge.owner_view(bill_concierge.cases)
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226172100', revision = null
    where singleton and contract = '20261226170000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
