-- Some older tabs can still submit a budget upsert with no revision, share
-- an account with a changed audience, or join a household with no review.
-- Fail before dispatching those Data API writes, including writes that would
-- match zero rows. Existing read-only requests and the single-entry editor
-- remain available. The client hint is for compatibility, never authorization.
create or replace function public.enforce_financial_mfa()
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  method text := current_setting('request.method', true);
  path text := current_setting('request.path', true);
begin
  if current_user <> 'authenticated' then return; end if;
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  if method in ('POST', 'PATCH', 'PUT', 'DELETE') and (
    path in ('/accounts', '/account_balances', '/property_details', '/plaid_items',
      '/budget_category_plans', '/merchants', '/rpc/accept_family_invitation',
      '/rpc/delete_category_group', '/rpc/set_reporting_timezone', '/rpc/soft_delete_account')
    or (method <> 'POST' and path in ('/categories', '/category_groups', '/tags'))
  ) and (nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info')
      is distinct from 'mintea/ledger-v2'
  then
    raise sqlstate 'PT409' using message = 'Reopen Mintea or update the app to review the latest details before saving.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
