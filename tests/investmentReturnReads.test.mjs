import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const loader = new URL('../packages/core/src/db/investmentReturn.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL !== loader) return nextResolve(specifier, context);
  if (specifier === './client') return {
    url: 'data:text/javascript,export const unwrap = result => result.data;', shortCircuit: true,
  };
  return nextResolve(specifier + '.ts', context);
} });
const { fetchInvestmentReturnInputs } = await import(loader);
hooks.deregister();

const account = { id: 'invest', household_id: 'family', currency: 'USD', owner_user_id: 'owner', visibility: 'family', type: 'investment',
  is_asset: true, is_hidden: false, deleted_at: null, merged_into_account_id: null };

function fixture({ revoke = false, truncatedTable } = {}) {
  let accountReads = 0;
  const pages = [];
  const rows = {
    account_balances: [
      { id: 'a', account_id: account.id, household_id: account.household_id, date: '2025-02-01', balance_cents: '800000', balance_currency: null, investment_currency: 'USD' },
      { id: 'b', account_id: account.id, household_id: account.household_id, date: '2025-02-20', balance_cents: '9007199254740993', balance_currency: null, investment_currency: null },
      { id: 'c', account_id: account.id, household_id: account.household_id, date: '2025-02-15', balance_cents: '801000', balance_currency: 'CAD', investment_currency: 'USD' },
      { id: 'today', account_id: account.id, household_id: account.household_id, date: '2025-02-21', balance_cents: '0' },
      { id: 'foreign', account_id: account.id, household_id: 'other', date: '2025-02-10', balance_cents: '0' },
    ],
    investment_cash_flows: [
      { id: 'd', account_id: account.id, flow_date: '2025-02-04', direction: 'deposit', amount_cents: 2, currency: 'USD' },
      { id: 'e', account_id: account.id, flow_date: '2025-02-10', direction: 'withdrawal', amount_cents: 1, currency: 'USD' },
      { id: 'unrelated', account_id: 'private', flow_date: '2025-02-14', direction: 'deposit', amount_cents: 4, currency: 'USD' },
    ],
  };
  return {
    pages, from(name) {
      const filters = [];
      let cursor;
      let selected;
      let selectOptions;
      const query = {
        select: (fields, options) => { selected = fields; selectOptions = options; return query; },
        eq: (column, value) => { filters.push((row) => row[column] === value); return query; },
        lt: (column, value) => { filters.push((row) => row[column] < value); return query; },
        gt: (column, value) => { assert.equal(column, 'id'); cursor = value; return query; },
        order: (column) => { assert.equal(column, 'id'); return query; },
        limit: () => query,
        abortSignal: (signal) => { assert.ok(signal); return query; },
        single: async () => ({ data: ++accountReads === 2 && revoke ? { ...account, visibility: 'private' } : account }),
        overrideTypes: () => query,
        then(resolve) {
          const scoped = rows[name].filter((row) => filters.every((match) => match(row)));
          if (selectOptions?.head) {
            assert.equal(selectOptions.count, 'exact');
            return Promise.resolve({ data: null, count: scoped.length, error: null }).then(resolve);
          }
          if (name === 'account_balances') assert.equal(selected, 'id,date,balance_cents::text,balance_currency,investment_currency');
          pages.push([name, cursor]);
          const data = cursor && name === truncatedTable ? [] : scoped.filter((row) => !cursor || row.id > cursor).slice(0, 1);
          return Promise.resolve({ data }).then(resolve);
        },
      };
      return query;
    },
  };
}

test('return observations and the cash-flow journal use scoped keyset paging and reverify account access', async () => {
  const client = fixture();
  const signal = new AbortController().signal;
  const inputs = await fetchInvestmentReturnInputs(client, account, '2025-02-21', signal);
  assert.deepEqual(inputs.snapshots, [
    { date: '2025-02-20', balanceCents: Number.NaN, currency: null },
    { date: '2025-02-15', balanceCents: 801000, currency: 'CAD' },
    { date: '2025-02-01', balanceCents: 800000, currency: 'USD' },
  ]);
  assert.deepEqual(inputs.flows.map(({ id }) => id), ['e', 'd']);
  assert.deepEqual(client.pages.filter(([table]) => table === 'investment_cash_flows').map(([, cursor]) => cursor), [undefined, 'd', 'e']);
  await assert.rejects(fetchInvestmentReturnInputs(fixture({ revoke: true }), account, '2025-02-21', signal), /access or currency changed/);
});

test('a partial read cannot make a return period look fully documented', async () => {
  const signal = new AbortController().signal;
  for (const truncatedTable of ['account_balances', 'investment_cash_flows']) {
    const client = fixture({ truncatedTable });
    await assert.rejects(fetchInvestmentReturnInputs(client, account, '2025-02-21', signal), /balances or cash flows changed/);
  }
});
