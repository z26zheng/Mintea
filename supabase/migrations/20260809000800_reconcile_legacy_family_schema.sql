-- Reconcile the hosted Family preview installed between notification migrations
-- 00200 and 00600. Clean installations have neither its history nor its objects.
do $bridge$
declare
  legacy_versions integer := 0;
  legacy_routines text[] := array[
    'public.current_view_account_ids(text)',
    'public.write_family_activity(uuid,text,uuid,uuid,uuid,text,jsonb)',
    'public.audit_family_membership()',
    'public.audit_family_account_change()',
    'public.audit_family_review_change()',
    'public.audit_family_budget_change()',
    'public.get_family_accounts()',
    'public.family_enable_sharing(text)',
    'public.assign_transaction_review(uuid,uuid)',
    'public.get_family_activity(integer)',
    'public.record_budget_contribution(uuid,bigint,text)',
    'public.get_budget_contributions(date)',
    'public.family_migration_preview(text)',
    'public.rehome_family_records(uuid,uuid)',
    'public.migrate_family_invitation(text,jsonb,jsonb)',
    'public.copy_family_account_records(uuid,uuid,uuid[],uuid)',
    'public.family_departure_preview(uuid)',
    'public.separate_family_member(uuid,jsonb)',
    'public.leave_family(jsonb)',
    'public.remove_family_member(uuid,jsonb)'
  ];
  history_tables text[] := array['family_activity_events','budget_plan_contributions'];
  trigger_tables text[] := array['household_members','accounts','transactions','budget_category_plans'];
  history_triggers text[] := array['family_membership_activity','family_account_activity','family_review_activity','family_budget_activity'];
  trigger_routines text[] := array['audit_family_membership','audit_family_account_change','audit_family_review_change','audit_family_budget_change'];
  archived_tables text[] := history_tables || array['transaction_review_assignees','budget_plan_authors'];
  legacy_artifact boolean;
  signature text;
  table_name text;
  acl_role text;
  columns text;
  position integer;
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    select count(*) into legacy_versions from supabase_migrations.schema_migrations
      where version in ('20260809000300','20260809000400','20260809000500');
  end if;

  select exists (
    select 1 from unnest(history_tables) as expected(name)
    where to_regclass('public.' || expected.name) is not null
  ) or exists (
    select 1 from pg_catalog.pg_attribute a
    where a.attnum > 0 and not a.attisdropped and (
      (a.attrelid = 'public.transactions'::regclass and a.attname = 'review_assignee_user_id')
      or (a.attrelid = 'public.budget_category_plans'::regclass and a.attname = 'created_by_user_id'))
  ) or exists (
    select 1 from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace and (
      p.proname in (select split_part(split_part(signature_text, '(', 1), '.', 2)
                    from unnest(legacy_routines) as routines(signature_text))
      or (p.proname in ('net_worth_series','financial_chart_series') and 'p_view' = any(p.proargnames)))
  ) or exists (
    select 1 from pg_catalog.pg_trigger t where t.tgname = any(history_triggers)
      and t.tgrelid in ('public.household_members'::regclass,'public.accounts'::regclass,
        'public.transactions'::regclass,'public.budget_category_plans'::regclass)
  ) or exists (
    select 1 from pg_catalog.pg_policy p where
      (p.polrelid = 'public.accounts'::regclass and p.polname = 'accounts_update_owner')
      or (p.polrelid = 'public.account_balances'::regclass and p.polname in
        ('account_balances_read','account_balances_insert_owner','account_balances_update_owner','account_balances_delete_owner'))
      or (p.polrelid = 'public.property_details'::regclass and p.polname in
        ('property_details_insert_owner','property_details_update_owner','property_details_delete_owner'))
  ) into legacy_artifact;

  if legacy_versions = 0 and not legacy_artifact then return; end if;

  if not has_table_privilege(current_user, 'auth.users', 'TRIGGER') then
    raise exception 'Legacy Family reconciliation requires TRIGGER on auth.users for erasure';
  end if;

  if legacy_versions <> 3 or to_regnamespace('mintea_legacy_family') is not null
    or to_regclass('public.notification_states') is null or to_regclass('public.notifications') is null
    or exists (
      select 1 from unnest(history_tables) as expected(name)
      where not exists (select 1 from pg_catalog.pg_class c
        where c.oid = to_regclass('public.' || expected.name) and c.relkind = 'r' and c.relrowsecurity)
    ) or exists (
      select 1 from (values
        ('public.family_activity_events', 'household_id', 'public.households', 'c'),
        ('public.family_activity_events', 'actor_user_id', 'auth.users', 'n'),
        ('public.family_activity_events', 'subject_user_id', 'auth.users', 'n'),
        ('public.family_activity_events', 'account_id', 'public.accounts', 'n'),
        ('public.family_activity_events', 'transaction_id', 'public.transactions', 'n'),
        ('public.budget_plan_contributions', 'household_id', 'public.households', 'c'),
        ('public.budget_plan_contributions', 'plan_id', 'public.budget_category_plans', 'c'),
        ('public.budget_plan_contributions', 'user_id', 'auth.users', 'c')
      ) as expected(relation, column_name, reference, on_delete)
      where not exists (
        select 1 from pg_catalog.pg_attribute a join pg_catalog.pg_constraint c on c.conrelid = a.attrelid
        where a.attrelid = to_regclass(expected.relation) and a.attname = expected.column_name
          and a.atttypid = 'uuid'::regtype and a.attnum > 0 and not a.attisdropped
          and c.contype = 'f' and c.conkey = array[a.attnum] and c.confrelid = to_regclass(expected.reference)
          and c.confdeltype::text = expected.on_delete and c.convalidated
      )
    ) or exists (
      select 1 from (values
        ('public.transactions', 'review_assignee_user_id'),
        ('public.budget_category_plans', 'created_by_user_id')
      ) expected(relation, column_name)
      where not exists (select 1 from pg_catalog.pg_attribute a
        where a.attrelid = to_regclass(expected.relation) and a.attname = expected.column_name
          and a.atttypid = 'uuid'::regtype and a.attnum > 0 and not a.attisdropped
          and not a.attnotnull
          and exists (select 1 from pg_catalog.pg_constraint c
            where c.conrelid = a.attrelid and c.conkey = array[a.attnum] and c.contype = 'f'
              and c.confrelid = 'auth.users'::regclass and c.confdeltype = 'n' and c.convalidated))
    ) or exists (
      select 1 from unnest(legacy_routines) as expected(signature)
      where not exists (select 1 from pg_catalog.pg_proc p
        where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f') or
        (select count(*) from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname = split_part(split_part(expected.signature, '(', 1), '.', 2)) <> 1
    ) or exists (
      select 1 from (values ('public.transfer_candidates(uuid)'), ('public.link_transfer_pair(uuid,uuid)'),
        ('public.unlink_transfer_pair(uuid)')) as expected(signature)
      where not exists (select 1 from pg_catalog.pg_proc p where p.oid = to_regprocedure(expected.signature)
        and p.prokind = 'f' and not p.prosecdef)
    ) or exists (
      select 1 from (values ('public.financial_chart_series(date,date,text)'),
        ('public.net_worth_series(date,date,text)')) as expected(signature)
      where not exists (select 1 from pg_catalog.pg_proc p where p.oid = to_regprocedure(expected.signature)
        and p.proargnames[1:3] = array['p_start','p_end','p_view'])
    ) or exists (
      select 1 from (values
        ('accounts', 'accounts_update_owner'),
        ('account_balances', 'account_balances_read'),
        ('account_balances', 'account_balances_insert_owner'),
        ('account_balances', 'account_balances_update_owner'),
        ('account_balances', 'account_balances_delete_owner'),
        ('property_details', 'property_details_read'),
        ('property_details', 'property_details_insert_owner'),
        ('property_details', 'property_details_update_owner'),
        ('property_details', 'property_details_delete_owner'),
        ('family_activity_events', 'family_activity_read'),
        ('budget_plan_contributions', 'budget_plan_contributions_rw')
      ) expected(relation, policy_name)
      where not exists (select 1 from pg_catalog.pg_policy p
        where p.polrelid = to_regclass('public.' || expected.relation) and p.polname = expected.policy_name)
    ) or exists (
      select 1 from pg_catalog.pg_policy p where
        (p.polrelid = 'public.accounts'::regclass and p.polname = 'accounts_update')
        or (p.polrelid = 'public.account_balances'::regclass and p.polname = 'account_balances_rw')
        or (p.polrelid = 'public.property_details'::regclass and p.polname = 'property_details_rw')
    ) or exists (
      select 1 from pg_catalog.pg_policy p
      where p.polpermissive and (
        (p.polrelid = 'public.accounts'::regclass and p.polcmd in ('w', '*')
          and p.polname <> 'accounts_update_owner')
        or (p.polrelid = 'public.account_balances'::regclass and p.polname not in
          ('account_balances_read','account_balances_insert_owner','account_balances_update_owner','account_balances_delete_owner'))
        or (p.polrelid = 'public.property_details'::regclass and p.polname not in
          ('property_details_read','property_details_insert_owner','property_details_update_owner','property_details_delete_owner'))
      ) and exists (select 1 from unnest(p.polroles) as recipient(role_id)
        where case when recipient.role_id = 0 then true else pg_has_role('authenticated', recipient.role_id, 'USAGE') end)
    ) or not exists (
      select 1 from pg_catalog.pg_trigger t
      where t.tgrelid = 'public.accounts'::regclass and t.tgname = 'accounts_set_sharing_defaults'
        and t.tgfoid = to_regprocedure('public.set_account_sharing_defaults()') and t.tgenabled = 'O'
    ) then
    raise exception 'Legacy Family migration history or schema is incomplete or unexpected';
  end if;

  perform set_config('lock_timeout', '10s', true);
  lock table public.accounts, public.account_balances, public.budget_category_plans,
    public.household_members, public.property_details, public.transactions,
    public.family_activity_events, public.budget_plan_contributions in access exclusive mode;

  for position in 1..array_length(history_triggers, 1) loop
    if not exists (
      select 1 from pg_catalog.pg_trigger t
      where t.tgrelid = to_regclass('public.' || trigger_tables[position]) and t.tgname = history_triggers[position]
        and t.tgfoid = to_regprocedure('public.' || trigger_routines[position] || '()') and not t.tgisinternal
    ) then
      raise exception 'Legacy Family activity trigger is incomplete or unexpected';
    end if;
    execute format('drop trigger %I on public.%I', history_triggers[position], trigger_tables[position]);
  end loop;

  create schema mintea_legacy_family;
  revoke all on schema mintea_legacy_family from public, anon, authenticated, service_role;

  -- Preserve the original relations, IDs, rows and FK lifecycle.
  -- Remove the legacy permissive policies before leaving the public API.
  drop policy family_activity_read on public.family_activity_events;
  drop policy budget_plan_contributions_rw on public.budget_plan_contributions;
  alter table public.family_activity_events set schema mintea_legacy_family;
  alter table public.budget_plan_contributions set schema mintea_legacy_family;

  create table mintea_legacy_family.transaction_review_assignees (
    transaction_id uuid primary key references public.transactions(id) on delete cascade,
    review_assignee_user_id uuid references auth.users(id) on delete set null
  );
  create table mintea_legacy_family.budget_plan_authors (
    plan_id uuid primary key references public.budget_category_plans(id) on delete cascade,
    created_by_user_id uuid references auth.users(id) on delete set null
  );
  insert into mintea_legacy_family.transaction_review_assignees
    select id, review_assignee_user_id from public.transactions where review_assignee_user_id is not null;
  insert into mintea_legacy_family.budget_plan_authors
    select id, created_by_user_id from public.budget_category_plans where created_by_user_id is not null;

  if (select count(*) from mintea_legacy_family.transaction_review_assignees) <>
      (select count(*) from public.transactions where review_assignee_user_id is not null)
    or (select count(*) from mintea_legacy_family.budget_plan_authors) <>
      (select count(*) from public.budget_category_plans where created_by_user_id is not null)
    or exists (
      select id, review_assignee_user_id from public.transactions where review_assignee_user_id is not null
      except select transaction_id, review_assignee_user_id from mintea_legacy_family.transaction_review_assignees
    ) or exists (
      select id, created_by_user_id from public.budget_category_plans where created_by_user_id is not null
      except select plan_id, created_by_user_id from mintea_legacy_family.budget_plan_authors
    ) then
    raise exception 'Could not preserve legacy Family review and plan attribution';
  end if;

  foreach table_name in array archived_tables loop
    execute format('alter table mintea_legacy_family.%I enable row level security', table_name);
    execute format('revoke all on table mintea_legacy_family.%I from public, anon, authenticated, service_role', table_name);
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into columns
      from pg_catalog.pg_attribute a
      where a.attrelid = to_regclass('mintea_legacy_family.' || table_name) and a.attnum > 0 and not a.attisdropped;
    execute format('revoke all (%s) on table mintea_legacy_family.%I from public, anon, authenticated, service_role', columns, table_name);
    foreach acl_role in array array['anon','authenticated','service_role'] loop
      if has_schema_privilege(acl_role, 'mintea_legacy_family', 'USAGE, CREATE')
        or has_table_privilege(acl_role, 'mintea_legacy_family.' || table_name, 'SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRUNCATE, TRIGGER')
        or has_any_column_privilege(acl_role, 'mintea_legacy_family.' || table_name, 'SELECT, INSERT, UPDATE, REFERENCES') then
        raise exception 'Legacy Family archive remains accessible to an API role';
      end if;
    end loop;
  end loop;

  -- The two p_view overloads collide by argument types with the upcoming
  -- p_currency functions. Preserve their definitions outside the API.
  legacy_routines := legacy_routines || array[
    'public.financial_chart_series(date,date,text)', 'public.net_worth_series(date,date,text)'
  ];
  foreach signature in array legacy_routines loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', to_regprocedure(signature));
    foreach acl_role in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(acl_role, signature, 'EXECUTE') then
        raise exception 'Legacy Family function remains executable by an API role';
      end if;
    end loop;
    execute format('alter function %s set schema mintea_legacy_family', to_regprocedure(signature));
  end loop;

  alter table public.transactions drop column review_assignee_user_id;
  alter table public.budget_category_plans drop column created_by_user_id;

  -- The Auth foreign keys clear typed identifiers, but cannot clear UUIDs
  -- copied into event JSON. Capture the subject while the FK still has its
  -- old value so the same transaction can erase the linked destination too.
  if row_security_active('mintea_legacy_family.family_activity_events'::regclass)
    or not has_table_privilege(current_user, 'mintea_legacy_family.family_activity_events', 'SELECT')
    or not has_table_privilege(current_user, 'mintea_legacy_family.family_activity_events', 'UPDATE') then
    raise exception 'Legacy Family erasure requires archive owner privileges';
  end if;

  create function mintea_legacy_family.redact_deleted_auth_user()
  returns trigger
  language plpgsql security definer
  set search_path = ''
  set row_security = off
  as $redact$
  declare
    deleted_user jsonb := to_jsonb(old.id);
  begin
    update mintea_legacy_family.family_activity_events as event
      set metadata = event.metadata - array_remove(array[
        case when event.metadata -> 'assigned_to' = deleted_user then 'assigned_to' end,
        case when event.metadata -> 'from_user_id' = deleted_user then 'from_user_id' end,
        case when event.metadata -> 'to_user_id' = deleted_user then 'to_user_id' end,
        case when event.subject_user_id = old.id and event.event_type in ('family_member_left', 'family_member_removed')
          then 'new_household_id' end
      ], null)
    where jsonb_typeof(event.metadata) = 'object' and (
      event.metadata -> 'assigned_to' = deleted_user
      or event.metadata -> 'from_user_id' = deleted_user
      or event.metadata -> 'to_user_id' = deleted_user
      or (event.subject_user_id = old.id and event.event_type in ('family_member_left', 'family_member_removed')
        and event.metadata ? 'new_household_id')
    );
    return old;
  end;
  $redact$;
  revoke all on function mintea_legacy_family.redact_deleted_auth_user() from public, anon, authenticated, service_role;
  foreach acl_role in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(acl_role, 'mintea_legacy_family.redact_deleted_auth_user()', 'EXECUTE') then
      raise exception 'The legacy Family erasure function remains executable by an API role';
    end if;
  end loop;
  create trigger auth_user_redact_legacy_family_activity before delete on auth.users
    for each row execute function mintea_legacy_family.redact_deleted_auth_user();

  -- Keep the legacy owner's write boundary. The canonical read policy name and
  -- predicate let the export gate verify visibility without loosening writes.
  drop policy accounts_update_owner on public.accounts;
  create policy accounts_update_owner on public.accounts for update to authenticated
    using (household_id in (select public.current_household_ids()) and owner_user_id = (select auth.uid()))
    with check (household_id in (select public.current_household_ids()) and owner_user_id = (select auth.uid()));

  drop policy account_balances_read on public.account_balances;
  drop policy account_balances_insert_owner on public.account_balances;
  drop policy account_balances_update_owner on public.account_balances;
  drop policy account_balances_delete_owner on public.account_balances;
  create policy account_balances_rw on public.account_balances for all to authenticated
    using (account_id in (select public.current_visible_account_ids()))
    with check (
      household_id in (select public.current_household_ids())
      and account_id in (select a.id from public.accounts a where a.owner_user_id = (select auth.uid()))
    );
  create policy account_balances_update_owner on public.account_balances as restrictive for update to authenticated
    using (account_id in (select a.id from public.accounts a where a.owner_user_id = (select auth.uid())));
  create policy account_balances_delete_owner on public.account_balances as restrictive for delete to authenticated
    using (account_id in (select a.id from public.accounts a where a.owner_user_id = (select auth.uid())));

  -- The immutable property migration drops property_details_rw and creates
  -- property_details_read. Supply an owner-safe, read-only predecessor.
  drop policy property_details_read on public.property_details;
  drop policy property_details_insert_owner on public.property_details;
  drop policy property_details_update_owner on public.property_details;
  drop policy property_details_delete_owner on public.property_details;
  create policy property_details_rw on public.property_details for select to authenticated
    using (account_id in (select public.current_visible_account_ids()));
  revoke insert, update, delete on public.property_details from authenticated;

  -- Restore the reviewed trigger body from 20260809000100. A session-local
  -- marker from the retired Family code can no longer bypass owner checks.
  execute $canonical$
create or replace function public.set_account_sharing_defaults()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  fallback_owner uuid;
  caller uuid := auth.uid();
  item_owner uuid;
begin
  if new.owner_user_id is null then
    select member.user_id
      into fallback_owner
      from public.household_members as member
     where member.household_id = new.household_id
       and member.role = 'owner'
     order by member.created_at, member.user_id
     limit 1;

    new.owner_user_id := coalesce(caller, fallback_owner);
  end if;

  if new.owner_user_id is null then
    raise exception 'An account owner is required';
  end if;

  if new.plaid_item_id is not null then
    select item.owner_user_id
      into item_owner
      from public.plaid_items as item
     where item.id = new.plaid_item_id;

    if item_owner is not null and item_owner <> new.owner_user_id then
      raise exception 'A linked account must belong to its connection owner';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if new.owner_user_id is distinct from old.owner_user_id
       and caller is not null then
      raise exception 'Account ownership changes require an explicit transfer';
    end if;

    if new.visibility is distinct from old.visibility
       and caller is distinct from old.owner_user_id then
      raise exception 'Only the account owner can change its visibility';
    end if;
  end if;

  return new;
end;
$$;
  $canonical$;
  revoke all on function public.set_account_sharing_defaults() from public, anon, authenticated, service_role;
  foreach acl_role in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(acl_role, 'public.set_account_sharing_defaults()', 'EXECUTE') then
      raise exception 'The account sharing trigger function remains executable by an API role';
    end if;
  end loop;
end;
$bridge$;
