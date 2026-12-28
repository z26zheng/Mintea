import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const usage = 'Usage: node scripts/check-assisted-bills-readiness.mjs --socket /private/pg-socket --database DB --user OPERATOR [--port 5432] [--playbooks FILE]';
const postgresName = /^[a-z_][a-z0-9_]{0,62}$/;
const providerId = /^[a-z0-9][a-z0-9-]{1,39}$/;
const publicUrl = /^https:\/\/([a-z0-9]+[a-z0-9-]*\.)+[a-z]{2,}(\/[A-Za-z0-9/_~.-]*)?$/;
const playbookFields = ['id', 'name', 'market', 'url', 'channel', 'currencies', 'cancellation', 'negotiation', 'reviewedOn', 'reviewThrough'];
const MAX_PLAYBOOK_FILE_BYTES = 256 * 1024;

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function publicLabel(value, max) {
  return typeof value === 'string' && value.length >= 2 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}

function validatePlaybooks(value) {
  if (!Array.isArray(value)) throw new Error('Playbook reviews must be a JSON array of approved provider scopes.');
  const ids = new Set();
  return value.map((review) => {
    if (!review || Object.keys(review).length !== playbookFields.length ||
        !playbookFields.every(field => Object.hasOwn(review, field)) ||
        typeof review.id !== 'string' || !providerId.test(review.id) || ids.has(review.id) ||
        !publicLabel(review.name, 60) || !publicLabel(review.market, 40) ||
        typeof review.url !== 'string' || review.url.length > 220 || !publicUrl.test(review.url) ||
        !['online', 'support', 'app_store'].includes(review.channel) ||
        !Array.isArray(review.currencies) || review.currencies.length < 1 || review.currencies.length > 10 ||
        !review.currencies.every(currency => typeof currency === 'string' && /^[A-Z]{3}$/.test(currency)) ||
        new Set(review.currencies).size !== review.currencies.length ||
        typeof review.cancellation !== 'boolean' || typeof review.negotiation !== 'boolean' ||
        !validDate(review.reviewedOn) || !validDate(review.reviewThrough) || review.reviewedOn > review.reviewThrough ||
        Date.parse(review.reviewThrough) - Date.parse(review.reviewedOn) > 89 * 86_400_000) {
      throw new Error('A playbook review is invalid or repeats an approved provider ID.');
    }
    ids.add(review.id);
    const { id, name, market, url, channel, currencies, cancellation, negotiation, reviewedOn, reviewThrough } = review;
    return {
      id, scope: { id, name, market, url, channel, currencies: [...currencies].sort(), cancellation, negotiation },
      reviewed_on: reviewedOn, review_through: reviewThrough,
    };
  });
}

