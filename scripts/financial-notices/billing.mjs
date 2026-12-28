// Offline only. Project a verified checkout history, never an SDK response,
// checkout redirect, raw webhook or entitlement label in isolation.
const positive = value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
const invalid = () => { throw new Error('Unverified billing history.'); };
const fields = ['status', 'cadence', 'charge', 'closed', 'fact', 'adjustment'];
const changeFacts = ['change_scheduled', 'change_pending', 'change_withdrawn'];
const message = (subject, preview, body) => ({
  subject, preview, body, action: 'Review household plan', timing: 'at_event',
});
const common = {
  purchase: message('Your Mintea payment was confirmed', 'Review your plan in Mintea.',
    'Your first payment was confirmed. Sign in to review your coverage and check the receipt from your billing provider.'),
  renewal: message('Your Mintea plan renewed', 'Review your new coverage dates.',
    'Your renewal payment was confirmed. Sign in to review your coverage. Check your billing provider for the receipt.'),
  payment_failed: message('Your Mintea plan needs attention', 'Review your billing settings.',
    'Your billing provider could not complete a payment. Sign in and open your household plan to check your payment method. Avoid starting another purchase.'),
  payment_recovered: message('Your Mintea payment was confirmed', 'Your payment issue was resolved.',
    'Your billing provider confirmed payment after an earlier issue. Sign in to review your coverage. You do not need to pay again.'),
  cancellation: message('Automatic renewal has stopped', 'Review the end date for your Mintea plan.',
    'Your billing provider confirmed that your plan will not renew. Sign in to check your coverage dates. Your saved records remain available in Mintea Free.'),
  renewal_resumed: message('Automatic renewal is back on', 'Review your Mintea plan settings.',
    'Your billing provider confirmed that renewal is on again. Sign in to review your plan. If this was unexpected, contact your billing provider.'),
  ended: message('Your Mintea plan has ended', 'Your saved records are still available.',
    'Your billing provider confirmed the end of coverage. You can keep using Mintea Free. Sign in to review your plan or get help.'),
  refund: message('A Mintea refund was confirmed', 'Check the details with your billing provider.',
    'Your billing provider confirmed a refund. Check with them for the amount and expected timing. Sign in to review your current coverage.'),
};
const dispute = message('Your Mintea payment is under review', 'Check your plan before making another purchase.',
  'A payment is being reviewed. Sign in to check your plan and contact your billing provider for help. Avoid starting another purchase.');
const reversal = message('Your Mintea coverage was restored', 'Your plan status has changed.',
  'Your billing provider confirmed a change to a previous payment. Sign in to review your coverage. Contact your billing provider if you did not expect this.');
const planChange = message('Your Mintea billing schedule will change', 'Review the upcoming change with your store.',
  'Your store confirmed a change to your next plan period. Review the price, start date and renewal settings in your store subscriptions. Contact your store if you did not request this change.');
const planChangeWithdrawn = message('Your scheduled Mintea plan change was withdrawn', 'Check your current renewal settings.',
  'Your store confirmed the scheduled change was withdrawn and your existing plan is set to renew. Check your store subscriptions for the current price and next charge date.');

function validate(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) invalid();
  const hasChange = Object.hasOwn(row, 'change');
  if (Object.keys(row).length !== fields.length + Number(hasChange) ||
      !fields.every(field => Object.hasOwn(row, field))) invalid();
  const { status, cadence, charge, fact, closed, adjustment } = row;
  const adjusted = ['refund', 'refund_reversed', 'dispute', 'dispute_won'].includes(fact);
  if (!['monthly', 'annual'].includes(cadence) || typeof closed !== 'boolean' ||
      (charge !== null && !positive(charge)) || (adjusted ? !positive(adjustment) : adjustment !== null) ||
      (closed && !['lapsed', 'refunded'].includes(status)) ||
      (hasChange && (!changeFacts.includes(fact) || !positive(row.change))) ||
      (fact === 'change_withdrawn' && !hasChange)) invalid();
}

