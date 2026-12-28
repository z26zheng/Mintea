import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { refreshRealtimeBalancesIfDue, syncCachedBalances, syncFailureInfo } from './sync.ts';

const startedAt = '2026-12-25T06:00:00.000Z';
const now = new Date(startedAt);
const item = {
  id: 'bank-item',
  householdId: 'current-household',
  accessToken: 'synthetic-token',
  lastBalanceRefreshedAt: null,
  plaidEnvironment: 'sandbox',
} as const;

const providerAccount = (account_id: string, current: number | null, iso_currency_code = 'USD') => ({
  account_id,
  balances: { current, iso_currency_code, unofficial_currency_code: null, available: null, limit: null },
});
const providerAccounts = [
  providerAccount('fresh', 0),
  providerAccount('no-balance', null),
  providerAccount('wrong-currency', 5, 'EUR'),
  providerAccount('removed', 6),
  providerAccount('not-in-mintea', 10),
];

function fixture({ applied = true, expected = 2, updated = 1, realtime = true, claim = true, retry = false, productionClaim, onDispatch,
  observation = startedAt }:
  { applied?: boolean; expected?: number | null; updated?: number; realtime?: boolean; claim?: boolean; retry?: boolean;
    productionClaim?: (signal: AbortSignal | null | undefined) => Response | Promise<Response>;
    observation?: string; onDispatch?: () => void } = {}) {
  const calls: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const healthWrites: Record<string, unknown>[] = [];
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.split('/').at(-1)!;
      calls.push(path);
      const body = JSON.parse(String(init?.body));
      if (init?.method === 'PATCH') {
        assert.equal(path, 'plaid_items');
        assert.equal(url.searchParams.get('id'), 'eq.' + item.id);
        assert.equal(url.searchParams.get('household_id'), 'eq.' + item.householdId);
        assert.equal(url.searchParams.get('balance_observation_started_at'), 'eq.' + observation);
        healthWrites.push(body);
        return Promise.resolve(Response.json({ id: item.id }));
      }
      assert.equal(init?.method, 'POST');
      assert.equal(body.p_item_id, item.id);
      assert.equal(body.p_household_id, item.householdId);
      if (path === 'read_plaid_permission_dispatch') {
        assert.equal(body.p_kind, 'balance');
        assert.equal(body.p_observation_at, observation);
        onDispatch?.();
        return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
      }
      if (path === 'claim_plaid_production_balance' && productionClaim) {
        assert.deepEqual(Object.keys(body).sort(), ['p_household_id', 'p_item_id']);
        return Promise.resolve(productionClaim(init?.signal));
      }
      if (path === 'begin_plaid_balance_observation') {
        assert.equal(body.p_realtime, realtime);
        return Promise.resolve(Response.json(claim ? observation : null));
      }
      assert.equal(path, realtime ? 'apply_plaid_realtime_balance_observation' : 'apply_plaid_balance_observation');
      assert.equal(body.p_realtime, realtime ? undefined : false);
      assert.equal(body.p_started_at, observation);
      writes.push(body);
      if (retry && writes.length === 1) {
        return Promise.resolve(Response.json({ code: '40001', message: 'Synthetic serialization failure' }, { status: 409 }));
      }
      return Promise.resolve(Response.json({
        applied, accounts_updated: updated, ...(realtime ? { accounts_expected: expected } : {}),
      }));
    } },
  });
  return { admin, calls, writes, healthWrites };
}

async function providerResponse(endpoint: string, run: () => Promise<void>, environment = 'sandbox',
  response = () => Response.json({ accounts: providerAccounts })) {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  let providerCalls = 0;
  globalThis.fetch = (input) => {
    assert.equal(String(input), `https://${environment}.plaid.com${endpoint}`);
    providerCalls++;
    return Promise.resolve(response());
  };
  Deno.env.get = () => 'synthetic';
  try {
    await run();
    return providerCalls;
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnvGet;
  }
}

Deno.test('real-time refresh uses the write receipt for partial, empty, and complete coverage', async () => {
  const calls = await providerResponse('/accounts/balance/get', async () => {
    const cases = [
      { expected: 4, updated: 1, applied: true, missing: false, partial: true },
      { expected: 1, updated: 1, applied: true, missing: false, partial: false },
      { expected: 1, updated: 0, applied: true, missing: true, partial: false },
      { expected: 0, updated: 0, applied: true, missing: false, partial: false },
      { expected: null, updated: 0, applied: false, missing: false, partial: false },
      { expected: null, updated: 0, applied: true, missing: false, partial: false },
    ];
    for (const { expected, updated, applied, missing, partial } of cases) {
      const { admin, calls, writes } = fixture({ expected, updated, applied });
      assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, item, now), {
        accountsUpdated: updated, refreshed: applied, skipped: false,
        missingObservation: missing, partialObservation: partial,
      });
      assert.deepEqual(calls, ['begin_plaid_balance_observation', 'read_plaid_permission_dispatch', 'apply_plaid_realtime_balance_observation']);
      assert.deepEqual(writes[0]?.p_accounts, providerAccounts.map(({ account_id, balances }) => ({
        plaid_account_id: account_id, currency: balances.iso_currency_code,
        current_cents: balances.current === null ? null : balances.current * 100,
        available_cents: null, limit_cents: null,
      })));
    }
  });
  assert.equal(calls, 6);
});

