-- A credit record belongs to one person even if their accounts are shared.
-- Keep it out of account feeds, Realtime, shared exports and journal notes.
create schema mintea_credit;
revoke all on schema mintea_credit from public, anon, authenticated, service_role;

create table mintea_credit.entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  bureau text not null check (bureau in ('Equifax', 'Experian', 'TransUnion')),
  model text not null check (model in ('VANTAGE_SCORE_3_0','VANTAGE_SCORE_4_0','FICO_SCORE_8','FICO_SCORE_9','FICO_SCORE_10')),
  score integer not null check (score between 300 and 850),
  as_of date not null check (as_of >= date '2000-01-01' and isfinite(as_of)),
  revision integer not null default 1,
  unique (user_id, bureau, model, as_of)
);

-- Save only the date on which the user reviewed each report. Never ingest
-- a report, SSN, account number, bureau login, confirmation or dispute text.
create table mintea_credit.reviews (
  user_id uuid not null references auth.users(id) on delete cascade,
  bureau text not null check (bureau in ('Equifax', 'Experian', 'TransUnion')),
  reviewed_on date not null check (reviewed_on >= date '2000-01-01' and isfinite(reviewed_on)),
  primary key (user_id, bureau)
);
alter table mintea_credit.entries enable row level security;
alter table mintea_credit.reviews enable row level security;
revoke all on all tables in schema mintea_credit from public, anon, authenticated, service_role;

create function mintea_credit.valid_day(p_viewer uuid)
returns date language plpgsql security definer set search_path = '' as $$
declare
  zone text;
begin
  if p_viewer is null or p_viewer is distinct from auth.uid() or not public.financial_mfa_authorized() then
    raise exception 'Sign in again to open Credit' using errcode = '42501';
  end if;
  select p.timezone into zone from public.profiles p where p.id = p_viewer for update;
  if zone is null or exists (select 1 from public.account_deletion_requests where user_id = p_viewer) then
    raise exception 'Credit is unavailable for this account' using errcode = '42501';
  end if;
  return (statement_timestamp() at time zone zone)::date;
end;
$$;
revoke all on function mintea_credit.valid_day(uuid) from public, anon, authenticated, service_role;

create function public.read_credit_journal(p_viewer uuid)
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
      from mintea_credit.reviews r where r.user_id = p_viewer), '{}'::jsonb)
  );
end;
$$;

create function public.save_credit_entry(
  p_viewer uuid, p_bureau text, p_model text, p_score integer, p_as_of date, p_id uuid, p_revision integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  today date := mintea_credit.valid_day(p_viewer);
  result uuid;
begin
  if p_as_of is null or p_as_of > today or p_score is null or p_score not between 300 and 850 then
    raise exception 'Check the score and date' using errcode = '22023';
  end if;
  if p_id is null and p_revision is null then
    if (select count(*) from mintea_credit.entries where user_id = p_viewer) >= 600 then
      raise exception 'Remove an older entry to add a score' using errcode = '54000';
    end if;
    insert into mintea_credit.entries (user_id, bureau, model, score, as_of)
      values (p_viewer, p_bureau, p_model, p_score, p_as_of) returning id into result;
  else
    update mintea_credit.entries set score = p_score, bureau = p_bureau, model = p_model,
      as_of = p_as_of, revision = revision + 1
      where user_id = p_viewer and id = p_id and revision = p_revision returning id into result;
    if not found then raise exception 'Refresh the credit journal' using errcode = '40001'; end if;
  end if;
  return result;
exception when unique_violation then
  raise exception 'A score is already recorded for this bureau, model and date' using errcode = '23505';
end;
$$;

create function public.remove_credit_entry(p_viewer uuid, p_id uuid, p_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform mintea_credit.valid_day(p_viewer);
  delete from mintea_credit.entries where user_id = p_viewer and id = p_id and revision = p_revision;
  if not found then raise exception 'Refresh the credit journal' using errcode = '40001'; end if;
end;
$$;

create function public.set_credit_review(p_viewer uuid, p_bureau text, p_expected date, p_reviewed boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  today date := mintea_credit.valid_day(p_viewer);
  previous date;
begin
  select reviewed_on into previous from mintea_credit.reviews where user_id = p_viewer and bureau = p_bureau;
  if p_reviewed is null or previous is distinct from p_expected then
    raise exception 'Refresh the credit journal' using errcode = '40001';
  end if;
  if p_reviewed then
    insert into mintea_credit.reviews (user_id, bureau, reviewed_on) values (p_viewer, p_bureau, today)
      on conflict (user_id, bureau) do update set reviewed_on = excluded.reviewed_on;
  else
    delete from mintea_credit.reviews where user_id = p_viewer and bureau = p_bureau;
  end if;
end;
$$;

revoke all on function public.read_credit_journal(uuid),
  public.save_credit_entry(uuid,text,text,integer,date,uuid,integer),
  public.remove_credit_entry(uuid,uuid,integer), public.set_credit_review(uuid,text,date,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.read_credit_journal(uuid),
  public.save_credit_entry(uuid,text,text,integer,date,uuid,integer),
  public.remove_credit_entry(uuid,uuid,integer), public.set_credit_review(uuid,text,date,boolean)
  to authenticated;
