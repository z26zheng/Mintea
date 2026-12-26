-- Only publish interrupted recording checks after the session-bound lookup
-- is available to signed-in readers and inaccessible to the other API roles.
do $release$
begin
  if to_regprocedure('public.check_manual_recording(uuid,text)') is null
    or not has_function_privilege('authenticated', 'public.check_manual_recording(uuid,text)', 'execute')
    or has_function_privilege('anon', 'public.check_manual_recording(uuid,text)', 'execute')
    or has_function_privilege('service_role', 'public.check_manual_recording(uuid,text)', 'execute') then
    raise exception 'Could not verify the private recording check';
  end if;
  update mintea_deploy.backend set contract = '20261222144000', revision = null
    where singleton and contract = '20261222142000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
