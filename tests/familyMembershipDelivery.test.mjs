import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, home, member, otherHome, outsider, rows, scenario } from './support/household.mjs';

test('distinct Family membership cycles at the same timestamp keep their history and only the latest event eligible', () => scenario(async db => {
  await db.query(`
    insert into public.notification_preferences (user_id,notification_kind,in_app_enabled,email_enabled)
    values ($1,'family-membership',true,true)
    on conflict (user_id,notification_kind) do update set in_app_enabled = true,email_enabled = true
  `, [member]);
  const previous = new Set((await rows(db, `
    select id from public.notifications where recipient_user_id=$1 and household_id=$2
  `, [member, home])).map(({ id }) => id));
  const readEvents = async connection => (await rows(connection, `
    select n.id,n.notification_key,n.payload,d.status,
      mintea_mail.alert_source_at(n.id,n.version,$1,$2,true,clock_timestamp(),true) as email,
      mintea_mail.alert_source_at(n.id,n.version,$1,$2,true,clock_timestamp(),false) as push
    from public.notifications n join public.notification_deliveries d on d.notification_id=n.id
    where n.recipient_user_id=$1 and n.household_id=$2 and d.channel='email'
      and n.notification_kind='family-membership'
  `, [member, home])).filter(({ id }) => !previous.has(id));

  const history = await db.transaction(async tx => {
    await tx.query('delete from public.household_members where user_id=$1 and household_id=$2', [outsider, otherHome]);
    await tx.query('update public.profiles set household_id=$2 where id=$1', [outsider, home]);
    const join = async () => (await rows(tx, `
      insert into public.household_members (user_id,household_id,role) values ($1,$2,'member')
      returning created_at::text,membership_token
    `, [outsider, home]))[0];
    const leave = () => tx.query('delete from public.household_members where user_id=$1 and household_id=$2', [outsider, home]);
    const firstMembership = await join();
    const [firstJoin] = await readEvents(tx);
    assert.match(firstJoin.notification_key, /^event:family-member-joined:/);
    assert.deepEqual([firstJoin.email, firstJoin.push], ['ready', 'ready']);
    await leave();
    const firstDeparture = (await readEvents(tx)).find(event => event.id !== firstJoin.id);
    assert.match(firstDeparture.notification_key, /^event:family-member-left:/);

    const secondMembership = await join();
    assert.equal(secondMembership.created_at, firstMembership.created_at);
    assert.notEqual(secondMembership.membership_token, firstMembership.membership_token);
    const reopened = await readEvents(tx);
    assert.equal(reopened.length, 3);
    const secondJoin = reopened.find(event => event.id !== firstJoin.id && event.id !== firstDeparture.id);
    assert.match(secondJoin.notification_key, /^event:family-member-joined:/);
    assert.deepEqual([secondJoin.email, secondJoin.push], ['ready', 'ready']);

    await leave();
    const final = await readEvents(tx);
    assert.equal(final.length, 4, 'each membership cycle records its distinct join and departure');
    assert.equal(new Set(final.map(({ notification_key }) => notification_key)).size, 4);
    for (const event of reopened.filter(({ id }) => id !== secondJoin.id)) {
      assert.deepEqual([event.status, event.email, event.push], ['suppressed', 'suppressed', 'suppressed']);
    }
    const secondDeparture = final.find(event => !reopened.some(previousEvent => previousEvent.id === event.id));
    assert.match(secondDeparture.notification_key, /^event:family-member-left:/);
    assert.equal(secondDeparture.payload.member_user_id, outsider);
    assert.deepEqual([secondDeparture.status, secondDeparture.email, secondDeparture.push], ['pending', 'ready', 'ready']);
    for (const event of final.filter(({ id }) => id !== secondDeparture.id)) {
      assert.deepEqual([event.status, event.email, event.push], ['suppressed', 'suppressed', 'suppressed']);
    }
    return final.map(({ id }) => id).sort();
  });

  const inbox = await asUser(db, member, () => rows(db, `
    select id from public.notifications where id=any($1::uuid[]) and resolved_at is null order by id
  `, [history]));
  assert.deepEqual(inbox.map(({ id }) => id), history);
}));
