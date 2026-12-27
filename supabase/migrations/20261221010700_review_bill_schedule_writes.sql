-- The bill editor, cancellation dialog and Stop tracking confirmation all
-- describe one schedule, including its paid, skipped and moved dates. A
-- committed mark must invalidate an older review on another device too.
create function public.touch_bill_after_occurrence()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then
    update public.recurring_bill_plans set updated_at = now() where id = old.bill_id;
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.bill_id is distinct from old.bill_id) then
    update public.recurring_bill_plans set updated_at = now() where id = new.bill_id;
  end if;
  return null;
end;
$$;
revoke all on function public.touch_bill_after_occurrence() from public, anon, authenticated;

create trigger bill_occurrence_changes_schedule
after insert or update or delete on public.recurring_bill_occurrences
for each row execute function public.touch_bill_after_occurrence();

-- Take the parent first, in the same order as schedule deletion. RLS applies
-- to the schedule, its payment account and every read/write of a due date.
create function public.save_reviewed_bill_occurrence(
  p_bill_id uuid,
  p_plan_revision timestamptz,
  p_nominal_date date,
  p_occurrence_revision timestamptz,
  p_status text,
  p_moved_date date,
  p_ignored_payment_ids uuid[]
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  previous_revision timestamptz;
begin
  perform 1 from public.recurring_bill_plans
    where id = p_bill_id and user_id = auth.uid() and state = 'tracked'
      and updated_at = p_plan_revision
    for update;
  if not found then return false; end if;

  select updated_at into previous_revision
    from public.recurring_bill_occurrences
    where bill_id = p_bill_id and nominal_date = p_nominal_date
    for update;
  if previous_revision is distinct from p_occurrence_revision then return false; end if;

  if p_status = 'expected' and p_moved_date is null and cardinality(p_ignored_payment_ids) = 0 then
    if previous_revision is null then return true; end if;
    delete from public.recurring_bill_occurrences
      where bill_id = p_bill_id and nominal_date = p_nominal_date;
  elsif previous_revision is null then
    insert into public.recurring_bill_occurrences(
      bill_id, nominal_date, status, moved_date, ignored_payment_ids
    ) values (p_bill_id, p_nominal_date, p_status, p_moved_date, p_ignored_payment_ids)
    on conflict (bill_id, nominal_date) do nothing;
  else
    update public.recurring_bill_occurrences
      set status = p_status, moved_date = p_moved_date, ignored_payment_ids = p_ignored_payment_ids
      where bill_id = p_bill_id and nominal_date = p_nominal_date;
  end if;
  return found;
end;
$$;

revoke all on function public.save_reviewed_bill_occurrence(uuid, timestamptz, date, timestamptz, text, date, uuid[])
  from public, anon;
grant execute on function public.save_reviewed_bill_occurrence(uuid, timestamptz, date, timestamptz, text, date, uuid[])
  to authenticated;
