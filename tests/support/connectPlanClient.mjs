import assert from 'node:assert/strict';
import { connectBillingController } from '../../apps/mintea/lib/connectBillingController.ts';

// Run the client controller through a real loopback worker and the disposable
// ledger. Only the platform SDKs and redirect destination are substituted.
export async function withConnectPlanClient({ source, send, ...platform }, run) {
  const calls = [];
  let live = true;
  let notify;
  const session = {
    current: () => live, visible: () => live,
    async send(endpoint, body, guard) {
      assert.equal(endpoint, 'connect-billing');
      assert.equal(body.source, source);
      assert.ok(live && (!guard || guard()));
      calls.push(body.action);
      return send(body);
    },
  };
  const controller = connectBillingController(session, { source, configured: true, ...platform });
  // Install the waiter before every tap, including the initial subscription.
  // Intermediate busy states are deliberately excluded.
  const settle = (expected, tap) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No settled ' + expected + ' plan after ' + calls.join(', '))), 15_000);
    notify = () => {
      const view = controller.read();
      if (view.action || view.state.kind === 'loading') return;
      clearTimeout(timer);
      notify = undefined;
      try {
        assert.equal(view.state.kind, expected);
        assert.notEqual(view.feedback?.kind, 'error', view.feedback?.message);
        // A real tap happens after render and the in-flight action's finally.
        setImmediate(resolve, view);
      } catch (error) { reject(error); }
    };
    try { tap(controller.read()); }
    catch (error) { clearTimeout(timer); reject(error); }
  });
  let stop;
  try {
    const start = await settle('available', () => {
      stop = controller.subscribe(() => notify?.());
    });
    assert.equal(start.state.offer.monthly.amountCents, 499);
    assert.equal(start.state.offer.annual.amountCents, 4999);
    const purchase = () => {
      const sku = start.state.offer.monthly.id;
      start.checkout(sku);
      start.checkout(sku); // Repeated taps must not reserve a second purchase.
    };
    await run({ calls, purchase, settle, foreground: () => controller.refresh() });
  } finally {
    live = false;
    stop?.();
  }
}
