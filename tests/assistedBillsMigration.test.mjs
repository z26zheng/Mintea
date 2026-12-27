import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, cash, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

async function call(db, actor, expression, args = []) {
  return asUser(db, actor, async () => (await rows(db, `select ${expression} as data`, args))[0].data);
}

const providerId = 'counter-example';
const deskGuardMigration = '20261225170000_guard_assisted_bill_desk_actions.sql';
const confirmationDaysMigration = '20261225213500_assisted_bill_confirmation_days.sql';
const scheduleReviewMigration = '20261226172100_bind_assisted_bill_schedule_review.sql';
const feeQuote = (expiry) => ({ monthly_cents: 3500, intro_cents: 2800, intro_months: 3, setup_cents: 1500, exit_cents: 5500,
  commitment_months: 12, expires_on: expiry, renewal: 'month_to_month', service: 'same', verified_terms: true });
const plan = (db, user = owner, account = null, classification = 'subscription') => rows(db, `
  insert into recurring_bill_plans(household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification)
    values ($1,$2,$3,'Synthetic plan',5000,'CAD','monthly','2026-12-22',$4)
    returning id,updated_at::text as revision`, [home, user, account, classification]).then(([bill]) => bill);

const useDeskSession = (db, session) =>
  db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);

async function authorizeDesk(db, staffId, { fresh = false } = {}) {
  const [shift] = fresh ? [] : await rows(db, 'select shift_session_id from bill_concierge.staff where user_id = $1', [staffId]);
  const session = shift?.shift_session_id ?? randomUUID();
  if (!shift?.shift_session_id) await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal2')", [session, staffId]);
  await useDeskSession(db, session);
  return session;
}

const options = (db, user, bill, kind) => call(db, user, 'assisted_bill_options($1,$2,$3)', [bill.id, bill.revision, kind]);
const submit = (db, user, bill, kind, provider, key = randomUUID()) =>
  call(db, user, 'assisted_bill_submit($1,$2,$3,$4,$5,1)', [key, bill.id, bill.revision, kind, JSON.stringify(provider)]);
const history = (db, user, cursor = null) => call(db, user, 'assisted_bill_history($1)', [cursor]);
const queue = (db, actor = outsider) => call(db, actor, 'assisted_bill_staff_queue()');
const staff = (db, { id, revision }, action, result = null, key = randomUUID(), actor = outsider) =>
  call(db, actor, 'assisted_bill_staff_case($1,$2,$3,$4,$5)', [id, revision, key, action, result ? JSON.stringify(result) : null]);
const publication = (db, actor, { id, revision, request, action, result }) =>
  call(db, actor, 'assisted_bill_staff_published($1,$2,$3,$4,$5)', [id, revision, request, action, JSON.stringify(result)]);
const resolve = (db, { id, revision }, action, date = null, key = randomUUID(), actor = owner) =>
  call(db, actor, 'assisted_bill_resolve($1,$2,$3,$4,$5)', [id, revision, key, action, date]);
const resolveLocal = (db, { id, revision }, action, date, zone, key = randomUUID(), actor = owner) =>
  call(db, actor, 'assisted_bill_resolve_local($1,$2,$3,$4,$5,$6)', [id, revision, key, action, date, zone]);

async function approveProvider(db, id = providerId) {
  await db.query(`
    select bill_concierge.approve_provider_playbook(p.id, bill_concierge.provider_scope(p), day, day + 29)
    from bill_concierge.providers p
    cross join lateral (select (clock_timestamp() at time zone 'UTC')::date as day) calendar
    where p.id = $1
  `, [id]);
}

async function registerProvider(db, { approved = true } = {}) {
  await db.query(`insert into bill_concierge.providers
    (id,name,market,url,channel,currencies,cancellation,negotiation,enabled)
    values ($1,'Example ISP','Canada','https://support.example.test/billing','support','{CAD}',true,true,true)`, [providerId]);
  const [{ migrated }] = await rows(db, `select
    to_regprocedure('bill_concierge.approve_provider_playbook(text,jsonb,date,date)') is not null as migrated`);
  if (approved && migrated) await approveProvider(db);
}

async function startShift(db, actor = outsider) {
  await db.query('insert into bill_concierge.staff(user_id,enabled) values ($1,true)', [actor]);
  const session = await authorizeDesk(db, actor);
  await call(db, actor, 'assisted_bill_staff_shift(true)');
  return session;
}

async function historicalOffer(db, bill, publishedAt, expirationDay) {
  const [provider] = await options(db, owner, bill, 'negotiate');
  const id = await submit(db, owner, bill, 'negotiate', provider);
  const quote = JSON.stringify(feeQuote(expirationDay));
  // Install a previously published quote at a fixed instant independently of
  // the database clock. The live desk path is exercised by the quote tests.
  await db.query(`update bill_concierge.cases
    set created_at = $2::timestamptz - interval '1 hour', expires_at = $2::timestamptz + interval '14 days',
      status = 'ready', result = $3::jsonb || '{"type":"quote"}'::jsonb, revision = 2
    where id = $1`, [id, publishedAt, quote]);
  await db.query(`update bill_concierge.events set occurred_at = $2::timestamptz - interval '1 hour'
    where case_id = $1 and action = 'submitted'`, [id, publishedAt]);
  await db.query(`insert into bill_concierge.events (case_id, revision, actor_id, request_id, action, details, occurred_at)
    values ($1,2,$2,$3,'quote',$4,$5)`, [id, outsider, randomUUID(), quote, publishedAt]);
  return { id, revision: 2 };
}

