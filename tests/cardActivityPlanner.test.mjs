import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { shareOptions } from '../apps/mintea/lib/filePolicy.ts';
import { guideResults, guideTopic } from '../apps/mintea/lib/guideTopics.ts';
import { personalCheckInCalendar } from '../apps/mintea/lib/creditCheckInCalendar.ts';
import { verifyPrivateCheckIns } from './support/privateCheckInCalendar.mjs';
import { calendarDraft, mountPlanner } from './support/cardActivityPlanner.mjs';

const plan = 'Plan free reminders';
const share = 'Save or share reminders';
const download = 'Download reminders';

function eventIds(contents) {
  const events = contents.matchAll(/UID:([-0-9a-f]+)\r\nDTSTAMP:[^\r]+\r\nDTSTART;VALUE=DATE:(\d{8})/g);
  return new Map(Array.from(events, ([, id, day]) => [day, id]));
}

test('calendar privacy checks accept hexadecimal IDs but reject changed titles and extra fields', () => {
  const uid = '00000000-0000-4000-8000-00000000feee';
  const file = personalCheckInCalendar([{ day: '2028-02-29', uid }], '2028-01-24', new Date('2028-01-24T18:00:00Z'));
  const verify = contents => verifyPrivateCheckIns(contents, ['20280229']);
  verify(file);
  for (const invalid of [
    file.replace(uid, uid + '@issuer.example'),
    file.replace('Personal check-in', 'Credit card fee'),
    file.replace('END:VEVENT', 'DESCRIPTION:Private note\r\nEND:VEVENT'),
    file.replace('CLASS:PRIVATE', 'CLASS:PUBLIC'),
  ]) assert.throws(() => verify(invalid), assert.AssertionError);
});

for (const platform of ['ios', 'android']) {
  test(platform + ' retains the reviewed calendar through chooser dismissal and reuses its event IDs', async t => {
    const draftState = calendarDraft();
    const chooser = Promise.withResolvers();
    const files = [];
    const options = { platform, draftState, async saveTextFile(name, contents, mime, ready, _verify, handoff) {
      assert.ok(ready());
      handoff.onHandoff();
      files.push({ name, contents, policy: shareOptions(name, mime), signal: handoff.signal });
      await chooser.promise;
      // The OS uses the same successful resolution for a dismissed chooser.
      return true;
    } };
    const before = mountPlanner(t, options);
    await before.press(plan);
    before.field().onChange('2028-02-29');
    await before.press(share);
    before.appState('background');
    before.unmount();
    assert.equal(files[0].signal.aborted, false);

    const resumed = mountPlanner(t, options);
    assert.equal(resumed.field().value, '2028-02-29');
    assert.equal(resumed.button(share).disabled, true);
    assert.equal(resumed.hasText(/If you saved a copy/), false);
    chooser.resolve();
    await nextTurn();
    assert.ok(resumed.hasText(/If you saved a copy/));
    await resumed.press(share);
    assert.equal(files.length, 2);
    assert.equal(files[0].name, 'mintea-personal-check-ins.ics');
    assert.equal(files[0].policy.UTI, 'com.apple.ical.ics');
    assert.equal(files[1].contents, files[0].contents);
    verifyPrivateCheckIns(files[0].contents, ['20280229', '20280529', '20280829', '20281129']);
  });
}

test('the preview groups years and keeps full dates available for readers on all clients', async t => {
  for (const platform of ['web', 'ios', 'android']) {
    const planner = mountPlanner(t, { platform });
    await planner.press(plan);
    planner.field().onChange('2028-12-31');
    assert.ok(planner.hasText(/^2028$/));
    assert.ok(planner.hasText(/^2029$/));
    assert.equal(planner.match(props => props.accessibilityLabel === 'December 31, 2028').children, 'Dec 31');
    assert.equal(planner.match(props => props.accessibilityLabel === 'March 31, 2029').children, 'Mar 31');
    assert.equal(planner.match(props => props.accessibilityLabel === 'June 30, 2029').children, 'Jun 30');
    planner.field().onChange('2028-02-30');
    assert.equal(planner.hasText(/^2029$/), false);
    assert.equal(planner.match(props => props.accessibilityLabel === 'December 31, 2028'), undefined);
    planner.unmount();
  }
});

