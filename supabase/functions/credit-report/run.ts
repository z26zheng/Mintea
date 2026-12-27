import {
  type Bureau,
  type Claim,
  identifier,
  isFileRevision,
  type Mode,
  type Operation,
  type Provider,
  type Result,
} from './spinwheel.ts';
import { HttpError } from '../_shared/http.ts';

export type CreditAction =
  | { action: 'status' }
  | { action: 'connect'; bureau: Bureau; disclosure: string; reviewedMode: Mode }
  | { action: 'pull'; bureau: Bureau; disclosure: string; id: string }
  | { action: 'verify'; id: string; code: string }
  | { action: 'pdf'; id: string; fileRevision: string }
  | { action: 'read' | 'revoke'; id: string };
export type Status = {
  phase: 'off' | 'busy' | 'verification' | 'verified' | 'requested' | 'available' | 'close';
  mode: Mode | null;
  id?: string;
  bureau?: Bureau | null;
  expiresAt?: string;
  challengeUntil?: string | null;
  nextPull?: string | null;
};
export type Access = {
  status: () => Promise<Status>;
  claim: (
    mode: Mode | null,
    action: Operation,
    id: string | null,
    bureau: Bureau | null,
    disclosure: string | null,
  ) => Promise<Claim | { waiting: true } | { removed: true }>;
  finish: (claim: Claim, result: Result | null) => Promise<boolean>;
};
export function parseAction(body: unknown, owner: string): CreditAction {
  const bad = () => new HttpError(400, 'Check the credit request and try again.');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad();
  const data = body as Record<string, unknown>;
  if (data.viewer !== owner) throw new HttpError(403, 'Your account changed. Reopen Credit.');
  const { action, id, bureau, disclosure, code, reviewedMode, fileRevision } = data;
  const valid = (...keys: string[]) =>
    Object.keys(data).every((k) => k === 'viewer' || k === 'action' || keys.includes(k));
  if (action === 'status' && valid()) return { action };
  if (
    (action === 'connect' || action === 'pull') && (bureau === 'TransUnion' || bureau === 'Equifax') &&
    disclosure === '2026-12-22'
  ) {
    if (action === 'connect' && (reviewedMode === 'simulator' || reviewedMode === 'spinwheel-sandbox') &&
        valid('bureau', 'disclosure', 'reviewedMode')) return { action, bureau, disclosure, reviewedMode };
    if (action === 'pull' && identifier(id) && valid('bureau', 'disclosure', 'id')) {
      return { action, bureau, disclosure, id };
    }
  }
  if (identifier(id)) {
    if (action === 'verify' && valid('id', 'code') && typeof code === 'string' && /^\d{6}$/.test(code)) {
      return { action, id, code };
    }
    if (action === 'pdf' && isFileRevision(fileRevision) && valid('id', 'fileRevision')) {
      return { action, id, fileRevision };
    }
    if ((action === 'read' || action === 'revoke') && valid('id')) return { action, id };
  }
  throw bad();
}

export async function executeCreditRequest(
  access: Access,
  request: CreditAction,
  load: (mode: Mode, action: CreditAction['action']) => Provider | null,
) {
  const status = await access.status();
  const { action } = request;
  // Simulator consent does not authorize an external Sandbox request. The
  // database also rechecks the mode when claiming the operation.
  if (action === 'connect' && (status.phase !== 'off' || status.id || status.mode !== request.reviewedMode)) {
    throw new HttpError(409, 'Test access changed. Review the current test before continuing.');
  }
  const provider = status.mode && action !== 'revoke' ? load(status.mode, action) : null;
  if (action === 'status') {
    if (!provider) return { status: status.id ? { ...status, phase: 'close' } : { phase: 'off', mode: null } };
    return { status };
  }
  if (action !== 'revoke' && (!provider ||
      (action !== 'connect' && (status.phase === 'close' || status.id !== request.id)))) {
    throw new HttpError(409, 'This credit session is unavailable. Refresh Credit.');
  }
  if (action === 'pdf' && status.mode === 'simulator') {
    throw new HttpError(400, 'Downloads are unavailable in the local sample.');
  }
  // A completed withdrawal can be retried after this status call observes
  // an off phase or a different grant. Only the requested receipt may match.
  const mode = action === 'revoke' && status.id !== request.id ? null : status.mode;
  const task = await access.claim(
    mode,
    action,
    'id' in request ? request.id : null,
    'bureau' in request ? request.bureau : null,
    'disclosure' in request ? request.disclosure : null,
  );
  if ('removed' in task) return { done: true };
  if ('waiting' in task) return { closing: true };
  let result: Result | null = null;
  try {
    if (
      task.mode === mode && identifier(task.claim) &&
      (action === 'connect' || task.id === request.id) &&
      (!('bureau' in request) || task.bureau === request.bureau)
    ) {
      if (action === 'revoke' && task.remoteCreation === 'none') result = { cleanupOutcome: 'absent' };
      else {
        const claimedProvider = action === 'revoke' ? load(task.mode, action) : provider;
        const input = action === 'verify' ? { code: request.code }
          : action === 'pdf' ? { fileRevision: request.fileRevision } : undefined;
        if (claimedProvider) result = await claimedProvider(task, action, input);
      }
    }
  } catch {
    // Neither the response nor the request may be logged or sent to clients.
  }
  const released = await access.finish(task, result);
  if (action === 'revoke' && !released) return { closing: true };
  if (!result || !released) {
    throw new HttpError(
      409,
      action === 'verify'
        ? 'Verification did not complete. Check the code and expiration.'
        : 'The report could not be verified. Refresh Credit to see the current step.',
    );
  }
  if (result.pdf) return { pdf: result.pdf };
  if (result.pdfState) return { pdfState: result.pdfState };
  if (result.report) return { report: result.report };
  if (result.reportState) return { reportState: result.reportState };
  // Never return connection or provider IDs.
  return { done: true };
}

export const simulatedReport: Provider = (task, action, input) =>
  Promise.resolve().then(() => {
    if (task.mode !== 'simulator') throw new Error('Invalid mode');
    if (action === 'connect') {
      return {
        connection: {
          providerUser: crypto.randomUUID(),
          connectionId: crypto.randomUUID(),
          challengeUntil: new Date(Date.now() + 300000).toISOString(),
        },
      };
    }
    if (action === 'verify' && input?.code !== '000000') throw new Error('Sample code mismatch');
    if (action === 'pull' || action === 'read') {
      if (!task.bureau || !task.acceptedAt) throw new Error('Sample consent is unavailable');
      const date = new Date(task.acceptedAt).toISOString().slice(0, 10);
      return {
        report: {
          bureau: task.bureau,
          model: 'VANTAGE_SCORE_4_0',
          score: 738,
          asOf: date,
          reportedOn: date,
          inquiries: 2,
          bankruptcies: 0,
          secured: 1,
          unsecured: 3,
          factors: ['On-time payments on open accounts.', 'High balance on one revolving account.'],
        },
      };
    }
    if (action === 'pdf') throw new Error('No sample file');
    if (action === 'revoke') return { cleanupOutcome: 'deleted' };
    return {};
  });