test('intake is disabled until staffed, consent binds to the plan and provider, and cases remain owner only', () => scenario(async (db) => {
  const bill = await plan(db);
  await registerProvider(db);
  assert.deepEqual(await options(db, owner, bill, 'cancel'), []);
  await db.exec('update bill_concierge.settings set enabled = true');
  assert.deepEqual(await options(db, owner, bill, 'cancel'), []);
  await startShift(db);
  assert.equal((await queue(db)).intake_enabled, true);
  const [provider] = await options(db, owner, bill, 'cancel');
  assert.equal(provider.name, 'Example ISP');
  assert.deepEqual(await options(db, outsider, bill, 'cancel'), []);
  assert.deepEqual(await options(db, member, await plan(db, member, cash), 'cancel'), []);
  await assert.rejects(submit(db, owner, bill, 'cancel', { ...provider, url: 'https://wrong.example.test' }), { code: '55000' });
  await assert.rejects(submit(db, owner, { ...bill, revision: '2000-01-01' }, 'cancel', provider), { code: '40001' });
  const id = randomUUID();
  assert.equal(await submit(db, owner, bill, 'cancel', provider, id), id);
  assert.equal(await submit(db, owner, bill, 'cancel', provider, id), id);
  await assert.rejects(submit(db, owner, bill, 'cancel', provider), { code: '23505' });
  assert.deepEqual(await history(db, member), []);
  assert.deepEqual(await history(db, outsider), []);
  await assert.rejects(resolve(db, { id, revision: 1 }, 'withdrawn', null, randomUUID(), member), { code: '42501' });
  await asUser(db, owner, () => assert.rejects(rows(db, 'select * from bill_concierge.cases'), { code: '42501' }));
  await db.exec('set role anon');
  try { await assert.rejects(rows(db, 'select assisted_bill_history()'), { code: '42501' }); }
  finally { await db.exec('reset role'); }
  const [caseRow] = (await queue(db)).queue;
  for (const privateField of ['user_id','bill_id','household_id','baseline_monthly_cents','name','email','account_id']) {
    assert.equal(Object.hasOwn(caseRow, privateField), false, privateField);
  }
  assert.match(caseRow.reference, /^MT-[0-9A-F]{32}$/);
  assert.notEqual(caseRow.reference, 'MT-' + id.replaceAll('-', '').toUpperCase());
  await db.query("select set_config('request.jwt.claims', '{}', false)");
  await assert.rejects(queue(db), { code: '42501' });
  await authorizeDesk(db, outsider);
  assert.equal(await staff(db, caseRow, 'claim'), id);
  await assert.rejects(staff(db, caseRow, 'cancellation_steps', { next_step: 'contact_support' }), { code: '40001' });
  const [claimed] = (await queue(db)).assigned;
  const contact = randomUUID();
  assert.equal(await staff(db, claimed, 'provider_contacted', null, contact), id);
  assert.equal(await staff(db, claimed, 'provider_contacted', null, contact), id);
  await assert.rejects(staff(db, claimed, 'release', null, contact), { code: '22023' });
  const [inProgress] = (await queue(db)).assigned;
  await assert.rejects(staff(db, inProgress, 'cancellation_steps', { next_step: 'cancel_online' }), { code: '22023' });
  await staff(db, inProgress, 'cancellation_steps', { next_step: 'contact_support' });
  const [ready] = await history(db, owner);
  assert.deepEqual(ready.history.map((event) => event.action), ['submitted', 'claim', 'provider_contacted', 'cancellation_steps']);
  assert.deepEqual(ready.result, { type: 'cancellation_steps', next_step: 'contact_support' });
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(resolve(db, ready, 'confirmed_cancelled'), { code: '22023' });
  await resolve(db, ready, 'confirmed_cancelled', '2026-12-22');
  const [closed] = await history(db, owner);
  assert.equal(closed.status, 'closed');
  assert.deepEqual(closed.resolution, { action: 'confirmed_cancelled', date: '2026-12-22' });
  const [tracked] = await rows(db, 'select cancellation_effective_date from recurring_bill_plans where id=$1', [bill.id]);
  assert.equal(tracked.cancellation_effective_date, null);
}));

test('closed outcomes expose a schedule review only while the originally authorized revision still matches', () => scenario(async (db, migrate) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const subscription = await plan(db, owner, cash);
  const negotiation = await plan(db);
  const [provider] = await options(db, owner, subscription, 'cancel');
  const cancelId = await submit(db, owner, subscription, 'cancel', provider);
  await resolve(db, { id: cancelId, revision: 1 }, 'confirmed_cancelled', '2026-12-22');
  const [{ accepted_on, published_at, expires_on }] = await rows(db, `select
    (statement_timestamp() at time zone 'UTC')::date::text as accepted_on,
    (date_trunc('day', statement_timestamp() at time zone 'UTC') - interval '1 hour')::text || '+00' as published_at,
    ((statement_timestamp() at time zone 'UTC')::date + 1)::text as expires_on`);
  const offer = await historicalOffer(db, negotiation, published_at, expires_on);
  await resolveLocal(db, offer, 'confirmed_offer', accepted_on, 'UTC');

  const detail = (id, actor = owner) => call(db, actor, 'assisted_bill_request($1)', [id]);
  const revision = async (id) => (await rows(db, 'select to_jsonb(updated_at) as stamp from recurring_bill_plans where id = $1', [id]))[0].stamp;
  const originalCancellation = await detail(cancelId);
  assert.equal(Object.hasOwn(originalCancellation, 'schedule_review_revision'), false);
  await migrate();
  assert.equal((await detail(cancelId)).schedule_review_revision, await revision(subscription.id));
  assert.equal((await detail(offer.id)).schedule_review_revision, await revision(negotiation.id));
  assert.equal(await detail(offer.id, member), null);
  const closed = await history(db, owner);
  assert.equal(closed.filter(({ schedule_review_revision }) => schedule_review_revision).length, 2);

  await db.query("update recurring_bill_plans set cancellation_effective_date = '2026-12-22' where id = $1", [subscription.id]);
  assert.equal((await detail(cancelId)).schedule_review_revision, null);
  await db.query('update recurring_bill_plans set cancellation_effective_date = null where id = $1', [subscription.id]);
  assert.equal((await detail(cancelId)).schedule_review_revision, null);
  assert.deepEqual((await detail(cancelId)).resolution, originalCancellation.resolution);

  await db.query('update recurring_bill_plans set name = $1, account_id = $2 where id = $3', ['Another service', cash, negotiation.id]);
  const changedOffer = await detail(offer.id);
  assert.equal(changedOffer.bill_id, negotiation.id);
  assert.equal(changedOffer.schedule_review_revision, null);
  assert.equal(changedOffer.resolution.action, 'confirmed_offer');
}, { deferFrom: scheduleReviewMigration }));

