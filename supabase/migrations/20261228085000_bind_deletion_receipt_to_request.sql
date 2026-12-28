-- A digest must identify at most one deletion, including while its account
-- is still present. Settled and retired entries keep only an anonymous digest.
-- Fence old prepare and cascade writes before taking the registry DDL lock.
lock table public.account_deletion_requests in exclusive mode;

alter table mintea_account_deletion.outcome_receipts
  alter column expires_at drop not null,
  add column pending_user_id uuid references public.account_deletion_requests(user_id) deferrable initially deferred,
  add column is_confirmed boolean not null default true,
  add constraint outcome_receipts_state check (
    (pending_user_id is not null and expires_at is null and not is_confirmed)
    or (pending_user_id is null and expires_at is not null and isfinite(expires_at))
  );

alter table mintea_account_deletion.outcome_receipts alter column is_confirmed drop default;
create index outcome_receipts_pending_user on mintea_account_deletion.outcome_receipts (pending_user_id)
  where pending_user_id is not null;

-- Older workers allowed multiple requests to register one digest. Retire
-- ambiguous entries, including collisions with an already completed receipt.
-- None of the devices holding such a capability can establish which request it
-- belongs to. Keep the retirement for the lifetime of those saved capabilities.
with bindings as (
  select token.digest, array_agg(distinct request.user_id) as users
  from public.account_deletion_requests request
  cross join lateral unnest(request.outcome_receipt_digests) token(digest)
  group by token.digest
)
insert into mintea_account_deletion.outcome_receipts as receipt
  (token_digest, expires_at, pending_user_id, is_confirmed)
select digest,
  case when cardinality(users) > 1 then statement_timestamp() + interval '7 days' end,
  case when cardinality(users) = 1 then users[1] end,
  false
from bindings
on conflict (token_digest) do update
  set expires_at = greatest(receipt.expires_at, statement_timestamp() + interval '7 days'),
      pending_user_id = null,
      is_confirmed = false;

update public.account_deletion_requests request
set outcome_receipt_digests = array(
  select token.digest from unnest(request.outcome_receipt_digests) with ordinality token(digest, position)
  join mintea_account_deletion.outcome_receipts receipt on receipt.token_digest = token.digest
    and receipt.pending_user_id = request.user_id
  order by token.position
)
where cardinality(request.outcome_receipt_digests) > 0;

create or replace function public.prepare_account_deletion_with_receipt(
  p_user_id uuid, p_review_revision text, p_receipt_digest text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  prepared jsonb;
  saved text[];
begin
  if length(p_receipt_digest) is distinct from 64 or p_receipt_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid deletion receipt' using errcode = '22023';
  end if;
  prepared := public.prepare_reviewed_account_deletion(p_user_id, p_review_revision);
  if prepared -> 'blockedReason' is distinct from 'null'::jsonb then return prepared; end if;

  -- The reviewed prepare holds the Auth/request locks. The unique insert
  -- serializes this digest even against a different identity or completion.
  insert into mintea_account_deletion.outcome_receipts as receipt
    (token_digest, expires_at, pending_user_id, is_confirmed)
  values (p_receipt_digest, null, p_user_id, false)
  on conflict (token_digest) do update
    set expires_at = null, pending_user_id = excluded.pending_user_id, is_confirmed = false
    where receipt.pending_user_id = excluded.pending_user_id or receipt.expires_at <= statement_timestamp();
  if not found then
    -- Roll back a newly prepared deletion and reveal no details of the binding.
    raise exception 'Invalid deletion receipt' using errcode = '22023';
  end if;

  select outcome_receipt_digests into strict saved from public.account_deletion_requests where user_id = p_user_id;
  if not (p_receipt_digest = any(saved)) then
    if cardinality(saved) = 16 then
      -- Discard the oldest device's active receipt without freeing the
      -- capability for another account while that device might still use it.
      update mintea_account_deletion.outcome_receipts
        set expires_at = statement_timestamp() + interval '7 days', pending_user_id = null
        where token_digest = saved[1] and pending_user_id = p_user_id;
      saved := saved[2:16];
    end if;
    update public.account_deletion_requests
      set outcome_receipt_digests = saved || p_receipt_digest where user_id = p_user_id;
  end if;

  delete from mintea_account_deletion.outcome_receipts receipt
  where receipt.token_digest in (
    select expired.token_digest from mintea_account_deletion.outcome_receipts expired
    where expired.expires_at <= statement_timestamp() order by expired.expires_at
    limit 200 for update skip locked
  );
  return prepared;
end;
$$;

create or replace function mintea_account_deletion.record_outcome_receipt()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- This also releases the deferred request FK. A direct or incomplete
  -- removal retires the capability without establishing completion.
  update mintea_account_deletion.outcome_receipts
    set pending_user_id = null, expires_at = statement_timestamp() + interval '7 days',
      is_confirmed = old.database_completed_at is not null
        and not exists (select 1 from auth.users where id = old.user_id)
    where pending_user_id = old.user_id;
  return null;
end;
$$;

create or replace function public.check_account_deletion_receipt(p_receipt_token text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST' then
    raise sqlstate 'PT405' using message = 'Use POST to check deletion status';
  end if;
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  if length(p_receipt_token) is distinct from 64 or p_receipt_token !~ '^[0-9a-f]{64}$' then return false; end if;
  return exists (
    select 1 from mintea_account_deletion.outcome_receipts r
    where r.token_digest = encode(sha256(convert_to(p_receipt_token, 'UTF8')), 'hex')
      and r.is_confirmed and r.expires_at > statement_timestamp()
  );
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228085000', revision = null
    where singleton and contract = '20261228084000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
