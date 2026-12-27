-- A Family exit and account deletion must not be held up by a provider.
-- Preserve only the references needed to stop the original web subscription
-- and reconcile a native purchase. No names, email, user IDs or card data.
create table mintea_billing.departures (
  checkout_id uuid primary key references mintea_billing.checkouts(id),
  requested_at timestamptz not null default clock_timestamp(),
  stripe_session text,
  stripe_subscription text,
  state text not null check (state in ('ready','working','review','closed')),
  lease uuid unique,
  claimed_at timestamptz,
  completed_at timestamptz,
  review_digest text check (review_digest ~ '^[0-9a-f]{64}$'),
  check ((state = 'working') = (lease is not null)),
  check ((state = 'closed') = (completed_at is not null)),
  check (state <> 'closed' or (stripe_session is null and stripe_subscription is null))
);
create table mintea_billing.monitor (
  singleton boolean primary key default true check (singleton),
  checked_at timestamptz,
  renewal_review text check (renewal_review ~ '^[0-9a-f]{64}$'),
  renewal_scope text check (renewal_scope ~ '^[0-9a-f]{64}$'),
  renewal_as_of timestamptz check (isfinite(renewal_as_of)),
  renewal_expires_at timestamptz check (isfinite(renewal_expires_at)),
  check (num_nonnulls(renewal_review, renewal_scope, renewal_as_of, renewal_expires_at) in (0, 4)),
  check (renewal_expires_at > renewal_as_of and renewal_expires_at <= renewal_as_of + interval '24 hours')
);
insert into mintea_billing.monitor default values;
alter table mintea_billing.departures enable row level security;
alter table mintea_billing.monitor enable row level security;
revoke all on mintea_billing.departures, mintea_billing.monitor from public, anon, authenticated, service_role;

-- Approved capacity may be consumed between reviews. Bind the actual
-- policies and provider windows, never volatile usage or customer data.
create function mintea_billing.renewal_review_scope()
returns text language sql stable set search_path = '' as $$
  select encode(sha256(convert_to(jsonb_build_array(
    public.mintea_release_version(),
    b.reviewed_model, b.checkout_limit, extract(epoch from b.reviewed_checkout_through),
    b.reviewed_opening_service_days,
    l.enabled, l.household_id, l.reader_id, l.lifetime_limit, l.household_lifetime_limit,
    a.enabled, a.household_monthly_limit, a.service_monthly_limit,
    (select jsonb_agg(jsonb_build_array(p.household_id, p.checkout_enabled,
      extract(epoch from p.funded_through), k.enabled, o.reviewed_model,
      extract(epoch from o.starts_at), extract(epoch from o.ends_at),
      extract(epoch from w.starts_at), extract(epoch from w.ends_at), w.carried_slots)
      order by p.household_id, w.starts_at)
      from mintea_billing.policy p
      left join mintea_billing.opening_windows o using (household_id)
      left join mintea_connect.policy k using (household_id)
      left join mintea_connect.provider_windows w on w.household_id = p.household_id
        and w.starts_at <= statement_timestamp() and w.ends_at > statement_timestamp()
        and w.reviewed_carry is null)
  )::text, 'UTF8')), 'hex')
  from mintea_billing.budget b cross join mintea_plaid_pilot.policy l cross join mintea_plaid_balance.policy a
  where b.singleton and l.singleton and a.singleton;
$$;

-- A closed store sheet or a lost response proves neither payment nor
-- cancellation. Carry only the original household's unpaid authorization.
-- Conflicting evidence and membership changes still require reconciliation.
create function mintea_billing.carryable_checkout(c mintea_billing.checkouts)
returns boolean language sql stable set search_path = '' as $$
  select c.resolved_at is null and c.released_at is null
    and isfinite(c.created_at) and isfinite(c.expires_at)
    and exists (
      select 1 from mintea_billing.subjects b
      join public.household_members m on m.household_id = b.household_id and m.user_id = b.payer_id
      where b.id = c.subject_id and b.household_id = c.household_id
        and m.membership_token = c.membership_token and m.role in ('owner', 'member')
    ) and not exists (
      select 1 from mintea_billing.departures d where d.checkout_id = c.id
    ) and not exists (
      select 1 from mintea_billing.subscriptions s where s.checkout_id = c.id and (
        s.subject_id <> c.subject_id or s.source <> c.source or s.cadence <> c.cadence
        or s.environment <> 'production' or s.status <> 'pending' or s.provider_closed
        or s.paid_through is not null or s.grace_through is not null or s.stripe_payment_term is not null
        or s.store_period_end is not null or s.store_service_end is not null
        or s.store_next_cadence is not null or s.store_signal is not null
      )
    );
$$;

create function mintea_billing.current_sales_review()
returns text language sql set search_path = '' as $$
  select m.renewal_review from mintea_billing.monitor m
    where m.singleton and m.renewal_review is not null
      and m.renewal_as_of <= clock_timestamp() and m.renewal_expires_at > clock_timestamp()
      and m.renewal_scope = mintea_billing.renewal_review_scope();