test('only the publishing staff member can confirm an exact, still-authorized result after losing the assignment', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  const session = await startShift(db);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  await staff(db, (await queue(db)).queue[0], 'claim');
  const [assignment] = (await queue(db)).assigned;
  const { revision } = assignment;
  const request = randomUUID();
  const action = 'cancellation_steps';
  const result = { next_step: 'contact_support' };
  const check = (changes = {}, actor = outsider) => publication(db, actor, {
    id, revision, request, action, result, ...changes,
  });

  assert.equal(await check(), false);
  // Lose the write response. A new queue read no longer includes this request.
  await staff(db, assignment, action, result, request);
  assert.deepEqual((await queue(db)).assigned, []);
  const before = await rows(db, 'select * from bill_concierge.events where case_id = $1 order by revision', [id]);
  assert.equal(await check(), true);
  for (const changes of [
    { id: randomUUID() }, { request: randomUUID() }, { revision: revision - 1 },
    { revision: revision + 1 }, { revision: 2147483647 }, { action: 'unavailable' },
    { action: 'claim' }, { result: { next_step: 'cancel_online' } }, { result: null },
  ]) assert.equal(await check(changes), false);
  assert.deepEqual(await rows(db, 'select * from bill_concierge.events where case_id = $1 order by revision', [id]), before);

  await assert.rejects(check({}, owner), { code: '42501' });
  await startShift(db, member);
  assert.equal(await check({}, member), false);
  await authorizeDesk(db, outsider, { fresh: true });
  await assert.rejects(check(), { code: '55000' });
  await useDeskSession(db, session);
  await db.exec('update bill_concierge.settings set enabled = false');
  await assert.rejects(check(), { code: '55000' });
  await db.exec('update bill_concierge.settings set enabled = true');
  await db.query('update bill_concierge.staff set enabled = false where user_id = $1', [outsider]);
  await assert.rejects(check(), { code: '42501' });
  await db.query('update bill_concierge.staff set enabled = true where user_id = $1', [outsider]);
  assert.equal(await check(), true);

  // A permission change removes even the one-bit confirmation.
  await db.query('update recurring_bill_plans set amount_cents = amount_cents + 1 where id = $1', [bill.id]);
  assert.equal(await check(), false);
}));

test('a limitation receipt ends with the approved playbook', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  await staff(db, (await queue(db)).queue[0], 'claim');
  const [assignment] = (await queue(db)).assigned;
  const key = randomUUID();
  const result = { reason: 'owner_required' };
  await staff(db, assignment, 'unavailable', result, key);
  const receipt = { id, revision: assignment.revision, request: key, action: 'unavailable', result };
  assert.equal(await publication(db, outsider, receipt), true);
  await db.query('update bill_concierge.providers set enabled = false where id = $1', [providerId]);
  assert.equal(await publication(db, outsider, receipt), false);
}));

