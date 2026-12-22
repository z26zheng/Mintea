-- Page by immutable review ID so a review crossing from pending to history
-- remains discoverable during the scan. Preserve the legacy read RPC.
create index plaid_activity_reviews_owner_review_idx
  on public.plaid_activity_reviews(owner_user_id, id) where obsolete_at is null;

create function public.read_plaid_activity_review_page(p_after_id uuid, p_limit integer)
returns table (
  id uuid, item_id uuid, account_name text, description text, kind text, revision uuid, state text,
  old_amount bigint, old_currency text, old_date date, bank_amount bigint, bank_currency text, bank_date date,
  allocations jsonb, applied_transaction_id uuid, can_restore boolean, created_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select r.id, r.item_id, account.name, source.description, r.kind, r.revision,
    case when r.restored_at is not null then 'restored'
      when r.applied_at is not null then 'applied' when r.approved_at is not null then 'approved' else 'pending' end,
    r.old_amount, r.old_currency, r.old_date, r.bank_amount, r.bank_currency, r.bank_date,
    case when r.kind = 'split_currency' then (
      select coalesce(jsonb_agg(jsonb_build_object('description', part->>'description',
        'amount_cents', part->'amount_cents', 'currency', part->>'currency') order by part->>'id'), '[]')
      from jsonb_array_elements(r.allocation_snapshot) part
    ) else '[]'::jsonb end,
    case when active.deleted_at is null then active.id else null end,
    coalesce(r.kind = 'split_currency' and r.applied_at is not null and r.restored_at is null
      and active.id is not null and active.deleted_at is null and not active.has_splits and active.transfer_pair_id is null
      and public.transaction_rule_allowed_category(active.category_id)
      and coalesce(active.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
      and (select count(*) >= 2 and sum(t.amount_cents) = active.amount_cents and bool_and(t.currency = active.currency)
           from public.transactions t where t.plaid_activity_review_id = r.id and t.account_id = r.account_id
             and t.household_id = r.household_id and t.deleted_at is not null), false), r.created_at
  from public.plaid_activity_reviews r
  join public.accounts account on account.id = r.account_id and account.household_id = r.household_id
    and account.owner_user_id = r.owner_user_id
  join public.profiles profile on profile.id = r.owner_user_id and profile.household_id = r.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  join public.transactions source on source.id = r.source_id and source.account_id = account.id
  left join public.transactions active on active.id = r.applied_transaction_id and active.account_id = account.id
  where r.owner_user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
    and (p_after_id is null or r.id > p_after_id)
    and account.deleted_at is null and account.merged_into_account_id is null and r.obsolete_at is null
    and (r.applied_at is not null or exists (
      select 1 from public.plaid_items item where item.id = r.item_id and item.id = account.plaid_item_id
        and item.owner_user_id = r.owner_user_id and item.disconnect_requested_at is null
    ))
  order by r.id limit greatest(1, least(coalesce(p_limit, 100), 200));
$$;

revoke all on function public.read_plaid_activity_review_page(uuid, integer) from public, anon;
grant execute on function public.read_plaid_activity_review_page(uuid, integer) to authenticated;
