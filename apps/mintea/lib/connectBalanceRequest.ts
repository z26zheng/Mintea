import type { ConnectBalanceState, ConnectBalanceTarget, ConnectBalanceView } from './connectBalanceView';
import type { ConnectSession } from './connectSession';

type Pending = { id: string; resetAt: string };
// Keep only a request identifier, scoped to this login. A rerender or a
// transient loss of focus may retire the controller before the reply arrives.
const pendingByLogin = new WeakMap<object, Map<string, Pending>>();
const monthEnd = /^\d{4}-(0[1-9]|1[0-2])-01T00:00:00\.000Z$/;

export function balanceController(session: ConnectSession, target: ConnectBalanceTarget, uuid: () => string) {
  const key = JSON.stringify([target.householdId, target.ownerId, target.itemId]);
  const valid = () => session.current() && session.viewer === target.ownerId && session.household === target.householdId;
  const receipts = () => pendingByLogin.get(session.scope);
  const receipt = () => receipts()?.get(key);
  const remember = (pending: Pending) => {
    if (!receipts()) pendingByLogin.set(session.scope, new Map());
    receipts()!.set(key, pending);
  };
  const clear = (attempt: Pending | undefined) => { if (attempt && receipt() === attempt) receipts()?.delete(key); };
  const listeners = new Set<() => void>();
  let active = false;
  let running = false;
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: ConnectBalanceView = { state: { kind: 'loading' } };

  function publish(state: ConnectBalanceState, checking = false) {
    if (!active) return;
    clearTimeout(timer);
    snapshot = { state, checking, checkStatus: () => { void run(); },
      ...(state.kind === 'ready' && !checking ? { request: (reset: string, guard: () => boolean) => {
        if (snapshot.state !== state || state.resetAt !== reset) return;
        void run({ reset, guard });
      } } : {}),
    };
    // A screen left open over UTC month end must show the new allowance
    // and require a fresh confirmation. Timers have a signed 32-bit limit.
    if (!checking && 'resetAt' in state) {
      const wait = Date.parse(state.resetAt) - Date.now();
      if (wait > 0) timer = setTimeout(() => {
        if (active && snapshot.state === state) void run();
      }, Math.min(wait + 50, 2_147_000_000));
    }
    for (const listener of listeners) listener();
  }

  async function run(write?: { reset: string; guard: () => boolean }) {
    if (running || !active || !valid()) return;
    const generation = ++sequence;
    const current = () => generation === sequence && active && valid();
    running = true;
    let attempt = receipt();
    try {
      const withConsent = () => Boolean(write && current() && session.visible() && write.guard() &&
        Date.parse(write.reset) > Date.now() && attempt === receipt());
      if (write && (attempt || !withConsent() || snapshot.state.kind !== 'ready' || snapshot.state.resetAt !== write.reset)) {
        publish({ kind: attempt ? 'uncertain' : 'unavailable' });
        return;
      }
      if (write) {
        attempt = { id: uuid(), resetAt: write.reset };
        remember(attempt);
        publish({ kind: 'submitting' });
      } else {
        publish(snapshot.state, true);
      }
      const result = await session.send('connect-balance', {
        action: write ? 'refresh' : 'status', itemId: target.itemId,
        ...(attempt ? { requestId: attempt.id } : {}),
        ...(write ? { confirmed: true, expectedResetsAt: write.reset } : {}),
      }, write ? withConsent : undefined);
      if (!current()) return;
      if (receipt() !== attempt) { publish({ kind: 'uncertain' }); return; }
      const data = result as { status?: unknown; resetsAt?: unknown; observedAt?: unknown };
      const resetAt = data?.resetsAt;
      if (!data || typeof data.status !== 'string' || typeof resetAt !== 'string' || !monthEnd.test(resetAt)) {
        throw new Error('Missing verified receipt.');
      }
      switch (data.status) {
        case 'in_progress':
          publish({ kind: 'uncertain' });
          return;
        case 'completed': {
          if (!attempt || attempt.resetAt !== resetAt || typeof data.observedAt !== 'string' ||
            !Number.isFinite(Date.parse(data.observedAt))) throw new Error('Could not match that balance check.');
          clear(attempt);
          if (Date.parse(resetAt) > Date.now()) publish({ kind: 'updated', resetAt, observedAt: data.observedAt });
          else publish({ kind: 'unavailable' });
          session.refreshBankData();
          return;
        }
        case 'unconfirmed':
          // The write can lose both DB replies after a successful save.
          // Only an exact status read can distinguish that from a timeout.
          if (write || !attempt) { publish({ kind: 'uncertain' }); return; }
          clear(attempt);
          publish({ kind: 'failed', resetAt });
          return;
        case 'incomplete':
        case 'failed':
          // The server expires the request lease before a fresh attempt.
          // A new confirmation still requires a separate allowance read.
          clear(attempt);
          publish({ kind: 'failed', resetAt });
          return;
        case 'used':
          clear(attempt);
          publish({ kind: 'used', resetAt });
          return;
        case 'available':
          if (write || Date.parse(resetAt) <= Date.now()) throw new Error('Confirm the current allowance.');
          clear(attempt);
          publish({ kind: 'ready', resetAt });
          return;
        case 'disabled':
          clear(attempt);
          publish({ kind: 'off' });
          return;
        case 'period_changed':
        case 'cooldown':
        case 'unavailable':
          clear(attempt);
          publish({ kind: 'unavailable' });
          return;
        default:
          throw new Error('Unknown balance status.');
      }
    } catch {
      if (current()) publish({ kind: attempt ? 'uncertain' : 'unavailable' });
    } finally {
      if (generation === sequence) running = false;
    }
  }

  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!active) { active = true; void run(); }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          active = false;
          running = false;
          sequence++;
          clearTimeout(timer);
        }
      };
    },
  };
}