test('quotes require contact on the current assignment and a bounded all-in price', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db, owner, cash, 'bill');
  const [provider] = await options(db, owner, bill, 'negotiate');
  assert.deepEqual(await options(db, owner, bill, 'cancel'), []);
  const id = await submit(db, owner, bill, 'negotiate', provider);
  const [queued] = (await queue(db)).queue;
  await staff(db, queued, 'claim');
  const [inProgress] = (await queue(db)).assigned;
  const [dates] = await rows(db, "select (now() at time zone 'UTC')::date::text as today, ((now() at time zone 'UTC')::date + 15)::text as expiry");
  const quote = feeQuote(dates.expiry);
  await call(db, outsider, 'assisted_bill_staff_prepare_contact($1,$2,$3)', [id, inProgress.revision, inProgress.reference]);
  await assert.rejects(staff(db, inProgress, 'quote', quote), { code: 'PT409' });
  assert.deepEqual((await history(db, owner))[0].history.map(({ action }) => action), ['submitted', 'claim']);
  await staff(db, inProgress, 'provider_contacted');
  const [contacted] = (await queue(db)).assigned;
  assert.equal(contacted.contacted, true);
  await staff(db, contacted, 'release');
  const [released] = (await queue(db)).queue;
  await staff(db, released, 'claim');
  const [reclaimed] = (await queue(db)).assigned;
  assert.equal(reclaimed.contacted, false);
  await assert.rejects(staff(db, reclaimed, 'quote', quote), { code: 'PT409' });
  await staff(db, reclaimed, 'provider_contacted');
  const [contactedAgain] = (await queue(db)).assigned;
  assert.equal(contactedAgain.contacted, true);
  for (const invalid of [{ ...quote, verified_terms: false }, { ...quote, monthly_cents: '3500' }, { ...quote, expires_on: '2026-02-31' },
    { ...quote, service: 'Call 555-0101' }, { ...quote, provider_url: 'https://example.test' }, { ...quote, intro_cents: 4000 },
    { ...quote, commitment_months: 0 }, { ...quote, intro_months: 99 }, { ...quote, setup_cents: null }]) {
    await assert.rejects(staff(db, contactedAgain, 'quote', invalid), { code: '22023' });
  }
  const publish = randomUUID();
  assert.equal(await staff(db, contactedAgain, 'quote', quote, publish), id);
  assert.equal(await staff(db, contactedAgain, 'quote', quote, publish), id);
  const [ready] = await history(db, owner);
  assert.deepEqual(ready.history.map(({ action }) => action), [
    'submitted', 'claim', 'provider_contacted', 'release', 'claim', 'provider_contacted', 'quote',
  ]);
  assert.deepEqual(ready.result, { ...quote, type: 'quote' });
  assert.equal(ready.baseline_monthly_cents, 5000);
  assert.equal(ready.status, 'ready');
  const published = { id, revision: contactedAgain.revision, request: publish, action: 'quote', result: quote };
  assert.equal(await publication(db, outsider, published), true);
  assert.equal(await publication(db, outsider, { ...published, result: { ...quote, monthly_cents: 3200 } }), false);
  await assert.rejects(resolve(db, ready, 'confirmed_offer', '2000-01-01'), { code: '22023' });
  const withdrawal = randomUUID();
  await resolve(db, ready, 'withdrawn', null, withdrawal);
  assert.equal(await resolve(db, ready, 'withdrawn', null, withdrawal), id);
  assert.equal(await publication(db, outsider, published), false);
  await assert.rejects(resolve(db, ready, 'confirmed_offer', dates.today), { code: '40001' });
  assert.equal((await history(db, owner))[0].authorized, false);
  assert.equal((await rows(db, 'select amount_cents from recurring_bill_plans where id=$1', [bill.id]))[0].amount_cents, 5000);
}));

test('local offer dates follow quote publication and the inclusive UTC expiry across midnight in both directions', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db, owner, cash, 'bill');

  const west = await historicalOffer(db, bill, '2001-04-05T00:30:00Z', '2001-04-06');
  const westZone = 'America/Los_Angeles';
  await assert.rejects(resolve(db, west, 'confirmed_offer', '2001-04-04'), { code: '22023' });
  await assert.rejects(resolveLocal(db, west, 'confirmed_offer', '2001-04-03', westZone), { code: '22023' });
  for (const actor of [member, outsider]) {
    await assert.rejects(resolveLocal(db, west, 'confirmed_offer', '2001-04-04', westZone, randomUUID(), actor), { code: '42501' });
  }
  await assert.rejects(resolveLocal(db, { ...west, revision: 1 }, 'confirmed_offer', '2001-04-04', westZone), { code: '40001' });
  const key = randomUUID();
  assert.equal(await resolveLocal(db, west, 'confirmed_offer', '2001-04-04', westZone, key), west.id);
  assert.equal(await resolve(db, west, 'confirmed_offer', '2001-04-04', key), west.id);
  await assert.rejects(resolveLocal(db, west, 'confirmed_offer', '2001-04-05', westZone, key), { code: '22023' });

  const east = await historicalOffer(db, bill, '2001-04-05T23:30:00Z', '2001-04-05');
  const eastZone = 'Pacific/Kiritimati';
  await assert.rejects(resolve(db, east, 'confirmed_offer', '2001-04-06'), { code: '22023' });
  await assert.rejects(resolveLocal(db, east, 'confirmed_offer', '2001-04-05', eastZone), { code: '22023' });
  await assert.rejects(resolveLocal(db, east, 'confirmed_offer', '2001-04-07', eastZone), { code: '22023' });
  assert.equal(await resolveLocal(db, east, 'confirmed_offer', '2001-04-06', eastZone), east.id);

  const resolutions = await rows(db, `select c.resolution, e.details, b.amount_cents
    from bill_concierge.cases c join bill_concierge.events e on e.case_id = c.id and e.action = 'confirmed_offer'
    join recurring_bill_plans b on b.id = c.bill_id order by c.resolution->>'date'`);
  assert.deepEqual(resolutions, ['2001-04-04', '2001-04-06'].map(date => ({
    resolution: { action: 'confirmed_offer', date }, details: { date }, amount_cents: 5000,
  })));
}));

test('offer acceptance requires one well-formed quote event and expiration date', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db, owner, cash, 'bill');
  const ready = await historicalOffer(db, bill, '2001-04-05T23:30:00Z', '2001-04-05');
  const attempt = () => resolveLocal(db, ready, 'confirmed_offer', '2001-04-06', 'Pacific/Kiritimati');

  await db.query("delete from bill_concierge.events where case_id = $1 and action = 'quote'", [ready.id]);
  await assert.rejects(attempt(), { code: '22023' });
  await db.query(`insert into bill_concierge.events (case_id, revision, actor_id, request_id, action, details, occurred_at)
    select id, revision, $2, $3, 'quote', result - 'type', 'infinity'
    from bill_concierge.cases where id = $1`, [ready.id, outsider, randomUUID()]);
  await assert.rejects(attempt(), { code: '22023' });
  await db.query(`update bill_concierge.events set occurred_at = '2001-04-05T23:30:00Z',
      details = jsonb_set(details, '{expires_on}', '"2001-02-31"') where case_id = $1 and action = 'quote'`, [ready.id]);
  await db.query(`update bill_concierge.cases set result = jsonb_set(result, '{expires_on}', '"2001-02-31"') where id = $1`, [ready.id]);
  await assert.rejects(attempt(), { code: '22023' });
  const [current] = await rows(db, 'select status, revision, resolution from bill_concierge.cases where id = $1', [ready.id]);
  assert.deepEqual(current, { status: 'ready', revision: 2, resolution: null });
}));

