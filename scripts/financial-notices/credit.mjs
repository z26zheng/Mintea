// Offline projection for one consent. The caller verifies the source record
// and recipient and strips identifiers and details before passing states here.
export const notices = {
  credit_consent_recorded: {
    subject: 'Your Mintea authorization was recorded',
    preview: 'Sign in to review your current status.',
    body: 'Mintea recorded an authorization you provided. Sign in to review it and check its current status.',
    action: 'Review authorization',
    timing: 'at_event',
  },
  credit_report_ready: {
    subject: 'An update is ready in Mintea',
    preview: 'Sign in to review your update privately.',
    body: 'Your requested report is available while your authorization is active. Sign in to review the current status.',
    action: 'Review status',
    timing: 'at_event',
  },
  credit_action_required: {
    subject: 'Review a request in Mintea',
    preview: 'Sign in to review the next step.',
    body: 'Your request needs attention. Sign in to Mintea to see the current status and available options.',
    action: 'Review next step',
    timing: 'at_event',
  },
  credit_access_revoked: {
    subject: 'Access ended in Mintea',
    preview: 'Sign in to check the current status.',
    body: 'Your authorization has ended. Sign in to Mintea to check the status of temporary connection removal.',
    action: 'Review status',
    timing: 'at_event',
  },
  credit_cleanup_completed: {
    subject: 'Cleanup completed in Mintea',
    preview: 'Sign in to review this update.',
    body: 'Mintea confirmed the cleanup of your temporary connection. Sign in to review your current status.',
    action: 'Review status',
    timing: 'at_event',
  },
};

const advance = {
  opening: ['opening', 'verification', 'close', 'revoked'],
  verification: ['verification', 'verified', 'close', 'revoked'],
  verified: ['verified', 'requested', 'close', 'revoked'],
  requested: ['requested', 'available', 'close', 'revoked'],
  available: ['available', 'requested', 'close', 'revoked'],
  close: ['close', 'revoked'],
  revoked: ['revoked', 'removed'],
  removed: ['removed'],
};

function invalid() {
  return new Error('Could not verify credit notice states.');
}

function readState(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const fields = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(fields).some(key => key !== 'phase' && key !== 'reportState')) throw invalid();
  const phase = fields.phase?.value;
  if (typeof phase !== 'string' || (phase !== 'uncertain' && !Object.hasOwn(advance, phase))) throw invalid();
  const reportState = fields.reportState?.value;
  if (fields.reportState && (phase !== 'requested' ||
      !['pending', 'frozen', 'unavailable'].includes(reportState))) throw invalid();
  return { phase, reportState };
}

export function derive(states) {
  if (!Array.isArray(states) || states.length === 0) throw invalid();

  const events = [];
  let previous;
  let openStatusNotice;
  let lastVerifiedStatusNotice;
  for (let index = 0; index < states.length; index++) {
    const { phase, reportState } = readState(states[index]);
    if (phase === 'uncertain') {
      if (!previous) throw invalid();
      if (openStatusNotice) openStatusNotice.untilIndex = index;
      openStatusNotice = undefined;
      // A lost observation bars delivery of the stale status. Reconfirming
      // the same status later does not create another customer obligation.
      continue;
    }
    if (previous ? !advance[previous].includes(phase) : phase !== 'opening') throw invalid();

    const statusNotice = phase === 'available' ? 'credit_report_ready'
      : reportState === 'frozen' || reportState === 'unavailable' ? 'credit_action_required' : undefined;
    if (openStatusNotice && statusNotice !== openStatusNotice.kind) {
      openStatusNotice.untilIndex = index;
      openStatusNotice = undefined;
    }
    if (statusNotice && statusNotice !== lastVerifiedStatusNotice) {
      openStatusNotice = { index, kind: statusNotice };
      events.push(openStatusNotice);
    }

    if (phase !== previous) {
      if (phase === 'opening') events.push({ index, kind: 'credit_consent_recorded' });
      if (phase === 'revoked') events.push({ index, kind: 'credit_access_revoked' });
      if (phase === 'removed') events.push({ index, kind: 'credit_cleanup_completed' });
    }
    previous = phase;
    lastVerifiedStatusNotice = statusNotice;
  }
  return events;
}

export const examples = [
  [
    { phase: 'opening' }, { phase: 'verification' }, { phase: 'verified' },
    { phase: 'requested' }, { phase: 'available' },
  ],
  [
    { phase: 'opening' }, { phase: 'verification' }, { phase: 'verified' },
    { phase: 'requested' }, { phase: 'requested', reportState: 'frozen' },
    { phase: 'revoked' }, { phase: 'removed' },
  ],
];
