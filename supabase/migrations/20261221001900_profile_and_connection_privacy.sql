-- Protect fields managed by membership, calendar and bank workflows even on
-- projects whose default grants include UPDATE on the entire table.
revoke insert, update, delete on public.profiles from public, anon, authenticated;
grant update (display_name) on public.profiles to authenticated;
revoke insert, update, delete on public.plaid_items from public, anon, authenticated;
grant update (plaid_phone_number) on public.plaid_items to authenticated;

-- A shared account should never grant access to the owner's returning-user
-- phone, Plaid Item identifier, transaction cursor or raw error text.
drop policy if exists plaid_items_read on public.plaid_items;
create policy plaid_items_read on public.plaid_items
  for select to authenticated using (
    owner_user_id = (select auth.uid())
    and household_id in (select public.current_household_ids())
  );

create function public.get_visible_bank_connections()
returns table (
  id uuid, household_id uuid, owner_user_id uuid,
  plaid_institution_id text, institution_name text, institution_logo text,
  plaid_phone_number text, status public.plaid_item_status,
  error_code text, error_message text, last_synced_at timestamptz,
  last_balance_refreshed_at timestamptz, consent_expires_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select item.id, item.household_id, item.owner_user_id,
         item.plaid_institution_id, item.institution_name, item.institution_logo,
         case when item.owner_user_id = member.user_id then item.plaid_phone_number end,
         item.status,
         case when item.owner_user_id = member.user_id then item.error_code end,
         case when item.owner_user_id = member.user_id then item.error_message end,
         item.last_synced_at, item.last_balance_refreshed_at, item.consent_expires_at
    from public.plaid_items item
    join public.household_members member on member.household_id = item.household_id
      and member.user_id = (select auth.uid())
    join public.profiles profile on profile.id = member.user_id and profile.household_id = item.household_id
   where item.owner_user_id = member.user_id
      or exists (
        select 1 from public.accounts a
         where a.plaid_item_id = item.id and a.household_id = item.household_id
           and a.owner_user_id = item.owner_user_id
           and a.visibility = 'family' and a.deleted_at is null
      )
$$;
revoke all on function public.get_visible_bank_connections() from public, anon;
grant execute on function public.get_visible_bank_connections() to authenticated;
