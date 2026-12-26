export type CreditSource = 'TransUnion' | 'Equifax';
export type ReportProgress = 'pending' | 'frozen' | 'unavailable';
export type CreditStatus = {
  phase: 'off' | 'busy' | 'verification' | 'verified' | 'requested' | 'available' | 'close' | 'unknown';
  mode: 'simulator' | 'spinwheel-sandbox' | null;
  bureau?: CreditSource | null;
  id?: string;
  expiresAt?: string;
  challengeUntil?: string | null;
  nextPull?: string | null;
};

export function accessDeadline(status: CreditStatus) {
  const end = Date.parse(status.expiresAt ?? '');
  const deadline = status.phase === 'verification' ? Math.min(end, Date.parse(status.challengeUntil ?? '')) : end;
  return Number.isFinite(deadline) ? deadline : 0;
}

/** A response only describes the requested file for the same active grant. */
export function sameReportRequest(before: CreditStatus | null, after: CreditStatus, now: number) {
  return !!before?.id && before.id === after.id && before.mode !== null && before.mode === after.mode &&
    (before.bureau === 'Equifax' || before.bureau === 'TransUnion') && before.bureau === after.bureau &&
    (before.phase === 'verified' || before.phase === 'requested' || before.phase === 'available') &&
    (after.phase === 'requested' || after.phase === 'available') && accessDeadline(before) > now && accessDeadline(after) > now;
}

export function sameReport(before: CreditStatus | null, after: CreditStatus, now: number) {
  return after.phase === 'available' && sameReportRequest(before, after, now);
}

export function progressMessage(state: ReportProgress) {
  switch (state) {
    case 'pending': return 'Your test report is still being prepared. Check the existing request again in a moment.';
    case 'frozen': return 'This test file is frozen. You don’t need to lift a freeze on your own credit.';
    case 'unavailable': return 'The bureau couldn’t provide this test report. Reading the existing file won’t request another report.';
  }
}

/** A withdrawal takes priority over checking status or fetching a report.
 * Keep the abandoned request from updating state, even if fetch ignores its signal. */
export function creditOperations() {
  let active: { controller: AbortController; withdrawing: boolean; background: boolean } | undefined;
  const cancel = () => {
    const prior = active;
    active = undefined;
    prior?.controller.abort();
  };
  return {
    cancel,
    idle: () => active === undefined,
    start(priority: 'action' | 'withdraw' | 'background' = 'action') {
      const withdrawing = priority === 'withdraw';
      const background = priority === 'background';
      if (active && (background || active.withdrawing || (!active.background && !withdrawing))) return null;
      cancel();
      const controller = new AbortController();
      active = { controller, withdrawing, background };
      const current = () => active?.controller === controller;
      return {
        current, signal: controller.signal,
        finish() { if (current()) active = undefined; },
        cancel() { if (current()) cancel(); },
      };
    },
  };
}
