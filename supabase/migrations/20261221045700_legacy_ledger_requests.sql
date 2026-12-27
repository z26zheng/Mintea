-- Older Mintea tabs submit CSV rows with the profile denomination, and can
-- clear a newer Family review assignment just by editing a memo. Stop those
-- direct API requests before a first row changes. The client identifier is
-- compatibility metadata only. RLS, MFA and revision checks still apply.
create function public.check_legacy_ledger_request()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  path text := current_setting('request.path', true);
begin
  if current_setting('role', true) = 'authenticated'
    and path in ('/transactions', '/rpc/set_transaction_tags', '/rpc/bulk_tag_transactions',
      '/rpc/link_transfer_pair', '/rpc/unlink_transfer_pair', '/rpc/soft_delete_transaction')
    and (nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info')
      is distinct from 'mintea/ledger-v2'
  then
    if tg_table_name = 'transactions' and tg_op = 'INSERT' then
      -- The original single-entry form sends needs_review=false. It has
      -- its own account and profile currency check. CSV always sends true.
      if new.needs_review and path = '/transactions' then
        raise exception 'Reopen Mintea or update the app to review this CSV before importing.' using errcode = 'PT409';
      end if;
    else
      raise exception 'Reopen Mintea or update the app to review the latest transaction before editing.' using errcode = 'PT409';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.check_legacy_ledger_request() from public, anon, authenticated;

create trigger transactions_check_legacy_ledger_request
before insert or update or delete on public.transactions
for each row execute function public.check_legacy_ledger_request();

create trigger transaction_tags_check_legacy_ledger_request
before insert or delete on public.transaction_tags
for each row execute function public.check_legacy_ledger_request();
