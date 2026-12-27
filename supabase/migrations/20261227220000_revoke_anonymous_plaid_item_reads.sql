-- Platform default privileges can grant anonymous table access even when
-- RLS denies every row. Plaid connection reads require an authenticated
-- owner or a role-scoped reader.
revoke select on table public.plaid_items from public, anon;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227220000', revision = null
    where singleton and contract = '20261227210000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
