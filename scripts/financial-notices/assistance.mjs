export const notices = {
  assistance_authorized: {
    subject: 'Your Mintea request was received',
    preview: 'Sign in to review your request.',
    body: 'Mintea recorded the permission you gave for this request. Sign in to review the request or withdraw permission.',
    action: 'Review your request',
    timing: 'at_event',
  },
  assistance_review_ready: {
    subject: 'A Mintea request is ready for review',
    preview: 'Sign in to see the next step.',
    body: 'There is an update waiting in your account. Sign in to review it and see what to do next.',
    action: 'Review your request',
    timing: 'at_event',
  },
  assistance_limitation: {
    subject: 'An update on your Mintea request',
    preview: 'Sign in to review your options.',
    body: 'Mintea recorded a limitation on your request. Sign in to see what you can do next or find support.',
    action: 'Review your options',
    timing: 'at_event',
  },
  assistance_withdrawn: {
    subject: 'Your Mintea request was withdrawn',
    preview: 'Sign in to review the update.',
    body: 'Mintea recorded your withdrawal and ended its permission to work on this request. Sign in to review the request or find support.',
    action: 'Review your request',
    timing: 'at_event',
  },
  assistance_outcome_recorded: {
    subject: 'Mintea recorded your request update',
    preview: 'Sign in to review the update.',
    body: 'Mintea recorded the outcome you reported. Sign in to review what you entered and see any next steps.',
    action: 'Review your request',
    timing: 'at_event',
  },
};

const handoff = { online: 'cancel_online', support: 'contact_support', app_store: 'store_subscription' };
const limitations = ['provider_declined', 'owner_required', 'no_eligible_offer', 'terms_unverified'];
const staffActions = ['claim', 'release', 'provider_contacted', 'cancellation_steps', 'quote', 'unavailable'];
const ownerActions = ['submitted', 'withdrawn', 'closed_without_change', 'confirmed_cancelled', 'confirmed_offer'];
const detailFields = {
  submitted: ['caseKind', 'providerChannel', 'consentVersion'],
  cancellation_steps: ['nextStep'],
  quote: ['termsVerified'],
  unavailable: ['reason'],
  confirmed_cancelled: ['confirmationVerified'],
  confirmed_offer: ['confirmationVerified'],
};

function invalid() {
  throw new Error('Invalid assistance notice history.');
}

function verifyEvent(state, revision) {
  if (!state || typeof state !== 'object' || Array.isArray(state) || state.revision !== revision) invalid();
  const { action, actor } = state;
  if (ownerActions.includes(action) ? actor !== 'owner'
    : !staffActions.includes(action) || !Number.isSafeInteger(actor) || actor <= 0 || actor > 1_000_000_000) invalid();
  const fields = ['revision', 'action', 'actor', ...(detailFields[action] ?? [])];
  if (Object.keys(state).length !== fields.length || !fields.every((name) => Object.hasOwn(state, name))) invalid();
}

export function derive(states) {
  // Staff actions stop at revision 100. The owner can still record a final decision.
  if (!Array.isArray(states) || states.length < 1 || states.length > 101) invalid();
  const first = states[0];
  verifyEvent(first, 1);
  if (first.action !== 'submitted' || first.consentVersion !== 1 ||
      !['cancel', 'negotiate'].includes(first.caseKind) ||
      typeof first.providerChannel !== 'string' || !Object.hasOwn(handoff, first.providerChannel)) invalid();

  const records = [{ index: 0, kind: 'assistance_authorized' }];
  let assignee = null;
  let contacted = false;
  let published = null;
  for (let index = 1; index < states.length; index++) {
    const state = states[index];
    verifyEvent(state, index + 1);
    const { action, actor } = state;
    if (action === 'submitted') invalid();

    if (actor === 'owner') {
      if (index + 1 !== states.length) invalid();
      if (action === 'confirmed_cancelled' && (first.caseKind !== 'cancel' || state.confirmationVerified !== true)) invalid();
      if (action === 'confirmed_offer' && (published !== 'quote' || state.confirmationVerified !== true)) invalid();
      // The closing decision supersedes any earlier instruction to act on this request.
      for (const record of records) record.untilIndex = index;
      if (action === 'withdrawn') records.push({ index, kind: 'assistance_withdrawn' });
      if (action === 'confirmed_cancelled' || action === 'confirmed_offer') {
        records.push({ index, kind: 'assistance_outcome_recorded' });
      }
      continue;
    }

    if (published || state.revision > 100) invalid();
    if (action === 'claim') {
      // Reclaiming a case starts a new assignment even if the staff member is the same.
      assignee = actor;
      contacted = false;
      continue;
    }
    if (actor !== assignee) invalid();
    if (action === 'release') {
      assignee = null;
      continue;
    }
    if (action === 'provider_contacted') {
      if (contacted) invalid();
      contacted = true;
      continue;
    }
    if (action === 'quote' && (first.caseKind !== 'negotiate' || !contacted || state.termsVerified !== true)) invalid();
    if (action === 'cancellation_steps' && (first.caseKind !== 'cancel' || state.nextStep !== handoff[first.providerChannel])) invalid();
    if (action === 'unavailable' && (!limitations.includes(state.reason) ||
      (first.caseKind === 'cancel' && state.reason === 'no_eligible_offer'))) invalid();
    published = action;
    records.push({ index, kind: action === 'unavailable' ? 'assistance_limitation' : 'assistance_review_ready' });
  }
  return records;
}

export const examples = [
  [
    { revision: 1, action: 'submitted', actor: 'owner', caseKind: 'negotiate', providerChannel: 'support', consentVersion: 1 },
    { revision: 2, action: 'claim', actor: 1 },
    { revision: 3, action: 'provider_contacted', actor: 1 },
    { revision: 4, action: 'quote', actor: 1, termsVerified: true },
    { revision: 5, action: 'confirmed_offer', actor: 'owner', confirmationVerified: true },
  ],
  [
    { revision: 1, action: 'submitted', actor: 'owner', caseKind: 'cancel', providerChannel: 'online', consentVersion: 1 },
    { revision: 2, action: 'claim', actor: 1 },
    { revision: 3, action: 'unavailable', actor: 1, reason: 'owner_required' },
    { revision: 4, action: 'withdrawn', actor: 'owner' },
  ],
];
