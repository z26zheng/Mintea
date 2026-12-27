-- Keep Plaid hold evidence separate from posted facts used by bank restore.
create table mintea_bank.pending_transaction_observations (
  transaction_id uuid primary key references public.transactions(id) on delete cascade,
  item_id uuid not null references public.plaid_items(id) on delete cascade,
  household_id uuid not null,
  account_id uuid not null,
  plaid_account_id text not null,
  plaid_transaction_id text not null,
  amount_cents bigint not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  bank_date date not null check (isfinite(bank_date))
);
create index pending_transaction_observations_item_idx on mintea_bank.pending_transaction_observations(item_id);
alter table mintea_bank.pending_transaction_observations enable row level security;
revoke all on mintea_bank.pending_transaction_observations from public, anon, authenticated, service_role;

do $patch$
declare
  writer text := pg_get_functiondef(
    'public.apply_plaid_transaction_delta_internal(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])'::regprocedure
  );
  importer text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  writer_declaration text := '  before_revisions jsonb;';
  writer_call text := '  select * into result from public.apply_plaid_transaction_delta_ledger(';
  writer_return text := '  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported;';
  read_pending_revisions text := $read_pending_revisions$  -- The reviewed sync already holds the Item and affected account locks.
  -- Sample the ledger revision so a replayed add cannot overwrite an observation.
  select coalesce(jsonb_object_agg(entry.id, entry.updated_at), '{}') into before_pending_revisions
  from (
    select distinct change.plaid_account_id, change.plaid_transaction_id
    from jsonb_to_recordset(p_changes) change(plaid_account_id text, plaid_transaction_id text, is_pending boolean)
    where change.is_pending
  ) changed
  join public.accounts account on account.plaid_item_id = p_item_id and account.household_id = p_household_id
    and account.plaid_account_id = changed.plaid_account_id
  join public.transactions entry on entry.account_id = account.id and entry.household_id = account.household_id
    and entry.plaid_transaction_id = changed.plaid_transaction_id;

$read_pending_revisions$;
  write_pending_observations text := $write_pending_observations$  if result.applied then
    with holds as (
      select change.plaid_account_id, change.plaid_transaction_id,
        min(change.amount_cents) as amount_cents, min(upper(btrim(change.currency))) as currency,
        min(change.date) as bank_date
      from jsonb_to_recordset(p_changes) change(
        plaid_account_id text, plaid_transaction_id text, amount_cents bigint, currency text, date date, is_pending boolean
      )
      where change.is_pending
      group by change.plaid_account_id, change.plaid_transaction_id
      having count(*) = 1
    )
    insert into mintea_bank.pending_transaction_observations (
      transaction_id, item_id, household_id, account_id, plaid_account_id, plaid_transaction_id, amount_cents, currency, bank_date
    )
    select entry.id, p_item_id, p_household_id, account.id, holds.plaid_account_id, holds.plaid_transaction_id,
      holds.amount_cents, holds.currency, holds.bank_date
    from holds
    join public.accounts account on account.plaid_item_id = p_item_id and account.household_id = p_household_id
      and account.plaid_account_id = holds.plaid_account_id and account.deleted_at is null
    join public.transactions entry on entry.account_id = account.id and entry.household_id = account.household_id
      and entry.plaid_transaction_id = holds.plaid_transaction_id
    where entry.is_pending and entry.deleted_at is null and entry.parent_id is null
      and holds.amount_cents <> 0 and holds.currency ~ '^[A-Z]{3}$' and isfinite(holds.bank_date)
      and entry.updated_at is distinct from (before_pending_revisions->>entry.id::text)::timestamptz
    on conflict (transaction_id) do update set
      item_id = excluded.item_id, household_id = excluded.household_id, account_id = excluded.account_id,
      plaid_account_id = excluded.plaid_account_id, plaid_transaction_id = excluded.plaid_transaction_id,
      amount_cents = excluded.amount_cents, currency = excluded.currency, bank_date = excluded.bank_date;

    -- A removed hold remains evidence during the existing seven-day window.
    delete from mintea_bank.pending_transaction_observations observed where observed.item_id = p_item_id
      and not exists (
        select 1 from public.transactions entry where entry.id = observed.transaction_id
          and entry.household_id = observed.household_id and entry.account_id = observed.account_id
          and entry.plaid_transaction_id = observed.plaid_transaction_id and entry.is_pending
          and (entry.deleted_at is null or (entry.deleted_at = entry.plaid_pending_removed_at
            and entry.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()))
      );
  end if;

