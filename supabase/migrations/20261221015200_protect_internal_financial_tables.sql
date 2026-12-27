-- Direct reads and writes remain revoked. Enforce the same restrictive
-- assurance policy as the rest of the schema in case of future grants.
create policy financial_mfa_gate on public.ecb_reference_rate_sets
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

create policy financial_mfa_gate on public.ledger_bulk_undos
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
