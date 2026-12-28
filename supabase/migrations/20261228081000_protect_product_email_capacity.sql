-- Independent of per-reader frequency. An operator must first subtract
-- Auth SMTP, other senders and a safety reserve from the provider allowance.
-- A zero ceiling or an expired review closes this path even if a worker's
-- send switch was inadvertently left on.
create table mintea_mail.send_capacity (
  singleton boolean primary key check (singleton),
  approved_until timestamptz not null check (isfinite(approved_until)),
  product_per_second integer not null check (product_per_second between 0 and 100),
  product_24h integer not null check (product_24h >= 0),
  product_31d integer not null check (product_31d >= product_24h),
  optional_24h integer not null check (optional_24h between 0 and greatest(0, product_24h - 1)),
  optional_31d integer not null check (optional_31d between optional_24h and greatest(0, product_31d - 1)),
  paused_until timestamptz not null check (isfinite(paused_until)),
  recent timestamptz[] not null check (cardinality(recent) <= 100)
);

-- Only aggregate counts survive. Include the partial hour at the beginning
-- of each interval rather than letting a wall-clock reset admit extra mail.
create table mintea_mail.send_counts (
  bucket timestamptz primary key check (isfinite(bucket)),
  product bigint not null check (product >= 0),
  optional bigint not null check (optional between 0 and product)
);

alter table mintea_mail.send_capacity enable row level security;
alter table mintea_mail.send_counts enable row level security;
revoke all on mintea_mail.send_capacity, mintea_mail.send_counts from public, anon, authenticated, service_role;

insert into mintea_mail.send_capacity values (true, 'epoch', 0, 0, 0, 0, 0, 'epoch', '{}');

-- A read-only snapshot before returning a non-empty page avoids repeated
-- Auth lookups during a pause. Only the trigger takes the lock and spends
-- capacity, rechecking the current policy after any concurrent admissions.
create function mintea_mail.check_capacity(p_access boolean, p_reserve boolean) returns void
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  policy mintea_mail.send_capacity%rowtype;
  moment timestamptz;
  hour_start timestamptz;
  recent_times timestamptz[];
  counts record;
  delay integer;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Unsupported email admission transaction';
  end if;

  -- Both senders hold the reader lock before entering here. Nothing
  -- holding this policy lock may subsequently wait for another reader.
  if p_reserve then
    select * into policy from mintea_mail.send_capacity where singleton for update;
  else
    select * into policy from mintea_mail.send_capacity where singleton;
  end if;
  moment := clock_timestamp();
  if not found or policy.approved_until <= moment or policy.product_per_second = 0
    or policy.product_24h = 0 or (not p_access and policy.optional_24h = 0)
  then
    delay := 3600;
  elsif policy.paused_until > moment then
    delay := least(86400, greatest(1, ceil(extract(epoch from policy.paused_until - moment))));
  else
    select coalesce(array_agg(at_time), '{}') into recent_times
      from unnest(policy.recent) as recent(at_time)
      where at_time > moment - interval '1 second';
    if cardinality(recent_times) >= policy.product_per_second then
      delay := 1;
    else
      hour_start := date_bin('1 hour', moment, timestamptz 'epoch');
      select coalesce(sum(product) filter (where bucket >= hour_start - interval '24 hours'), 0) as product_day,
        coalesce(sum(optional) filter (where bucket >= hour_start - interval '24 hours'), 0) as optional_day,
        coalesce(sum(product), 0) as product_period, coalesce(sum(optional), 0) as optional_period
      into counts from mintea_mail.send_counts where bucket >= hour_start - interval '744 hours';
      if counts.product_day >= policy.product_24h or counts.product_period >= policy.product_31d
        or (not p_access and
          (counts.optional_day >= policy.optional_24h or counts.optional_period >= policy.optional_31d))
      then
        delay := greatest(1, ceil(extract(epoch from hour_start + interval '1 hour' - moment)));
      end if;
    end if;
  end if;
  if delay is not null then
    -- Roll back the entire tentative claim, including the outbox attempt,
    -- reader allowance and delivery key. A later run rechecks eligibility.
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = delay::text;
  end if;

  if not p_reserve then return; end if;
  update mintea_mail.send_capacity set recent = array_append(recent_times, moment) where singleton;
  insert into mintea_mail.send_counts as c (bucket, product, optional)
    values (hour_start, 1, (not p_access)::integer)
    on conflict (bucket) do update set product = c.product + 1, optional = c.optional + excluded.optional;
  delete from mintea_mail.send_counts where bucket < hour_start - interval '744 hours';
exception when lock_not_available then
  raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
end;
$$;

revoke all on function mintea_mail.check_capacity(boolean,boolean) from public, anon, authenticated, service_role;

create function mintea_mail.reserve_capacity() returns trigger
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
begin
  -- Imported history, acceptance, feedback, cleanup and preference changes
  -- do not authorize a new HTTP attempt.
  if new.admitted_attempts is null or
    (tg_op = 'UPDATE' and new.admitted_attempts is not distinct from old.admitted_attempts)
  then return new; end if;
  perform mintea_mail.check_capacity(new.access_notice, true);
  return new;
