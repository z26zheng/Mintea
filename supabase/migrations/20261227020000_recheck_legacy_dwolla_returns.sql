-- Older writers cleared the final check even after an inconclusive lookup.
-- Both outcomes left the same settled row, so recheck each closed Sandbox
-- settlement once. Keeping the state settled makes it reconciliation work
-- and the scheduled check protects ordinary goal removal until it completes.
do $release$
begin
  update mintea_deploy.backend set contract = '20261227020000', revision = null
    where singleton and contract = '20261227010000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;

  with closed as (
    select work.id from public.automated_savings_occurrences work
    join public.automated_savings_rules rule on rule.id = work.rule_id and rule.provider = 'dwolla-sandbox'
    where work.provider = 'dwolla-sandbox' and work.status = 'settled'
      and work.authorized_at is not null and isfinite(work.authorized_at) and work.check_after is null
    order by work.id for update of work
  )
  update public.automated_savings_occurrences work
  set check_after = greatest(statement_timestamp(), work.authorized_at + interval '65 days')
  from closed where work.id = closed.id;
end
$release$;
notify pgrst, 'reload schema';
