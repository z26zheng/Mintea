-- A reader who leaves and rejoins has a new membership even when the list
-- of people and their account access looks the same as it did before.
create or replace function public.family_visibility_audience(p_household_id uuid, p_reader_id uuid)
returns table (other_members integer, audience_key text)
language sql
stable
set search_path = ''
as $$
  select count(peer.membership_token)::integer,
    encode(sha256(convert_to(jsonb_build_array(
      'mintea:family-visibility-audience:v1', reader.membership_token,
      coalesce(jsonb_agg(peer.membership_token order by peer.membership_token)
        filter (where peer.membership_token is not null), '[]'::jsonb)
    )::text, 'UTF8')), 'hex')
  from public.household_members reader
  left join public.household_members peer on peer.household_id = reader.household_id and peer.user_id <> reader.user_id
  where reader.household_id = p_household_id and reader.user_id = p_reader_id
  group by reader.membership_token;
$$;

revoke all on function public.family_visibility_audience(uuid, uuid) from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228065000', revision = null
    where singleton and contract = '20261228064000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