export function assistedBillReadinessSql(playbooks = []) {
  // Pass data as a base64 literal through stdin. No provider scope is interpreted as SQL.
  const reviews = Buffer.from(JSON.stringify(validatePlaybooks(playbooks))).toString('base64');
  return `
  with clock as (
    select statement_timestamp() as as_of
  ), playbooks as (
    select * from jsonb_to_recordset(convert_from(decode('${reviews}', 'base64'), 'UTF8')::jsonb)
      as review(id text, scope jsonb, reviewed_on date, review_through date)
  ), providers as (
    select p.id, p.enabled, p.cancellation, p.negotiation,
      bill_concierge.playbook_state(p, clock.as_of) as playbook,
      case when review.id is null then null
        else (review.scope, review.reviewed_on, review.review_through)
          is not distinct from (p.playbook_scope, p.playbook_reviewed_on, p.playbook_review_through)
      end as file_matches
    from bill_concierge.providers p
    left join playbooks review on review.id = p.id
    cross join clock
  ), staff as materialized (
    select st.user_id, st.enabled, bill_concierge.live_shift(st) as on_duty
    from bill_concierge.staff st
  ), open_cases as materialized (
    select c, c.id, c.user_id, c.provider_id, c.status, c.created_at, c.expires_at,
      bill_concierge.scope_is_current(c) as current_consent
    from bill_concierge.cases c
    where c.status in ('queued', 'working', 'ready')
  ), assignments as materialized (
    select c.id, bill_concierge.assignment_is_current(c.c) as current_assignment,
      (c.c).assigned_to, bill_concierge.assignment_contact_recorded(c.c) as recorded_contact
    from open_cases c where c.status = 'working' and c.current_consent
  ), staff_capacity as (
    select st.*, case when on_duty then greatest(12 - (
      select count(*) from assignments a where a.current_assignment and a.assigned_to = st.user_id
    ), 0) else 0 end as slots
    from staff st
  ), staffed_work as (
    select c.id, coalesce(a.current_assignment, false) as assigned,
      exists (select from staff_capacity st where st.on_duty and st.user_id <> c.user_id) as staffed,
      exists (select from staff_capacity st where st.slots > 0 and st.user_id <> c.user_id) as can_claim
    from open_cases c left join assignments a on a.id = c.id
    where c.status in ('queued', 'working') and c.current_consent
  ), history as (
    select c.id,
      coalesce(bool_or(e.action = 'submitted' and e.revision = 1), false) as submitted,
      coalesce(bool_or(e.action in ('quote', 'cancellation_steps', 'unavailable')), false) as result_published,
      coalesce(bool_or(e.revision = (c.c).revision and e.action in ('quote', 'cancellation_steps', 'unavailable')
        and e.actor_id is distinct from c.user_id and e.action = (c.c).result->>'type'
        and e.details = ((c.c).result - 'type')), false) as exact_publication,
      max(e.revision) as latest_revision
    from open_cases c left join bill_concierge.events e on e.case_id = c.id
    group by c.id
  ), terminal_outcomes as (
    select case when e.actor_id = c.user_id and e.action = c.resolution->>'action' then
      case
        when c.status = 'withdrawn' and e.action = 'withdrawn'
          and c.resolution->'date' = 'null'::jsonb and e.details is null then e.action
        when c.status = 'closed' and e.action = 'closed_without_change'
          and c.resolution->'date' = 'null'::jsonb and e.details is null then e.action
        when c.status = 'closed'
          and ((c.kind = 'cancel' and e.action = 'confirmed_cancelled') or
            (c.kind = 'negotiate' and e.action = 'confirmed_offer' and c.result->>'type' = 'quote'
              and c.result->'verified_terms' = 'true'::jsonb and exists (
              select from bill_concierge.events published where published.case_id = c.id and published.revision = c.revision - 1
                and published.action = 'quote' and published.actor_id is distinct from c.user_id
                and published.details = (c.result - 'type'))))
          and (c.resolution->>'date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          and pg_input_is_valid(c.resolution->>'date', 'date')
          and e.details = jsonb_build_object('date', c.resolution->'date') then e.action
      end
    end as outcome
    from bill_concierge.cases c
    left join bill_concierge.events e on e.case_id = c.id and e.revision = c.revision
    where c.status in ('closed','withdrawn')
  )
  select jsonb_build_object(
    'asOf', to_char(clock.as_of at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'serviceEnabled', bill_concierge.is_enabled(),
    'staff', (select jsonb_build_object('roster', count(*),
      'enabled', count(*) filter (where enabled), 'onDuty', count(*) filter (where on_duty),
      'openAssignmentSlots', coalesce(sum(slots), 0)) from staff_capacity),
    'providers', (select jsonb_build_object(
      'configured', count(*), 'enabled', count(*) filter (where enabled),
      'enabledWithoutSupportedWork', count(*) filter (where enabled and not cancellation and not negotiation),
      'covered', count(*) filter (where enabled and (cancellation or negotiation) and playbook = 'covered'),
      'coveredCancellation', count(*) filter (where enabled and cancellation and playbook = 'covered'),
      'coveredNegotiation', count(*) filter (where enabled and negotiation and playbook = 'covered'),
      'missingPlaybook', count(*) filter (where enabled and playbook = 'missing'),
      'changedScope', count(*) filter (where enabled and playbook = 'changed'),
      'outOfDatePlaybook', count(*) filter (where enabled and playbook = 'out_of_date')
    ) from providers),
    'fileComparison', jsonb_build_object(
      'entries', (select count(*) from playbooks),
      'matches', (select count(*) from providers where enabled and file_matches),
      'differsFromSavedApproval', (select count(*) from providers where enabled and file_matches = false),
      'withoutEnabledProvider', (select count(*) from playbooks review where not exists (
        select from providers p where p.id = review.id and p.enabled))
    ),
    'cases', (select jsonb_build_object(
      'open', count(*), 'agedOpen', count(*) filter (where c.created_at <= clock.as_of - interval '24 hours'),
      'readyForOwner', count(*) filter (where c.status = 'ready'),
      'withdrawn', (select count(*) from bill_concierge.cases where status = 'withdrawn'),
      'expiredOpen', count(*) filter (where c.expires_at <= clock.as_of),
      'invalidUnexpired', count(*) filter (where c.expires_at > clock.as_of and not c.current_consent),
      'expiringCurrent', count(*) filter (where c.current_consent and c.expires_at <= clock.as_of + interval '24 hours'),
      'currentDeskWork', (select count(*) from staffed_work),
      'queueAtIntakeLimit', (select count(*) >= 50 from staffed_work),
      'agedCurrentDeskWork', count(*) filter (
        where c.current_consent and c.status in ('queued', 'working') and c.created_at <= clock.as_of - interval '24 hours'),
      'currentDeskWorkWithoutStaff', (select count(*) from staffed_work where not staffed),
      'unassignedCurrentWorkWithoutCapacity', (select count(*) from staffed_work where not assigned and not can_claim),
      'deskWorkBlockedByPlaybook', count(*) filter (where c.status in ('queued', 'working')
        and c.expires_at > clock.as_of and exists (
          select from providers p where p.id = c.provider_id and p.enabled and p.playbook <> 'covered')),
      'reclaimableCurrentAssignments', (select count(*) from assignments where not current_assignment)
    ) from open_cases c),
    'ownerRecordedOutcomes', (select jsonb_build_object(
      'cancellationConfirmations', count(*) filter (where outcome = 'confirmed_cancelled'),
      'offerAcceptances', count(*) filter (where outcome = 'confirmed_offer'),
      'closedWithoutProviderOutcome', count(*) filter (where outcome = 'closed_without_change'),
      'withdrawals', count(*) filter (where outcome = 'withdrawn')
    ) from terminal_outcomes),
    'audit', jsonb_build_object(
      'openCasesWithoutSubmission', (select count(*) from history where not submitted),
      'openCasesWithRevisionMismatch', (select count(*) from open_cases c join history h on h.id = c.id
        where h.latest_revision is distinct from (c.c).revision),
      'readyCasesWithoutPublication', (select count(*) from open_cases c join history h on h.id = c.id
        where c.status = 'ready' and not h.result_published),
      'readyCasesWithDifferentPublication', (select count(*) from open_cases c join history h on h.id = c.id
        where c.status = 'ready' and h.result_published and not h.exact_publication),
      'terminalCasesWithoutMatchingHistory', (select count(*) from terminal_outcomes where outcome is null),
      'currentAssignmentsWithContact', (select count(*) from assignments where current_assignment and recorded_contact),
      'currentAssignmentsWithoutContact', (select count(*) from assignments where current_assignment and not recorded_contact)
    )
  ) as readiness from clock`;
}