test('the new cancellation RPC keeps old receipts and grants and bounds dates by local today', () => scenario(async (db, installDeferred) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const prior = { id: await submit(db, owner, bill, 'cancel', provider), revision: 1 };
  const priorKey = randomUUID();
  assert.equal(await resolve(db, prior, 'confirmed_cancelled', '2026-12-22', priorKey), prior.id);
  await installDeferred();
  assert.equal(await resolveLocal(db, prior, 'confirmed_cancelled', '2026-12-22', 'America/Los_Angeles', priorKey), prior.id);

  const [grants] = await rows(db, `select
      has_function_privilege('authenticated', local_function, 'execute') as authenticated,
      has_function_privilege('anon', local_function, 'execute') as anon,
      has_function_privilege('service_role', local_function, 'execute') as service_role,
      (select count(*) from pg_catalog.aclexplode((select proacl from pg_catalog.pg_proc where oid = local_function))
        where grantee = 0 and privilege_type = 'EXECUTE')::int as public
    from (values ('public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)'::regprocedure)) f(local_function)`);
  assert.deepEqual(grants, { authenticated: true, anon: false, service_role: false, public: 0 });

  const [boundary] = await rows(db, `select zone, (day + 730)::text as allowed, (day + 731)::text as too_late
    from (values ('Etc/GMT+12'), ('Pacific/Kiritimati')) zones(zone)
    cross join lateral (select (statement_timestamp() at time zone zone)::date as day) calendar
    where day <> (statement_timestamp() at time zone 'UTC')::date
    order by abs(extract(hour from statement_timestamp() at time zone zone) - 12) limit 1`);
  await approveProvider(db);
  const [currentProvider] = await options(db, owner, bill, 'cancel');
  const fresh = { id: await submit(db, owner, bill, 'cancel', currentProvider), revision: 1 };
  for (const zone of [null, '+05:30', 'Not/AZone']) {
    await assert.rejects(resolveLocal(db, fresh, 'confirmed_cancelled', boundary.allowed, zone), { code: '22023' });
  }
  await assert.rejects(resolveLocal(db, fresh, 'confirmed_cancelled', '1899-12-31', boundary.zone), { code: '22023' });
  await assert.rejects(resolveLocal(db, fresh, 'confirmed_cancelled', boundary.too_late, boundary.zone), { code: '22023' });
  assert.equal(await resolveLocal(db, fresh, 'confirmed_cancelled', boundary.allowed, boundary.zone), fresh.id);
  const [{ cancellation_effective_date }] = await rows(db, 'select cancellation_effective_date from recurring_bill_plans where id = $1', [bill.id]);
  assert.equal(cancellation_effective_date, null);

  const withdraw = { id: await submit(db, owner, bill, 'cancel', currentProvider), revision: 1 };
  assert.equal(await call(db, owner, 'assisted_bill_resolve($1,$2,$3,$4)',
    [withdraw.id, withdraw.revision, randomUUID(), 'withdrawn']), withdraw.id);
}, { deferFrom: confirmationDaysMigration }));

test('publication rechecks the offer day after a wait and records actual event time', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db, owner, cash, 'bill');
  const [provider] = await options(db, owner, bill, 'negotiate');
  await submit(db, owner, bill, 'negotiate', provider);
  await staff(db, (await queue(db)).queue[0], 'claim');
  await staff(db, (await queue(db)).assigned[0], 'provider_contacted');
  const [contacted] = (await queue(db)).assigned;
  const [{ yesterday, today }] = await rows(db, `select ((clock_timestamp() at time zone 'UTC')::date - 1)::text as yesterday,
    (clock_timestamp() at time zone 'UTC')::date::text as today`);
  // Simulate the prior statement day accepting a quote that expired while waiting.
  await db.exec(`create or replace function bill_concierge.valid_quote(quote jsonb)
    returns boolean language sql stable set search_path = '' as $$ select true $$`);
  await assert.rejects(staff(db, contacted, 'quote', feeQuote(yesterday)), { code: '22023', message: /quote expired/ });
  assert.equal((await queue(db)).assigned[0].revision, contacted.revision);
  await staff(db, contacted, 'quote', feeQuote(today));
  const [event] = await rows(db, `select pg_get_expr(d.adbin, d.adrelid) as expression
    from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
    where a.attrelid='bill_concierge.events'::regclass and a.attname='occurred_at'`);
  assert.equal(event.expression, 'clock_timestamp()');
}));

