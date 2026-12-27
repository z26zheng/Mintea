-- Family report settings are read only through the scoped RPC. Preserve
-- the schema-wide MFA condition even if a future change grants table access.
create policy financial_mfa_gate on public.family_report_views as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.family_report_readers as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

-- Only the checked functions may perform a catalog removal. A plain DELETE
-- could otherwise cascade into rules or clear private category assignments.
-- Definer functions and household deletion cascades keep their owner rights.
revoke delete on public.categories, public.category_groups from public, anon, authenticated;
create policy categories_reviewed_removal on public.categories
  as restrictive for delete to authenticated using (false);
create policy category_groups_reviewed_removal on public.category_groups
  as restrictive for delete to authenticated using (false);
