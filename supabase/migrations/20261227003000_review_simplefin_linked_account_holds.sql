-- SimpleFIN uses a manual destination, while Plaid settles holds in the
-- linked account. Review overlaps there before approving the manual copies.
create table mintea_bridge.linked_overlap_previews (
  review_id uuid not null references mintea_bridge.posting_reviews(id) on delete cascade,
  request_id uuid not null,
  input_digest bytea not null check (octet_length(input_digest) = 32),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  primary key (review_id, request_id)
);
alter table mintea_bridge.linked_overlap_previews enable row level security;
revoke all on mintea_bridge.linked_overlap_previews from public, anon, authenticated, service_role;

do $patch$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  declarations text := '  pending integer[];';
  overlap_declarations text := $overlap_declarations$  linked_accounts uuid[];
  linked_posted integer[];
  linked_evidence jsonb;
  reviewed_linked_evidence jsonb;
  pending integer[];$overlap_declarations$;
  destination_lookup text := '  select * into destination from public.accounts account where account.id = p_account_id';
  overlap_lock text := $overlap_lock$  if prior.request_id is null then
    linked_accounts := array(
      select account.id from public.accounts account where account.owner_user_id = actor
        and account.household_id = active_home and account.currency::text = p_currency
        and account.type in ('depository', 'credit') and not account.is_hidden
        and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
        and account.plaid_item_id is not null and account.plaid_account_id is not null
    );
    if p_approved_lines is not null then
      -- Plaid takes account locks in this order before changing bank rows.
      -- Include the manual destination in the same order for transfer peers.
      perform 1 from public.accounts account where account.owner_user_id = actor
        and account.household_id = active_home
        and (account.id = p_account_id or account.id = any(linked_accounts))
        order by account.id for update of account;
    end if;
  end if;