Deno.test('a denied or unneeded balance claim skips the billable provider read', async () => {
  const { admin, calls } = fixture({ claim: false });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    const skipped = { accountsUpdated: 0, refreshed: false, skipped: true };
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...item, lastBalanceRefreshedAt: startedAt }, now), skipped);
    assert.deepEqual(calls, []);
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, item, now), skipped);
    assert.deepEqual(calls, ['begin_plaid_balance_observation']);
  });
  assert.equal(providerCalls, 0);
});

Deno.test('a transient write failure replays the original paid observation without calling Plaid again', async () => {
  const { admin, calls, writes } = fixture({ retry: true });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    assert.equal((await refreshRealtimeBalancesIfDue(admin, item, now)).partialObservation, true);
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, [
    'begin_plaid_balance_observation',
    'read_plaid_permission_dispatch',
    'apply_plaid_realtime_balance_observation',
    'apply_plaid_realtime_balance_observation',
  ]);
  assert.deepEqual(writes[0], writes[1]);
});

Deno.test('cached webhook refresh keeps the original balance RPC and free provider endpoint', async () => {
  const { admin, calls } = fixture({ realtime: false });
  const providerCalls = await providerResponse('/accounts/get', async () => {
    assert.equal(await syncCachedBalances(admin, item, now), 1);
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, ['begin_plaid_balance_observation', 'read_plaid_permission_dispatch', 'apply_plaid_balance_observation']);
});

Deno.test('production uses cached balances when a paid reservation is denied, invalid, expired or unavailable', async () => {
  const outcomes = [
    () => Response.json({ started_at: null, expires_at: null, cached_only: true }),
    () => Response.json({ started_at: startedAt, cached_only: false }),
    () => Response.json({ started_at: '2001-01-01T00:00:00Z', expires_at: '2001-01-01T00:00:30Z', cached_only: false }),
    () => Response.json({ code: 'PGRST202' }, { status: 404 }),
  ];
  const providerCalls = await providerResponse('/accounts/get', async () => {
    for (const productionClaim of outcomes) {
      const { admin, calls } = fixture({ realtime: false, productionClaim });
      assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now), {
        accountsUpdated: 1, refreshed: false, skipped: false, cachedOnly: true,
      });
      assert.deepEqual(calls, ['claim_plaid_production_balance', 'begin_plaid_balance_observation',
        'read_plaid_permission_dispatch', 'apply_plaid_balance_observation']);
    }
  }, 'production');
  assert.equal(providerCalls, outcomes.length);
});

Deno.test('a disabled Production policy keeps recent real-time balances without a cached observation write', async () => {
  const { admin, calls, writes } = fixture({ realtime: false,
    productionClaim: () => Response.json({ started_at: null, expires_at: null, cached_only: true }) });
  const live = { ...item, plaidEnvironment: 'production' } as const;
  const readCount = await providerResponse('/accounts/get', async () => {
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...live, lastBalanceRefreshedAt: startedAt }, now), {
      accountsUpdated: 0, refreshed: false, skipped: true,
    });
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...live, lastBalanceRefreshedAt: twoHoursAgo }, now), {
      accountsUpdated: 0, refreshed: false, skipped: false, cachedOnly: true,
    });
  }, 'production');
  assert.equal(readCount, 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(calls, ['claim_plaid_production_balance']);
});

