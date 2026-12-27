-- Private operator snapshot for product mail. No inbox addresses, message text,
-- per-reader results, raw errors, tokens or provider IDs leave the database.
-- See docs/roadmap/P11-notifications.md#check-mail-volume.
begin read only;
set local search_path = pg_catalog;
set local row_security = off;
set local statement_timeout = '15s';

with bounds as (
  select statement_timestamp() as observed,
    statement_timestamp() - interval '24 hours' as day_start,
    statement_timestamp() - interval '168 hours' as week_start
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
    count(*) filter (where complained_at > b.week_start and complained_at <= b.observed) as complaints
  from mintea_mail.handoffs cross join bounds b
  where bounced_at > b.week_start or complained_at > b.week_start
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
  'optional_first_handoffs_24h', m.optional_day,
  'optional_first_handoffs_168h', m.optional_week,
  'access_first_handoffs_168h', m.access_week,
  'optional_24h_violations_in_168h', l.daily,
  'optional_168h_violations_in_168h', l.weekly,
  'optional_links_used_from_168h', m.link_used,
  'unconfirmed_over_15m_in_168h', m.unconfirmed,
  'hard_bounces_168h', f.bounces,
  'complaints_168h', f.complaints,
  'access_held', q.held,
  'access_open', q.open,
  'oldest_open_access_minutes', q.oldest_minutes,
  'optional_failed_rows_168h', a.failed,
  'optional_limited_rows_168h', a.limited,
  'optional_other_suppressed_rows_168h', a.other
) as notification_email_health
from messages m cross join limits l cross join feedback f cross join access_queue q cross join alerts a;
rollback;
