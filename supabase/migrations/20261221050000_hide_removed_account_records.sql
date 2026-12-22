-- Tombstones are reached through reviewed owner recovery and merge history,
-- never through the live account API. Preserve existing write checks for a
-- proposed row so allowed live-to-archived transitions can still finish.
create policy accounts_active_client_rows on public.accounts
  as restrictive for all to authenticated
  using (deleted_at is null and merged_into_account_id is null)
  with check (true);

-- Dependent rows share the same active account boundary. Hidden live
-- accounts keep their existing history and Family visibility.
create or replace function public.current_visible_account_ids()
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select account.id
  from public.accounts account
  where account.household_id in (select public.current_household_ids())
    and account.deleted_at is null and account.merged_into_account_id is null
    and (account.visibility = 'family' or account.owner_user_id = (select auth.uid()));
$$;

-- A previously shared account no longer makes its connection visible.
create or replace function public.get_visible_bank_connections()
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
           and a.visibility = 'family' and a.deleted_at is null and a.merged_into_account_id is null
      )
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221050000', revision = null
    where singleton and contract = '20261221049000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
