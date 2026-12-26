-- Require the reviewed confirmation RPC before publishing the new client.
do $release$
declare
  confirmation constant text := 'public.confirm_manual_account_balance(uuid,timestamptz,bigint,text,date,bigint,text)';
begin
  if to_regprocedure(confirmation) is null
    or not has_function_privilege('authenticated', confirmation, 'execute')
    or has_function_privilege('anon', confirmation, 'execute')
    or has_function_privilege('service_role', confirmation, 'execute') then
    raise exception 'Could not verify manual balance confirmation';
  end if;
  update mintea_deploy.backend set contract = '20261222146000', revision = null
    where singleton and contract = '20261222144000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
