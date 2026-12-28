-- Pending digests belong to the reviewed request, which is deleted by the
-- existing Auth FK cascade. The surviving receipt contains no user data.
alter table public.account_deletion_requests
  add column outcome_receipt_digests text[] not null default '{}',
  add constraint account_deletion_receipt_limit check (cardinality(outcome_receipt_digests) <= 16);

create table mintea_account_deletion.outcome_receipts (
  token_digest text primary key check (token_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);
alter table mintea_account_deletion.outcome_receipts enable row level security;
revoke all on table mintea_account_deletion.outcome_receipts from public, anon, authenticated, service_role;
create index outcome_receipts_expiration on mintea_account_deletion.outcome_receipts (expires_at);

create function public.prepare_account_deletion_with_receipt(
  p_user_id uuid, p_review_revision text, p_receipt_digest text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  prepared jsonb;
begin
  if length(p_receipt_digest) is distinct from 64 or p_receipt_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid deletion receipt' using errcode = '22023';
  end if;
  prepared := public.prepare_reviewed_account_deletion(p_user_id, p_review_revision);
  if prepared -> 'blockedReason' is distinct from 'null'::jsonb then return prepared; end if;

  -- The reviewed prepare holds the Auth/request locks until this binding commits.
  -- Identical retries reuse a digest. A full list retains the 16 newest devices.
  update public.account_deletion_requests
    set outcome_receipt_digests = case
      when cardinality(outcome_receipt_digests) = 16 then outcome_receipt_digests[2:16]
      else outcome_receipt_digests end || p_receipt_digest
    where user_id = p_user_id and not (p_receipt_digest = any(outcome_receipt_digests));

  -- Do bounded cleanup only on a trusted write. Expiry is also checked on reads
  -- so an idle installation never continues to honor old capabilities.
  delete from mintea_account_deletion.outcome_receipts receipt
  where receipt.token_digest in (
    select expired.token_digest from mintea_account_deletion.outcome_receipts expired
    where expired.expires_at <= statement_timestamp() order by expired.expires_at
    limit 200 for update skip locked
  );
  return prepared;
end;
$$;

create function mintea_account_deletion.record_outcome_receipt()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- A request removed on its own, an incomplete request, and a soft-deleted
  -- Auth identity do not establish completion.
  if old.database_completed_at is not null and cardinality(old.outcome_receipt_digests) > 0
    and not exists (select 1 from auth.users where id = old.user_id) then
    insert into mintea_account_deletion.outcome_receipts (token_digest, expires_at)
    select digest, statement_timestamp() + interval '7 days'
    from unnest(old.outcome_receipt_digests) as digest
    on conflict (token_digest) do nothing;
  end if;
  return null;
end;
$$;

create trigger account_deletion_record_outcome_receipt
  after delete on public.account_deletion_requests for each row
  execute function mintea_account_deletion.record_outcome_receipt();

create function public.check_account_deletion_receipt(p_receipt_token text)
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
      and r.expires_at > statement_timestamp()
  );
end;
$$;

revoke all on function public.prepare_account_deletion_with_receipt(uuid,text,text),
  mintea_account_deletion.record_outcome_receipt(), public.check_account_deletion_receipt(text)
  from public, anon, authenticated, service_role;
grant execute on function public.prepare_account_deletion_with_receipt(uuid,text,text) to service_role;
grant execute on function public.check_account_deletion_receipt(text) to anon;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228064000', revision = null
    where singleton and contract = '20261228063000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