test('published legacy quotes retain owner history while the upgrade closes previous desk authority', () => scenario(async (db, migrate) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'negotiate');
  const id = await submit(db, owner, bill, 'negotiate', provider);
  await staff(db, { id, revision: 1 }, 'claim');
  const [assigned] = (await queue(db)).assigned;
  const [{ expiry }] = await rows(db, "select ((now() at time zone 'UTC')::date + 15)::text as expiry");
  const quote = feeQuote(expiry);
  const publish = randomUUID();
  await staff(db, assigned, 'quote', quote, publish);
  const [legacy] = await history(db, owner);
  assert.deepEqual(legacy.history.map(({ action }) => action), ['submitted', 'claim', 'quote']);
  assert.equal(Object.hasOwn(legacy, 'schedule_review_revision'), false);

  await migrate();

  // Publishing a quote does not authorize applying it to the household's schedule.
  assert.deepEqual(await history(db, owner), [{ ...legacy, authorized: false, schedule_review_revision: null }]);
  assert.equal(await submit(db, owner, bill, 'negotiate', provider, id), id);
  await approveProvider(db);
  await assert.rejects(staff(db, assigned, 'quote', quote, publish), { code: '42501' });
  assert.equal(await resolve(db, legacy, 'withdrawn'), id);
}, { deferFrom: deskGuardMigration }));

test('a stale sign-in cannot end the active shift of a newer sign-in for the same staff member', () => scenario(async (db) => {
  const firstSession = await startShift(db);
  const secondSession = await authorizeDesk(db, outsider, { fresh: true });
  assert.equal((await queue(db)).available_until, null);
  await call(db, outsider, 'assisted_bill_staff_shift(true)');
  const activeShift = (await queue(db)).available_until;
  assert.ok(activeShift);

  await useDeskSession(db, firstSession);
  await assert.rejects(call(db, outsider, 'assisted_bill_staff_shift(false)'), { code: '40001' });
  assert.equal((await queue(db)).available_until, null);
  await useDeskSession(db, secondSession);
  assert.equal((await queue(db)).available_until, activeShift);
  assert.equal(await call(db, outsider, 'assisted_bill_staff_shift(false)'), null);
  assert.equal(await call(db, outsider, 'assisted_bill_staff_shift(false)'), null);
  assert.equal((await queue(db)).available_until, null);
}));

test('off-shift, expired, moved, or withdrawn work is withheld and an older assignment cannot make changes', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  await startShift(db, owner);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  assert.deepEqual((await queue(db, owner)).queue, []);
  await assert.rejects(staff(db, { id, revision: 1 }, 'claim', null, randomUUID(), owner), { code: '42501' });

  await authorizeDesk(db, outsider);
  const [queued] = (await queue(db)).queue;
  await staff(db, queued, 'claim');
  await call(db, outsider, 'assisted_bill_staff_shift(false)');
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(staff(db, { id, revision: 2 }, 'provider_contacted'), { code: '55000' });
  await call(db, outsider, 'assisted_bill_staff_shift(true)');
  assert.equal((await queue(db)).assigned[0].id, id);
  const [claimed] = await history(db, owner);
  await staff(db, claimed, 'provider_contacted');
  const withdrawalId = randomUUID();
  await resolveLocal(db, claimed, 'withdrawn', null, 'UTC', withdrawalId);
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(staff(db, { id, revision: 3 }, 'cancellation_steps', { next_step: 'contact_support' }), { code: '40001' });
  const detail = (actor) => call(db, actor, 'assisted_bill_request($1)', [id]);
  assert.equal(await detail(member), null);
  assert.equal(await detail(outsider), null);
  await db.exec('update bill_concierge.settings set enabled=false');
  assert.equal(await resolveLocal(db, claimed, 'withdrawn', null, 'UTC', withdrawalId), id);
  const withdrawn = await detail(owner);
  assert.equal(withdrawn.status, 'withdrawn');
  assert.equal(withdrawn.authorized, false);
  assert.equal(withdrawn.result, null);
  assert.deepEqual(withdrawn.history.map(({ action }) => action), ['submitted', 'claim', 'provider_contacted', 'withdrawn']);
  await db.exec('update bill_concierge.settings set enabled=true');

  const second = await submit(db, owner, bill, 'cancel', provider);
  await db.query("update bill_concierge.cases set expires_at=statement_timestamp()-interval '1 second' where id=$1", [second]);
  assert.deepEqual((await queue(db)).queue, []);
  assert.equal((await history(db, owner))[0].authorized, false);
  await assert.rejects(staff(db, { id: second, revision: 1 }, 'claim'), { code: '42501' });
  await resolve(db, { id: second, revision: 1 }, 'closed_without_change');

  const third = await submit(db, owner, bill, 'cancel', provider);
  await db.query('update recurring_bill_plans set amount_cents = amount_cents + 1 where id=$1', [bill.id]);
  assert.deepEqual((await queue(db)).queue, []);
  assert.equal((await history(db, owner))[0].id, third);
  assert.equal((await history(db, owner))[0].authorized, false);
  await assert.rejects(staff(db, { id: third, revision: 1 }, 'claim'), { code: '42501' });
}));

test('staff can reclaim expired work, while provider edits and user deletion withdraw authorization', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled=true');
  await startShift(db, outsider);
  await startShift(db, owner);
  const bill = await plan(db, member);
  const [provider] = await options(db, member, bill, 'cancel');
  const id = await submit(db, member, bill, 'cancel', provider);

  await authorizeDesk(db, outsider);
  await staff(db, { id, revision: 1 }, 'claim');
  await db.query("update bill_concierge.cases set assigned_until=statement_timestamp()-interval '1 second' where id=$1", [id]);
  await assert.rejects(staff(db, { id, revision: 2 }, 'provider_contacted'), { code: '42501' });
  await authorizeDesk(db, owner);
  assert.equal((await queue(db, owner)).queue[0].id, id);
  await staff(db, { id, revision: 2 }, 'claim', null, randomUUID(), owner);
  assert.equal((await queue(db, owner)).assigned[0].revision, 3);

  await db.query("update bill_concierge.providers set url='https://new.example.test' where id=$1", [providerId]);
  assert.deepEqual((await queue(db, owner)).assigned, []);
  assert.equal((await history(db, member))[0].authorized, false);
  await db.query("delete from auth.users where id=$1", [member]);
  assert.deepEqual(await rows(db, 'select * from bill_concierge.cases where id=$1', [id]), []);
  assert.deepEqual(await rows(db, 'select * from bill_concierge.events where case_id=$1', [id]), []);
}));