test('overlapping dates keep their event IDs after changing frequency and switching back', async t => {
  const calendars = [];
  const options = { platform: 'web', async saveTextFile(_name, contents, _mime, ready, _verify, handoff) {
    assert.ok(ready());
    handoff.onHandoff();
    calendars.push(eventIds(contents));
    return true;
  } };
  const planner = mountPlanner(t, options);
  await planner.press(plan);
  assert.ok(planner.hasText(/Mintea sends no notifications.*import the file once and choose alerts there/));
  assert.ok(planner.hasText(/Changes here leave imported events in place/));
  planner.field().onChange('2028-02-29');
  await planner.press(download);
  assert.equal(planner.frequencyKey('ArrowLeft'), true);
  await planner.press(download);
  assert.equal(planner.frequencyKey('ArrowRight'), true);
  await planner.press(download);

  const [quarterly, monthly, quarterlyAgain] = calendars;
  assert.equal(quarterly.size, 4);
  assert.equal(monthly.size, 12);
  for (const [day, id] of quarterly) assert.equal(monthly.get(day), id);
  assert.deepEqual(quarterlyAgain, quarterly);

  planner.unmount();
  const newVisit = mountPlanner(t, options);
  await newVisit.press(plan);
  newVisit.field().onChange('2028-02-29');
  await newVisit.press(download);
  assert.deepEqual([...calendars[3].keys()], [...quarterly.keys()]);
  for (const [day, id] of quarterly) assert.notEqual(calendars[3].get(day), id);
});

test('a failed native preparation offers a web download even if no share sheet opens', async t => {
  const planner = mountPlanner(t, { platform: 'ios', async saveTextFile() {
    throw new Error('Sharing unavailable.');
  } });
  await planner.press(plan);
  await planner.press(share);
  assert.ok(planner.hasText(/Couldn’t prepare the calendar file.*Check available storage.*download it from Mintea on the web/));
  assert.equal(planner.hasText(/share sheet/), false);
  assert.equal(planner.button(share).disabled, false);
});

test('a failed chooser reports the result after native resume and permits an exact retry', async t => {
  const draftState = calendarDraft();
  const chooser = Promise.withResolvers();
  const files = [];
  const options = { platform: 'android', draftState, async saveTextFile(_name, contents, _mime, ready, _verify, handoff) {
    assert.ok(ready());
    handoff.onHandoff();
    files.push(contents);
    if (files.length === 1) await chooser.promise;
    return true;
  } };
  const before = mountPlanner(t, options);
  await before.press(plan);
  await before.press(share);
  before.appState('background');
  before.unmount();
  const resumed = mountPlanner(t, options);
  assert.equal(resumed.button(share).disabled, true);
  chooser.reject(new Error('System share failed'));
  await nextTurn();
  assert.ok(resumed.hasText(/Couldn’t share the calendar file/));
  assert.equal(resumed.hasText(/If you saved a copy/), false);
  await resumed.press(share);
  assert.equal(files[1], files[0]);
  assert.ok(resumed.hasText(/If you saved a copy/));
});

test('a chooser result arriving after navigation cannot restore a discarded preview', async t => {
  const draftState = calendarDraft();
  const chooser = Promise.withResolvers();
  const options = { platform: 'ios', draftState, async saveTextFile(_name, _contents, _mime, ready, _verify, handoff) {
    assert.ok(ready());
    handoff.onHandoff();
    await chooser.promise;
    return true;
  } };
  const before = mountPlanner(t, options);
  await before.press(plan);
  await before.press(share);
  before.unmount();
  draftState[1](null);
  const newVisit = mountPlanner(t, options);
  await newVisit.press(plan);
  newVisit.field().onChange('2028-02-15');
  chooser.reject(new Error('Late chooser failure'));
  await nextTurn();
  assert.equal(newVisit.field().value, '2028-02-15');
  assert.equal(newVisit.hasText(/Couldn’t share the calendar file/), false);
});

