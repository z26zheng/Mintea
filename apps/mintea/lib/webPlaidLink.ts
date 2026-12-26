import type { Plaid, PlaidHandler } from 'react-plaid-link';
import type { PlaidLinkAttempt } from './nativePlaidLink';
import { plaidLinkExitMessage, recommendPlaidStatementImport } from '@mintea/core/domain/connectionHealth';

const LINK_SCRIPT = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';

type Attempt = PlaidLinkAttempt & { presentation(): Promise<boolean>; receivedRedirectUri?: string };
type Phase = 'idle' | 'preparing' | 'open' | 'finishing';

/** Load the official SDK only when starting Link. A failed tag can be retried. */
export function loadPlaidWeb(signal: AbortSignal, browser: { document: Document; Plaid?: Plaid } = window): Promise<Plaid> {
  if (signal.aborted) return Promise.reject(new Error('Canceled Plaid setup.'));
  if (typeof browser.Plaid?.create === 'function') return Promise.resolve(browser.Plaid);
  return new Promise((resolve, reject) => {
    const script = browser.document.createElement('script');
    script.src = LINK_SCRIPT;
    script.async = true;
    function cleanup() {
      script.onload = null;
      script.onerror = null;
      script.remove();
      signal.removeEventListener('abort', fail);
    }
    function fail() {
      cleanup();
      reject(new Error('Could not load the Plaid script.'));
    }
    script.onload = () => {
      if (typeof browser.Plaid?.create !== 'function') return fail();
      cleanup();
      resolve(browser.Plaid);
    };
    script.onerror = fail;
    signal.addEventListener('abort', fail, { once: true });
    try { browser.document.head.appendChild(script); } catch { fail(); }
  });
}

export function createWebPlaidLauncher(load = loadPlaidWeb, setupMs = 45_000) {
  let active: (() => void) | null = null;
  let phase: Phase = 'idle';
  const listeners = new Set<() => void>();

  function publish(next: Phase) {
    phase = next;
    for (const listener of listeners) listener();
  }

  function start(attempt: Attempt) {
    if (active) return false;
    const controller = new AbortController();
    let terminal = false;
    let opened = false;
    let handler: PlaidHandler | undefined;
    const timer = setTimeout(() => finish(() => attempt.fail('Plaid Link took too long to get ready. Try again.')), setupMs);
    active = () => finish(attempt.reset, true);
    publish('preparing');

    function dispose(link: PlaidHandler, close: boolean) {
      if (close) {
        try { link.exit({ force: true }); } catch { /* Dispose even without an exit callback. */ }
      }
      try { link.destroy(); } catch { /* Late callbacks remain blocked by this attempt's guard. */ }
    }

    function finish(action?: () => void | Promise<void>, close = false) {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      controller.abort();
      publish('finishing');
      if (handler) dispose(handler, close && opened);
      void Promise.resolve().then(action).catch(() => attempt.fail()).finally(() => {
        active = null;
        attempt.settled?.();
        publish('idle');
      });
    }

    async function open() {
      if (terminal || opened || !handler) return;
      if (!await attempt.presentation()) return finish(attempt.reset);
      if (terminal || opened) return;
      opened = true;
      // The setup deadline must not interrupt Plaid or the bank's OAuth flow.
      clearTimeout(timer);
      publish('open');
      handler.open();
    }

    void Promise.resolve().then(() => terminal ? null : attempt.requestToken()).then(async (token) => {
      if (terminal) return;
      if (!token) return finish();
      const sdk = await load(controller.signal);
      if (terminal) return;
      const link = sdk.create({
        token,
        ...(attempt.receivedRedirectUri === undefined ? {} : { receivedRedirectUri: attempt.receivedRedirectUri }),
        onLoad: () => { void Promise.resolve().then(open).catch(() => finish(() => attempt.fail(), true)); },
        onSuccess: (publicToken) => { if (opened) finish(() => attempt.complete(publicToken)); },
        onExit: (error) => finish(error?.error_code || error?.error_message
          ? () => {
            if (opened) attempt.fail(plaidLinkExitMessage(error.error_code), recommendPlaidStatementImport(error.error_code));
            else attempt.fail();
          } : attempt.reset),
      });
      if (terminal) dispose(link, false);
      else handler = link;
    }).catch(() => finish(() => attempt.fail()));

    return true;
  }

  return {
    start,
    cancel: () => active?.(),
    getSnapshot: () => phase,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
