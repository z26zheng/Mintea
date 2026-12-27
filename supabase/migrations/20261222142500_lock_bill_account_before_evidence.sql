-- A move locks both accounts, then the payment. If a bill took the payment
-- first, the account foreign key could wait on the move while the move
-- waited on that same payment. Take the account's key lock up front.
create function public.lock_recurring_bill_evidence_account()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if cardinality(new.evidence_ids) = 0 then return new; end if;
  if tg_op = 'UPDATE' and new.evidence_ids is not distinct from old.evidence_ids
      and new.account_id is not distinct from old.account_id
      and new.household_id is not distinct from old.household_id then
    return new;
  end if;

  perform 1 from public.accounts account
    where account.id = new.account_id and account.household_id = new.household_id
    for key share;
  if not found then
    raise exception 'A payment is no longer available for this bill' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.lock_recurring_bill_evidence_account() from public, anon, authenticated, service_role;

-- PostgreSQL runs BEFORE ROW triggers in name order. This guard must fire
-- before recurring_bill_plan_evidence, which locks the selected payments.
create trigger recurring_bill_account_guard
before insert or update of evidence_ids, account_id, household_id on public.recurring_bill_plans
for each row execute function public.lock_recurring_bill_evidence_account();

-- This patch changes locking, not the public API. Require a verified build
-- with the guard installed before web promotion can resume.
update mintea_deploy.backend set revision = null where singleton;
