-- Publish bank restore only when both reviewed actions and the isolated
-- observation writer are present with their intended API grants.
do $release$
declare
  api_roles constant text[] := array['anon', 'authenticated', 'service_role'];
  signature text;
  target regprocedure;
  bank_schema regnamespace := to_regnamespace('mintea_bank');
  observations regclass := to_regclass('mintea_bank.transaction_observations');
begin
  foreach signature in array array[
    'public.preview_plaid_posted_date_restore(uuid,timestamptz)',
    'public.restore_plaid_posted_date(uuid,timestamptz,uuid)',
    'public.preview_plaid_amount_restore(uuid,timestamptz)',
    'public.restore_plaid_amount(uuid,timestamptz,uuid)'
  ] loop
    target := to_regprocedure(signature);
    if target is null or not has_function_privilege('authenticated', target::oid, 'execute')
      or has_function_privilege('anon', target::oid, 'execute')
      or has_function_privilege('service_role', target::oid, 'execute') then
      raise exception 'Could not verify the authenticated bank restore RPC: %', signature;
    end if;
  end loop;

  foreach signature in array array[
    'mintea_bank.transaction_restore_candidate(uuid,timestamptz,text)',
    'mintea_bank.restore_transaction_value(uuid,timestamptz,uuid,text)',
    'public.apply_plaid_transaction_delta_internal(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])',
    'public.apply_plaid_transaction_delta_ledger(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])'
  ] loop
    target := to_regprocedure(signature);
    if target is null or exists (
      select 1 from unnest(api_roles) actor(role_name)
      where has_function_privilege(actor.role_name::name, target::oid, 'execute')
    ) then
      raise exception 'Could not verify the private bank restore helper: %', signature;
    end if;
  end loop;

  foreach signature in array array[
    'public.apply_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])',
    'public.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])'
  ] loop
    target := to_regprocedure(signature);
    if target is null or not has_function_privilege('service_role', target::oid, 'execute')
      or has_function_privilege('anon', target::oid, 'execute')
      or has_function_privilege('authenticated', target::oid, 'execute') then
      raise exception 'Could not verify the bank sync RPC: %', signature;
    end if;
  end loop;

  if bank_schema is null or observations is null or not exists (
    select 1 from pg_catalog.pg_class relation where relation.oid = observations::oid
      and relation.relnamespace = bank_schema::oid and relation.relkind = 'r' and relation.relrowsecurity
  ) or exists (
    select 1 from unnest(api_roles) actor(role_name)
    where has_schema_privilege(actor.role_name::name, bank_schema::oid, 'usage, create')
      or has_table_privilege(actor.role_name::name, observations::oid, 'select, insert, update, delete, truncate, references, trigger')
      or has_any_column_privilege(actor.role_name::name, observations::oid, 'select, insert, update, references')
  ) then
    raise exception 'Could not verify the private bank observation storage';
  end if;

  update mintea_deploy.backend set contract = '20261222150000', revision = null
    where singleton and contract = '20261222146000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
