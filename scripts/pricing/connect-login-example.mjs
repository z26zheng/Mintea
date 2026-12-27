// Run from the repository root with node scripts/pricing/connect-login-example.mjs.
import { replayConnectLogins } from './connect-login-replay.mjs';
import { connectOffers } from './households.mjs';

function showReplay(title, providerItemLimit, carryIns, events) {
  const { initial, steps } = replayConnectLogins({
    offerCode: connectOffers.at(-1).code,
    providerItemLimit,
    coverage: 'verified',
    carryIns,
    events,
  });
  console.log(title);
  console.table([{ event: 'opening', decision: '', ...initial }, ...steps].map(step => ({
    'Window': step.window,
    'Event': step.event,
    'Result': step.decision,
    'Coverage': step.coverage,
    'Seats held': step.usedCustomerWindowSlots,
    'Provider held': step.usedProviderUnits,
    'Seats left': step.remainingCustomerSlots,
    'Provider left': step.remainingProviderUnits,
    'Funded flows': step.fundedLinkFlows,
  })));
}

const firstLogin = [
  { type: 'link', attempt: 1 },
  { type: 'exchange', attempt: 2 },
  { type: 'resolve', attempt: 2, outcome: 'saved', login: 1 },
];

console.log('These fictional financial holds confer no entitlement and guarantee no Link completion.');
showReplay('Four provider units fund two logins without pair evidence', 4, [], [
  ...firstLogin,
  { type: 'link', attempt: 3 },
  { type: 'exchange', attempt: 4 },
  { type: 'resolve', attempt: 4, outcome: 'saved', login: 2 },
]);
showReplay('Two provider units fund one login even though a second customer seat is free', 2, [], [
  ...firstLogin,
  { type: 'link', attempt: 3 },
  { type: 'settle-pair', linkAttempt: 1, exchangeAttempt: 2, login: 1, evidence: 'verified-same-billed-item' },
  { type: 'link', attempt: 4 },
]);
console.log('Verified settlement releases one provider unit. The next Link still needs two available units.');

showReplay('Independent exchanges from earlier authorizations compete for the last seat', 4, [1], [
  { type: 'exchange', attempt: 1 },
  { type: 'exchange', attempt: 2 },
  { type: 'resolve', attempt: 1, outcome: 'uncertain' },
  { type: 'confirm-removal', login: 1 },
  { type: 'new-window', window: 2 },
  { type: 'coverage', state: 'lapsed' },
]);