test('Settings can check staff access without loading cases and contact preflight binds the current lease and reference', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled=true');
  await startShift(db);
  assert.equal(await call(db, owner, 'assisted_bill_staff_access()'), false);
  assert.equal(await call(db, outsider, 'assisted_bill_staff_access()'), true);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  const [queued] = (await queue(db)).queue;
  const preflight = (actor, revision, reference) => call(db, actor, 'assisted_bill_staff_prepare_contact($1,$2,$3)', [id, revision, reference]);
  await assert.rejects(preflight(outsider, 1, queued.reference), { code: '42501' });
  await staff(db, queued, 'claim');
  const [claimed] = (await queue(db)).assigned;
  await assert.rejects(preflight(owner, claimed.revision, claimed.reference), { code: '42501' });
  await assert.rejects(preflight(outsider, 1, claimed.reference), { code: '40001' });
  await assert.rejects(preflight(outsider, claimed.revision, 'MT-wrong'), { code: '40001' });
  const verified = await preflight(outsider, claimed.revision, claimed.reference);
  assert.deepEqual(Object.keys(verified).sort(), ['case_id','checked_until','kind','provider','reference','revision']);
  assert.equal(verified.provider.url, provider.url);
  assert.equal(verified.reference, claimed.reference);
  const [{ remaining }] = await rows(db, "select extract(epoch from ($1::timestamptz - now()))::integer as remaining", [verified.checked_until]);
  assert.ok(remaining > 0 && remaining <= 300);
  await resolve(db, { id, revision: 1 }, 'withdrawn');
  await assert.rejects(preflight(outsider, claimed.revision, claimed.reference), { code: '42501' });
  await call(db, outsider, 'assisted_bill_staff_shift(false)');
  assert.equal(await call(db, outsider, 'assisted_bill_staff_access()'), true);
  assert.deepEqual((await queue(db)).assigned, []);
}));

test('only a live verified shift supports intake, and another staff member can reclaim an offline assignment', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled=true');
  const firstSession = await startShift(db);
  const bill = await plan(db, member);
  const [provider] = await options(db, member, bill, 'cancel');
  const id = await submit(db, member, bill, 'cancel', provider);
  await staff(db, { id, revision: 1 }, 'claim');
  const [claimed] = (await queue(db)).assigned;

  await authorizeDesk(db, outsider, { fresh: true });
  assert.equal((await queue(db)).available_until, null);
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(call(db, outsider, 'assisted_bill_staff_prepare_contact($1,$2,$3)', [id, claimed.revision, claimed.reference]), { code: '55000' });
  await db.query('delete from auth.sessions where id=$1', [firstSession]);
  assert.deepEqual(await options(db, member, bill, 'cancel'), []);
  await assert.rejects(staff(db, claimed, 'provider_contacted'), { code: '55000' });
  assert.equal((await history(db, member))[0].status, 'queued');

  await startShift(db, owner);
  const [reclaimable] = (await queue(db, owner)).queue;
  assert.equal(reclaimable.id, id);
  await staff(db, reclaimable, 'claim', null, randomUUID(), owner);
  assert.equal((await queue(db, owner)).assigned[0].revision, 3);
}));

test('intake deep-links only the owner’s active request, including one outside the first history page', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled=true');
  await startShift(db);
  const bill = await plan(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  const state = (actor) => call(db, actor, 'assisted_bill_intake_state($1,$2,$3)', [bill.id, bill.revision, 'negotiate']);
  const detail = (actor) => call(db, actor, 'assisted_bill_request($1)', [id]);
  await db.query(`insert into bill_concierge.cases
    (id, user_id, reviewed_bill_id, bill_revision, membership_token, provider_id, provider, kind, currency,
      consent_version, created_at, expires_at, status, resolution)
    select gen_random_uuid(), user_id, reviewed_bill_id, bill_revision, membership_token, provider_id, provider,
      kind, currency, consent_version, created_at + make_interval(secs => n), expires_at + make_interval(secs => n),
      'closed', '{"action":"closed_without_change","date":null}'::jsonb
    from generate_series(1,20) as n cross join bill_concierge.cases where id=$1`, [id]);
  assert.equal((await history(db, owner)).some((item) => item.id === id), false);
  assert.deepEqual(await state(owner), { open_request_id: id, providers: [] });
  assert.deepEqual(await state(member), { open_request_id: null, providers: [] });
  assert.equal((await detail(owner)).id, id);
  assert.equal(await detail(outsider), null);

  await db.exec('update bill_concierge.settings set enabled=false');
  assert.equal((await detail(owner)).service_paused, true);
  assert.deepEqual(await state(owner), { open_request_id: id, providers: [] });
  await resolve(db, { id, revision: 1 }, 'withdrawn');
  assert.deepEqual(await state(owner), { open_request_id: null, providers: [] });
}));