$overlap_lock$;
  old_match text := $old_match$  select result.pending_match_lines, result.pending_match_deadlines into pending, deadlines
  from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, unknown_rows) result;$old_match$;
  overlap_match text := $overlap_match$  -- Match bank labels as well as amounts. A same-day amount on its own
  -- cannot identify a posting across different accounts.
  with incoming as materialized (
    select row.line, row.date, row.amount_cents,
      mintea_statement_import.payee_key(regexp_replace(row.description,
        '(?:[[:digit:]][ ./-]*){6,}[[:digit:]]', '••••', 'g')) as payee
    from jsonb_to_recordset(unknown_rows) row(line integer, date date, amount_cents bigint, description text)
  ), keys as materialized (
    select distinct date, amount_cents, payee from incoming where payee ~ '[[:alpha:]]'
  ), bank as materialized (
    select tx.id, facts.date, tx.authorized_date, facts.amount_cents, tx.is_pending,
      case when tx.deleted_at is not null then tx.plaid_pending_removed_at + interval '168 hours' end as retry_after,
      mintea_statement_import.payee_key(regexp_replace(coalesce(nullif(btrim(tx.original_description), ''), tx.description),
        '(?:[[:digit:]][ ./-]*){6,}[[:digit:]]', '••••', 'g')) as payee
    from public.accounts account
    join public.transactions tx on tx.account_id = account.id and tx.household_id = account.household_id
    -- A user can edit a bank transaction's displayed amount and date. Use
    -- committed provider facts when they belong to this exact linked entry.
    left join mintea_bank.transaction_observations observation on not tx.is_pending
      and observation.transaction_id = tx.id and observation.household_id = account.household_id
      and observation.account_id = account.id and observation.item_id = account.plaid_item_id
      and observation.plaid_account_id = account.plaid_account_id
      and observation.plaid_transaction_id = tx.plaid_transaction_id
    cross join lateral (select coalesce(observation.posted_date, tx.date) as date,
      coalesce(observation.amount_cents, tx.amount_cents) as amount_cents,
      coalesce(observation.currency, tx.currency) as currency) facts
    cross join (select min(date) - 7 as first_date, max(date) + 7 as last_date from keys) span
    where account.id = any(linked_accounts) and account.owner_user_id = actor
      and account.household_id = active_home and account.currency::text = p_currency
      and account.type in ('depository', 'credit') and not account.is_hidden
      and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
      and account.plaid_item_id is not null and account.plaid_account_id is not null
      and tx.plaid_transaction_id is not null and tx.parent_id is null and facts.currency = account.currency
      and (facts.date between span.first_date and span.last_date or tx.authorized_date between span.first_date and span.last_date)
      and (tx.deleted_at is null or (tx.is_pending and tx.deleted_at = tx.plaid_pending_removed_at
        and tx.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()))
  ), ranked_holds as (
    select keys.*, bank.retry_after, dense_rank() over (
      partition by bank.id order by (keys.amount_cents = bank.amount_cents) desc
    ) as strength
    from keys join bank using (payee)
    where bank.is_pending and (
      (keys.amount_cents = bank.amount_cents and
        (bank.date between keys.date - 7 and keys.date + 7 or bank.authorized_date between keys.date - 7 and keys.date + 7))
      -- A nearby modest increase may be a tip. Require the same payee and
      -- a debit, and keep exact amounts ahead of this lower-confidence match.
      or (keys.amount_cents < bank.amount_cents and bank.amount_cents < 0
        and keys.amount_cents >= bank.amount_cents::numeric * 1.30
        and (bank.date between keys.date - 1 and keys.date + 1 or bank.authorized_date between keys.date - 1 and keys.date + 1))
    )
  ), held as materialized (
    -- Defer ties because the bank may settle only one of the candidate rows.
    select date, amount_cents, payee, case when bool_and(retry_after is not null) then max(retry_after) end as retry_after
    from ranked_holds where strength = 1 group by date, amount_cents, payee
  ), settled as materialized (
    -- Include only bank posting days that can match the incoming keys.
    -- Joining on a day as well as the payee and cents avoids comparing
    -- every occurrence of a recurring charge to its entire history.
    select keys.date, keys.amount_cents, keys.payee,
      encode(sha256(convert_to(array_agg(distinct bank_day.id order by bank_day.id)::text, 'UTF8')), 'hex') as evidence
    from keys join (
      select bank.id, bank.payee, bank.amount_cents, day.date from bank
      cross join lateral (values (-2), (-1), (0), (1), (2), (null)) offsets(day)
      cross join lateral (
        select case when offsets.day is null then bank.authorized_date
          when bank.date between date '0001-01-01' and date '10000-01-01' then bank.date + offsets.day end as date
      ) day
      where not bank.is_pending
    ) bank_day using (date, amount_cents, payee)
    group by keys.date, keys.amount_cents, keys.payee
  )
  select
    array(select incoming.line from incoming join held using (date, amount_cents, payee) order by incoming.line),
    coalesce((select jsonb_object_agg(incoming.line, held.retry_after) from incoming join held using (date, amount_cents, payee)
      where held.retry_after is not null), '{}'),
    array(select incoming.line from incoming join settled using (date, amount_cents, payee) order by incoming.line),
    coalesce((select jsonb_object_agg(incoming.line, settled.evidence) from incoming join settled using (date, amount_cents, payee)), '{}')
  into pending, deadlines, linked_posted, linked_evidence;$overlap_match$;
  availability text := '  available := array(select unnest(requested_lines) as line except select unnest(exact || changed || possible || pending) order by line);';
  overlap_possible text := $overlap_possible$  -- Keep settled cross-account matches subject to explicit row approval.
  -- Reclassifying a hold as posted invalidates an approval from either preview.
  possible := array(select unnest(possible || linked_posted) as line except select unnest(pending) order by line);

  if p_approved_lines is null then
    if linked_evidence = '{}' then
      delete from mintea_bridge.linked_overlap_previews
        where review_id = review.id and request_id = p_request_id;
    else
      insert into mintea_bridge.linked_overlap_previews (review_id, request_id, input_digest, evidence)
      values (review.id, p_request_id, input_hash, linked_evidence)
      on conflict (review_id, request_id) do update
        set input_digest = excluded.input_digest, evidence = excluded.evidence;
    end if;
  elsif cardinality(p_override_lines) > 0
    and p_reviewed_possible_lines is not distinct from possible and p_reviewed_pending_lines is not distinct from pending then
    -- A destination match can already make a line possible. Require a
    -- fresh preview if linked evidence changed for a row chosen anyway.
    select preview.evidence into reviewed_linked_evidence from mintea_bridge.linked_overlap_previews preview
      where preview.review_id = review.id and preview.request_id = p_request_id and preview.input_digest = input_hash;
    if exists (select 1 from unnest(p_override_lines) choice(line)
      where (linked_evidence->(choice.line::text)) is distinct from (reviewed_linked_evidence->(choice.line::text))) then
      raise exception 'Linked account matches changed. Preview SimpleFIN again.' using errcode = '40001';
    end if;
  end if;

$overlap_possible$;
begin
  if array_length(string_to_array(definition, declarations), 1) is distinct from 2
    or array_length(string_to_array(definition, destination_lookup), 1) is distinct from 2
    or array_length(string_to_array(definition, old_match), 1) is distinct from 2
    or array_length(string_to_array(definition, availability), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN overlap review';
  end if;
  execute replace(replace(replace(replace(definition, declarations, overlap_declarations),
    destination_lookup, overlap_lock || destination_lookup), old_match, overlap_match),
    availability, overlap_possible || availability);
end
$patch$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227003000', revision = null
    where singleton and contract = '20261227001000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
