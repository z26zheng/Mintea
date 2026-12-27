-- Use the same source-resource checks for inspection, legacy acceptance and
-- the initial-household settings guard. Return reasons without row details.
create function public.household_join_resource_blockers(p_household_id uuid, p_owner_id uuid)
returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when exists (select 1 from public.accounts where household_id = p_household_id)
           or exists (select 1 from public.transactions where household_id = p_household_id)
           or exists (select 1 from public.manual_transaction_requests where household_id = p_household_id)
      then 'financial_activity' end,
    case when exists (select 1 from public.plaid_items where household_id = p_household_id)
           or exists (select 1 from public.plaid_exchange_requests where household_id = p_household_id
             and local_item_id is null and closed_at is null
             and (provider_access_token is not null or lease_expires_at > clock_timestamp()))
      then 'bank_connections' end,
    case when exists (select 1 from public.transaction_rules where household_id = p_household_id)
           or exists (select 1 from public.merchants where household_id = p_household_id)
           or exists (select 1 from public.tags where household_id = p_household_id)
      then 'transaction_settings' end,
    case when exists (select 1 from public.budget_category_plans where household_id = p_household_id)
           or exists (select 1 from public.budget_month_caps where household_id = p_household_id)
           or exists (select 1 from public.budget_irregular_targets where household_id = p_household_id)
      then 'budget_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is not null)
      then 'tag_plans' end,
    case when exists (select 1 from public.budget_tag_plans where household_id = p_household_id
          and owner_user_id = p_owner_id and tag_id is null)
      then 'orphan_tag_plans' end,
    case when exists (
      select 1 from public.family_savings_goals goal
      where goal.household_id = p_household_id and goal.creator_id = p_owner_id and goal.closed_at is null
        and exists (
          select 1 from public.family_savings_live_members(p_household_id, goal.id) member
          where member.user_id = p_owner_id and member.membership_token = goal.creator_membership_token
        )
    ) then 'family_goals' end,
    case when exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id = p_owner_id)
      then 'bill_plans' end,
    case when exists (select 1 from public.savings_goals where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.saved_reports where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.budget_tag_plans where household_id = p_household_id and owner_user_id <> p_owner_id)
           or exists (select 1 from public.recurring_bill_plans where household_id = p_household_id and user_id <> p_owner_id)
      then 'retained_records' end,
    case when exists (select 1 from public.family_invitations where household_id = p_household_id
            and accepted_at is null and revoked_at is null and expires_at > now())
      then 'open_invitations' end,
    case when exists (select 1 from public.households where id = p_household_id and name <> 'My Household')
      then 'renamed_household' end,
    case when public.household_category_configuration(p_household_id) is distinct from (
      select configuration from public.family_bootstrap_category_configuration
    ) then 'custom_categories' end
  ], null);
$$;