test('membership rejoin invalidates earlier consent, and database deletion purges private case data before Auth deletion', () => scenario(async (db) => {
  await registerProvider(db);
  await db.exec('update bill_concierge.settings set enabled=true');
  await startShift(db);
  const bill = await plan(db, member);
  const [provider] = await options(db, member, bill, 'cancel');
  const old = await submit(db, member, bill, 'cancel', provider);
  await db.query('delete from public.household_members where user_id=$1 and household_id=$2', [member, home]);
  await db.query("insert into public.household_members(user_id,household_id,role) values ($1,$2,'member')", [member, home]);
  assert.deepEqual((await queue(db)).queue, []);
  assert.equal((await history(db, member))[0].authorized, false);
  await resolve(db, { id: old, revision: 1 }, 'withdrawn', null, randomUUID(), member);

  const id = await submit(db, member, bill, 'cancel', provider);
  await staff(db, { id, revision: 1 }, 'claim');
  await db.query('insert into bill_concierge.staff(user_id,enabled) values ($1,true)', [member]);
  await db.query('select public.prepare_account_deletion($1)', [member]);
  await assert.rejects(history(db, member), { code: '42501' });
  assert.deepEqual((await queue(db)).assigned, []);
  assert.equal((await rows(db, 'select id from bill_concierge.cases where user_id=$1', [member])).length, 2);

  await db.query('select public.finish_account_deletion($1)', [member]);
  assert.equal((await rows(db, 'select id from auth.users where id=$1', [member])).length, 1);
  assert.deepEqual(await rows(db, 'select id from bill_concierge.cases where user_id=$1', [member]), []);
  assert.deepEqual(await rows(db, 'select case_id from bill_concierge.events where case_id in ($1,$2)', [id, old]), []);
  assert.deepEqual(await rows(db, 'select user_id from bill_concierge.staff where user_id=$1', [member]), []);
}));


test('approved scope gates intake, expires in UTC, and cannot be reused after provider terms are restored', () => scenario(async (db) => {
  await registerProvider(db, { approved: false });
  await db.exec('update bill_concierge.settings set enabled = true');
  await startShift(db);
  const bill = await plan(db);
  const [unapproved] = await rows(db, 'select bill_concierge.provider_option(p) as provider from bill_concierge.providers p');
  assert.deepEqual(await options(db, owner, bill, 'cancel'), []);
  await assert.rejects(submit(db, owner, bill, 'cancel', unapproved.provider), { code: '55000' });

  await assert.rejects(db.query(`select bill_concierge.approve_provider_playbook(p.id,
    bill_concierge.provider_scope(p) || '{"negotiation": false}'::jsonb, current_date, current_date + 10)
    from bill_concierge.providers p`), { code: '22023' });
  await assert.rejects(db.query(`select bill_concierge.approve_provider_playbook(p.id,
    bill_concierge.provider_scope(p), current_date, current_date + 90) from bill_concierge.providers p`),
    { code: '22023' });
  await asUser(db, owner, () => assert.rejects(db.query(
    "select bill_concierge.approve_provider_playbook($1, '{}'::jsonb,current_date,current_date)", [providerId]),
    { code: '42501' }));

  await approveProvider(db);
  const [provider] = await options(db, owner, bill, 'cancel');
  const id = await submit(db, owner, bill, 'cancel', provider);
  await staff(db, { id, revision: 1 }, 'claim');
  const [claimed] = (await queue(db)).assigned;
  const preflight = () => call(db, outsider, 'assisted_bill_staff_prepare_contact($1,$2,$3)',
    [id, claimed.revision, claimed.reference]);
  assert.equal((await preflight()).case_id, id);
  const [boundary] = await rows(db, `
    select bill_concierge.playbook_state(p, cutoff - interval '1 microsecond') as before_expiry,
      bill_concierge.playbook_state(p, cutoff) as at_expiry
    from bill_concierge.providers p
    cross join lateral (select ((p.playbook_review_through + 1)::timestamp at time zone 'UTC') as cutoff) calendar`);
  assert.deepEqual(boundary, { before_expiry: 'covered', at_expiry: 'out_of_date' });

  await db.exec(`update bill_concierge.providers set playbook_review_through = (now() at time zone 'UTC')::date - 1,
    playbook_reviewed_on = (now() at time zone 'UTC')::date - 2`);
  assert.deepEqual(await options(db, owner, bill, 'cancel'), []);
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(preflight(), { code: '42501' });
  await assert.rejects(staff(db, claimed, 'provider_contacted'), { code: '42501' });

  await approveProvider(db);
  assert.deepEqual((await queue(db)).assigned, []);
  await assert.rejects(preflight(), { code: '42501' });
  const [saved] = await history(db, owner);
  assert.equal(saved.authorized, false);
  assert.deepEqual(saved.history.map(({ action }) => action), ['submitted', 'claim']);
  await resolve(db, saved, 'withdrawn');

  const [renewed] = await options(db, owner, bill, 'cancel');
  assert.notEqual(renewed.scope_version, provider.scope_version);
  const open = await submit(db, owner, bill, 'cancel', renewed);
  await db.exec('update bill_concierge.providers set negotiation = false');
  await db.exec('update bill_concierge.providers set negotiation = true');
  await approveProvider(db);
  assert.deepEqual((await queue(db)).queue, []);
  await assert.rejects(staff(db, { id: open, revision: 1 }, 'claim'), { code: '42501' });
  await resolve(db, { id: open, revision: 1 }, 'withdrawn');
  await assert.rejects(submit(db, owner, bill, 'cancel', renewed), { code: '55000' });
  const [latest] = await options(db, owner, bill, 'cancel');
  assert.notEqual(latest.scope_version, renewed.scope_version);
  await submit(db, owner, bill, 'cancel', latest);
}));
