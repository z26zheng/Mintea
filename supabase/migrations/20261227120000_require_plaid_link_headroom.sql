create or replace function mintea_plaid_pilot.reserve(p_owner_id uuid, p_household_id uuid, p_action text)
returns boolean language plpgsql set search_path = '' as $$
declare
  limits mintea_plaid_pilot.policy%rowtype;
  required_units integer := case when p_action = 'link' then 2 else 1 end;
begin
  -- Both routes serialize on the same lifetime counter. Link needs room
  -- for its own call and a later exchange, but only spends one unit here.
  select * into limits from mintea_plaid_pilot.policy where singleton for update;
  if not found or not limits.enabled
    or limits.reader_id is distinct from p_owner_id or limits.household_id is distinct from p_household_id
    or limits.lifetime_limit - limits.spent < required_units
    or limits.household_lifetime_limit - (select count(*) from mintea_plaid_pilot.receipts where household_id = p_household_id)
      < required_units then
    return false;
  end if;

  update mintea_plaid_pilot.policy set spent = spent + 1 where singleton;
  insert into mintea_plaid_pilot.receipts (household_id, action) values (p_household_id, p_action);
  return true;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227120000', revision = null
    where singleton and contract = '20261227110000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
