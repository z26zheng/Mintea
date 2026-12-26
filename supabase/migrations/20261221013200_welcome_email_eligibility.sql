-- Resolve eligibility over POST so email addresses never become URL filters.
-- The caller has already verified the user. A concurrent address change or
-- account deletion must prevent handoff to the old address.
create function public.welcome_email_is_suppressed(p_user_id uuid, p_email text)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (
    select 1 from auth.users recipient
    where recipient.id = p_user_id and lower(btrim(recipient.email)) = p_email and p_email <> ''
      and not exists (
        select 1 from public.account_deletion_requests request where request.user_id = recipient.id
      )
      and not exists (
        select 1 from public.notification_email_suppressions suppression where suppression.email = p_email
      )
  );
$$;

revoke all on function public.welcome_email_is_suppressed(uuid, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.welcome_email_is_suppressed(uuid, text) to service_role;
  end if;
end;
$$;