export function billingPolicy(source) {
  if (!['stripe', 'apple', 'google'].includes(source)) invalid();
  const notices = {
    ...common,
    ...(source === 'stripe' ? { dispute } : { plan_change: planChange, plan_change_withdrawn: planChangeWithdrawn }),
    ...(source === 'google' ? {} : { reversal }),
  };

  function derive(states) {
    if (!Array.isArray(states) || !states.length) invalid();
    const result = [];
    const charges = new Map();
    const adjustments = new Map();
    const scheduledChanges = new Set();
    let current = null;
    let stopped = false;
    let closed = false;
    let denied = null;
    let failure;
    let renewal;
    let coverage;
    let change;
    const add = (index, kind) => {
      const notice = { index, kind };
      result.push(notice);
      return notice;
    };
    function end(index, notice) {
      if (notice) notice.untilIndex ??= index;
    }

    for (const [index, row] of states.entries()) {
      validate(row);
      const { status, cadence, charge, fact, adjustment } = row;
      if (((source === 'stripe' || current === null) && cadence !== states[0].cadence) ||
          (charges.has(charge) && charges.get(charge) !== cadence)) invalid();
      // A retired store predecessor may be closed while a verified switch
      // is outstanding on the same checkout. It is not a final plan expiry.
      if (fact === 'change_scheduled' || fact === 'change_pending') {
        const ref = row.change ?? null;
        if (source === 'stripe' || !charge || charge !== current || stopped || failure || denied || closed ||
            (change && change.ref !== ref)) invalid();
        if (fact === 'change_scheduled') {
          if (status !== 'active' || change?.notice.untilIndex !== undefined) invalid();
          if (!change) {
            if (ref !== null && scheduledChanges.has(ref)) invalid();
            if (ref !== null) scheduledChanges.add(ref);
            if (renewal?.kind === 'plan_change_withdrawn') end(index, renewal);
            change = { ref, notice: add(index, 'plan_change') };
          }
        } else {
          if (!change || status !== 'lapsed' || !row.closed) invalid();
          end(index, change.notice);
        }
        continue;
      }
      const withdrawn = fact === 'change_withdrawn';
      if (withdrawn) {
        // A fresh paid-term read alone cannot prove the store withdrew this switch.
        if (!change || change.ref !== row.change || charge !== current ||
            !['active', 'cancelling', 'lapsed'].includes(status) ||
            (change.notice.untilIndex !== undefined && status !== 'lapsed')) invalid();
        if (status === 'active') {
          end(index, renewal);
          renewal = add(index, 'plan_change_withdrawn');
        }
      } else if (change && (!['active', 'cancelling'].includes(status) || !charge || cadence === charges.get(current))) {
        invalid();
      }
      if (change) {
        end(index, change.notice);
        change = undefined;
      }
      if (status === 'pending') {
        if (fact !== 'none' || charge !== null || current || closed || failure) invalid();
        continue;
      }
      if (status === 'past_due' || (status === 'lapsed' && fact === 'payment_failed')) {
        // A confirmed collection problem can span multiple retries and grace.
        if (fact !== 'payment_failed' || row.closed || closed || denied || charge !== current) invalid();
        end(index, coverage);
        failure ??= add(index, 'payment_failed');
        continue;
      }
      if (status === 'lapsed') {
        if (!row.closed || (!withdrawn && !['ended', 'cancelled'].includes(fact)) || charge !== current) invalid();
        if (!closed && current && !stopped && !denied) add(index, fact === 'cancelled' ? 'cancellation' : 'ended');
        end(index, failure);
        end(index, coverage);
        if (!stopped) end(index, renewal);
        closed = true;
        continue;
      }
      const prior = adjustments.get(adjustment);
      if (status === 'refunded' || status === 'revoked') {
        const refund = status === 'refunded';
        if (fact !== (refund ? 'refund' : 'dispute') || !charges.has(charge) ||
            (!refund && (source !== 'stripe' || charge !== current)) || (charge !== current && row.closed)) invalid();
        if (prior) {
          if (prior.charge !== charge || prior.fact !== fact) invalid();
          // A repeated refund signal cannot undo a subsequent restoration.
          if (charge === current && !prior.reversed) closed ||= row.closed;
          continue;
        }
        if (!refund && (closed || denied)) invalid();
        const notice = add(index, fact);
        if (refund) notice.entry = 'refund';
        adjustments.set(adjustment, { charge, fact, notice, reversed: false });
        if (charge === current) {
          end(index, failure);
          failure = undefined;
          end(index, coverage);
          end(index, renewal);
          if (denied?.fact === 'dispute') end(index, denied.notice);
          denied = adjustments.get(adjustment);
          closed ||= row.closed;
        }
        continue;
      }

      if ((status !== 'active' && status !== 'cancelling') || !charge) invalid();
      const cancelling = status === 'cancelling';
      if (adjustment !== null) {
        const reversing = source === 'apple' && fact === 'refund_reversed' ? 'refund'
          : source === 'stripe' && fact === 'dispute_won' ? 'dispute' : null;
        if (!reversing || !prior || prior.charge !== charge || prior.fact !== reversing || charge !== current) invalid();
        if (prior.reversed) continue;
        if (prior !== denied || (closed && source === 'stripe')) invalid();
        prior.reversed = true;
        if (prior.fact === 'dispute') end(index, prior.notice);
        coverage = add(index, 'reversal');
        denied = null;
        closed = false;
      } else {
        if (closed) invalid();
        if (current !== charge) {
          // Every new payment has one receipt, including a recovered renewal.
          if (charges.has(charge) || fact !== (cancelling ? 'renewal_stopped' : 'paid')) invalid();
          if (denied?.fact === 'dispute') end(index, denied.notice);
          end(index, renewal);
          end(index, coverage);
          const notice = add(index, failure ? 'payment_recovered' : current === null ? 'purchase' : 'renewal');
          notice.entry = 'sale';
          if (failure) coverage = notice;
          charges.set(charge, cadence);
          current = charge;
          stopped = false;
          denied = null;
        } else {
          // The last paid term can remain visible during grace. Reading
          // that term again cannot by itself prove a recovery or resumption.
          if (denied || failure) invalid();
          if (!stopped && !cancelling && fact === 'renewal_resumed' && renewal?.kind === 'renewal_resumed') continue;
          if (!withdrawn && fact !== (cancelling ? 'renewal_stopped' : stopped ? 'renewal_resumed' : 'paid')) invalid();
          if (stopped && !cancelling) {
            end(index, renewal);
            renewal = add(index, 'renewal_resumed');
          }
        }
      }
      end(index, failure);
      failure = undefined;
      if (cancelling && !stopped) {
        end(index, renewal);
        renewal = add(index, 'cancellation');
      }
      stopped = cancelling;
    }
    return result;
  }

  const state = (status, charge, fact, closed = false, adjustment = null) =>
    ({ status, charge, fact, closed, adjustment, cadence: 'monthly' });
  const active = charge => state('active', charge, 'paid');
  const annual = row => ({ ...row, cadence: 'annual' });
  const examples = [
    [state('pending', null, 'none'), active(1), active(1), active(2),
      state('past_due', 2, 'payment_failed'), state('lapsed', 2, 'payment_failed'), active(3),
      state('cancelling', 3, 'renewal_stopped'), state('active', 3, 'renewal_resumed'), state('lapsed', 3, 'ended', true)],
    [active(4), state('refunded', 4, 'refund', true, 1),
      ...(source === 'apple' ? [state('active', 4, 'refund_reversed', false, 1)] : [])].map(annual),
  ];
  if (source === 'stripe') examples.push([active(5), state('revoked', 5, 'dispute', false, 2),
    state('active', 5, 'dispute_won', false, 2)]);
  else {
    examples[0][2] = { ...state('active', 1, 'change_scheduled'), change: 1 };
    examples[0].splice(-1, 0, { ...state('active', 3, 'change_scheduled'), change: 2 },
      { ...state('active', 3, 'change_withdrawn'), change: 2 });
    examples[0] = examples[0].map((row, i) => i >= 3 ? annual(row) : row);
  }
  return { notices, derive, examples };
}
