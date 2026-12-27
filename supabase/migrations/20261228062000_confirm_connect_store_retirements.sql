-- RevenueCat can retain an expired "will_change_product" row after a
-- scheduled switch. Only Mintea's verified handoff retires that lineage.
-- This read cannot retire a purchase, consume an approval or grant access.
create function public.connect_store_retirements_confirmed(
  p_billing_subject uuid, p_source text, p_app text, p_lineage text, p_predecessors text[]
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from mintea_billing.subscriptions s
    join mintea_billing.checkouts c on c.id = s.checkout_id and c.subject_id = s.subject_id
    join mintea_billing.subjects payer on payer.id = s.subject_id and payer.household_id = c.household_id
    where p_source in ('apple','google') and s.source = p_source and c.source = p_source
      and s.environment = 'production' and s.store_app = p_app and s.subject_id = p_billing_subject
      and s.store_period_start is not null and payer.payer_id is not null
      and c.resolved_at is not null and c.released_at is null
      and p_lineage ~ '^sub[A-Za-z0-9_-]{1,240}$'
      and s.lineage_digest = sha256(convert_to(p_lineage, 'UTF8'))
      and array_ndims(p_predecessors) = 1 and cardinality(p_predecessors) between 1 and 99
      and cardinality(p_predecessors) = (
        select count(distinct prior.id) from unnest(p_predecessors) as prior(id)
        join mintea_billing.retired_store_lineages r on r.source = s.source and r.checkout_id = c.id
          and r.lineage_digest = sha256(convert_to(prior.id, 'UTF8'))
        where prior.id <> p_lineage and prior.id ~ '^sub[A-Za-z0-9_-]{1,240}$'
      )
  )
$$;
revoke all on function public.connect_store_retirements_confirmed(uuid,text,text,text,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.connect_store_retirements_confirmed(uuid,text,text,text,text[]) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228062000', revision = null
    where singleton and contract = '20261228061000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
