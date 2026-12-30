import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { syncTransactions } from './sync.ts';

Deno.test('transaction sync sends the selected category and only the required movement evidence', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const batches: Array<Array<Record<string, unknown>>> = [];
  const payment = { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', confidence_level: 'LOW' };
  const entry = (transaction_id: string, primary: string, detailed: string) => ({
    transaction_id, account_id: 'sample-account', date: '2026-12-18', amount: 12.34, iso_currency_code: 'USD',
    name: 'Sample transaction', pending: false,
    logo_url: `https://images.example.test/provider/${transaction_id}.png`,
    personal_finance_category: { primary, detailed, confidence_level: 'LOW', extra_field: 'unused-provider-detail' },
  });
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input, init) {
      const reply = (value: unknown) => Promise.resolve(Response.json(value));
      const url = new URL(String(input));
      if (url.searchParams.get('id')?.startsWith('gt.')) return reply([]);
      switch (url.pathname) {
        case '/rest/v1/plaid_items':
          return reply([{ updated_at: '2026-12-18T00:00:00Z', transactions_cursor: 'saved' }]);
        case '/rest/v1/rpc/read_plaid_permission_dispatch':
          return reply({ budget_ms: null, revision: null, account_ids: null });
        case '/rest/v1/accounts':
          return reply([{ id: 'local', plaid_account_id: 'sample-account', currency: 'USD' }]);
        case '/rest/v1/categories':
          return reply([
            { id: 'care', name: 'Doctor', system_key: null },
            { id: 'default', name: 'Needs a category', system_key: 'uncategorized' },
            { id: 'move', name: 'Transfer', system_key: 'transfer' },
            { id: 'payment', name: 'Card payment', system_key: 'credit_card_payment' },
            { id: 'shop', name: 'Pharmacy', system_key: null },
          ]);
        case '/rest/v1/rpc/apply_scoped_plaid_transaction_sync':
          batches.push(JSON.parse(String(init?.body)).p_changes);
          return reply({ applied: true, added: 3, modified: 1, removed: 0, accounts_imported: 0, review_required: false });
        default:
          throw new Error('Unexpected database request');
      }
    } },
  });
  try {
    Deno.env.get = () => 'fixture';
    globalThis.fetch = (input) => {
      assert.equal(new URL(String(input)).pathname, '/transactions/sync');
      return Promise.resolve(Response.json({
        added: [
          entry('unspecified', 'MEDICAL', 'MEDICAL_OTHER_MEDICAL'),
          entry('pet', 'MEDICAL', 'MEDICAL_VETERINARY_SERVICES'),
          entry('card', payment.primary, payment.detailed),
        ],
        modified: [entry('store', 'MEDICAL', 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS')],
        removed: [], next_cursor: 'next', has_more: false,
      }));
    };
    const result = await syncTransactions(admin, {
      id: 'item', householdId: 'household', cursor: 'saved', accessToken: 'fixture', plaidEnvironment: 'sandbox',
    });
    assert.equal(result.applied, true);
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnv;
  }
  assert.equal(batches.length, 1);
  const [rows] = batches;
  assert.equal(rows.length, 4);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.plaid_transaction_id,
    [row.operation, row.amount_cents, row.bank_category_id, row.plaid_category]])), {
    unspecified: ['added', -1234, 'default', null],
    pet: ['added', -1234, 'default', null],
    card: ['added', -1234, 'payment', payment],
    store: ['modified', -1234, 'shop', null],
  });
  assert.ok(rows.every(row => row.merchant_name === 'Sample transaction' && !Object.hasOwn(row, 'merchant_logo')));
  assert.doesNotMatch(JSON.stringify(rows), /unused-provider-detail|MEDICAL|images\.example\.test/);
});