$write_pending_observations$;
  bank_query text := $bank_query$    select tx.id, facts.date, tx.authorized_date, facts.amount_cents, tx.is_pending,$bank_query$;
  bank_evidence text := $bank_evidence$    select tx.id, facts.date, tx.authorized_date, facts.amount_cents, tx.is_pending,
      tx.amount_overridden and pending_observation.transaction_id is null
        and (tx.authorized_date is not null or not tx.date_overridden) as legacy_amount_override,
      case when not tx.date_overridden then tx.date end as legacy_bank_day,$bank_evidence$;
  old_facts text := $old_facts$    cross join lateral (select coalesce(observation.posted_date, tx.date) as date,
      coalesce(observation.amount_cents, tx.amount_cents) as amount_cents,
      coalesce(observation.currency, tx.currency) as currency) facts$old_facts$;
  new_facts text := $new_facts$    left join mintea_bank.pending_transaction_observations pending_observation on tx.is_pending
      and pending_observation.transaction_id = tx.id and pending_observation.household_id = account.household_id
      and pending_observation.account_id = account.id and pending_observation.item_id = account.plaid_item_id
      and pending_observation.plaid_account_id = account.plaid_account_id
      and pending_observation.plaid_transaction_id = tx.plaid_transaction_id
    cross join lateral (select coalesce(observation.posted_date, pending_observation.bank_date, tx.date) as date,
      coalesce(observation.amount_cents, pending_observation.amount_cents, tx.amount_cents) as amount_cents,
      coalesce(observation.currency, pending_observation.currency, tx.currency) as currency) facts$new_facts$;
  hold_rank text := $hold_rank$      partition by bank.id order by (keys.amount_cents = bank.amount_cents) desc$hold_rank$;
  ranked_hold text := $ranked_hold$      partition by bank.id order by (not bank.legacy_amount_override and keys.amount_cents = bank.amount_cents) desc$ranked_hold$;
  hold_filter text := $hold_filter$    where bank.is_pending and ($hold_filter$;
  verified_hold text := $verified_hold$    where bank.is_pending and (
      -- Older edited holds lack raw cents. Compare their original payee and
      -- exact bank day only. The edited amount cannot prove a better match.
      (bank.legacy_amount_override and keys.date in (bank.legacy_bank_day, bank.authorized_date))
      or (not bank.legacy_amount_override and ($verified_hold$;
  hold_end text := $hold_end$        and (bank.date between keys.date - 1 and keys.date + 1 or bank.authorized_date between keys.date - 1 and keys.date + 1))
    )$hold_end$;
begin
  if array_length(string_to_array(writer, writer_declaration), 1) is distinct from 2
    or array_length(string_to_array(writer, writer_call), 1) is distinct from 2
    or array_length(string_to_array(writer, writer_return), 1) is distinct from 2
    or array_length(string_to_array(importer, bank_query), 1) is distinct from 2
    or array_length(string_to_array(importer, old_facts), 1) is distinct from 2
    or array_length(string_to_array(importer, hold_rank), 1) is distinct from 2
    or array_length(string_to_array(importer, hold_filter), 1) is distinct from 2
    or array_length(string_to_array(importer, hold_end), 1) is distinct from 2 then
    raise exception 'Could not identify the Plaid pending observation and SimpleFIN match definitions';
  end if;
  execute replace(replace(replace(writer, writer_declaration, writer_declaration || E'\n  before_pending_revisions jsonb;'),
    writer_call, read_pending_revisions || writer_call), writer_return, write_pending_observations || writer_return);
  execute replace(replace(replace(replace(replace(importer, bank_query, bank_evidence), old_facts, new_facts),
    hold_rank, ranked_hold), hold_filter, verified_hold), hold_end, hold_end || '))');
end
$patch$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227010000', revision = null
    where singleton and contract = '20261227004500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
