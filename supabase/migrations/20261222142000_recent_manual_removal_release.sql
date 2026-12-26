-- Keep the prior preview for clients already installed. Publish a new client
-- only when the account-aware review runs for the authenticated owner.
do $release$
begin
  if to_regprocedure('public.recent_manual_transaction_removal_v2(uuid)') is null
    or not has_function_privilege('authenticated', 'public.recent_manual_transaction_removal_v2(uuid)', 'execute')
    or has_function_privilege('anon', 'public.recent_manual_transaction_removal_v2(uuid)', 'execute') then
    raise exception 'The updated private removal review is unavailable';
  end if;
  update mintea_deploy.backend set contract = '20261222142000', revision = null
    where singleton and contract = '20261222140000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
