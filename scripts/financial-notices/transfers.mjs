export const notices = {
  transfer_consent_confirmed: {
    subject: 'Your savings schedule was authorized',
    preview: 'Review your authorization in Mintea.',
    body: 'You authorized a savings transfer schedule. Sign in to review the terms and manage future transfers. Contact Mintea support if you do not recognize this authorization.',
    action: 'Review authorization',
    timing: 'at_event',
  },
  transfer_debit_scheduled: {
    subject: 'You have an upcoming savings transfer',
    preview: 'Review the scheduled date and amount in Mintea.',
    body: 'A savings debit is scheduled. Sign in to review the date, amount and accounts. Open the schedule if you need to stop future transfers.',
    action: 'Review schedule',
    timing: 'before_execution',
  },
  transfer_schedule_changed: {
    subject: 'Your savings transfer schedule changed',
    preview: 'Review the next scheduled transfer in Mintea.',
    body: 'Your next scheduled savings transfer has been updated. Sign in to review the date, amount and accounts. Open the schedule if you need to stop future transfers.',
    action: 'Review schedule',
    timing: 'before_execution',
  },
  transfer_schedule_paused: {
    subject: 'Your savings transfer schedule was paused',
    preview: 'Review your schedule in Mintea.',
    body: 'Your schedule is paused. A transfer already authorized for submission may still finish or return. Sign in to review transfer activity.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_schedule_cancelled: {
    subject: 'Your savings transfer schedule was cancelled',
    preview: 'Review any outstanding transfer in Mintea.',
    body: 'This schedule will authorize no further savings transfers. A transfer already authorized for submission may still finish or return. Sign in to review transfer activity.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_authorization_withdrawn: {
    subject: 'Your savings transfer authorization was withdrawn',
    preview: 'Review any outstanding transfer in Mintea.',
    body: 'The withdrawal stops future authorization under this schedule. A transfer already authorized for submission may still finish or return. Sign in to review transfer activity.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_settled: {
    subject: 'Your savings transfer completed',
    preview: 'Review the completed transfer in Mintea.',
    body: 'Your savings transfer completed. Sign in to review the transfer date, amount and accounts.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_skipped: {
    subject: 'Your scheduled savings transfer was skipped',
    preview: 'Review the reason in Mintea.',
    body: 'A scheduled savings transfer did not start. Sign in to review the reason and see the next scheduled date, if there is one.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_failed: {
    subject: 'Your savings transfer did not complete',
    preview: 'Check your transfer status in Mintea before taking action.',
    body: 'A scheduled savings transfer ended without completing. Sign in to review the status before making another transfer. Contact Mintea support if you need help.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_returned: {
    subject: 'Your savings transfer was returned',
    preview: 'Review the return in Mintea.',
    body: 'Your savings transfer was returned. Sign in to review the outcome and contact Mintea support if you need help.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
  transfer_reversed: {
    subject: 'Your completed savings transfer was reversed',
    preview: 'Review the reversal in Mintea.',
    body: 'A previously completed savings transfer was reversed. Sign in to review the outcome and contact Mintea support if you need help.',
    action: 'View transfer activity',
    timing: 'at_event',
  },
};

const fields = {
  consent: ['type', 'rule', 'termsVersion'],
  rule: ['type', 'rule', 'revision', 'action', 'reason'],
  withdrawal: ['type', 'rule'],
  schedule: ['type', 'rule', 'revision', 'occurrence', 'replaces'],
  occurrence: ['type', 'rule', 'occurrence', 'status', 'reason', 'authorized', 'verifiedDebit', 'linkedCredit', 'reviewRequired', 'recovery'],
};
const changes = {
  paused: { from: ['active'], to: 'paused', reasons: ['owner', 'prerequisites'] },
  resumed: { from: ['paused'], to: 'active', reasons: [null] },
  revoked: { from: ['active', 'paused'], to: 'revoked', reasons: ['owner'] },
  completed: { from: ['active'], to: 'completed', reasons: ['ended', 'cap'] },
};
const subsequent = {
  scheduled: ['scheduled', 'submitting', 'skipped'],
  submitting: ['submitting', 'pending', 'unknown', 'settled', 'failed', 'returned'],
  pending: ['pending', 'unknown', 'settled', 'failed', 'returned'],
  unknown: ['unknown', 'pending', 'settled', 'failed', 'returned'],
  settled: ['settled', 'unknown'],
  failed: ['failed'],
  returned: ['returned'],
  skipped: ['skipped'],
};
const skippedReasons = ['missed-date', 'inactive', 'prerequisites', 'unverified-balance', 'reserve', 'another-transfer', 'cap'];

function invalid() {
  throw new Error('Invalid transfer notice evidence.');
}

function alias(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
}

function verifyShape(state) {
  if (!state || Object.getPrototypeOf(state) !== Object.prototype) invalid();
  const data = Object.getOwnPropertyDescriptors(state);
  const type = data.type?.value;
  if (typeof type !== 'string' || !Object.hasOwn(fields, type)) invalid();
  const expected = fields[type];
  if (Reflect.ownKeys(data).length !== expected.length ||
    expected.some(key => !Object.hasOwn(data, key) || !Object.hasOwn(data[key], 'value')) ||
    !alias(state.rule) || (Object.hasOwn(state, 'occurrence') && !alias(state.occurrence))) invalid();
}

function endSchedule(item, index) {
  if (item.notice && item.notice.untilIndex === undefined) item.notice.untilIndex = index;
}

function verifyOccurrence(state, item, canStart) {
  const { status, reason, authorized, verifiedDebit, linkedCredit, reviewRequired, recovery } = state;
  const old = item.state;
  const recheck = status === 'unknown' && old?.reviewRequired && !reviewRequired && recovery === 'recheck';
  const repeatedRecovery = old && status === old.status && recovery === old.recovery && reviewRequired === old.reviewRequired;
  const reviewedReturn = status === 'returned' && recovery === 'returned' && old?.verifiedDebit &&
    (old.status === 'unknown' || old.status === 'pending');
  const reviewedFailure = status === 'failed' && recovery === 'no-transfer' && old?.status === 'unknown' &&
    !old.reviewRequired && !old.verifiedDebit && !verifiedDebit;
  if (typeof status !== 'string' || !Object.hasOwn(subsequent, status) ||
    ![authorized, verifiedDebit, linkedCredit, reviewRequired].every(v => typeof v === 'boolean') ||
    (status === 'skipped' ? !skippedReasons.includes(reason) : reason !== (['failed', 'returned'].includes(status) ? 'provider' : null)) ||
    (authorized !== (status !== 'scheduled' && status !== 'skipped')) ||
    (!authorized && (verifiedDebit || linkedCredit)) || (reviewRequired && status !== 'unknown') ||
    (status === 'submitting' && (verifiedDebit || linkedCredit)) ||
    (['pending', 'settled', 'returned'].includes(status) && !verifiedDebit) ||
    (status === 'settled' && !linkedCredit) || (status === 'failed' && linkedCredit) ||
    (recovery !== null && !repeatedRecovery && !recheck && !reviewedReturn && !reviewedFailure) ||
    (status === 'returned' && linkedCredit && recovery !== 'returned') ||
    (old?.reviewRequired && !reviewRequired && !recheck && recovery !== 'returned')) invalid();

  if (!old) {
    if (status !== 'scheduled' && status !== 'submitting' && status !== 'skipped') invalid();
  } else if (!subsequent[old.status].includes(status) ||
    (old.verifiedDebit && !verifiedDebit) || (old.linkedCredit && !linkedCredit) ||
    (old.status === status && (old.reason !== reason ||
      (['failed', 'returned'].includes(status) && old.recovery !== recovery)))) invalid();
  if (status === 'submitting' && !old?.authorized && !canStart) invalid();
  if (status === 'scheduled' && (!canStart || !item.notice)) invalid();
}

export function derive(states) {
  if (!Array.isArray(states) || !states.length) invalid();
  const output = [];
  const rules = new Map();
  const occurrences = new Map();
  const emit = (index, kind) => {
    const notice = { index, kind };
    output.push(notice);
    return notice;
  };
  for (const [index, state] of states.entries()) {
    verifyShape(state);
    const rule = rules.get(state.rule);
    if (state.type === 'consent') {
      if (rule || state.termsVersion !== 1) invalid();
      rules.set(state.rule, { status: 'active', revision: 1, withdrawn: false, resumed: false, items: [] });
      emit(index, 'transfer_consent_confirmed');
      continue;
    }

    if (!rule) invalid();
    const canSchedule = rule.status === 'active' && !rule.withdrawn;
    if (state.type === 'withdrawal' || state.type === 'rule') {
      if (rule.pause) rule.pause.untilIndex ??= index;
      if (state.type === 'withdrawal') {
        if (rule.withdrawn || (rule.status !== 'active' && rule.status !== 'paused')) invalid();
        rule.withdrawn = true;
        emit(index, 'transfer_authorization_withdrawn');
      } else {
        const change = typeof state.action === 'string' && Object.hasOwn(changes, state.action) && changes[state.action];
        if (!change || state.revision !== rule.revision + 1 || !change.from.includes(rule.status) ||
          !change.reasons.includes(state.reason) || (rule.withdrawn && state.action === 'resumed')) invalid();
        rule.revision = state.revision;
        rule.status = change.to;
        rule.resumed = state.action === 'resumed';
        if (state.action === 'revoked') emit(index, 'transfer_schedule_cancelled');
        if (state.action === 'paused' && !rule.withdrawn) rule.pause = emit(index, 'transfer_schedule_paused');
      }
      if (rule.withdrawn || rule.status !== 'active') {
        for (const item of rule.items) endSchedule(item, index);
      }
      continue;
    }

    let item = occurrences.get(state.occurrence);
    if (state.type === 'schedule') {
      const replaces = state.replaces === null ? null : occurrences.get(state.replaces);
      if (!canSchedule || state.revision !== rule.revision || (state.replaces !== null && (!alias(state.replaces) || !replaces)) ||
        (item && (item !== replaces || item.rule !== state.rule || item.state))) invalid();
      if (replaces) {
        const oldRule = rules.get(replaces.rule);
        if (replaces.notice?.untilIndex === undefined || replaces.replaced || replaces.state?.authorized ||
          (replaces.state?.status === 'skipped' && replaces.state.reason !== 'inactive') ||
          (oldRule === rule ? !rule.resumed : oldRule.status !== 'revoked' && !oldRule.withdrawn)) invalid();
        replaces.replaced = true;
      }
      const changed = replaces || rule.resumed;
      rule.resumed = false;
      item = { rule: state.rule, notice: emit(index, changed ? 'transfer_schedule_changed' : 'transfer_debit_scheduled') };
      occurrences.set(state.occurrence, item);
      rule.items.push(item);
      continue;
    }

    if (!item) {
      // Dates that expired during a pause or worker outage can be staged directly as skipped.
      if (state.status !== 'skipped' || !['inactive', 'missed-date'].includes(state.reason)) invalid();
      item = { rule: state.rule };
      occurrences.set(state.occurrence, item);
    }
    if (item.rule !== state.rule || (item.replaced && state.status !== 'skipped')) invalid();
    verifyOccurrence(state, item, canSchedule && item.notice?.untilIndex === undefined && Boolean(item.notice));
    if (state.authorized || state.status === 'skipped') endSchedule(item, index);
    if (state.status !== item.state?.status) {
      // Do not send an old completion while a contradiction is under review.
      if (state.status === 'unknown' && item.settled) item.settled.untilIndex ??= index;
      if (state.status === 'settled' && !item.settled) {
        item.settled = emit(index, 'transfer_settled');
      } else if (state.status === 'skipped' && ['reserve', 'unverified-balance', 'another-transfer'].includes(state.reason)) {
        emit(index, 'transfer_skipped');
      } else if (state.status === 'failed') {
        emit(index, 'transfer_failed');
      } else if (state.status === 'returned') {
        emit(index, item.settled ? 'transfer_reversed' : 'transfer_returned');
      }
    }
    item.state = state;
  }
  return output;
}

const consent = { type: 'consent', rule: 1, termsVersion: 1 };
const schedule = { type: 'schedule', rule: 1, revision: 1, occurrence: 1, replaces: null };
const submitted = {
  type: 'occurrence', rule: 1, occurrence: 1, status: 'submitting', reason: null, authorized: true,
  verifiedDebit: false, linkedCredit: false, reviewRequired: false, recovery: null,
};
const settled = { ...submitted, status: 'settled', verifiedDebit: true, linkedCredit: true };
const paused = { type: 'rule', rule: 1, revision: 2, action: 'paused', reason: 'owner' };

export const examples = [
  [consent, schedule],
  [consent, schedule, paused, { ...paused, revision: 3, action: 'resumed', reason: null },
    { ...schedule, revision: 3, occurrence: 2, replaces: 1 },
    { ...paused, revision: 4, action: 'revoked' }],
  [consent, schedule, submitted, { ...submitted, status: 'unknown' },
    { type: 'withdrawal', rule: 1 }, settled, { ...settled, status: 'unknown', reviewRequired: true },
    { ...settled, status: 'returned', reason: 'provider', recovery: 'returned' }],
  [consent, schedule, { ...submitted, status: 'skipped', authorized: false, reason: 'reserve' }],
  [consent, schedule, submitted, { ...submitted, status: 'failed', reason: 'provider' }],
  [consent, schedule, submitted, { ...submitted, status: 'returned', reason: 'provider', verifiedDebit: true }],
].map((history, i) => history.map(row => ({
  ...row, rule: row.rule + 10 * i,
  ...(row.occurrence ? { occurrence: row.occurrence + 10 * i } : {}),
  ...(row.replaces ? { replaces: row.replaces + 10 * i } : {}),
})));
