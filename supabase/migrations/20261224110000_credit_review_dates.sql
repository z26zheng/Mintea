-- Keep a revision even after clearing the date so an older screen cannot
-- overwrite a newer decision that happens to show the same date.
alter table mintea_credit.reviews
  alter column reviewed_on drop not null,
  add column revision integer not null default 1 check (revision > 0);

create or replace function public.read_credit_journal(p_viewer uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  today date := mintea_credit.valid_day(p_viewer);
begin
  return jsonb_build_object(
    'userId', p_viewer, 'today', today,
    'entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'bureau', e.bureau, 'model', e.model,
      'score', e.score, 'asOf', e.as_of, 'revision', e.revision) order by e.as_of desc, e.bureau, e.model)
      from mintea_credit.entries e where e.user_id = p_viewer), '[]'::jsonb),
    'reviewed', coalesce((select jsonb_object_agg(r.bureau, r.reviewed_on)
      from mintea_credit.reviews r where r.user_id = p_viewer and r.reviewed_on is not null), '{}'::jsonb),
    'reviewRevisions', coalesce((select jsonb_object_agg(r.bureau, r.revision)
      from mintea_credit.reviews r where r.user_id = p_viewer), '{}'::jsonb)
  );
end;
$$;

-- Both callers hold the reader's profile lock from valid_day.
create function mintea_credit.write_review(p_viewer uuid, p_bureau text, p_reviewed_on date)
returns void language sql set search_path = '' as $$
  insert into mintea_credit.reviews as r (user_id, bureau, reviewed_on)
  select p_viewer, p_bureau, p_reviewed_on
  where p_reviewed_on is not null or exists (
    select 1 from mintea_credit.reviews prior where prior.user_id = p_viewer and prior.bureau = p_bureau
  )
  on conflict (user_id, bureau) do update set reviewed_on = excluded.reviewed_on, revision = r.revision + 1
    where r.reviewed_on is distinct from excluded.reviewed_on;
$$;
revoke all on function mintea_credit.write_review(uuid,text,date) from public, anon, authenticated, service_role;

create or replace function public.set_credit_review(p_viewer uuid, p_bureau text, p_expected date, p_reviewed boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  today date := mintea_credit.valid_day(p_viewer);
  previous date;
begin
  select reviewed_on into previous from mintea_credit.reviews where user_id = p_viewer and bureau = p_bureau;
  if p_reviewed is null or previous is distinct from p_expected then
    raise exception 'Refresh the credit journal' using errcode = '40001';
  end if;
  perform mintea_credit.write_review(p_viewer, p_bureau, case when p_reviewed then today end);
end;
$$;

create function public.set_credit_review_date(p_viewer uuid, p_bureau text, p_reviewed_on date, p_expected_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  today date := mintea_credit.valid_day(p_viewer);
  previous_revision integer;
begin
  if p_bureau is null or p_bureau not in ('Equifax', 'Experian', 'TransUnion') or
    (p_reviewed_on is not null and (not isfinite(p_reviewed_on) or p_reviewed_on not between date '2000-01-01' and today)) then
    raise exception 'Check the bureau and review date' using errcode = '22023';
  end if;
  select revision into previous_revision from mintea_credit.reviews where user_id = p_viewer and bureau = p_bureau;
  if coalesce(previous_revision, 0) is distinct from p_expected_revision then
    raise exception 'Refresh the credit journal' using errcode = '40001';
  end if;
  perform mintea_credit.write_review(p_viewer, p_bureau, p_reviewed_on);
end;
$$;
revoke all on function public.set_credit_review_date(uuid,text,date,integer) from public, anon, authenticated, service_role;
grant execute on function public.set_credit_review_date(uuid,text,date,integer) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224110000', revision = null
    where singleton and contract = '20261224100000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
