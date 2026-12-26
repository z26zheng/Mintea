-- Keep unresolved transfers visible independently of the activity cursor.
create index automated_savings_occurrences_unresolved_idx
  on public.automated_savings_occurrences (rule_id, review_required desc, due_on, id)
  where status in ('submitting', 'pending', 'unknown');

create or replace function public.read_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_before_on date default null, p_before_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  snapshot jsonb := public.read_automated_savings_v2(p_household_id, p_goal_id, p_before_on, p_before_id);
  reviewed_history jsonb;
  unresolved_transfer jsonb;
begin
  -- The private read verifies the current workspace, goal owner, MFA and cursor.
  select coalesce(jsonb_agg(
    entry.value || jsonb_build_object('requiresReview', work.review_required) order by entry.ordinality
  ), '[]'::jsonb) into reviewed_history
  from jsonb_array_elements(snapshot -> 'history') with ordinality entry
  join public.automated_savings_occurrences work on work.id = (entry.value ->> 'id')::uuid;
  snapshot := jsonb_set(snapshot, '{history}', reviewed_history);

  if p_before_on is null then
    select jsonb_build_object('date', work.due_on, 'amountCents', work.amount_cents,
      'status', work.status, 'requiresReview', work.review_required, 'sourceName', nullif(btrim(source.name), ''))
    into unresolved_transfer
    from public.automated_savings_rules rule
    join public.automated_savings_occurrences work on work.rule_id = rule.id
    -- The occurrence retains its original source even when the goal has a replacement rule.
    left join public.accounts source on source.id = work.source_id
      and source.owner_user_id = rule.owner_user_id and source.household_id = rule.household_id
      and not source.is_hidden and source.id in (select public.current_visible_account_ids())
    where rule.goal_id = p_goal_id and rule.household_id = p_household_id and rule.owner_user_id = auth.uid()
      and work.status in ('submitting', 'pending', 'unknown')
    order by work.review_required desc, work.due_on, work.id
    limit 1;
    snapshot := snapshot || jsonb_build_object('unresolvedTransfer', unresolved_transfer);
  end if;
  return snapshot;
end;
$$;

revoke all on function public.read_automated_savings(uuid, uuid, date, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_automated_savings(uuid, uuid, date, uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226101000', revision = null
    where singleton and contract = '20261226083000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
