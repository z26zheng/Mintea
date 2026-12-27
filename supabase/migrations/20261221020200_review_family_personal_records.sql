-- Add the owner’s current search inventory to the join review. Search writes
-- already lock the same profile as accept_reviewed_family_invitation.
alter function public.preview_family_invitation(text) rename to preview_family_invitation_base;
revoke all on function public.preview_family_invitation_base(text) from public, anon, authenticated;

create function public.preview_family_invitation(p_token text)
returns table (
  source_household_id uuid, target_name text, invitation_role text, status text, blockers text[],
  private_goal_count bigint, private_report_count bigint, orphan_tag_months date[], revision text,
  private_savings_plan_count bigint, private_search_count bigint, searches_with_family_filters bigint
)
language sql stable security definer set search_path = '' as $$
  select review.source_household_id, review.target_name, review.invitation_role, review.status, review.blockers,
    review.private_goal_count, review.private_report_count, review.orphan_tag_months,
    case when review.revision is not null then
      encode(sha256(convert_to(jsonb_build_array(review.revision, searches.versions)::text, 'UTF8')), 'hex')
    end,
    (
      select count(*) from public.savings_contribution_plans plan
      join public.savings_goals goal on goal.id = plan.goal_id
      where review.status <> 'joined' and goal.owner_user_id = auth.uid() and goal.household_id = review.source_household_id
    ),
    searches.total, searches.with_family_filters
  from public.preview_family_invitation_base(p_token) review
  cross join lateral (
    select count(*) as total,
      count(*) filter (where search.settings->>'scope' = 'assigned' or search.settings->>'attributedToMe' = 'true'
        or public.activity_saved_search_ids(search.settings, 'accountIds') <> '{}'::uuid[]
        or public.activity_saved_search_ids(search.settings, 'categoryIds') <> '{}'::uuid[]
        or public.activity_saved_search_ids(search.settings, 'merchantIds') <> '{}'::uuid[]
        or public.activity_saved_search_ids(search.settings, 'tagIds') <> '{}'::uuid[]) as with_family_filters,
      jsonb_agg(jsonb_build_array(search.id, search.revision) order by search.id) as versions
    from public.activity_saved_searches search where review.status <> 'joined'
      and search.owner_user_id = auth.uid() and search.household_id = review.source_household_id
  ) searches;
$$;
revoke all on function public.preview_family_invitation(text) from public, anon, authenticated;
grant execute on function public.preview_family_invitation(text) to authenticated;

-- Preserve the existing membership and in-progress-deletion gate. These new
-- counts are evidence for the reader and never authorize a household move.
alter function public.read_family_separation_review(uuid) rename to read_family_separation_review_base;
revoke all on function public.read_family_separation_review_base(uuid) from public, anon, authenticated;

create function public.read_family_separation_review(p_household_id uuid)
returns table (
  active_accounts bigint, hidden_accounts bigint, removed_accounts bigint, merged_accounts bigint,
  family_accounts bigint, bank_connections bigint, unfinished_bank_work bigint, private_goals bigint,
  saved_reports bigint, saved_searches bigint, bill_schedules bigint, tag_plans bigint, receipt_records bigint,
  unfinished_receipts bigint, transfer_evidence bigint, manual_activity_records bigint, owned_transfer_entries bigint,
  family_goals bigint, published_reports bigint, reports_shared_with_me bigint, attributed_entries bigint,
  assigned_reviews bigint, pending_ledger_work bigint, alerts_in_delivery bigint,
  contribution_plans bigint, reviewed_contribution_dates bigint, investment_sales bigint, irregular_funding_checks bigint
)
language plpgsql stable security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  base record;
  funding_count bigint;
begin
  select * into strict base from public.read_family_separation_review_base(p_household_id);
  if to_regclass('public.budget_irregular_funding_checks') is not null then
    execute 'select count(*) from public.budget_irregular_funding_checks where owner_user_id = $1 and household_id = $2'
      into funding_count using reader, p_household_id;
  end if;

  return query select base.active_accounts, base.hidden_accounts, base.removed_accounts, base.merged_accounts,
    base.family_accounts, base.bank_connections, base.unfinished_bank_work, base.private_goals,
    base.saved_reports, base.saved_searches, base.bill_schedules, base.tag_plans, base.receipt_records,
    base.unfinished_receipts, base.transfer_evidence, base.manual_activity_records, base.owned_transfer_entries,
    base.family_goals, base.published_reports, base.reports_shared_with_me, base.attributed_entries,
    base.assigned_reviews, base.pending_ledger_work, base.alerts_in_delivery,
    (select count(*) from public.savings_contribution_plans plan
      join public.savings_goals goal on goal.id = plan.goal_id
      where goal.owner_user_id = reader and goal.household_id = p_household_id),
    (select count(*) from public.savings_contribution_plan_entries entry
      join public.savings_goals goal on goal.id = entry.goal_id
      where goal.owner_user_id = reader and goal.household_id = p_household_id),
    (select count(*) from public.investment_disposals sale
      join public.accounts account on account.id = sale.account_id
      where sale.owner_user_id = reader and account.owner_user_id = reader and account.household_id = p_household_id),
    funding_count;
end;
$$;
revoke all on function public.read_family_separation_review(uuid) from public, anon, authenticated;
grant execute on function public.read_family_separation_review(uuid) to authenticated;
notify pgrst, 'reload schema';
