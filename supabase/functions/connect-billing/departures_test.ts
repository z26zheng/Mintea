import assert from 'node:assert/strict';
import { departureCommand, reconcileDepartures } from '../../../scripts/connect-departures.ts';
import project from '../../../scripts/production-supabase.json' with { type: 'json' };

const review = { ready: 0, working: 0, review: 1, unsettled: 0 };
const claim = {
  claimed: true, checkoutId: crypto.randomUUID(), subject: crypto.randomUUID(), lease: crypto.randomUUID(),
  cadence: 'annual', sessionId: null, subscriptionId: 'sub_demo',
};

Deno.test('default checks never invoke Stripe, acknowledge a pass, follow redirects or print references', async () => {
  let calls = 0;
  const get = (name: string) => {
    assert.ok(name === 'SUPABASE_URL' || name === 'SUPABASE_SERVICE_ROLE_KEY');
    return name === 'SUPABASE_URL' ? 'https://' + project.projectRef + '.supabase.co' : 'service-fixture';
  };
  const report = await departureCommand(['--check'], get, async (url, init) => {
    calls++;
    assert.equal(url, get('SUPABASE_URL') + '/rest/v1/rpc/connect_closure_work');
    assert.deepEqual(JSON.parse(String(init?.body)), { p_action: 'check', p_lease: null });
    assert.equal(init?.redirect, 'error');
    return Response.json({ ...review, ignored: claim.subject });
  });
  assert.deepEqual(report, { ...review, confirmed: 0 });
  assert.equal(calls, 1);
  for (const args of [[], ['--apply'], ['--check','--process'], ['--acknowledge','--process']]) {
    await assert.rejects(departureCommand(args, get), /review/);
  }
  await assert.rejects(departureCommand(['--process'], () => 'https://untrusted.invalid'), /review/);
});

Deno.test('an empty departure queue can be acknowledged with only the approved Supabase configuration', async () => {
  const empty = { ready: 0, working: 0, review: 0, unsettled: 0 };
  const reads: string[] = [];
  const get = (name: string) => {
    reads.push(name);
    if (name === 'SUPABASE_URL') return 'https://' + project.projectRef + '.supabase.co';
    if (name === 'SUPABASE_SERVICE_ROLE_KEY') return 'service-fixture';
  };
  const calls: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://' + project.projectRef + '.supabase.co/rest/v1/rpc/connect_closure_work');
    assert.equal(init?.redirect, 'error');
    const request = JSON.parse(String(init?.body));
    assert.equal(request.p_lease, null);
    calls.push(request.p_action);
    return Response.json({ ...empty, ignored: claim.subject });
  };
  assert.deepEqual(await departureCommand(['--acknowledge'], get, transport), { ...empty, confirmed: 0 });
  assert.deepEqual(reads, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  assert.deepEqual(calls, ['check', 'acknowledge']);
  await assert.rejects(departureCommand(['--process'], get, transport), /review/);
  assert.deepEqual(calls, ['check', 'acknowledge']);
});

Deno.test('acknowledging an empty review checks for work and reports any newly arrived departure', async () => {
  const empty = { ready: 0, working: 0, review: 0, unsettled: 0 };
  const get = (name: string) => name === 'SUPABASE_URL' ? 'https://' + project.projectRef + '.supabase.co' : 'service-fixture';
  for (const kind of Object.keys(empty)) {
    const counts = { ...empty, [kind]: 1 };
    const calls: string[] = [];
    const report = await departureCommand(['--acknowledge'], get, async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)).p_action);
      return Response.json(counts);
    });
    assert.deepEqual(calls, ['check']);
    assert.deepEqual(report, { ...counts, confirmed: 0 });
  }

  const calls: string[] = [];
  const result = await departureCommand(['--acknowledge'], get, async (_url, init) => {
    const action = JSON.parse(String(init?.body)).p_action;
    calls.push(action);
    return Response.json(action === 'check' ? empty : review);
  });
  assert.deepEqual(calls, ['check', 'acknowledge']);
  assert.deepEqual(result, { ...review, confirmed: 0 });
});

Deno.test('uncertain cancellation, mismatched closure and ambiguous acknowledgements never release a second purchase', async () => {
  for (const result of [null, 'review', 'checkout', 'subscription']) {
    let claimed = false;
    const sequence: string[] = [];
    const report = await reconcileDepartures(async (action, lease) => {
      sequence.push(action);
      if (action === 'claim') {
        if (claimed) return { claimed: false };
        claimed = true;
        return claim;
      }
      if (action === 'acknowledge') return review;
      assert.equal(lease, claim.lease);
      return { recorded: true };
    }, { close: async input => {
      assert.equal(input.subject, claim.subject);
      if (result === null) throw new Error('uncertain outcome');
      return result === 'subscription' || result === 'checkout'
        ? { kind: 'confirmed', target: result } : { kind: 'review' };
    } });
    assert.deepEqual(sequence, ['claim', result === 'subscription' ? 'confirmed' : 'review', 'claim', 'acknowledge']);
    assert.equal(report.confirmed, result === 'subscription' ? 1 : 0);
    assert.ok(!JSON.stringify(report).includes(claim.subject));
  }
  let attempts = 0;
  await assert.rejects(reconcileDepartures(async action => action === 'claim' ? claim : null, {
    close: async () => { attempts++; return { kind: 'confirmed', target: 'subscription' }; },
  }), /review/);
  assert.equal(attempts, 1);
});
