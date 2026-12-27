-- The receipt stays private to the reviewed functions. Apply the same
-- restrictive policy as the other ledger tables even if grants change later.
create policy financial_mfa_gate on public.manual_transaction_removal_undos
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

do $release$
begin
  update mintea_deploy.backend set contract = '20261222133000', revision = null
    where singleton and contract = '20261222132000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
