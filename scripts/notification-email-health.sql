-- Private operator snapshot for product mail. No inbox addresses, message text,
-- per-reader results, raw errors, tokens or provider IDs leave the database.
-- See docs/roadmap/P11-notifications.md#check-mail-volume.
begin read only;
set local search_path = pg_catalog;
set local row_security = off;
set local statement_timeout = '15s';

with bounds as (
  select statement_timestamp() as observed,
    date_bin('1 hour', statement_timestamp(), timestamptz 'epoch') as hour_start,
    statement_timestamp() - interval '24 hours' as day_start,
    statement_timestamp() - interval '168 hours' as week_start
), attempts as (
  -- Match admission exactly. These counts include retries, both channels
  -- and the entire oldest partial hour. Auth SMTP is outside this ledger.
  select coalesce(sum(product) filter (where bucket >= b.hour_start - interval '24 hours'), 0) as product_day,
    coalesce(sum(optional) filter (where bucket >= b.hour_start - interval '24 hours'), 0) as optional_day,
    coalesce(sum(product), 0) as product_period, coalesce(sum(optional), 0) as optional_period
  from mintea_mail.send_counts cross join bounds b where bucket >= b.hour_start - interval '744 hours'
), capacity as (
  -- No policy, a lapsed approval or a provider pause leaves no usable
  -- allowance. Each window is independent. Optional mail also consumes
  -- the shared allowance. A positive value is never authority to send.
  select a.*,
    coalesce(c.approved_until > b.observed and c.product_per_second > 0 and c.product_24h > 0, false) as approved,
    coalesce(c.approved_until > 'epoch' and c.approved_until <= b.observed, false) as expired,
    greatest(0, ceil(extract(epoch from c.paused_until - b.observed))) as pause_seconds,
    coalesce(c.product_per_second, 0) as pace,
    greatest(0, c.product_24h - a.product_day) as product_day_left,
    greatest(0, c.product_31d - a.product_period) as product_period_left,
    greatest(0, c.optional_24h - a.optional_day) as optional_day_left,
    greatest(0, c.optional_31d - a.optional_period) as optional_period_left
  from attempts a cross join bounds b left join mintea_mail.send_capacity c on c.singleton
), audience as (
  -- Count people once across topics. Any existing identity could opt in,
  -- including an unconfirmed signup. Reserve every unused registration too.
  -- An unbounded or disconnected signup policy has no usable ceiling.
  select (select count(distinct user_id) from public.notification_preferences
            where email_enabled and notification_kind in
              ('connection-health','budget','family-membership','weekly-review')) as opted_in,
    (select count(*)::numeric from auth.users) + (
      select greatest(lifetime_limit - used, 0)
      from mintea_registration.policy where singleton and activated
        and lifetime_limit is not null and exists (
          select 1 from pg_trigger where tgrelid = 'auth.users'::regclass
            and tgname = 'on_auth_user_created' and tgenabled = 'O'
            and tgfoid = 'public.handle_new_user()'::regprocedure
            and tgtype = 5 and tgqual is null and tgnargs = 0 and not tgisinternal
        )
    ) as possible
), history as (
  -- The previous week is needed to check the first admission of this week.
  -- Include reservations imported at cutover as prior usage only.
  select h.recipient_id, h.delivery_id, h.version, h.first_at, h.last_at,
    h.access_notice, h.admitted_attempts is not null as admitted,
    h.provider_id is not null as acknowledged, h.token_digest is null as no_link
  from mintea_mail.handoffs h cross join bounds b
  where h.last_at > b.week_start - interval '168 hours' and h.first_at <= b.observed
), ordered as (
  -- One row per distinct message version, even after a retry or a Family move.
  -- A retry extends the earlier reservation to its latest attempt.
  select first_at, admitted, lag(last_at) over w as previous_at,
    lag(last_at, 3) over w as third_previous_at
  from history where not access_notice
  window w as (partition by recipient_id order by first_at, delivery_id, version)
), limits as (
  select count(*) filter (where previous_at > first_at - interval '24 hours') as daily,
    count(*) filter (where third_previous_at > first_at - interval '168 hours') as weekly
  from ordered cross join bounds b
  where admitted and first_at > b.week_start
), messages as (
  select
    count(*) filter (where not access_notice and first_at > b.day_start) as optional_day,
    count(*) filter (where not access_notice and first_at > b.week_start) as optional_week,
    count(*) filter (where access_notice and first_at > b.week_start) as access_week,
    count(*) filter (where not access_notice and no_link and first_at > b.week_start) as link_used,
    count(*) filter (where not acknowledged and last_at > b.week_start
      and last_at <= b.observed - interval '15 minutes') as unconfirmed
  from history cross join bounds b where admitted
), feedback as (
  -- Count feedback at the time it was recorded, even for an older message.
  select count(*) filter (where bounced_at > b.week_start and bounced_at <= b.observed) as bounces,
    count(*) filter (where complained_at > b.week_start and complained_at <= b.observed) as complaints,
    count(*) filter (where access_notice and bounced_at > b.week_start and bounced_at <= b.observed) as access_bounces,
    count(*) filter (where access_notice and complained_at > b.week_start and complained_at <= b.observed) as access_complaints
  from mintea_mail.handoffs cross join bounds b
  where bounced_at > b.week_start or complained_at > b.week_start
), outcomes as (
  -- The provider can accept a request and later fail to deliver it. Count
  -- the effective outcome once per original message, never per callback.
  -- An accepted request without terminal evidence also needs attention
  -- after 15 minutes. Permanent bounces and complaints are counted above.
  select count(*) filter (where provider_outcome = 'delivered'
           and provider_outcome_at > b.week_start and provider_outcome_at <= b.observed) as delivered,
    count(*) filter (where provider_outcome = 'failed'
           and provider_outcome_at > b.week_start and provider_outcome_at <= b.observed) as failed,
    count(*) filter (where provider_outcome = 'suppressed'
           and provider_outcome_at > b.week_start and provider_outcome_at <= b.observed) as suppressed,
    count(*) filter (where waiting and not access_notice) as waiting_optional,
    count(*) filter (where waiting and access_notice) as waiting_access,
    count(*) filter (where access_notice and provider_outcome in ('failed','suppressed')
           and provider_outcome_at > b.week_start and provider_outcome_at <= b.observed) as access_failed
  from mintea_mail.handoffs h cross join bounds b
  cross join lateral (select h.last_at > b.week_start and h.last_at <= b.observed - interval '15 minutes'
    and (h.provider_outcome is null or h.provider_outcome = 'delayed')
    and h.bounced_at is null and h.complained_at is null as waiting) w
  where h.provider_id is not null and h.admitted_attempts is not null
    and (h.last_at > b.week_start or h.provider_outcome_at > b.week_start)
), access_queue as (
  select count(*) filter (where state = 'held') as held,
    count(*) filter (where state in ('pending','sending')) as open,
    floor(extract(epoch from (statement_timestamp() -
      min(created_at) filter (where state in ('pending','sending')))) / 60) as oldest_minutes
  from mintea_mail.access_outbox
), alerts as (
  select count(*) filter (where status = 'failed') as failed,
    count(*) filter (where status = 'suppressed' and last_error = 'Shared alert email limit reached') as limited,
    count(*) filter (where status = 'suppressed' and last_error is distinct from 'Shared alert email limit reached') as other
  from public.notification_deliveries cross join bounds b
  where channel = 'email' and updated_at > b.week_start and updated_at <= b.observed
)
select jsonb_build_object(
  'capacity_approved', c.approved::int,
  'capacity_expired', c.expired::int,
  'provider_pause_seconds', c.pause_seconds,
  'product_ceiling_per_second', c.pace,
  'product_attempts_24h', c.product_day,
  'product_attempts_31d', c.product_period,
  'optional_attempts_24h', c.optional_day,
  'optional_attempts_31d', c.optional_period,
  'product_remaining_24h', case when c.approved and c.pause_seconds = 0 then c.product_day_left else 0 end,
  'product_remaining_31d', case when c.approved and c.pause_seconds = 0 then c.product_period_left else 0 end,
  'optional_remaining_24h', case when c.approved and c.pause_seconds = 0
    then least(c.product_day_left, c.optional_day_left) else 0 end,
  'optional_remaining_31d', case when c.approved and c.pause_seconds = 0
    then least(c.product_period_left, c.optional_period_left) else 0 end,
  'optional_people_opted_in', u.opted_in,
  -- First handoffs only. Four rolling weeks plus three days allow at
  -- most 4 * 3 + 3 admissions per identity over the next 31 days.
  'optional_first_handoff_ceiling_24h', u.possible,
  'optional_first_handoff_ceiling_31d', u.possible * 15,
  'optional_first_handoffs_24h', m.optional_day,
  'optional_first_handoffs_168h', m.optional_week,
  'access_first_handoffs_168h', m.access_week,
  'optional_24h_violations_in_168h', l.daily,
  'optional_168h_violations_in_168h', l.weekly,
  'optional_links_used_from_168h', m.link_used,
  'unconfirmed_over_15m_in_168h', m.unconfirmed,
  'hard_bounces_168h', f.bounces,
  'complaints_168h', f.complaints,
  'access_hard_bounces_168h', f.access_bounces,
  'access_complaints_168h', f.access_complaints,
  'provider_delivered_168h', o.delivered,
  'provider_failed_168h', o.failed,
  'provider_suppressed_168h', o.suppressed,
  'optional_delivery_pending_over_15m_in_168h', o.waiting_optional,
  'access_delivery_pending_over_15m_in_168h', o.waiting_access,
  'access_delivery_failed_or_suppressed_168h', o.access_failed,
  'access_held', q.held,
  'access_open', q.open,
  'oldest_open_access_minutes', q.oldest_minutes,
  'optional_failed_rows_168h', a.failed,
  'optional_limited_rows_168h', a.limited,
  'optional_other_suppressed_rows_168h', a.other
) as notification_email_health
from messages m cross join limits l cross join feedback f cross join access_queue q
  cross join outcomes o cross join alerts a cross join audience u cross join capacity c;
rollback;
