-- The pre-upgrade entry screen displays the profile currency but omits the
-- transaction currency. A USD default can misstate an amount in another
-- denomination. An explicit currency from a current writer takes precedence.
alter table public.transactions alter column currency drop default;

create function public.set_legacy_transaction_currency()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  account_currency char(3);
  profile_currency char(3);
  account_hidden boolean;
begin
  if new.currency is not null then return new; end if;
  if current_user <> 'authenticated' or new.parent_id is not null or new.plaid_transaction_id is not null then
    new.currency := 'USD';
    return new;
  end if;

  select account.currency, profile.currency, account.is_hidden into account_currency, profile_currency, account_hidden
  from public.accounts account
  join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = account.household_id
  where account.id = new.account_id and account.household_id = new.household_id
    and account.deleted_at is null and account.merged_into_account_id is null
  for share of account;

  -- Preserve the normal transaction RLS error for inaccessible accounts.
  if not found then return new; end if;
  if account_hidden then
    raise exception 'This account is unavailable.' using errcode = 'P0002';
  end if;
  if account_currency is distinct from profile_currency then
    raise exception 'Update or reopen Mintea to enter this transaction in its account currency.' using errcode = '22023';
  end if;

  new.currency := account_currency;
  return new;
end;
$$;

revoke all on function public.set_legacy_transaction_currency() from public, anon, authenticated;
create trigger transactions_set_legacy_currency before insert on public.transactions
for each row execute function public.set_legacy_transaction_currency();
