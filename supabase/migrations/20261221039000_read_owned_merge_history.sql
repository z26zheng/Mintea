-- A historical merge is evidence about an archive, not an inverse receipt.
-- Only the current owner who performed the merge can read the retained facts.
create index accounts_merge_history_owner_idx
  on public.accounts (household_id, owner_user_id, merged_at desc, id desc)
  where merged_at is not null and deleted_at is not null;

create function public.read_owned_merge_history(
  p_household_id uuid, p_before_at timestamptz default null, p_before_id uuid default null
)
returns table (
  source_id uuid, source_name text, currency text, merged_at timestamptz,
  retained_archived_entries bigint, retained_balance_dates bigint,
  kept_account_id uuid, kept_account_name text, kept_account_status text
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  reader record;
begin
  select principal.* into reader from public.manual_account_recovery_principal() principal
    where principal.household_id = p_household_id;
  if not found then
    raise exception 'This merge history is unavailable.' using errcode = '42501';
  end if;

  return query
  with page as (
    select source.id, source.name, source.currency, source.household_id, source.owner_user_id,
      source.merged_at, source.merged_into_account_id
    from public.accounts source
    where source.owner_user_id = reader.owner_id and source.household_id = reader.household_id
      and source.merged_by_user_id = reader.owner_id
      and source.deleted_at is not null and source.merged_at is not null
      and ((p_before_at is null and p_before_id is null) or (source.merged_at, source.id) < (p_before_at, p_before_id))
    order by source.merged_at desc, source.id desc
    limit 21
  )
  select source.id, source.name, source.currency::text, source.merged_at,
    (select count(*) from public.transactions entry
      where entry.account_id = source.id and entry.household_id = source.household_id
        and entry.parent_id is null and entry.deleted_at is not null),
    (select count(*) from public.account_balances balance
      where balance.account_id = source.id and balance.household_id = source.household_id),
    case when kept.deleted_at is null and kept.merged_into_account_id is null then kept.id end,
    kept.name,
    case when kept.id is null then 'unavailable'
      when kept.deleted_at is not null or kept.merged_into_account_id is not null then 'archived'
      when kept.is_hidden then 'hidden'
      else 'active'
    end
  from page source
  left join public.accounts kept on kept.id = source.merged_into_account_id
    and kept.household_id = source.household_id and kept.owner_user_id = source.owner_user_id
  order by source.merged_at desc, source.id desc;
end;
$$;

revoke all on function public.read_owned_merge_history(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.read_owned_merge_history(uuid, timestamptz, uuid) to authenticated;
