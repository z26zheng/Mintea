-- P6.1: account metadata and account-owned history are owner-controlled.
-- Family membership grants visibility and collaboration on transactions, but it
-- must not grant stewardship of another member's bank or manual account.

drop policy if exists accounts_update on public.accounts;
create policy accounts_update_owner on public.accounts
  for update to authenticated
  using (
    household_id in (select public.current_household_ids())
    and owner_user_id = (select auth.uid())
  )
  with check (
    household_id in (select public.current_household_ids())
    and owner_user_id = (select auth.uid())
  );

drop policy if exists account_balances_rw on public.account_balances;
create policy account_balances_read on public.account_balances
  for select to authenticated
  using (account_id in (select public.current_visible_account_ids()));

create policy account_balances_insert_owner on public.account_balances
  for insert to authenticated
  with check (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  );

create policy account_balances_update_owner on public.account_balances
  for update to authenticated
  using (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
  )
  with check (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  );

create policy account_balances_delete_owner on public.account_balances
  for delete to authenticated
  using (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
  );

drop policy if exists property_details_rw on public.property_details;
create policy property_details_read on public.property_details
  for select to authenticated
  using (account_id in (select public.current_visible_account_ids()));

create policy property_details_insert_owner on public.property_details
  for insert to authenticated
  with check (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  );

create policy property_details_update_owner on public.property_details
  for update to authenticated
  using (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
  )
  with check (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
    and household_id in (select public.current_household_ids())
  );

create policy property_details_delete_owner on public.property_details
  for delete to authenticated
  using (
    account_id in (
      select account.id
        from public.accounts as account
       where account.owner_user_id = (select auth.uid())
    )
  );
