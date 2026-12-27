-- Departure receipts exist only for the reviewed, retryable RPC. Do not expose
-- this link between workspaces through PostgREST, including service-role reads.
revoke all on public.family_exit_receipts from public, anon, authenticated, service_role;

create policy financial_mfa_gate on public.family_exit_receipts
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
