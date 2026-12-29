-- Installed only by the disposable ledger harness, after pilot.sql and the
-- shared visibility gate. Make the competing requests wait on actual writes.
create trigger qa_pause_bank_feed_approval after insert on mintea_bank_pilot.batches
  for each row execute function public.qa_pause_capture_visibility_change();

create trigger qa_pause_bank_feed_overlap after update of amount_cents on public.transactions
  for each row when (old.description = 'Fictional Teller overlap race ledger row'
    and old.amount_cents is distinct from new.amount_cents)
  execute function public.qa_pause_capture_visibility_change();

create function public.qa_seed_teller_pilot(p_account uuid) returns uuid
language sql security definer set search_path = '' as $$
  insert into mintea_bank_pilot.connections (
    provider, environment, owner_id, household_id, membership_token, account_id, external_account_id,
    currency, consent_expires_at
  )
  select 'fixture', 'sandbox', account.owner_user_id, account.household_id, member.membership_token,
    account.id, 'fictional-teller-checking', account.currency::text, clock_timestamp() + interval '1 day'
  from public.accounts account
  join public.household_members member on member.user_id = account.owner_user_id and member.household_id = account.household_id
  join public.households household on household.id = account.household_id
  where account.id = p_account and account.name = 'Fictional Teller pilot destination'
    and household.plaid_environment = 'sandbox'
  returning id;
$$;

revoke all on function public.qa_seed_teller_pilot(uuid) from public, anon, authenticated;
grant execute on function public.qa_seed_teller_pilot(uuid) to service_role;
