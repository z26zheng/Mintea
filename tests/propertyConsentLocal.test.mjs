import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { propertyBudgetFixtureSql } from '../scripts/local-ledger-property-budget.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';

const local = { skip: process.env.MINTEA_LOCAL_PROPERTY_CONSENT_WORKER !== '1', timeout: 180_000 };
const fixtureSql = `alter table auth.sessions add column if not exists not_after timestamptz;
  ${propertyBudgetFixtureSql}`;
const data = result => {
  assert.ifError(result.error);
  return result.data;
};

// Match the shared app's extensionless imports only while loading the actual clients.
async function propertyClients() {
  const core = new URL('../packages/core/src/', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(core) && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return {
      ...await import('../packages/core/src/db/property.ts'),
      ...await import('../packages/core/src/property/index.ts'),
    };
  } finally {
    hooks.deregister();
  }
}

test('shared property clients cannot grant monthly sharing implicitly or save a late bulk response after stop',
  local, async ({ signal }) => {
    const app = await propertyClients();
    await withLedgerFixture(async ({ client, service, edge, readers }) => {
      const { owner, member, outsider } = readers;
      const db = client(owner);
      const { household_id: householdId } = data(await db.from('profiles').select('household_id').eq('id', owner.id).single());
      const address = '12 Example Street, Austin, TX, 78701';
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      let calls = 0;
      let holdNext = false;
      const provider = async ({ url, method, headers }) => {
        assert.equal(method, 'GET');
        assert.equal(url.pathname, '/fixture/v1/avm/value');
        assert.equal(headers['x-api-key'], 'fictional-estimate-key');
        assert.deepEqual([...url.searchParams], [['address', address], ['bedrooms', '2']]);
        calls++;
        if (holdNext) {
          holdNext = false;
          started.resolve();
          await release.promise;
        }
        return { price: 300_000 + calls, priceRangeLow: 290_000, priceRangeHigh: 310_000 };
      };
      await withLedgerEdgeWorker({
        edge, readers, signal, provider, script: new URL('../scripts/local-property-consent-worker.mjs', import.meta.url),
        variables: {
          RENTCAST_API_KEY: 'fictional-estimate-key', MINTEA_PROPERTY_RENTCAST_ENABLED: 'true',
          MINTEA_PROPERTY_PHOTON_ENABLED: 'true', MINTEA_PROPERTY_CENSUS_ENABLED: 'true',
        },
      }, async ({ address: worker, bearer }) => {
        const api = createClient(new URL(worker).origin, 'synthetic-public-client', {
          global: { headers: { Authorization: bearer(owner) } },
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const preview = () => app.previewPropertyValue(api, { address, bedrooms: 2 }, signal);
        await assert.rejects(preview(), { status: 503, code: 'paused' });
        assert.equal(calls, 0);
        // Reservations close just before the next UTC billing month.
        const now = new Date();
        const remaining = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime();
        if (remaining < 60_000) await wait(remaining, undefined, { signal });
        data(await service.rpc('qa_set_property_budget_policy', {
          p_enabled: true, p_household_limit: 8, p_service_limit: 10,
        }));
        const estimate = await preview();
        assert.equal(estimate.priceCents, 30_000_100);

        // An older client passes monthly:true alongside a valid one-time
        // estimate on both create and refresh. Neither can manufacture consent.
        const created = await app.createProperty(db, {
          householdId, requestId: randomUUID(), name: 'Fictional house', visibility: 'private',
          addressLine: '12 Example Street', city: 'Austin', state: 'TX', postalCode: '78701', bedrooms: 2,
          estimatedValueCents: estimate.priceCents, estimate, monthly: true,
        }, signal);
        const accountId = created.account.id;
        const read = () => app.fetchProperty(db, accountId);
        const send = async (endpoint, body, reader = owner, status = 200) => {
          const response = await fetch(worker + endpoint, {
            method: 'POST', headers: { Authorization: bearer(reader), 'Content-Type': 'application/json' },
            body: JSON.stringify(body), signal,
          });
          assert.equal(response.headers.get('cache-control'), 'private, no-store');
          const result = await response.json();
          assert.equal(response.status, status, JSON.stringify(result));
          return result;
        };
        const action = (body, reader, status) => send('property-value', { accountId, ...body }, reader, status);
        const held = (body, reader, status) => send('property-value-held', body, reader, status);
        const review = { action: 'review-monthly-estimates' };
        const grant = snapshot => ({
          action: 'allow-monthly-estimates', requestId: randomUUID(),
          version: snapshot.disclosure.version, expectedRevision: snapshot.revision,
        });
        assert.equal(created.property.rentcast_consent_at, null);
        const original = await action(review);
        assert.equal(original.activeGrantId, null);
        assert.equal(original.disclosure.purpose, 'monthly-property-estimates');
        assert.equal(original.disclosure.provider, 'RentCast');
        assert.ok(!JSON.stringify(original).includes('Example Street'));
        const refreshed = await app.refreshPropertyValue(api, {
          accountId, expectedRevision: (await read()).updated_at, monthly: true,
        }, signal);
        assert.equal(refreshed.refreshed, 1);
        assert.equal((await read()).last_valuation_cents, 30_000_200);
        assert.equal((await read()).rentcast_consent_at, null);
        assert.equal((await action(review)).activeGrantId, null);
        await action(grant(original), owner, 409);
        for (const reader of [member, outsider]) await action(review, reader, 409);

        const scope = { p_account_id: accountId };
        data(await service.rpc('qa_expire_property_estimate_request', scope));
        data(await service.rpc('qa_age_property_estimate', scope));
        const bulk = () => app.refreshPropertyValue(api, undefined, signal);
        assert.equal((await bulk()).refreshed, 0);
        assert.equal(calls, 2);
        const approved = grant(await action(review));
        await action({ ...approved, ownerId: member.id }, owner, 400);
        await action({ ...approved, version: 'rentcast-monthly-us-archived' }, owner, 409);
        await action(approved, member, 409);
        const receipt = await action(approved);
        assert.equal(receipt.status, 'granted');
        assert.equal(receipt.grantId, approved.requestId);
        assert.deepEqual(await action(approved), receipt);
        assert.equal((await action(review)).activeGrantId, receipt.grantId);
        assert.ok((await read()).rentcast_consent_at);

        // Enabled pilot secrets, an active grant and legacy requests cannot
        // send anything through the route installed for the market review.
        const beforeHold = await read();
        for (const body of [
          {}, { address, providerConsent: true }, { accountId, monthly: true },
          { accountId, providerConsent: true, expectedRevision: beforeHold.updated_at, monthly: true },
          { accountId, ...grant(await action(review)) },
        ]) assert.equal((await held(body, owner, 503)).code, 'paused');
        for (const body of [{ query: address }, { query: address, providerConsent: true }]) {
          const response = await send('address-search', body, owner, 503);
          assert.match(response.error, /Enter the address manually/);
          assert.ok(!response.error.includes(address));
        }
        assert.equal((await held({ accountId, ...review })).activeGrantId, receipt.grantId);
        await held({ accountId, ...review }, member, 409);
        assert.deepEqual(await read(), beforeHold);
        assert.equal(calls, 2);

        // Prove the existing app's independent stop wins against a response
        // already in flight. A new dispatch must not follow the withdrawal.
        holdNext = true;
        const pending = bulk();
        try {
          await Promise.race([started.promise, pending.then(() => assert.fail('Expected a held provider request'))]);
          await app.disablePropertyAutoValuation(db, { householdId, accountId });
        } finally {
          release.resolve();
        }
        const late = await pending;
        assert.equal(late.refreshed, 0);
        assert.equal(late.failed, 1);
        assert.match(late.errors[0].message, /property changed/i);
        const stopped = await read();
        assert.equal(stopped.rentcast_consent_at, null);
        assert.equal(stopped.last_valuation_cents, 30_000_200);
        assert.equal(stopped.valuation_error, null);
        assert.equal((await action(approved)).status, 'withdrawn');
        data(await service.rpc('qa_expire_property_estimate_request', scope));
        assert.equal((await bulk()).refreshed, 0);
        assert.equal(calls, 3);

        // Explicit one-time use still works after withdrawal, without
        // reviving a monthly grant or requiring a new monthly review.
        const once = await app.refreshPropertyValue(api, {
          accountId, expectedRevision: stopped.updated_at, monthly: false,
        }, signal);
        assert.equal(once.refreshed, 1);
        assert.equal((await read()).last_valuation_cents, 30_000_400);
        assert.equal((await action(review)).activeGrantId, null);

        const replacement = await action(grant(await action(review)));
        const stop = { action: 'stop-monthly-estimates', grantId: replacement.grantId };
        await action(stop, outsider, 409);
        assert.equal((await action({ ...stop, grantId: receipt.grantId })).status, 'withdrawn');
        assert.equal((await action(review)).activeGrantId, replacement.grantId);
        // Withdrawal and manual entry must remain possible while paused.
        data(await service.rpc('qa_set_property_budget_policy', {
          p_enabled: false, p_household_limit: 8, p_service_limit: 10,
        }));
        const withdrawn = await held({ accountId, ...stop });
        assert.equal(withdrawn.status, 'withdrawn');
        assert.deepEqual(await held({ accountId, ...stop }), withdrawn);
        const finalGrant = await action(grant(await action(review)));
        await app.setPropertyValue(db, {
          householdId, accountId, expectedUpdatedAt: finalGrant.revision, valueCents: 31_000_000,
        });
        assert.equal((await action(review)).activeGrantId, null);
        const manual = await read();
        assert.equal(manual.valuation_source, 'manual');
        assert.equal(manual.last_valuation_cents, 31_000_000);
        assert.equal(calls, 4);
        const usage = data(await service.rpc('qa_property_budget_usage', { p_household_id: householdId }));
        assert.equal(usage.household, calls);
        assert.equal(usage.service, calls);
      });
    }, signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
  });
