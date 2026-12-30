-- Keep the old name and color out of PostgREST filter URLs. Each compare
-- and write is one statement under the caller's existing row policies.
-- Older clients retain the same table access during the rollout.
create function public.update_reviewed_tag(
  p_tag_id uuid, p_expected_name text, p_expected_color text, p_name text, p_color text
)
returns setof public.tags
language sql volatile security invoker
set search_path = ''
as $$
  update public.tags as t
     set name = p_name, color = p_color
   where t.id = p_tag_id and t.name = p_expected_name and t.color = p_expected_color
  returning t.*;
$$;

create function public.delete_reviewed_tag(
  p_tag_id uuid, p_expected_name text, p_expected_color text
)
returns boolean
language sql volatile security invoker
set search_path = ''
as $$
  with removed as (
    delete from public.tags as t
     where t.id = p_tag_id and t.name = p_expected_name and t.color = p_expected_color
    returning t.id
  )
  select exists (select 1 from removed);
$$;

create function public.update_reviewed_category_group(
  p_group_id uuid, p_expected_name text, p_expected_type public.category_type, p_name text, p_type public.category_type
)
returns setof public.category_groups
language sql volatile security invoker
set search_path = ''
as $$
  update public.category_groups as g
     set name = p_name, type = p_type
   where g.id = p_group_id and g.name = p_expected_name and g.type = p_expected_type
  returning g.*;
$$;

revoke all on function public.update_reviewed_tag(uuid,text,text,text,text),
  public.delete_reviewed_tag(uuid,text,text),
  public.update_reviewed_category_group(uuid,text,public.category_type,text,public.category_type)
  from public, anon, service_role;
grant execute on function public.update_reviewed_tag(uuid,text,text,text,text),
  public.delete_reviewed_tag(uuid,text,text),
  public.update_reviewed_category_group(uuid,text,public.category_type,text,public.category_type)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261230030000', revision = null
    where singleton and contract = '20261230020000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
