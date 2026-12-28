// Disposable loopback fixture only. Project the original payer's committed
// checkout. No charge fingerprints, provider IDs or addresses leave SQL.
import assert from 'node:assert/strict';
import { billingPolicy } from '../../scripts/financial-notices/billing.mjs';

export const noticeLedgerSql = `
  create function public.qa_billing_notice(p_household uuid, p_reader uuid, p_source text)
  returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('status', s.status, 'cadence', s.cadence, 'closed', s.provider_closed,
      'period', case when s.source = 'stripe' and (s.stripe_payment_term->>'charge') ~ '^[a-f0-9]{64}$'
        then (s.stripe_payment_term->>'start')::numeric
        when s.store_transaction is not null then extract(epoch from s.store_period_start) end,
      'next', s.store_next_cadence, 'signal', s.store_signal)
    from mintea_billing.subscriptions s
    join mintea_billing.checkouts c on c.id = s.checkout_id and c.subject_id = s.subject_id and c.source = s.source
    join mintea_billing.subjects b on b.id = c.subject_id and b.household_id = c.household_id
    join public.household_members m on m.user_id = b.payer_id and m.household_id = c.household_id
      and m.membership_token = c.membership_token
    where s.environment = 'production' and s.source = p_source and c.released_at is null
      and c.resolved_at is not null and c.household_id = p_household and b.payer_id = p_reader;
  $$;
  revoke all on function public.qa_billing_notice(uuid,uuid,text) from public, anon, authenticated, service_role;
  grant execute on function public.qa_billing_notice(uuid,uuid,text) to service_role;
`;

// Each fixture has a distinct transaction per verified period. Adjustments
// are supplied separately from the provider, never inferred from status.
export function captureNotices(service, source, household, payer, member) {
  const states = [];
  const periods = new Map();
  async function read(reader) {
    const { data, error } = await service.rpc('qa_billing_notice', {
      p_household: household, p_reader: reader.id, p_source: source,
    });
    assert.ifError(error);
    return data;
  }
  return async (fact = null, adjustment = null) => {
    assert.equal(await read(member), null);
    const row = await read(payer);
    if (fact === null) assert.equal(row, null);
    else {
      assert.ok(row);
      const { period, next, signal, ...status } = row;
      assert.ok(Number.isFinite(period));
      if (!periods.has(period)) periods.set(period, periods.size + 1);
      if (fact === 'change_scheduled' || fact === 'change_pending') {
        assert.equal(next, row.cadence === 'monthly' ? 'annual' : 'monthly');
      }
      if (fact === 'refund_reversed') assert.equal(signal, 'reversal');
      states.push({ ...status, charge: periods.get(period), fact, adjustment });
    }
    return states.length ? billingPolicy(source).derive(states).map(item => item.kind) : [];
  };
}
