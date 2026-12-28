import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { shareOptions } from '../apps/mintea/lib/filePolicy.ts';
import { guideResults, guideTopic } from '../apps/mintea/lib/guideTopics.ts';
import { calendarDraft, mountPlanner } from './support/cardActivityPlanner.mjs';

const plan = 'Plan free reminders';
const share = 'Save or share reminders';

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
    assert.equal(files[0].contents.match(/SUMMARY:Personal check-in/g).length, 4);
    assert.match(files[0].contents, /DTSTART;VALUE=DATE:20280529/);
    assert.doesNotMatch(files[0].contents, /issuer|credit|fee|charge|card|autopay|VALARM/i);
  });
}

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
  assert.match(answer, /Import the calendar file once/);
  assert.match(answer, /online calendar may sync the dates and titles to its provider/);
  assert.match(answer, /calendar provider controls sharing, storage and alerts after import/);
  assert.equal(topic.command, 'credit');
});
