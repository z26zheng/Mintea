import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, home, owner, outsider, rows, scenario } from './support/household.mjs';

const guest = '03db0000-0000-4000-8000-000000000099';
const manualRequest = 'manual-family-audience-review';
const propertyRequest = 'property-family-audience-review';
const propertyDetails = { name: 'Family home', address_line: '123 Example St', city: 'Austin', state: 'TX',
  postal_code: '78701', currency: 'USD', visibility: 'family', value_cents: 50000123 };

test('Family account and property creates reject stale audiences and preserve exact retries', () => scenario(async (db) => {
  const audience = () => asUser(db, owner, async () => (await rows(db,
    'select membership_token from public.list_family_report_recipients($1)', [home]))
    .map(({ membership_token }) => membership_token).sort());
  const [{ default_currency: currency }] = await rows(db, 'select default_currency from public.households where id = $1', [home]);
  const manual = (readers, request = manualRequest, name = 'Family cash') => rows(db, `
    select id, current_balance_cents from public.create_manual_account_in_currency(
      $1,$2,$3,'depository',true,1500,$4,'family',$4,null,$5
    )`, [home, request, name, currency, readers]);
  const property = (readers, request = propertyRequest, details = propertyDetails) => rows(db,
    'select account, property from public.create_property_account($1,$2,$3,$4)', [home, request, details, readers]);
  const stale = await audience();

  await db.query('insert into auth.users (id, email) values ($1, $2)', [guest, 'guest@example.test']);
  await db.query('insert into public.profiles (id, household_id) values ($1, $2)', [guest, home]);
  const addGuest = () => db.query("insert into public.household_members (user_id, household_id, role) values ($1, $2, 'member')", [guest, home]);
  await addGuest();
  const reviewed = await audience();
  assert.equal(reviewed.length, stale.length + 1);
  await asUser(db, outsider, () => assert.rejects(manual(reviewed), { code: '42501' }));
  await asUser(db, owner, async () => {
    await assert.rejects(manual(stale), { code: '40001', message: /review who can see/i });
    await assert.rejects(property(stale), { code: '40001' });
    await assert.rejects(rows(db, `select public.create_manual_account($1,$2,'Old form','depository',true,1500,$3,'family')`,
      [home, manualRequest, currency]), { code: '40001' });
    await assert.rejects(rows(db, 'select public.create_property_account($1,$2,$3)', [home, propertyRequest, propertyDetails]), { code: '40001' });
    await assert.rejects(rows(db, 'select public.create_property_account_internal($1,$2,$3)', [home, propertyRequest, propertyDetails]), { code: '42501' });
  });
  assert.deepEqual(await asUser(db, guest, () => rows(db, "select id from public.accounts where name in ('Family cash', 'Family home')")), []);

  const [cash] = await asUser(db, owner, () => manual(reviewed));
  const [homeResult] = await asUser(db, owner, () => property(reviewed));
  await asUser(db, guest, async () => {
    assert.deepEqual(await rows(db, 'select current_balance_cents from public.accounts where id = $1', [cash.id]), [{ current_balance_cents: 1500 }]);
    assert.deepEqual(await rows(db, 'select address_line from public.property_details where account_id = $1', [homeResult.account.id]),
      [{ address_line: propertyDetails.address_line }]);
  });

  await db.query('delete from public.household_members where user_id = $1 and household_id = $2', [guest, home]);
  await addGuest();
  assert.equal((await audience()).length, reviewed.length);
  assert.notDeepEqual(await audience(), reviewed);
  await asUser(db, owner, async () => {
    await assert.rejects(manual(reviewed, 'new-manual-family-audience'), { code: '40001' });
    await assert.rejects(property(reviewed, 'new-property-family-audience'), { code: '40001' });
    assert.deepEqual(await manual(reviewed), [cash]);
    assert.equal((await property(reviewed))[0].account.id, homeResult.account.id);
    await assert.rejects(manual(reviewed, manualRequest, 'Different name'), { code: '23505' });
    await assert.rejects(property(reviewed, propertyRequest, { ...propertyDetails, value_cents: 123000 }), { code: '23505' });
  });
}));
