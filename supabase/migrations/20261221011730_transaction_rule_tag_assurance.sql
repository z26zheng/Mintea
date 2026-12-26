-- This internal table grants no direct client access. Keep the same assurance
-- requirement as other ledger data if a client policy is added in the future.
create policy financial_mfa_gate on public.transaction_rule_tag_removals
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
