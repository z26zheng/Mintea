create table mintea_bridge.activity_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  revision uuid not null default gen_random_uuid()
);
alter table mintea_bridge.activity_control enable row level security;
revoke all on mintea_bridge.activity_control from public, anon, authenticated, service_role;
insert into mintea_bridge.activity_control default values;

alter table mintea_bridge.connections add column read_activity_revision uuid;
alter table mintea_bridge.posting_reviews add column activity_revision uuid;

-- Only a database operator can change the switch. Reasserting its current
-- value keeps the same revision.
create function mintea_bridge.set_activity_enabled(p_enabled boolean)
returns void language plpgsql set search_path = '' as $$
begin
  if p_enabled is null then raise exception 'Choose whether to enable SimpleFIN.' using errcode = '22023'; end if;
  update mintea_bridge.activity_control
    set revision = case when enabled = p_enabled then revision else gen_random_uuid() end, enabled = p_enabled
    where singleton;
  if not found then raise exception 'SimpleFIN activity control is missing.' using errcode = '55000'; end if;
end
$$;

-- Take the gate after the existing connection locks. The operator only locks
-- this row, and a confirmed pause waits for writers already past the gate.
create function mintea_bridge.require_activity()
returns uuid language plpgsql set search_path = '' as $$
declare
  activity_revision uuid;
begin
  select control.revision into activity_revision from mintea_bridge.activity_control control
    where control.singleton and control.enabled for share;
  if not found then raise exception 'SimpleFIN activity is paused. You can still import a statement.' using errcode = 'PT503'; end if;
  return activity_revision;
end
$$;

revoke all on function mintea_bridge.set_activity_enabled(boolean), mintea_bridge.require_activity()
  from public, anon, authenticated, service_role;

-- Existing leases can still finish saving an already-consumed provider grant.
-- Only begin and read reserve new provider calls.
do $connection$
declare
  definition text := pg_get_functiondef(
    'public.simplefin_connection_action(text,uuid,uuid,uuid,text,uuid,text,text)'::regprocedure
  );
  old_begin text := $old_begin$  if p_action = 'begin' then$old_begin$;
  guarded_begin text := $guarded_begin$  if p_action = 'begin' then
    perform mintea_bridge.require_activity();$guarded_begin$;
  old_read text := $old_read$    elsif p_action = 'read' then
      if current_link.refresh_after > moment then
        raise exception 'Refresh later' using errcode = '54000';
      end if;
      update mintea_bridge.connections set refresh_after = moment + interval '1 hour'$old_read$;
  guarded_read text := $guarded_read$    elsif p_action = 'read' then
      current_link.read_activity_revision := mintea_bridge.require_activity();
      if current_link.refresh_after > moment then
        raise exception 'Refresh later' using errcode = '54000';
      end if;
      update mintea_bridge.connections set refresh_after = moment + interval '1 hour',
        read_activity_revision = current_link.read_activity_revision$guarded_read$;
  old_eligibility text := $old_eligibility$    'eligible', membership in ('owner','member'),$old_eligibility$;
  guarded_eligibility text := $guarded_eligibility$    'eligible', membership in ('owner','member') and coalesce(
      (select enabled from mintea_bridge.activity_control where singleton), false),$guarded_eligibility$;
begin
  if array_length(string_to_array(definition, old_begin), 1) is distinct from 2
    or array_length(string_to_array(definition, old_read), 1) is distinct from 2
    or array_length(string_to_array(definition, old_eligibility), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN activity entry points';
  end if;
  execute replace(replace(replace(definition, old_begin, guarded_begin),
    old_read, guarded_read), old_eligibility, guarded_eligibility);
end
$connection$;

do $stage$
declare
  definition text := pg_get_functiondef(
    'public.stage_simplefin_posting_reviews(uuid,uuid,uuid,text,uuid,text,jsonb)'::regprocedure
  );
  old_variable text := $old_variable$  expiry timestamptz;$old_variable$;
  revision_variable text := $revision_variable$  expiry timestamptz;
  activity_revision uuid;$revision_variable$;
  old_stage text := $old_stage$  select membership_token into strict member_token from public.household_members$old_stage$;
  guarded_stage text := $guarded_stage$  activity_revision := mintea_bridge.require_activity();
  if not exists (select 1 from mintea_bridge.connections source where source.connection_id = p_connection
    and source.read_activity_revision = activity_revision) then
    raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001';
  end if;
  select membership_token into strict member_token from public.household_members$guarded_stage$;
  old_insert text := $old_insert$      connection_id, calendar, source_digest, currency, expires_at)
    values (p_owner, p_household, member_token, p_session, p_connection, p_calendar,
      decode(account->>'source_digest', 'hex'), account->>'currency', expiry) returning id into issued_review;$old_insert$;
  stamped_insert text := $stamped_insert$      connection_id, calendar, source_digest, currency, expires_at, activity_revision)
    values (p_owner, p_household, member_token, p_session, p_connection, p_calendar,
      decode(account->>'source_digest', 'hex'), account->>'currency', expiry, activity_revision) returning id into issued_review;$stamped_insert$;
begin
  if array_length(string_to_array(definition, old_variable), 1) is distinct from 2
    or array_length(string_to_array(definition, old_stage), 1) is distinct from 2
    or array_length(string_to_array(definition, old_insert), 1) is distinct from 2 then
    raise exception 'Could not identify the SimpleFIN review issue points';
  end if;
  execute replace(replace(replace(definition, old_variable, revision_variable),
    old_stage, guarded_stage), old_insert, stamped_insert);
end
$stage$;

do $import$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  old_review text := $old_review$    if not found then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);$old_review$;
  guarded_review text := $guarded_review$    if not found then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
    if review.activity_revision is distinct from mintea_bridge.require_activity() then
      raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001';
    end if;$guarded_review$;
begin
  if array_length(string_to_array(definition, old_review), 1) is distinct from 2 then
    raise exception 'Could not identify the new SimpleFIN import branch';
  end if;
  execute replace(definition, old_review, guarded_review);
end
$import$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227054000', revision = null
    where singleton and contract = '20261227030500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
