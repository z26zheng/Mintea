-- P12.1: the household entitlement boundary.
--
-- RevenueCat and any future billing rail are feeds into this schema. The app
-- never treats a store receipt as authorization; server-side code resolves
-- the household's current entitlement through current_entitled_household_ids.

-- ---------------------------------------------------------- billing settings

-- The cutover is captured once, when this boundary is deployed. It is data,
-- rather than a hard-coded timestamp, so local, preview, and hosted projects
-- each make the same explicit grandfathering decision for the households that
-- already exist in that project. There is deliberately no client grant on this
-- table and no update path exposed to authenticated users.
create table public.subscription_settings (
  id                  boolean primary key default true check (id),
  billing_cutover_at  timestamptz not null,
  created_at          timestamptz not null default now()
);

insert into public.subscription_settings (id, billing_cutover_at)
values (true, now());

alter table public.subscription_settings enable row level security;

-- --------------------------------------------------------------- plan catalog

create table public.subscription_plans (
  id             uuid primary key default gen_random_uuid(),
  identifier     text not null unique,
  display_name   text not null,
  billing_period text not null check (billing_period in ('monthly', 'annual')),
  price_cents    integer not null check (price_cents >= 0),
  currency       char(3) not null default 'USD'
    check (currency = upper(currency)),
  -- NULL is the shipped value and means unlimited members.
  seat_limit     integer check (seat_limit is null or seat_limit > 0),
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create trigger subscription_plans_updated_at
before update on public.subscription_plans
for each row execute function public.set_updated_at();

insert into public.subscription_plans (
  identifier,
  display_name,
  billing_period,
  price_cents,
  currency,
  seat_limit
)
values
  ('premium_monthly', 'Premium monthly', 'monthly', 700, 'USD', null),
  ('premium_annual', 'Premium annual', 'annual', 5000, 'USD', null);

alter table public.subscription_plans enable row level security;

create policy subscription_plans_read on public.subscription_plans
  for select to authenticated
  using (is_active);

revoke all on public.subscription_plans from anon, authenticated;
grant select on public.subscription_plans to authenticated;

-- ------------------------------------------------------------- entitlements

create table public.household_entitlements (
  household_id              uuid primary key references public.households (id) on delete cascade,
  plan_id                   uuid references public.subscription_plans (id) on delete restrict,
  status                    text not null default 'free'
    check (status in (
      'free', 'trialing', 'active', 'cancelling',
      'past_due', 'lapsed', 'refunded'
    )),
  source                    text not null default 'system'
    check (source in ('system', 'grandfathered', 'revenuecat', 'stripe', 'manual')),
  period_start              timestamptz,
  period_end                timestamptz,
  seat_limit_override       integer
    check (seat_limit_override is null or seat_limit_override > 0),
  billing_owner_user_id     uuid references auth.users (id) on delete set null,
  provider                  text,
  provider_customer_id      text,
  provider_subscription_id  text,
  provider_product_id       text,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  check (period_end is null or period_start is null or period_end >= period_start),
  check (status in ('free', 'lapsed', 'refunded') or period_start is not null or source = 'grandfathered')
);

create index household_entitlements_plan_idx
  on public.household_entitlements (plan_id);

create index household_entitlements_provider_subscription_idx
  on public.household_entitlements (provider, provider_subscription_id)
  where provider_subscription_id is not null;

create trigger household_entitlements_updated_at
before update on public.household_entitlements
for each row execute function public.set_updated_at();

alter table public.household_entitlements enable row level security;

create policy household_entitlements_read on public.household_entitlements
  for select to authenticated
  using (household_id in (select public.current_household_ids()));

revoke all on public.household_entitlements from anon, authenticated;
grant select on public.household_entitlements to authenticated;

-- Every household gets exactly one row. Existing households are grandfathered
-- at this migration's cutover; households created afterwards start in the free
-- state. P13 decides what the free state can do, not this boundary.
create or replace function public.seed_household_entitlement()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cutover_at timestamptz;
  initial_status text;
  initial_source text;
begin
  select settings.billing_cutover_at
    into cutover_at
    from public.subscription_settings as settings
   where settings.id = true;

  if new.created_at < cutover_at then
    initial_status := 'active';
    initial_source := 'grandfathered';
  else
    initial_status := 'free';
    initial_source := 'system';
  end if;

  insert into public.household_entitlements (
    household_id,
    status,
    source
  )
  values (
    new.id,
    initial_status,
    initial_source
  );

  return new;
end;
$$;

revoke all on function public.seed_household_entitlement() from public;

create trigger households_seed_entitlement
after insert on public.households
for each row execute function public.seed_household_entitlement();

insert into public.household_entitlements (
  household_id,
  status,
  source
)
select
  household.id,
  case when household.created_at < settings.billing_cutover_at
    then 'active' else 'free' end,
  case when household.created_at < settings.billing_cutover_at
    then 'grandfathered' else 'system' end
from public.households as household
cross join public.subscription_settings as settings
where settings.id = true
on conflict (household_id) do nothing;

-- This is the only entitlement predicate. It is intentionally shaped like
-- current_visible_account_ids(): SECURITY DEFINER avoids RLS recursion, the
-- caller is still restricted to their own household membership, and no client
-- can replace or bypass the function with a direct write.
create or replace function public.current_entitled_household_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select entitlement.household_id
    from public.household_entitlements as entitlement
   where entitlement.household_id in (select public.current_household_ids())
     and entitlement.status in ('trialing', 'active', 'cancelling', 'past_due')
     and (
       entitlement.period_end is null
       or entitlement.period_end > now()
     );
$$;

revoke all on function public.current_entitled_household_ids() from public;
grant execute on function public.current_entitled_household_ids() to authenticated;

-- ---------------------------------------------------------- family seat checks

-- The family migration predates this boundary, so its two membership
-- functions are replaced here rather than edited in place. These are the only
-- two call sites that read seat_limit.

create or replace function public.create_family_invitation(
  p_email text,
  p_role text default 'member'
)
returns table (
  id         uuid,
  email      text,
  role       text,
  expires_at timestamptz,
  token      text
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  target_household uuid;
  normalized_email text := lower(btrim(coalesce(p_email, '')));
  raw_token text;
  invitation_id uuid;
  invitation_expiry timestamptz := now() + interval '7 days';
  target_member_count integer;
  target_seat_limit integer;
begin
  if caller is null then
    raise exception 'You must be signed in' using errcode = '28000';
  end if;

  if normalized_email = '' or normalized_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;

  if p_role is distinct from 'member' then
    raise exception 'Only member invitations are available' using errcode = '22023';
  end if;

  select profile.household_id
    into target_household
    from public.profiles as profile
    join public.household_members as member
      on member.household_id = profile.household_id
     and member.user_id = profile.id
   where profile.id = caller
     and member.role = 'owner';

  if target_household is null then
    raise exception 'Only family owners can invite members' using errcode = '42501';
  end if;

  select count(*)::integer
    into target_member_count
    from public.household_members as member
   where member.household_id = target_household;

  select coalesce(entitlement.seat_limit_override, plan.seat_limit)
    into target_seat_limit
    from public.household_entitlements as entitlement
    left join public.subscription_plans as plan
      on plan.id = entitlement.plan_id
   where entitlement.household_id = target_household;

  -- A limit is enforced only when the next membership is being invited. It
  -- does not evict or invalidate members already in an over-limit household.
  if target_seat_limit is not null and target_member_count >= target_seat_limit then
    raise exception 'This family has reached its member limit' using errcode = '23514';
  end if;

  if exists (
    select 1
      from auth.users as auth_user
      join public.household_members as member on member.user_id = auth_user.id
     where member.household_id = target_household
       and lower(auth_user.email) = normalized_email
  ) then
    raise exception 'That person is already in your family' using errcode = '23505';
  end if;

  update public.family_invitations as invitation
     set revoked_at = now()
   where invitation.household_id = target_household
     and lower(invitation.email) = normalized_email
     and invitation.accepted_at is null
     and invitation.revoked_at is null;

  raw_token := replace(gen_random_uuid()::text, '-', '')
    || replace(gen_random_uuid()::text, '-', '');

  insert into public.family_invitations (
    household_id,
    email,
    role,
    token_hash,
    expires_at,
    invited_by
  )
  values (
    target_household,
    normalized_email,
    p_role,
    encode(sha256(convert_to(raw_token, 'utf8')), 'hex'),
    invitation_expiry,
    caller
  )
  returning family_invitations.id into invitation_id;

  return query
  select invitation.id, invitation.email, invitation.role,
         invitation.expires_at, raw_token
    from public.family_invitations as invitation
   where invitation.id = invitation_id;
end;
$$;

revoke all on function public.create_family_invitation(text, text) from public;
grant execute on function public.create_family_invitation(text, text) to authenticated;

create or replace function public.accept_family_invitation(p_token text)
returns table (household_id uuid, role text)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  invitation public.family_invitations;
  current_household uuid;
  source_member_role text;
  caller_email text;
  source_member_count integer;
  active_membership_count integer;
  source_environment text;
  target_environment text;
  target_member_count integer;
  target_seat_limit integer;
begin
  if caller is null then
    raise exception 'You must be signed in to accept an invitation' using errcode = '28000';
  end if;

  if btrim(coalesce(p_token, '')) = '' then
    raise exception 'Invitation link is missing its token' using errcode = '22023';
  end if;

  select auth_user.email
    into caller_email
    from auth.users as auth_user
   where auth_user.id = caller;

  if caller_email is null then
    raise exception 'Signed-in user has no email address' using errcode = '28000';
  end if;

  select *
    into invitation
    from public.family_invitations
   where token_hash = encode(sha256(convert_to(btrim(p_token), 'utf8')), 'hex')
   for update;

  if not found then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if invitation.accepted_at is not null then
    if invitation.accepted_by = caller
       and exists (
         select 1
           from public.household_members as member
          where member.household_id = invitation.household_id
            and member.user_id = caller
       ) then
      select count(*)::integer
        into active_membership_count
        from public.household_members as member
       where member.user_id = caller;

      if active_membership_count <> 1 then
        raise exception 'Your account must belong to exactly one family'
          using errcode = '55000';
      end if;

      return query select invitation.household_id, invitation.role;
      return;
    end if;
    raise exception 'Invitation has already been accepted' using errcode = '22023';
  end if;

  if invitation.revoked_at is not null or invitation.expires_at <= now() then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if lower(caller_email) <> lower(invitation.email) then
    raise exception 'This invitation was sent to a different email address' using errcode = '42501';
  end if;

  select profile.household_id
    into current_household
    from public.profiles as profile
   where profile.id = caller
   for update;

  if current_household is null then
    raise exception 'Your Mintea profile is not ready yet' using errcode = 'P0002';
  end if;

  perform 1
    from public.household_members as member
   where member.user_id = caller
   order by member.household_id
   for update;

  select count(*)::integer
    into active_membership_count
    from public.household_members as member
   where member.user_id = caller;

  if active_membership_count <> 1 then
    raise exception 'Your account must belong to exactly one family'
      using errcode = '55000';
  end if;

  if current_household = invitation.household_id then
    raise exception 'You are already in this family' using errcode = '23505';
  end if;

  select count(*)::integer
    into target_member_count
    from public.household_members as member
   where member.household_id = invitation.household_id;

  select coalesce(entitlement.seat_limit_override, plan.seat_limit)
    into target_seat_limit
    from public.household_entitlements as entitlement
    left join public.subscription_plans as plan
      on plan.id = entitlement.plan_id
   where entitlement.household_id = invitation.household_id;

  -- The second and only other seat-limit check. A value change never evicts an
  -- existing member; it only blocks the next membership transition.
  if target_seat_limit is not null and target_member_count >= target_seat_limit then
    raise exception 'This family has reached its member limit' using errcode = '23514';
  end if;

  select household.plaid_environment
    into source_environment
    from public.households as household
   where household.id = current_household;

  select household.plaid_environment
    into target_environment
    from public.households as household
   where household.id = invitation.household_id;

  if source_environment is distinct from target_environment then
    raise exception 'These families use different Plaid environments and cannot be joined'
      using errcode = '22023';
  end if;

  select count(*)::integer
    into source_member_count
    from public.household_members as member
   where member.household_id = current_household;

  select member.role
    into source_member_role
    from public.household_members as member
   where member.household_id = current_household
     and member.user_id = caller;

  if source_member_count <> 1
     or source_member_role is distinct from 'owner'
     or exists (
       select 1 from public.accounts as account
        where account.household_id = current_household
     ) then
    raise exception 'This account has financial data. Use the family migration flow instead.'
      using errcode = '55000';
  end if;

  delete from public.household_members as member
   where member.household_id = current_household
     and member.user_id = caller;

  if not found then
    raise exception 'Your current family membership was not found'
      using errcode = 'P0002';
  end if;

  insert into public.household_members (household_id, user_id, role)
  values (invitation.household_id, caller, invitation.role);

  update public.profiles
     set household_id = invitation.household_id,
         updated_at = now()
   where id = caller;

  select count(*)::integer
    into active_membership_count
    from public.household_members as member
   where member.user_id = caller;

  if active_membership_count <> 1 then
    raise exception 'Family join did not leave exactly one active membership'
      using errcode = '55000';
  end if;

  delete from public.households as household where household.id = current_household;

  update public.family_invitations as accepted_invitation
     set accepted_at = now(), accepted_by = caller
   where accepted_invitation.id = invitation.id;

  return query select invitation.household_id, invitation.role;
end;
$$;

revoke all on function public.accept_family_invitation(text) from public;
grant execute on function public.accept_family_invitation(text) to authenticated;
