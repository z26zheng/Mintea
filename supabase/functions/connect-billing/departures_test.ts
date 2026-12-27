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
  for (const args of [[], ['--apply'], ['--check','--process']]) {
    await assert.rejects(departureCommand(args, get), /review/);
  }
  await assert.rejects(departureCommand(['--process'], () => 'https://untrusted.invalid'), /review/);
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
