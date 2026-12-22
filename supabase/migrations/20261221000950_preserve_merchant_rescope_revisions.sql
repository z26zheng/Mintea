-- Merchant rescoping is a reference rewrite. Keep the original revision on
-- Plaid pending rows so the later intent backfill can identify older edits.
-- Run after transactions_updated_at, only inside the trusted rescope write.
create function public.preserve_pending_merchant_rescope_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_pending and old.plaid_transaction_id is not null
      and new.merchant_id is distinct from old.merchant_id
      and current_user = (select pg_get_userbyid(relowner) from pg_class where oid = tg_relid)
      and to_regclass('pg_temp.merchant_account_map') is not null
      and to_jsonb(new) - array['merchant_id', 'updated_at'] =
          to_jsonb(old) - array['merchant_id', 'updated_at'] then
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

revoke all on function public.preserve_pending_merchant_rescope_revision() from public, anon, authenticated;

create trigger zz_preserve_pending_merchant_rescope_revision
before update of merchant_id on public.transactions
for each row execute function public.preserve_pending_merchant_rescope_revision();
