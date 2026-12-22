-- Replay receipts identify only the internal delivery, version, and feedback
-- kind. The existing address suppression stays private to product dispatch.
create table public.notification_email_feedback_receipts (
  delivery_id uuid not null references public.notification_deliveries on delete cascade,
  notification_version integer not null,
  reason text not null check (reason in ('hard-bounce', 'complaint')),
  primary key (delivery_id, notification_version, reason)
);

alter table public.notification_email_feedback_receipts enable row level security;
create policy financial_mfa_gate on public.notification_email_feedback_receipts as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.notification_email_feedback_receipts from public, anon, authenticated;

create index notification_deliveries_sent_provider_idx on public.notification_deliveries (provider_id)
  where channel = 'email' and status = 'sent' and provider_id is not null;

create function public.record_notification_email_feedback(p_provider_id uuid, p_email text, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  matched_id uuid;
  matched_version integer;
begin
  if p_provider_id is null or p_email is null or length(p_email) not between 3 and 254
    or p_email <> lower(p_email) or p_reason is null or p_reason not in ('hard-bounce', 'complaint')
  then return 'acknowledged'; end if;

  select delivery.id, delivery.notification_version into matched_id, matched_version
  from public.notification_deliveries delivery
  join auth.users recipient on recipient.id = delivery.recipient_user_id
  where delivery.channel = 'email' and delivery.status = 'sent'
    and delivery.provider_id = p_provider_id::text
    and lower(recipient.email) = p_email
  order by delivery.id
  limit 1
  for share of delivery, recipient;

  if matched_id is null then
    -- A provider callback can arrive before the dispatcher records the ticket.
    -- Ask for a retry only while a recent send for this address is in flight.
    if exists (
      select 1 from public.notification_deliveries delivery
      join auth.users recipient on recipient.id = delivery.recipient_user_id
      where delivery.channel = 'email' and delivery.status = 'sending' and delivery.provider_id is null
        and delivery.updated_at > statement_timestamp() - interval '2 minutes'
        and lower(recipient.email) = p_email
    ) then return 'retry'; end if;
    return 'acknowledged';
  end if;

  insert into public.notification_email_feedback_receipts (delivery_id, notification_version, reason)
  values (matched_id, matched_version, p_reason)
  on conflict do nothing;

  if found then
    -- Preserve a prior suppression and its metadata, including manual entries.
    insert into public.notification_email_suppressions (email, reason, source)
    values (p_email, p_reason, 'resend') on conflict (email) do nothing;
  end if;
  return 'acknowledged';
end;
$$;

revoke all on function public.record_notification_email_feedback(uuid, text, text)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.record_notification_email_feedback(uuid, text, text) to service_role;
  end if;
end;
$$;