$$;

-- Every issued place stays spent. Expiry alone cannot release a hold or
-- block an unrelated buyer while the exact liability is still funded.
create function mintea_billing.renewal_sales_ready()
returns boolean language sql set search_path = '' as $$
  with review as materialized (select mintea_billing.current_sales_review() as id)
  select id is not null and not exists (
    select 1 from mintea_billing.checkouts c
    where c.resolved_at is null and c.released_at is null
      and (c.funding_review is distinct from review.id or not mintea_billing.carryable_checkout(c))
  ) from review;
$$;
revoke all on function mintea_billing.carryable_checkout(mintea_billing.checkouts),
  mintea_billing.current_sales_review(), mintea_billing.renewal_review_scope(), mintea_billing.renewal_sales_ready()
  from public, anon, authenticated, service_role;

-- Run before keep_subject redacts the references. Membership departure,
-- household cascade and auth deletion can happen in any order.
create function mintea_billing.queue_departure(p_subject uuid, p_token uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from mintea_billing.policy p join mintea_billing.subjects s on s.household_id = p.household_id
    where s.id = p_subject for update of p;
  insert into mintea_billing.departures(checkout_id, stripe_session, stripe_subscription, state)
    select c.id, c.stripe_session, s.source_reference,
      case when c.source = 'stripe' and (c.stripe_session is not null or s.source_reference is not null)
        then 'ready' else 'review' end
    from mintea_billing.checkouts c left join mintea_billing.subscriptions s on s.checkout_id = c.id
    where c.subject_id = p_subject and (p_token is null or c.membership_token = p_token)
      and c.released_at is null and (c.resolved_at is null or s.provider_closed is false or s.store_next_cadence is not null)
    on conflict (checkout_id) do nothing;
end;
$$;
create function mintea_billing.observe_departure()
returns trigger language plpgsql security definer set search_path = '' as $$
declare subject uuid;
begin
  if tg_table_schema = 'mintea_billing' then
    if old.payer_id is not null and old.household_id is not null and
      (new.payer_id is null or new.household_id is null) then
      perform mintea_billing.queue_departure(old.id, null);
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.user_id = old.user_id and new.household_id = old.household_id
    and new.membership_token = old.membership_token then return new; end if;
  select id into subject from mintea_billing.subjects s
    where s.payer_id = old.user_id and s.household_id = old.household_id;
  if subject is not null then perform mintea_billing.queue_departure(subject, old.membership_token); end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
create trigger connect_before_billing_detach before update on mintea_billing.subjects
  for each row execute function mintea_billing.observe_departure();
create trigger connect_before_family_departure before delete or update on public.household_members
  for each row execute function mintea_billing.observe_departure();

create function mintea_billing.closure_sales_ready()
returns boolean language plpgsql set search_path = '' as $$
declare retirement_ready boolean;
begin
  if to_regprocedure('mintea_connect_retirement.sales_ready()') is null then return false; end if;
  execute 'select mintea_connect_retirement.sales_ready()' into retirement_ready;
  return retirement_ready is true and exists (
    select 1 from mintea_billing.monitor where singleton and checked_at <= clock_timestamp()
      and checked_at > clock_timestamp() - interval '24 hours')
    and not exists (select 1 from mintea_billing.departures where state <> 'closed')
    and not exists (select 1 from mintea_billing.checkouts c where resolved_at is null and released_at is null
      and expires_at < clock_timestamp() - interval '24 hours' and
        (c.funding_review is null or c.funding_review is distinct from (select mintea_billing.current_sales_review())
          or not mintea_billing.carryable_checkout(c)));
end;
$$;

create function mintea_billing.close_departure(p_checkout uuid, p_review_digest text)
returns void language plpgsql set search_path = '' as $$
begin
  update mintea_billing.departures set state = 'closed', stripe_session = null, stripe_subscription = null,
    lease = null, completed_at = clock_timestamp(), review_digest = p_review_digest
    where checkout_id = p_checkout and state <> 'closed';
  if not found then raise exception 'No departure to reconcile'; end if;
  update mintea_billing.subscriptions set provider_closed = true, source_reference = null,
    status = case when status in ('refunded','revoked') then status else 'lapsed' end,
    paid_through = null, grace_through = null, store_next_cadence = null,
    store_app = null, store_transaction = null, store_period_start = null,
    store_signal = null, store_signal_at = null, store_signal_transaction = null,
    verified_at = clock_timestamp()
    where checkout_id = p_checkout;
  if found then
    update mintea_billing.checkouts set stripe_session = null, resolved_at = coalesce(resolved_at, clock_timestamp())
      where id = p_checkout and released_at is null;
  else
    update mintea_billing.checkouts set stripe_session = null, released_at = coalesce(released_at, clock_timestamp())
      where id = p_checkout and resolved_at is null;
  end if;
end;
$$;

-- One claim at a time. A lost response strands the lease for review.
-- Never infer a provider outcome from an HTTP timeout or an old claim.
create function public.connect_closure_work(p_action text, p_lease uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job mintea_billing.departures%rowtype;
  purchase mintea_billing.checkouts%rowtype;
  current_review text;
begin
  if p_action in ('check','acknowledge') and p_lease is null then
    current_review := mintea_billing.current_sales_review();
    if p_action = 'acknowledge' then
      update mintea_billing.monitor set checked_at = clock_timestamp() where singleton;
    end if;
    return jsonb_build_object(
      'ready', (select count(*) from mintea_billing.departures where state = 'ready'),
      'working', (select count(*) from mintea_billing.departures where state = 'working'),
      'review', (select count(*) from mintea_billing.departures where state = 'review'),
      -- Funded holds remain visible in the daily renewal snapshot. Only
      -- unaudited or conflicting holds need separate closure work here.
      'unsettled', (select count(*) from mintea_billing.checkouts c where c.released_at is null
        and c.resolved_at is null and c.expires_at <= clock_timestamp()
        and not exists (select 1 from mintea_billing.departures d where d.checkout_id = c.id)
        and (current_review is null or c.funding_review is distinct from current_review
          or not mintea_billing.carryable_checkout(c))));
  end if;
  if p_action = 'claim' and p_lease is null then
    select * into job from mintea_billing.departures where state = 'ready'
      order by requested_at, checkout_id limit 1 for update skip locked;
    if not found then return jsonb_build_object('claimed',false); end if;
    select * into strict purchase from mintea_billing.checkouts where id = job.checkout_id;
    if purchase.source <> 'stripe' or exists (
      select 1 from mintea_billing.subjects s join public.household_members m on m.user_id = s.payer_id
        and m.household_id = s.household_id and m.membership_token = purchase.membership_token
        where s.id = purchase.subject_id) then
      raise exception 'Review this billing departure';
    end if;
    update mintea_billing.departures set state = 'working', lease = gen_random_uuid(), claimed_at = clock_timestamp()
      where checkout_id = job.checkout_id returning * into job;
    return jsonb_build_object('claimed',true,'lease',job.lease,'checkoutId',purchase.id,'subject',purchase.subject_id,
      'cadence',purchase.cadence,'sessionId',job.stripe_session,'subscriptionId',job.stripe_subscription);
  end if;
  if p_action in ('confirmed','review') and p_lease is not null then
    select * into job from mintea_billing.departures where lease = p_lease and state = 'working' for update;
    if not found then raise exception 'Missing billing claim'; end if;
    if p_action = 'confirmed' then
      perform mintea_billing.close_departure(job.checkout_id, null);
    else
      update mintea_billing.departures set state = 'review', lease = null where checkout_id = job.checkout_id;
    end if;
    return jsonb_build_object('recorded',true);
  end if;
  raise exception 'Unknown billing action';
end;
$$;

-- Owner-only, never an app or service API. Record the digest of a private
-- provider review confirming no remaining payment or possible renewal.
-- No release solely on age or an assertion from a phone or browser.
create function mintea_billing.resolve_reviewed_checkout(p_checkout uuid, p_review_digest text)
returns boolean language plpgsql set search_path = '' as $$
declare
  purchase mintea_billing.checkouts%rowtype;
  job mintea_billing.departures%rowtype;
begin
  if p_review_digest is null or p_review_digest !~ '^[0-9a-f]{64}$' then return false; end if;
  perform 1 from mintea_billing.policy p join mintea_billing.checkouts c on p.household_id = c.household_id
    where c.id = p_checkout for update of p;
  select * into job from mintea_billing.departures where checkout_id = p_checkout for update;
  if found then
    if job.state = 'closed' then return job.review_digest is not distinct from p_review_digest; end if;
    if job.state = 'working' and job.claimed_at > clock_timestamp() - interval '1 hour' then return false; end if;
  end if;
  select * into purchase from mintea_billing.checkouts where id = p_checkout for update;
  if not found or purchase.released_at is not null or purchase.expires_at > clock_timestamp() then return false; end if;
  if job.checkout_id is null then
    if purchase.resolved_at is not null or exists (
      select 1 from mintea_billing.subscriptions where checkout_id = p_checkout and status <> 'pending'
    ) then return false; end if;
    insert into mintea_billing.departures(checkout_id, state) values (p_checkout, 'review');
  end if;
  perform mintea_billing.close_departure(p_checkout, p_review_digest);
  return true;
end;
$$;
revoke all on function mintea_billing.queue_departure(uuid,uuid), mintea_billing.observe_departure(),
  mintea_billing.closure_sales_ready(), mintea_billing.close_departure(uuid,text),
  mintea_billing.resolve_reviewed_checkout(uuid,text), public.connect_closure_work(text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.connect_closure_work(text,uuid) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228040000', revision = null
    where singleton and contract = '20261228033000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
