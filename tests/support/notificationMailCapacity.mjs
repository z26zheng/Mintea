import { withLedgerFixture } from '../../scripts/local-ledger-fixture.mjs';

// Only for disposable databases with the capacity migration installed. Keep
// this separate from fixture defaults so ordinary and historical cases stay closed.
export const notificationMailCapacitySql = `
  update mintea_mail.send_capacity
    set approved_until = clock_timestamp() + interval '1 day',
        product_per_second = 100, product_24h = 10000, product_31d = 50000,
        optional_24h = 9000, optional_31d = 49000
    where singleton;
`;

export function withNotificationMailFixture(run, signal, { fixtureSql = '', ...options } = {}) {
  return withLedgerFixture(run, signal, { ...options, fixtureSql: notificationMailCapacitySql + fixtureSql });
}
