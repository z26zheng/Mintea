-- A release stamp survives later edits to launch settings. Web and store
-- builds can verify both in one snapshot without reading individual settings.
-- Limit each growing registry to the qualifying rows for this check.
create index mintea_distribution_checkout on mintea_billing.policy (checkout_enabled)
  where checkout_enabled is distinct from false;
create index mintea_distribution_transfers on public.automated_savings_programs (active)
  where provider = 'dwolla-sandbox' and active is distinct from false;
create index mintea_distribution_credit on mintea_credit.testers (enabled_until)
  where mode = 'spinwheel-sandbox';

-- Release check only. A missing publication or a changed hold returns null.
-- Fail the read if row filtering would hide any settings from the owner.
create function public.mintea_distribution_version()
returns text language sql stable security definer
set search_path = '' set row_security = off as $$
  select contract || '@' || revision
  from mintea_deploy.backend
  where singleton and revision is not null and (
    (select count(*) = 1 and bool_and(singleton and us_email is false and ca_outside_quebec_email is false)
        from mintea_registration.launch)
      and exists (
      select 1 from mintea_receipt_budget.policy where singleton and privacy_hold is true
    )
      and not pg_catalog.row_security_active('mintea_mail.optional_sender_review'::regclass)
      and not exists (
      select 1 from mintea_mail.optional_sender_review review
      -- A future-dated approval could open after deployment without another review.
      where review.approved_until > statement_timestamp()
    )
      and (select count(*) = 1 and bool_and(singleton and enabled is false) from mintea_plaid_pilot.policy)
      and (select count(*) = 1 and bool_and(singleton and enabled is false) from mintea_bridge.activity_control)
      and (select count(*) = 1 and bool_and(singleton and enabled is false) from mintea_property_estimates.policy)
      and (select count(*) = 1 and bool_and(singleton and enabled is false) from bill_concierge.settings)
      and (not pg_catalog.row_security_active('public.native_push_projects'::regclass) and not exists (select from public.native_push_projects where enabled is distinct from false))
      and (not pg_catalog.row_security_active('mintea_billing.policy'::regclass) and not exists (select from mintea_billing.policy where checkout_enabled is distinct from false))
      and (not pg_catalog.row_security_active('public.automated_savings_programs'::regclass) and not exists (select from public.automated_savings_programs where provider = 'dwolla-sandbox' and active is distinct from false))
      and (not pg_catalog.row_security_active('mintea_credit.testers'::regclass) and not exists (select from mintea_credit.testers where mode = 'spinwheel-sandbox' and enabled_until > statement_timestamp()))
  ) is true
$$;
revoke all on function public.mintea_distribution_version() from public, anon, authenticated, service_role;
grant execute on function public.mintea_distribution_version() to anon;

do $release$
begin
  update mintea_deploy.backend set contract = '20261229002000', revision = null
    where singleton and contract = '20261229000500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