function runOperator(args) {
  let values, scope;
  try {
    ({ values } = parseArgs({ args, options: {
      socket: { type: 'string' }, database: { type: 'string' }, user: { type: 'string' },
      port: { type: 'string', default: '5432' }, playbooks: { type: 'string' },
    } }));
    // A comma in libpq's host argument denotes multiple connection targets.
    if (!values.socket || !isAbsolute(values.socket) || /[,\r\n]/.test(values.socket) || !postgresName.test(values.database ?? '') ||
        !postgresName.test(values.user ?? '') || !/^[1-9]\d{0,4}$/.test(values.port) ||
        Number(values.port) > 65535 || !statSync(values.socket).isDirectory() ||
        !statSync(`${values.socket}/.s.PGSQL.${values.port}`).isSocket()) throw new Error();
  } catch {
    console.error(usage);
    return 2;
  }
  try {
    let reviews = [];
    if (values.playbooks) {
      const file = statSync(values.playbooks);
      if (!file.isFile() || file.size > MAX_PLAYBOOK_FILE_BYTES) throw new Error();
      reviews = JSON.parse(readFileSync(values.playbooks, 'utf8'));
    }
    scope = assistedBillReadinessSql(reviews);
  } catch {
    console.error('Could not read approved playbook reviews. Check the documented JSON fields and dates.');
    return 2;
  }

  const env = {
    ...Object.fromEntries(['PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']
      .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
    PGCONNECT_TIMEOUT: '5',
    PGPASSFILE: '/dev/null',
  };
  const result = spawnSync(process.env.MINTEA_LOCAL_LEDGER_PSQL ?? 'psql', [
    '-X', '-w', '-q', '-A', '-t', '--set=ON_ERROR_STOP=1',
    `--host=${values.socket}`, `--port=${values.port}`, `--dbname=${values.database}`, `--username=${values.user}`,
  ], {
    env, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 * 1024,
    input: `begin read only;
      set local search_path = pg_catalog;
      set local row_security = off;
      set local statement_timeout = '10s';
      ${scope};
      rollback;`,
  });
  try {
    if (result.status !== 0) throw new Error();
    console.log(JSON.stringify(JSON.parse(result.stdout), null, 2));
    return 0;
  } catch {
    // Database diagnostics can include connection details and private rows.
    console.error('Could not read the assisted-bills report. Check the local socket, migrations and operator read access.');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length === 3 && process.argv[2] === '--help') console.log(usage);
  else process.exitCode = runOperator(process.argv.slice(2));
}
