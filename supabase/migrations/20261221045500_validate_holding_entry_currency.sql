-- Existing writers can omit currency. When the editor supplies the reviewed
-- currency, check it against the locked account before persisting any amounts.
create or replace function public.validate_investment_holding()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  account_currency text;
  reporting_timezone text;
begin
  select upper(a.currency::text), h.timezone
    into account_currency, reporting_timezone
  from public.accounts a
  join public.households h on h.id = a.household_id
  where a.id = new.account_id and a.type = 'investment' and a.deleted_at is null and not a.is_hidden
  for share of a;

  if not found then
    raise exception 'The investment account is unavailable.' using errcode = '22023';
  end if;

  if new.price_as_of > (now() at time zone reporting_timezone)::date then
    raise exception 'Use today or an earlier date for the price.' using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    if new.currency is not null and new.currency::text is distinct from account_currency then
      raise exception 'The account currency changed. Reopen the holding editor and review the amounts.'
        using errcode = 'MTH01';
    end if;
    new.currency := account_currency;
  elsif new.account_id is distinct from old.account_id or new.currency is distinct from old.currency then
    raise exception 'The account and original price currency cannot be changed.' using errcode = '22023';
  end if;

  new.name := btrim(new.name);
  new.ticker := nullif(upper(btrim(new.ticker)), '');
  return new;
end;
$$;

grant insert (currency) on public.investment_holdings to authenticated;