create or replace function public.household_has_unmovable_resources(p_household_id uuid, p_owner_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select cardinality(public.household_join_resource_blockers(p_household_id, p_owner_id)) > 0;
$$;

create function public.preview_family_invitation(p_token text)
returns table (
  source_household_id uuid, target_name text, invitation_role text, status text, blockers text[],
  private_goal_count bigint, private_report_count bigint, orphan_tag_months date[], revision text
)
language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
declare
  caller uuid := auth.uid();
  invitation public.family_invitations%rowtype;
  source public.households%rowtype;
  destination public.households%rowtype;
  memberships integer;
  sole_owner boolean;
  goal_versions jsonb;
  report_versions jsonb;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to review this invitation.' using errcode = '42501';
  end if;

  select candidate.* into invitation
  from public.family_invitations candidate
  join auth.users recipient on recipient.id = caller and lower(recipient.email) = lower(candidate.email)
  where candidate.token_hash = encode(sha256(convert_to(btrim(p_token), 'UTF8')), 'hex')
    and ((candidate.accepted_at is null and candidate.revoked_at is null and candidate.expires_at > now())
      or candidate.accepted_by = caller);
  if not found then raise exception 'This invitation is unavailable for your sign-in.' using errcode = '22023'; end if;

  select household.* into source from public.profiles profile
  join public.households household on household.id = profile.household_id where profile.id = caller;
  if not found then raise exception 'Your current family could not be verified.' using errcode = '55000'; end if;
  select household.* into destination from public.households household where household.id = invitation.household_id;
  if not found then raise exception 'The inviting family is unavailable.' using errcode = '22023'; end if;

  select count(*) into memberships from public.household_members member where member.user_id = caller;
  if invitation.accepted_at is not null then
    if invitation.accepted_by = caller and source.id = destination.id and memberships = 1 and exists (
      select 1 from public.household_members member where member.user_id = caller and member.household_id = source.id
    ) then
      return query select source.id, destination.name, invitation.role, 'joined'::text, '{}'::text[],
        0::bigint, 0::bigint, '{}'::date[], null::text;
      return;
    end if;
    raise exception 'This invitation has already been accepted.' using errcode = '22023';
  end if;

  sole_owner := memberships = 1 and exists (
    select 1 from public.household_members member where member.household_id = source.id and member.user_id = caller and member.role = 'owner'
  ) and not exists (
    select 1 from public.household_members member where member.household_id = source.id and member.user_id <> caller
  );
  blockers := '{}'::text[];
  private_goal_count := 0;
  private_report_count := 0;
  orphan_tag_months := '{}'::date[];
  if sole_owner and source.id <> destination.id then
    blockers := public.household_join_resource_blockers(source.id, caller);
    select count(*), jsonb_agg(jsonb_build_array(goal.id, goal.revision) order by goal.id)
      into private_goal_count, goal_versions from public.savings_goals goal
    where goal.household_id = source.id and goal.owner_user_id = caller;
    select count(*), jsonb_agg(jsonb_build_array(report.id, report.updated_at) order by report.id)
      into private_report_count, report_versions from public.saved_reports report
    where report.household_id = source.id and report.owner_user_id = caller;
    orphan_tag_months := array(
      select distinct plan.month from public.budget_tag_plans plan
      where plan.household_id = source.id and plan.owner_user_id = caller and plan.tag_id is null
      order by plan.month desc
    );
  end if;

  if source.id = destination.id then blockers := array_append(blockers, 'already_member'); end if;
  if source.plaid_environment is distinct from destination.plaid_environment then
    blockers := array_append(blockers, 'different_environment');
  end if;
  if not sole_owner then blockers := array_append(blockers, 'current_membership'); end if;
  if exists (select 1 from public.account_deletion_requests request
    where request.household_id in (source.id, destination.id) and request.database_completed_at is null
  ) then blockers := array_append(blockers, 'membership_change'); end if;

  source_household_id := source.id;
  target_name := destination.name;
  invitation_role := invitation.role;
  status := case when cardinality(blockers) = 0 then 'ready' else 'blocked' end;
  revision := encode(sha256(convert_to(jsonb_build_array(invitation.id, invitation.role, caller, source.id,
    destination.id, destination.name, blockers, goal_versions, report_versions, orphan_tag_months)::text, 'UTF8')), 'hex');
  return next;
end;
$$;

create function public.accept_reviewed_family_invitation(p_token text, p_revision text)
returns table (household_id uuid, role text)
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  invitation public.family_invitations%rowtype;
  source_id uuid;
  review record;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to join this family.' using errcode = '42501';
  end if;
  if p_revision is null or p_revision !~ '^[a-f0-9]{64}$' then
    raise exception 'Review the invitation before joining.' using errcode = '22023';
  end if;

  -- Follow legacy acceptance's invitation, profile, membership, household
  -- order. Lock the private records shown in the review before comparing it.
  select candidate.* into invitation from public.family_invitations candidate
  join auth.users recipient on recipient.id = caller and lower(recipient.email) = lower(candidate.email)
  where candidate.token_hash = encode(sha256(convert_to(btrim(p_token), 'UTF8')), 'hex')
    and ((candidate.accepted_at is null and candidate.revoked_at is null and candidate.expires_at > now())
      or candidate.accepted_by = caller)
  for update of candidate;
  if not found then raise exception 'This invitation is unavailable for your sign-in.' using errcode = '22023'; end if;

  select profile.household_id into source_id from public.profiles profile where profile.id = caller for update;
  perform 1 from public.household_members member where member.user_id = caller order by member.household_id for update;
  perform 1 from public.households household where household.id in (source_id, invitation.household_id) order by household.id for update;
  perform 1 from public.savings_goals goal
  where goal.owner_user_id = caller and goal.household_id = source_id order by goal.id for update;
  perform 1 from public.saved_reports report
  where report.owner_user_id = caller and report.household_id = source_id order by report.id for update;

  select * into review from public.preview_family_invitation(p_token);
  if review.status = 'joined' then
    return query select result.household_id, result.role from public.accept_family_invitation(p_token) result;
    return;
  end if;
  if review.status is distinct from 'ready' or review.revision is distinct from p_revision then
    raise exception 'The join review changed. Review the invitation again before joining.' using errcode = '40001';
  end if;

  return query select result.household_id, result.role from public.accept_family_invitation(p_token) result;
end;
$$;

revoke all on function public.household_join_resource_blockers(uuid, uuid) from public, anon, authenticated;
revoke all on function public.preview_family_invitation(text), public.accept_reviewed_family_invitation(text, text) from public, anon;
grant execute on function public.preview_family_invitation(text), public.accept_reviewed_family_invitation(text, text) to authenticated;
