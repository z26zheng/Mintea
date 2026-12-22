-- The new workers and deletion preview must be deployed together.
do $release$
begin
  update mintea_deploy.backend set contract = '20261222130000', revision = null
    where singleton and contract = '20261221057000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
