-- Keep Family inbox history while avoiding redundant delivery of superseded notices.
create or replace function mintea_mail.queue_access(
  p_household uuid, p_recipient uuid, p_membership uuid, p_kind text, p_message text
) returns void language plpgsql set search_path = '' as $$
declare
  notice uuid := gen_random_uuid();
  pending_id uuid;
begin
  -- An Auth lookup failure uses an attempt without authorizing a provider
  -- request. Lock each pending job before checking the receipt in a fresh
  -- snapshot. Preserve the original key of any authorized provider retry.
  for pending_id in
    select j.id from mintea_mail.access_outbox j
    where j.recipient_id = p_recipient and j.household_id = p_household
      and j.membership_token = p_membership and j.kind = p_kind and j.state = 'pending'
    order by j.id for update
  loop
    update mintea_mail.access_outbox j set state = 'grouped'
      where j.id = pending_id and not exists (
        select 1 from mintea_mail.handoffs h
        where h.recipient_id = p_recipient and h.delivery_id = pending_id and h.version = 1 and h.access_notice
      );
  end loop;

  insert into public.notifications(id, household_id, recipient_user_id, notification_key, notification_class,
    notification_kind, severity, icon, title, message, action_label, href)
  values (notice, p_household, p_recipient, 'event:family-access:' || notice::text, 'event',
    'family-access', 'warning', 'shield-checkmark-outline',
    case p_kind when 'role' then 'Your Family role changed' else 'A new member gained access' end,
    p_message, 'Review Family access', '/family');
  insert into mintea_mail.access_outbox(id, recipient_id, household_id, membership_token, kind)
    values (notice, p_recipient, p_household, p_membership, p_kind);
end;
$$;

create or replace function public.queue_family_member_joined_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  peer record;
begin
  -- The existing leave trigger records the exact departed member. Stop only
  -- that person's obsolete departure email in this household. Keep the
  -- notice in Alerts and keep independent evidence of any admitted handoff.
  update public.notification_deliveries d
    set status = 'suppressed', last_error = 'Family member rejoined'
    from public.notifications n
    where n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
      and n.household_id = new.household_id and n.notification_kind = 'family-membership'
      and n.notification_key like 'event:family-member-left:%'
      and n.payload->>'member_user_id' = new.user_id::text
      and d.channel = 'email' and d.status in ('pending','failed','sending');

  for peer in
    select m.user_id, m.membership_token from public.household_members m
      join public.profiles p on p.id = m.user_id and p.household_id = m.household_id
      where m.household_id = new.household_id and m.user_id <> new.user_id order by m.user_id
  loop
    if exists (
      select 1 from public.accounts a where a.household_id = new.household_id
        and a.owner_user_id = peer.user_id and a.visibility = 'family'
        and a.deleted_at is null and a.merged_into_account_id is null
    ) then
      perform mintea_mail.queue_access(new.household_id, peer.user_id, peer.membership_token, 'shared-reader',
        'A new member joined while you had accounts shared with this Family. Review the current members and your sharing choices.');
    else
      insert into public.notifications(household_id, recipient_user_id, notification_key, notification_class,
        notification_kind, severity, icon, title, message, action_label, href)
      values (new.household_id, peer.user_id, 'event:family-member-joined:' || gen_random_uuid()::text,
        'event', 'family-membership', 'info', 'people-outline', 'A family member joined',
        'Someone joined your Family on Mintea.', 'Review Family', '/family');
    end if;
  end loop;
  return new;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228068000', revision = null
    where singleton and contract = '20261228067000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