end;
$$;

revoke all on function mintea_mail.reserve_capacity() from public, anon, authenticated, service_role;
create trigger mail_reserve_capacity before insert or update of admitted_attempts on mintea_mail.handoffs
  for each row execute function mintea_mail.reserve_capacity();

-- Install the closed trigger first. CREATE TRIGGER waits for writers on
-- handoffs, so a pre-cutover attempt cannot commit between this snapshot
-- and enforcement. Conservatively assign each retained attempt to its last
-- hour, including uncertain receipts imported before exact attempt tracking.
-- Subtract unretained historical use separately before approving the limits.
insert into mintea_mail.send_counts(bucket, product, optional)
select date_bin('1 hour', last_at, timestamptz 'epoch'), sum(attempts),
  coalesce(sum(attempts) filter (where not access_notice), 0)
from mintea_mail.handoffs h
cross join lateral (select coalesce(cardinality(h.admitted_attempts), greatest(1, h.attempt)) as attempts) a
where last_at >= date_bin('1 hour', statement_timestamp() - interval '744 hours', timestamptz 'epoch')
group by 1;

-- Commit separately after an actual provider 429, never in an admission
-- that is about to roll back. This RPC cannot enable or extend a budget.
create function public.pause_notification_email_provider(p_seconds integer) returns boolean
language plpgsql security definer set search_path = '' set lock_timeout = '1s' as $$
begin
  if p_seconds is null or p_seconds not between 1 and 86400 then return false; end if;
  update mintea_mail.send_capacity
    set paused_until = greatest(paused_until, clock_timestamp() + p_seconds * interval '1 second')
    where singleton;
  return found;
end;
$$;

revoke all on function public.pause_notification_email_provider(integer) from public, anon, authenticated, service_role;
grant execute on function public.pause_notification_email_provider(integer) to service_role;

-- Keep the existing bounded retention job useful when scheduled mail is
-- disabled. Skip the short-lived capacity lock if a dispatcher is active.
create or replace function public.prune_notification_email_history()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  removed integer;
  changed integer;
begin
  delete from mintea_mail.access_outbox where id in (
    select id from mintea_mail.access_outbox where created_at <= moment - interval '45 days'
    order by created_at limit 100 for update skip locked);
  get diagnostics removed = row_count;
  changed := mintea_mail.prune_handoffs(moment);
  perform 1 from mintea_mail.send_capacity where singleton for update skip locked;
  if found then
    update mintea_mail.send_capacity c set recent = array(
      select at_time from unnest(c.recent) as recent(at_time) where at_time > moment - interval '1 second')
    where singleton and cardinality(recent) > 0;
    delete from mintea_mail.send_counts where bucket < date_bin('1 hour', moment, timestamptz 'epoch') - interval '744 hours';
  end if;
  return jsonb_build_object('jobs_removed', removed, 'receipts_changed', changed);
end;
$$;

create or replace function public.notification_email_page(p_recipient_user_id uuid, p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  queued jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  update public.notification_deliveries d
    set status = case when d.attempts < 5 then 'failed' else 'suppressed' end,
      last_error = 'Email attempt abandoned'
    from public.notifications n join public.profiles p
      on p.id = n.recipient_user_id and p.household_id = n.household_id
    where d.notification_id = n.id and n.household_id = p_household_id
      and p.id = p_recipient_user_id and d.recipient_user_id = p.id and d.channel = 'email'
      and d.status = 'sending' and d.updated_at < clock_timestamp() - interval '15 minutes';
  queued := mintea_mail.due(p_recipient_user_id, p_household_id, clock_timestamp());
  if jsonb_array_length(queued) > 0 then perform mintea_mail.check_capacity(false, false); end if;
  return queued;
end;
$$;

create or replace function public.access_notice_page()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  queued jsonb;
  moment timestamptz := clock_timestamp();
begin
  perform public.prune_notification_email_history();
  update mintea_mail.access_outbox set state = 'held' where id in (
    select id from mintea_mail.access_outbox
    where state in ('pending','sending') and available_at <= moment
      and (attempts >= 5 or created_at <= moment - interval '24 hours')
    order by available_at,id limit 100 for update skip locked);
  queued := coalesce((
    select jsonb_agg(to_jsonb(page) - 'available_at' order by available_at,id) from (
      select id, recipient_id, household_id, kind, attempts, available_at
      from mintea_mail.access_outbox where state in ('pending','sending') and available_at <= moment
        and created_at > moment - interval '24 hours' and attempts < 5
      order by available_at,id limit 5
    ) page
  ), '[]'::jsonb);
  if jsonb_array_length(queued) > 0 then perform mintea_mail.check_capacity(true, false); end if;
  return queued;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228081000', revision = null
    where singleton and contract = '20261228080000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
