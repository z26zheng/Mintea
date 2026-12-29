-- Outcomes created before this migration keep their existing exact replay.
-- They have no recorded destination visibility for a receipt-only check.
alter table mintea_bridge.posting_imports
  add column destination_id uuid,
  add column destination_visibility text,
  add constraint posting_imports_destination_scope check (
    (destination_id is null) = (destination_visibility is null)
    and (destination_visibility is null or destination_visibility in ('private', 'family'))
  );

-- Stamp the destination already checked and locked by the import. Keep the
-- original import function and migration history intact apart from this write.
do $stamp$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  updated text;
begin
  updated := replace(definition, 'changed_lines, pending_lines, pending_deadlines)',
    'changed_lines, pending_lines, pending_deadlines, destination_id, destination_visibility)');
  if updated = definition then raise exception 'Could not verify the SimpleFIN receipt columns'; end if;
  definition := updated;
  updated := replace(definition, 'changed, pending, deadlines);',
    'changed, pending, deadlines, destination.id, destination.visibility);');
  if updated = definition then raise exception 'Could not verify the SimpleFIN receipt values'; end if;
  execute updated;
end
$stamp$;

create function public.check_simplefin_import_receipt(p_household_id uuid, p_request_id uuid)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  actor uuid := auth.uid();
  caller_session uuid := nullif(claims->>'session_id', '')::uuid;
  assurance text := claims->>'aal';
  member_token uuid;
  saved_count integer;
begin
  if actor is null or caller_session is null or p_household_id is null or p_request_id is null
    or assurance is null or assurance not in ('aal1', 'aal2') then return null; end if;

  -- Use the import's profile lock before taking a fresh receipt snapshot. If
  -- a save is committing, wait for its outcome before checking the count.
  select member.membership_token into member_token
  from public.profiles profile join public.household_members member
    on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = actor and profile.household_id = p_household_id and member.role in ('owner', 'member')
  for share of profile, member;
  if not found then return null; end if;

  select cardinality(saved.saved_lines) into saved_count
  from mintea_bridge.posting_imports saved
  join public.accounts account on account.id = saved.destination_id
    and account.household_id = saved.household_id and account.owner_user_id = saved.owner_id
    and account.visibility = saved.destination_visibility
  where saved.owner_id = actor and saved.household_id = p_household_id and saved.request_id = p_request_id
    and saved.membership_token = member_token and saved.session_id = caller_session
    and cardinality(saved.saved_lines) > 0
    and account.is_manual and account.type in ('depository', 'credit') and not account.is_hidden
    and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
    and account.plaid_item_id is null and account.plaid_account_id is null
  for share of account;

  -- Account and profile locks can wait. Recheck the original live session
  -- and MFA after both locks and before reporting any outcome.
  if not found or not exists (select 1 from auth.sessions session
    where session.id = caller_session and session.user_id = actor
      and coalesce((to_jsonb(session)->>'not_after')::timestamptz > clock_timestamp(), true)
      and (assurance <> 'aal2' or session.aal::text = 'aal2'))
    or public.financial_mfa_authorized_for_session(actor, caller_session, assurance) is not true then return null; end if;
  return saved_count;
end;
$$;

revoke all on function public.check_simplefin_import_receipt(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_simplefin_import_receipt(uuid,uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226130500', revision = null
    where singleton and contract = '20261226113000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
