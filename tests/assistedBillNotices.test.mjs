import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { derive, examples, notices } from '../scripts/financial-notices/assistance.mjs';
import { asUser, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

const notice = (index, kind, untilIndex) => ({ index, kind: `assistance_${kind}`, ...(untilIndex === undefined ? {} : { untilIndex }) });

test('examples cover generic private copy and keep historical notices at the recorded transition', () => {
  assert.deepEqual(derive(examples[0]), [notice(0, 'authorized', 4), notice(3, 'review_ready', 4), notice(4, 'outcome_recorded')]);
  assert.deepEqual(derive(examples[1]), [notice(0, 'authorized', 3), notice(2, 'limitation', 3), notice(3, 'withdrawn')]);
  assert.deepEqual(new Set(examples.flatMap(derive).map(({ kind }) => kind)), new Set(Object.keys(notices)));
  for (const copy of Object.values(notices)) {
    assert.equal(copy.timing, 'at_event');
    assert.match(copy.preview, /Sign in/);
    assert.doesNotMatch([copy.subject, copy.preview, copy.body, copy.action].join(' '),
      /\$|https?:|\b(?:cancelled|canceled|quote|saving|provider|billing|subscription)\b/i);
  }
  assert.match(notices.assistance_outcome_recorded.body, /outcome you reported/);
  assert.match(notices.assistance_withdrawn.body, /ended its permission/);
});

test('staff movements and closing without an outcome stay in history without another notice', () => {
  const history = [
    examples[0][0],
    { revision: 2, action: 'claim', actor: 1 },
    { revision: 3, action: 'provider_contacted', actor: 1 },
    { revision: 4, action: 'release', actor: 1 },
    { revision: 5, action: 'claim', actor: 2 },
    { revision: 6, action: 'closed_without_change', actor: 'owner' },
  ];
  assert.deepEqual(derive(history.slice(0, 5)), [notice(0, 'authorized')]);
  assert.deepEqual(derive(history), [notice(0, 'authorized', 5)]);
  const directConfirmation = [examples[1][0],
    { revision: 2, action: 'confirmed_cancelled', actor: 'owner', confirmationVerified: true }];
  assert.deepEqual(derive(directConfirmation), [notice(0, 'authorized', 1), notice(1, 'outcome_recorded')]);
});

test('unsafe or incomplete histories cannot produce customer notice evidence', () => {
  const change = (index, patch, source = examples[0]) => source.map((state, i) => i === index ? { ...state, ...patch } : state);
  for (const history of [
    [], change(0, { actor: 1 }), change(0, { consentVersion: 2 }), change(0, { providerChannel: 'constructor' }),
    change(1, { actor: 'owner' }), change(2, { revision: 4 }), change(2, { actor: 2 }),
    change(3, { actor: 2 }), change(3, { termsVerified: false }), change(3, { grossCents: 2600 }),
    change(4, { actor: 1 }), change(4, { confirmationVerified: false }),
    change(2, { reason: 'no_eligible_offer' }, examples[1]),
    [...examples[1].slice(0, 2), { revision: 3, action: 'cancellation_steps', actor: 1, nextStep: 'contact_support' }],
    [...examples[0].slice(0, 3), { revision: 4, action: 'claim', actor: 1 }, { ...examples[0][3], revision: 5 }],
    [...examples[0].slice(0, 3), { revision: 4, action: 'confirmed_offer', actor: 'owner', confirmationVerified: true }],
    [...examples[1], { revision: 5, action: 'claim', actor: 1 }],
  ]) assert.throws(() => derive(history), { message: 'Invalid assistance notice history.' });
});

async function call(db, actor, expression, args = []) {
  return asUser(db, actor, async () => (await rows(db, `select ${expression} as data`, args))[0].data);
}

async function recordedHistory(db, caseId) {
  const history = await rows(db, `select e.revision, e.action, e.actor_id, e.details,
      c.user_id, c.kind, c.provider->>'channel' as channel, c.consent_version, c.result, c.resolution
    from bill_concierge.events e join bill_concierge.cases c on c.id=e.case_id
    where e.case_id=$1 order by e.revision`, [caseId]);
  const staff = new Map();
  return history.map((row) => {
    assert.ok(row.actor_id);
    if (row.actor_id !== row.user_id && !staff.has(row.actor_id)) staff.set(row.actor_id, staff.size + 1);
    const event = { revision: row.revision, action: row.action,
      actor: row.actor_id === row.user_id ? 'owner' : staff.get(row.actor_id) };
    if (row.action === 'submitted') {
      Object.assign(event, { caseKind: row.kind, providerChannel: row.channel, consentVersion: row.consent_version });
    }
    if (['quote', 'cancellation_steps', 'unavailable'].includes(row.action)) {
      assert.deepEqual(row.result, { ...row.details, type: row.action });
      if (row.action === 'quote') event.termsVerified = row.details.verified_terms;
      if (row.action === 'cancellation_steps') event.nextStep = row.details.next_step;
      if (row.action === 'unavailable') event.reason = row.details.reason;
    }
    if (['confirmed_cancelled', 'confirmed_offer'].includes(row.action)) {
      event.confirmationVerified = Boolean(row.details?.date && row.details.date === row.resolution?.date && row.resolution.action === row.action);
    }
    if (row.action === 'withdrawn' || row.action === 'closed_without_change') {
      assert.deepEqual(row.resolution, { action: row.action, date: null });
    }
    return event;
  });
}

test('actual assisted-bill RPCs distinguish a quote, withdrawal, limitation and owner-reported outcome', () => scenario(async (db) => {
  const [{ day }] = await rows(db, `select (statement_timestamp() at time zone 'UTC')::date::text as day`);
  const session = randomUUID();
  await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal2')", [session, outsider]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
  await db.query('insert into bill_concierge.staff(user_id,enabled) values ($1,true)', [outsider]);
  await db.exec(`insert into bill_concierge.providers(id,name,market,url,channel,currencies,cancellation,negotiation,enabled)
    values ('fictional-provider','Fictional provider','Canada','https://support.example.test/billing','support','{CAD}',true,true,true);
    update bill_concierge.settings set enabled=true`);
  await db.query(`select bill_concierge.approve_provider_playbook(p.id, bill_concierge.provider_scope(p), $1::date, $1::date+28)
    from bill_concierge.providers p where p.id='fictional-provider'`, [day]);
  await call(db, outsider, 'assisted_bill_staff_shift(true)');

  async function submit(kind, name) {
    const [bill] = await rows(db, `insert into recurring_bill_plans(household_id,user_id,name,amount_cents,currency,cadence,anchor_date,classification)
      values ($1,$2,$3,5000,'CAD','monthly',$4,'subscription') returning id,updated_at::text as revision`,
    [home, owner, name, day]);
    const [provider] = await call(db, owner, 'assisted_bill_options($1,$2,$3)', [bill.id, bill.revision, kind]);
    return call(db, owner, 'assisted_bill_submit($1,$2,$3,$4,$5,1)', [randomUUID(), bill.id, bill.revision, kind, JSON.stringify(provider)]);
  }
  const staff = (id, revision, action, result = null) => call(db, outsider, 'assisted_bill_staff_case($1,$2,$3,$4,$5)',
    [id, revision, randomUUID(), action, result && JSON.stringify(result)]);
  const resolve = (id, revision, action, date = null, requestId = randomUUID()) =>
    call(db, owner, 'assisted_bill_resolve_local($1,$2,$3,$4,$5,$6)', [id, revision, requestId, action, date, 'UTC']);

  const offer = await submit('negotiate', 'Fictional internet');
  await staff(offer, 1, 'claim');
  await staff(offer, 2, 'provider_contacted');
  await staff(offer, 3, 'quote', {
    monthly_cents: 2800, intro_cents: null, intro_months: 0, setup_cents: 0, exit_cents: 0,
    commitment_months: 0, expires_on: day, renewal: 'month_to_month', service: 'same', verified_terms: true,
  });
  assert.deepEqual(derive(await recordedHistory(db, offer)), [notice(0, 'authorized'), notice(3, 'review_ready')]);
  await resolve(offer, 4, 'confirmed_offer', day);
  assert.deepEqual(derive(await recordedHistory(db, offer)),
    [notice(0, 'authorized', 4), notice(3, 'review_ready', 4), notice(4, 'outcome_recorded')]);
  for (const other of [member, outsider]) {
    assert.equal(await call(db, other, 'assisted_bill_request($1)', [offer]), null);
  }

  const cancellation = await submit('cancel', 'Fictional television');
  await staff(cancellation, 1, 'claim');
  await staff(cancellation, 2, 'cancellation_steps', { next_step: 'contact_support' });
  assert.deepEqual(derive(await recordedHistory(db, cancellation)), [notice(0, 'authorized'), notice(2, 'review_ready')]);
  const withdrawalKey = randomUUID();
  await resolve(cancellation, 3, 'withdrawn', null, withdrawalKey);
  await resolve(cancellation, 3, 'withdrawn', null, withdrawalKey);
  assert.deepEqual(derive(await recordedHistory(db, cancellation)),
    [notice(0, 'authorized', 3), notice(2, 'review_ready', 3), notice(3, 'withdrawn')]);

  const limitation = await submit('cancel', 'Fictional mobile plan');
  await staff(limitation, 1, 'claim');
  await staff(limitation, 2, 'unavailable', { reason: 'owner_required' });
  assert.deepEqual(derive(await recordedHistory(db, limitation)), [notice(0, 'authorized'), notice(2, 'limitation')]);
  await resolve(limitation, 3, 'confirmed_cancelled', day);
  assert.deepEqual(derive(await recordedHistory(db, limitation)),
    [notice(0, 'authorized', 3), notice(2, 'limitation', 3), notice(3, 'outcome_recorded')]);
  assert.ok((await rows(db, 'select cancellation_effective_date from recurring_bill_plans')).every((bill) => bill.cancellation_effective_date === null));
}));