Deno.test('a timed-out reservation cannot dispatch even when a late reply grants permission', async () => {
  const originalTimeout = AbortSignal.timeout;
  try {
    for (const lateReply of [false, true]) {
      const deadline = new AbortController();
      AbortSignal.timeout = (timeout) => {
        assert.equal(timeout, 3_000);
        AbortSignal.timeout = originalTimeout;
        return deadline.signal;
      };
      const { admin, calls, writes } = fixture({ realtime: false, claim: !lateReply,
        productionClaim: (signal) => {
          assert.equal(signal, deadline.signal);
          return new Promise((resolve, reject) => {
            deadline.signal.addEventListener('abort', () => {
              if (lateReply) {
                const now = Date.now();
                resolve(Response.json({ started_at: new Date(now).toISOString(),
                  expires_at: new Date(now + 30_000).toISOString(), cached_only: false }));
              } else {
                reject(deadline.signal.reason);
              }
            }, { once: true });
            queueMicrotask(() => deadline.abort(new DOMException('Fictional claim deadline', 'TimeoutError')));
          });
        } });
      const readCount = await providerResponse('/accounts/get', async () => {
        assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now), {
          accountsUpdated: lateReply ? 0 : 1, refreshed: false, skipped: false, cachedOnly: true,
        });
      }, 'production');
      // A committed but unacknowledged paid claim can also block the cached
      // observation. In that case there is no Plaid call or local balance write.
      assert.equal(readCount, lateReply ? 0 : 1);
      assert.equal(writes.length, lateReply ? 0 : 1);
      assert.deepEqual(calls, ['claim_plaid_production_balance', 'begin_plaid_balance_observation',
        ...(lateReply ? [] : ['read_plaid_permission_dispatch', 'apply_plaid_balance_observation'])]);
    }
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

Deno.test('cached fallback propagates health outcomes with one guarded write and no paid request', async () => {
  for (const [code, status, update, reconnect] of [
    ['ITEM_LOGIN_REQUIRED', 400, { status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED', error_message: null }, true],
    ['ITEM_NOT_SUPPORTED', 400, { cached_balance_error_code: 'ITEM_NOT_SUPPORTED' }, false],
    ['INSTITUTION_DOWN', 503, null, false],
  ] as const) {
    const { admin, calls, writes, healthWrites } = fixture({ realtime: false,
      productionClaim: () => Response.json({ started_at: null, expires_at: null, cached_only: true }) });
    const requestCount = await providerResponse('/accounts/get', async () => {
      await assert.rejects(refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now),
        (error) => {
          assert.deepEqual(syncFailureInfo(error), { stage: 'provider', code, reconnect });
          return true;
        });
    }, 'production', () => Response.json({ error_code: code }, { status }));
    assert.equal(requestCount, 1);
    assert.deepEqual(calls, ['claim_plaid_production_balance', 'begin_plaid_balance_observation',
      'read_plaid_permission_dispatch', ...(update ? ['plaid_items'] : [])]);
    assert.deepEqual(healthWrites, update ? [{ ...update, balance_health_started_at: null }] : []);
    assert.deepEqual(writes, []);
  }
});

Deno.test('a permission read cannot extend a paid reservation past the provider dispatch deadline', async () => {
  const original = Object.getOwnPropertyDescriptor(performance, 'now');
  const start = Date.now();
  const observation = new Date(start).toISOString();
  const expires = new Date(start + 30_000).toISOString();
  let elapsed = 0;
  try {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => elapsed });
    const { admin, calls, writes } = fixture({ observation, onDispatch: () => { elapsed = 30_000; },
      productionClaim: () => Response.json({ started_at: observation, expires_at: expires, cached_only: false }) });
    const providerCalls = await providerResponse('/accounts/balance/get', async () => {
      await assert.rejects(refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now),
        /request window closed before dispatch/);
    }, 'production');
    assert.equal(providerCalls, 0);
    assert.deepEqual(calls, ['claim_plaid_production_balance', 'read_plaid_permission_dispatch']);
    assert.deepEqual(writes, []);
  } finally {
    if (original) Object.defineProperty(performance, 'now', original);
    else Reflect.deleteProperty(performance, 'now');
  }
});

Deno.test('a production reservation authorizes one Plaid call even when the balance write is retried', async () => {
  const dispatchTime = Date.now();
  const observation = new Date(dispatchTime).toISOString();
  const expires = new Date(dispatchTime + 30_000).toISOString();
  const { admin, calls, writes } = fixture({ retry: true, observation,
    productionClaim: () => Response.json({ started_at: observation, expires_at: expires, cached_only: false }) });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    assert.equal((await refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now)).refreshed, true);
  }, 'production');
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, ['claim_plaid_production_balance', 'read_plaid_permission_dispatch', 'apply_plaid_realtime_balance_observation', 'apply_plaid_realtime_balance_observation']);
  assert.deepEqual(writes[0], writes[1]);
});

Deno.test('an unapplied Production response reports an incomplete refresh without a repeat or health mutation', async () => {
  const dispatchTime = Date.now();
  const observation = new Date(dispatchTime).toISOString();
  const expires = new Date(dispatchTime + 30_000).toISOString();
  const { admin, calls, healthWrites } = fixture({ applied: false, updated: 0, observation,
    productionClaim: () => Response.json({ started_at: observation, expires_at: expires, cached_only: false }) });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    await assert.rejects(refreshRealtimeBalancesIfDue(admin, { ...item, plaidEnvironment: 'production' }, now),
      (error) => syncFailureInfo(error).stage === 'balance-commit');
  }, 'production');
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, ['claim_plaid_production_balance', 'read_plaid_permission_dispatch', 'apply_plaid_realtime_balance_observation']);
  assert.deepEqual(healthWrites, []);
});
