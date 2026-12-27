-- The owner-only review RPCs already check assurance and block direct reads.
-- Bind future policies on the underlying rows to the same MFA requirement.
create policy financial_mfa_gate on public.plaid_activity_reviews
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
