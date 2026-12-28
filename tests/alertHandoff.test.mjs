import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { cash, home, owner, rows, scenario } from './support/household.mjs';
import { notificationMailCapacitySql } from './support/notificationMailCapacity.mjs';

test('a refund posted during address lookup spares the email slot for a still-active budget alert', () =>
  scenario(async db => {
    await db.exec(notificationMailCapacitySql);
    const group = randomUUID();
    const categories = [randomUUID(), randomUUID()];
    await db.query("update public.households set timezone = 'UTC' where id = $1", [home]);
    await db.query("insert into public.category_groups (id, household_id, name, type) values ($1, $2, 'Expenses', 'expense')", [group, home]);
    await db.query(`insert into public.notification_preferences (user_id, notification_kind, in_app_enabled, email_enabled)
      values ($1, 'budget', false, true)`, [owner]);
    const post = (category, amount) => db.query(`insert into public.transactions
      (household_id, account_id, date, amount_cents, description, currency, category_id)
      values ($1, $2, (now() at time zone 'UTC')::date, $3, 'Fictional expense or refund', 'USD', $4)`,
    [home, cash, amount, category]);

    for (const [index, category] of categories.entries()) {
      await db.query('insert into public.categories (id, household_id, group_id, name) values ($1, $2, $3, $4)',
        [category, home, group, 'Budget category ' + index]);
      await db.query(`insert into public.budget_category_plans (household_id, category_id, month, planned_cents)
        values ($1, $2, date_trunc('month', now() at time zone 'UTC')::date, 1000)`, [home, category]);
      await post(category, -1500);
    }

    const refresh = async () => (await rows(db,
      'select upserted, resolved from public.refresh_budget_notifications($1,$2)', [home, owner]))[0];
    assert.deepEqual(await refresh(), { upserted: 2, resolved: 0 });
    const [{ queue }] = await rows(db, 'select public.notification_email_page($1,$2) as queue', [owner, home]);
    assert.equal(queue.length, 2);
    const [{ category }] = await rows(db, `select n.payload->>'category_id' as category
      from public.notifications n join public.notification_deliveries d on d.notification_id = n.id
      where d.id = $1`, [queue[0].id]);
    // The selected category comes back under budget while the worker looks up the address.
    await post(category, 750);

    const begin = async (job, attempt = 1) => (await rows(db,
      'select mintea_mail.begin_notification_email_handoff($1,$2,$3,1,$4,$5,$6,$7) as decision',
      [job.id, owner, home, attempt, 'owner@example.test', 'a'.repeat(64), 'b'.repeat(64)]))[0].decision;
    assert.equal(await begin(queue[0]), 'suppressed');
    assert.deepEqual(await rows(db, 'select * from mintea_mail.handoffs'), []);
    assert.deepEqual(await rows(db, 'select * from mintea_mail.send_counts'), []);
    assert.equal(await begin(queue[1]), 'ready');

    const receipt = async () => (await rows(db, `select h.first_at::text, h.last_at::text,
        h.last_at = c.recent[cardinality(c.recent)] as capacity_time_matches,
        exists (select 1 from mintea_mail.send_counts sums
          where sums.bucket = date_bin('1 hour', h.last_at, timestamptz 'epoch')) as capacity_hour_matches
      from mintea_mail.handoffs h cross join mintea_mail.send_capacity c`))[0];
    const first = await receipt();
    assert.equal(first.first_at, first.last_at);
    assert.equal(first.capacity_time_matches, true);
    assert.equal(first.capacity_hour_matches, true);
    await db.query("update public.notification_deliveries set status = 'failed' where id = $1", [queue[1].id]);
    assert.equal(await begin(queue[1], 2), 'ready');
    const retry = await receipt();
    assert.notEqual(retry.last_at, first.last_at);
    assert.deepEqual(retry, { ...first, last_at: retry.last_at });

    assert.deepEqual(await refresh(), { upserted: 1, resolved: 1 });
  }));
