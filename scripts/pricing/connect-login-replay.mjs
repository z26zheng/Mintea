import { connectOffers } from './households.mjs';

const coverageStates = ['verified', 'lapsed', 'unknown'];
const outcomes = ['uncertain', 'not-dispatched', 'saved', 'removed'];
const fixtureId = value => Number.isSafeInteger(value) && value > 0;

function expect(condition, description) {
  if (!condition) throw new TypeError('Invalid Connect rehearsal ' + description);
}

function fields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

/**
 * Start at a fictional provider-window boundary with any carried active logins.
 * Replay earlier attempts too when they can carry unresolved exposure forward.
 * The provider Item limit is the budget allocated to this household per window.
 * IDs, coverage, windows and evidence are fictional exercise inputs. These
 * financial holds neither grant entitlement nor guarantee that Link can finish.
 */
export function replayConnectLogins(input) {
  expect(fields(input, ['offerCode', 'providerItemLimit', 'coverage', 'carryIns', 'events']), 'scenario');
  const { providerItemLimit } = input;
  const offer = connectOffers.find(({ code }) => code === input.offerCode);
  expect(offer && Number.isSafeInteger(providerItemLimit) && providerItemLimit >= 0 &&
    coverageStates.includes(input.coverage) && Array.isArray(input.carryIns) &&
    [...input.carryIns].every(fixtureId) && new Set(input.carryIns).size === input.carryIns.length &&
    Array.isArray(input.events), 'opening state');

  const attempts = new Map();
  const logins = new Map(input.carryIns.map(id => [id, {}]));
  let coverage = input.coverage;
  let window = 1;

  function capacity() {
    const customerHolds = new Set(logins.values());
    const providerHolds = new Set(customerHolds);
    for (const { hold, outcome, route } of attempts.values()) {
      if (!hold || outcome === 'not-dispatched') continue;
      providerHolds.add(hold);
      if (route === 'exchange') customerHolds.add(hold);
    }
    const usedThisWindow = holds => [...holds].filter(hold => hold.removedIn === undefined || hold.removedIn === window).length;
    const usedConcurrentSlots = [...customerHolds].filter(hold => hold.removedIn === undefined).length;
    const usedCustomerWindowSlots = usedThisWindow(customerHolds);
    const usedProviderUnits = usedThisWindow(providerHolds);
    const remainingCustomerSlots = Math.max(0, Math.min(
      offer.terms.includedItems - usedConcurrentSlots,
      offer.terms.monthlyBillableItemsCap - usedCustomerWindowSlots,
    ));
    const remainingProviderUnits = Math.max(0, providerItemLimit - usedProviderUnits);
    const coveredCustomerSlots = coverage === 'verified' ? remainingCustomerSlots : 0;
    return { window, coverage, usedConcurrentSlots, usedCustomerWindowSlots, usedProviderUnits,
      remainingCustomerSlots, remainingProviderUnits,
      remainingExchanges: Math.min(coveredCustomerSlots, remainingProviderUnits),
      fundedLinkFlows: Math.min(coveredCustomerSlots, Math.floor(remainingProviderUnits / 2)) };
  }

  function request(event, step) {
    expect(fields(event, ['type', 'attempt']) && fixtureId(event.attempt), 'attempt');
    const previous = attempts.get(event.attempt);
    if (previous) {
      expect(previous.route === event.type, 'attempt replay');
      return previous.hold ? 'existing-attempt' : previous.denial;
    }

    // The extra headroom at Link start funds a possible exchange. Only the
    // exchange itself holds a customer seat and that second provider unit.
    const { remainingCustomerSlots, remainingProviderUnits } = capacity();
    const providerHeadroom = event.type === 'link' ? 2 : 1;
    const denial = coverage !== 'verified' ? 'coverage-unavailable'
      : remainingCustomerSlots === 0 ? 'customer-limit'
        : remainingProviderUnits < providerHeadroom ? 'provider-limit' : null;
    attempts.set(event.attempt, { route: event.type, window, step,
      hold: denial ? null : {}, denial, outcome: 'pending' });
    return denial ?? 'reserved';
  }

  function resolve(event) {
    const required = event.outcome === 'saved' ? ['type', 'attempt', 'outcome', 'login'] : ['type', 'attempt', 'outcome'];
    expect(fields(event, required) && fixtureId(event.attempt) && outcomes.includes(event.outcome), 'outcome');
    const attempt = attempts.get(event.attempt);
    expect(attempt?.hold, 'outcome for an unreserved attempt');
    if (event.outcome === 'saved') {
      expect(attempt.route === 'exchange' && fixtureId(event.login) &&
        (!logins.has(event.login) || logins.get(event.login) === attempt.hold), 'saved login');
    }
    if (attempt.outcome === event.outcome) {
      expect(event.outcome !== 'saved' || logins.get(event.login) === attempt.hold, 'saved login replay');
      return 'existing-outcome';
    }
    // Once paired, the Link and exchange share one hold. Only confirmed
    // removal of that saved login can release it in a later window.
    expect(!attempt.pairedWith && ['pending', 'uncertain'].includes(attempt.outcome) &&
      attempt.hold.removedIn === undefined, 'outcome after settlement');

    if (event.outcome === 'saved') logins.set(event.login, attempt.hold);
    if (event.outcome === 'removed') attempt.hold.removedIn = window;
    attempt.outcome = event.outcome;
    return event.outcome;
  }

  function reconcilePair(event) {
    expect(fields(event, ['type', 'linkAttempt', 'exchangeAttempt', 'login', 'evidence']) &&
      fixtureId(event.linkAttempt) && fixtureId(event.exchangeAttempt) && fixtureId(event.login) &&
      event.evidence === 'verified-same-billed-item', 'correlation evidence');
    const link = attempts.get(event.linkAttempt);
    const exchange = attempts.get(event.exchangeAttempt);
    expect(link?.route === 'link' && exchange?.route === 'exchange' && link.hold && exchange.hold &&
      link.window === exchange.window && link.step < exchange.step, 'correlation scope');
    const settled = link.pairedWith === event.exchangeAttempt && exchange.pairedWith === event.linkAttempt;
    // This rehearsal only releases a separate Link hold after the matching
    // exchange has saved an Item in the same window. Late new evidence needs
    // separate reconciliation of both windows.
    if (!settled) {
      expect(link.window === window, 'correlation window');
      // A saved Item removed in this window still occupies its billed slot.
      // Share that hold as-is so pairing cannot renew it or refund it early.
      expect(!link.pairedWith && !exchange.pairedWith && link.outcome !== 'not-dispatched' &&
        exchange.outcome === 'saved' && link.hold.removedIn === undefined, 'correlation outcome');
    }
    expect(logins.get(event.login) === exchange.hold, 'correlation login');
    if (settled) return 'existing-pair';

    // Only the provider holds consolidate. The customer seat stays with the
    // original exchange, and earlier admission decisions remain unchanged.
    link.hold = exchange.hold;
    link.pairedWith = event.exchangeAttempt;
    exchange.pairedWith = event.linkAttempt;
    return 'pair-settled';
  }

  function apply(event, step) {
    switch (event?.type) {
      case 'link':
      case 'exchange':
        return request(event, step);
      case 'resolve':
        return resolve(event);
      case 'settle-pair':
        return reconcilePair(event);
      case 'repair': {
        expect(fields(event, ['type', 'login']) && fixtureId(event.login), 'repair');
        const hold = logins.get(event.login);
        if (!hold || hold.removedIn !== undefined) return 'login-unavailable';
        return coverage === 'verified' ? 'same-login' : 'coverage-unavailable';
      }
      case 'confirm-removal': {
        expect(fields(event, ['type', 'login']) && fixtureId(event.login) &&
          logins.has(event.login), 'confirmed removal');
        const hold = logins.get(event.login);
        if (hold.removedIn !== undefined) return 'existing-outcome';
        hold.removedIn = window;
        return 'removed';
      }
      case 'new-window':
        expect(fields(event, ['type', 'window']) && fixtureId(event.window) &&
          event.window === window + 1, 'provider window');
        window = event.window;
        return 'window-opened';
      case 'coverage':
        expect(fields(event, ['type', 'state']) && coverageStates.includes(event.state), 'coverage');
        coverage = event.state;
        return 'coverage-recorded';
      default:
        throw new TypeError('Invalid Connect rehearsal event');
    }
  }

  const initial = capacity();
  const steps = Array.from(input.events, (event, index) => {
    const decision = apply(event, index);
    return { event: event.type, decision, ...capacity() };
  });
  return { offerCode: offer.code, providerItemLimit, initial, steps };
}