test('backgrounding or losing the current visit retires an unfinished native handoff', async t => {
  let current = true;
  let preparing;
  let signal;
  let opened = 0;
  const planner = mountPlanner(t, { platform: 'ios', prepareHandoff: () => () => current,
    async saveTextFile(_name, _contents, _mime, ready, _verify, handoff) {
      signal = handoff.signal;
      await preparing.promise;
      if (!ready() || signal.aborted) return false;
      handoff.onHandoff();
      opened++;
      return true;
    },
  });
  await planner.press(plan);
  for (const cause of ['background', 'visit']) {
    preparing = Promise.withResolvers();
    await planner.press(share);
    if (cause === 'background') {
      planner.appState('background');
      planner.appState('active');
      assert.equal(signal.aborted, true);
    } else current = false;
    preparing.resolve();
    await nextTurn();
    current = true;
    assert.equal(opened, 0);
  }
});

for (const platform of ['web', 'ios', 'android']) {
  test(platform + ' reconnects an interrupted preparation without releasing an open chooser', async t => {
    const action = platform === 'web' ? download : share;
    const interrupted = Promise.withResolvers();
    const handedOff = Promise.withResolvers();
    const attempts = [];
    const planner = mountPlanner(t, { platform, async saveTextFile(_name, text, _mime, ready, _verify, handoff) {
      attempts.push({ text, signal: handoff.signal });
      if (attempts.length === 1) await interrupted.promise;
      if (!ready()) return false;
      handoff.onHandoff();
      await handedOff.promise;
      return true;
    } });
    await planner.press(plan);
    planner.field().onChange('2028-02-29');
    await planner.press(action);
    assert.equal(planner.button(action).disabled, true);
    planner.cover();
    assert.equal(attempts[0].signal.aborted, true);
    assert.equal(planner.field().value, '2028-02-29');
    assert.equal(planner.field().editable, true);
    assert.equal(planner.button('Close planner').disabled, false);
    await planner.press(action);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].text, attempts[0].text);

    interrupted.resolve();
    await nextTurn();
    assert.equal(planner.status().children, '');
    planner.cover();
    assert.equal(attempts[1].signal.aborted, false);
    assert.equal(planner.button(action).disabled, true);
    assert.equal(planner.button('Close planner').disabled, true);
    assert.equal(planner.field().editable, false);
    handedOff.resolve();
    await nextTurn();
    assert.match(planner.status().children, platform === 'web' ? /Download started/ : /If you saved a copy/);
    assert.equal(planner.button(action).disabled, false);
    await planner.press('Close planner');
    assert.equal(planner.field(), undefined);
  });
}

test('a device day change expires the first date before saving', async t => {
  let today = '2028-01-24';
  let attempts = 0;
  const planner = mountPlanner(t, { platform: 'web', today: () => today,
    async saveTextFile(_name, _contents, _mime, ready, _verify, handoff) {
      attempts++;
      assert.ok(ready());
      handoff.onHandoff();
      return true;
    },
  });
  await planner.press(plan);
  planner.field().onChange('2028-01-25');
  const oldPress = planner.button('Download reminders').onPress;
  today = '2028-01-25';
  oldPress();
  assert.equal(attempts, 0);
  assert.equal(planner.field().min, '2028-01-26');
  assert.match(planner.field().error, /after today/);
  assert.equal(planner.button('Download reminders').disabled, true);
  planner.field().onChange('2028-01-26');
  await planner.press('Download reminders');
  assert.equal(attempts, 1);
  assert.ok(planner.hasText(/Download started/));
});

test('Help explains free check-ins, calendar visibility and how to open the file', () => {
  const topic = guideTopic('help', 'card-check-ins');
  for (const query of ['card check-ins', 'card reminders', 'card reminder calendar', 'plan free reminders']) {
    for (const bankActivity of [false, true]) assert.equal(guideResults('help', query, bankActivity)[0], topic);
  }
  const answer = topic.paragraphs.join(' ');
  assert.match(answer, /Planning is free and Mintea makes no charges or payments/);
  assert.match(answer, /Preview one year of dates/);
  assert.match(answer, /Mintea sends no notifications.*change imported dates in your calendar/);
  assert.match(answer, /Import the calendar file once/);
  assert.match(answer, /online calendar may sync the dates and titles to its provider/);
  assert.match(answer, /calendar provider controls sharing, storage and alerts after import/);
  assert.equal(topic.command, 'credit');
});
