import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import * as desk from '../apps/mintea/lib/assistedBillDesk.ts';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';

const source = (name) => readFileSync(new URL(`../apps/mintea/${name}`, import.meta.url), 'utf8');
const now = Date.parse('2026-12-22T20:00:00Z');
const item = {
  id: 'case-key', revision: 2, kind: 'negotiate', currency: 'CAD', reference: 'MT-SYNTHETIC', status: 'working',
  assigned_until: '2026-12-22T21:00:00Z', expires_at: '2026-12-23T20:00:00Z', contacted: false,
  provider: { id: 'isp-ca', name: 'Example ISP', market: 'Canada', channel: 'online', url: 'https://support.example.test' },
};
const snapshot = { intake_enabled: true, available_until: '2026-12-22T22:00:00Z', queue: [], assigned: [item] };
const check = {
  case_id: item.id, revision: item.revision, kind: item.kind, provider: item.provider,
  reference: item.reference, checked_until: '2026-12-22T20:05:00Z',
};
const empty = () => {};
const quoteInput = {
  monthly: '35.00', intro: '25,00', introMonths: '3', setup: '10', exit: '20', commitment: '12', expiry: '2027-01-02',
  renewal: 'month_to_month', service: 'same',
};

function deskUi(name, { platform = 'web', width = 1024, fontScale = 1 } = {}) {
  const slots = [];
  let cursor = 0;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: { useState(initial) {
      const position = cursor++;
      if (!(position in slots)) slots[position] = initial;
      return [slots[position], (value) => { slots[position] = typeof value === 'function' ? value(slots[position]) : value; }];
    } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View',
      useWindowDimensions: () => ({ width, fontScale }) },
    '@mintea/core': { addBillDays, isValidIsoDate },
    '../AssistedBillHistory': { AssistedBillOffer: 'AssistedBillOffer' },
    '../BillDateInput': { BillDateInput: 'BillDateInput' },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../ui': { Button: 'Button', DecorativeIcon: 'DecorativeIcon', ErrorNotice: 'ErrorNotice', Field: 'Field' },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/assistedBillDesk': desk,
    '../../lib/choiceKeyboard': { moveInlineRadio },
    './DeskQuoteForm': { DeskCheck: 'DeskCheck', DeskChoice: 'DeskChoice', DeskQuoteForm: 'DeskQuoteForm' },
  };
  const file = name === 'DeskChoice' ? 'DeskQuoteForm' : name;
  const { outputText } = ts.transpileModule(source(`components/serviceDesk/${file}.tsx`), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((module) => {
    assert.ok(Object.hasOwn(modules, module), module);
    return modules[module];
  }, exports);
  function screen(props) {
    cursor = 0;
    const elements = [];
    const texts = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string' || typeof element === 'number') { texts.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports[name](props));
    return {
      text: texts.join(' '),
      tags: elements,
      get: (tag, label) => elements.find((element) =>
        element.type === tag && (label === undefined || element.props.label === label))?.props,
    };
  }
  return { screen, exports };
}

test('contact permission is exact and expires on the earliest scope deadline', () => {
  assert.equal(desk.deskCanContact(check, item, snapshot, now), true);
  assert.equal(desk.deskCanContact(check, item, snapshot, now + 5 * 60_000), false);
  assert.equal(desk.deskCanContact(check, { ...item, revision: item.revision + 1 }, snapshot, now), false);
  assert.equal(desk.deskCanContact(check, { ...item, reference: 'MT-different' }, snapshot, now), false);
  assert.equal(desk.deskCanContact(check, item, { ...snapshot, intake_enabled: false }, now), false);
  assert.equal(desk.deskCanContact(check, item, { ...snapshot, assigned: [] }, now), false);
  assert.equal(desk.deskCanWork(item, { ...snapshot, available_until: '2026-12-22T19:00:00Z' }, now), false);
});

test('handoff reveals a selectable provider channel and reference only after explicit approval and a current server check', async () => {
  let verifications = 0;
  const { screen } = deskUi('DeskRequestDialog');
  const props = { task: 'check-contact', item, snapshot, now, busy: false, error: '', close: empty, save: empty,
    verify: async () => { verifications++; return check; } };
  const getScreen = () => screen(props);
  assert.doesNotMatch(getScreen().text, /MT-SYNTHETIC|support\.example\.test/);
  getScreen().get('Button', 'Check permission now').onPress();
  assert.equal(verifications, 0);
  getScreen().get('DeskCheck').onChange(true);
  getScreen().get('Button', 'Check permission now').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(getScreen().text, /Current owner permission verified/);
  assert.match(getScreen().text, /MT-SYNTHETIC/);
  assert.match(getScreen().text, /support\.example\.test/);
  assert.equal(getScreen().tags.some(({ props }) => props.href || props.accessibilityRole === 'link'), false);
  props.now += 5 * 60_000;
  assert.doesNotMatch(getScreen().text, /MT-SYNTHETIC|support\.example\.test/);
  assert.match(getScreen().get('ErrorNotice').message, /expired/);
});

test('quote payload accepts bounded all-in terms and rejects incomplete, inconsistent and arbitrary inputs', () => {
  const { exports } = deskUi('DeskQuoteForm');
  const review = '2026-12-22';
  assert.deepEqual(exports.readDeskQuote(quoteInput, review), {
    monthly_cents: 3500, intro_cents: 2500, intro_months: 3, setup_cents: 1000, exit_cents: 2000,
    commitment_months: 12, expires_on: '2027-01-02', renewal: 'month_to_month', service: 'same', verified_terms: true,
  });
  for (const invalid of [
    { monthly: 'credit card identifier' }, { setup: '' }, { exit: '-1' }, { commitment: '0' }, { intro: '45' },
    { intro: '', introMonths: '3' }, { commitment: '12.5' }, { commitment: '37' }, { expiry: '2099-01-01' },
    { renewal: 'ends', commitment: '2' }, { monthly: '30,000' }, { service: '' },
  ]) assert.equal(exports.readDeskQuote({ ...quoteInput, ...invalid }, review), null, JSON.stringify(invalid));
});

test('owner handoff and staff contact remain explicit actions and unsupported outcomes use structured reasons', () => {
  const make = (task, fixture = item) => {
    const calls = [];
    const { screen } = deskUi('DeskRequestDialog');
    return { calls, render: () => screen({ task, item: fixture, snapshot, now, busy: false, error: '', close: empty,
      save: (payload) => calls.push(payload) }) };
  };
  const contact = make('record-contact');
  contact.render().get('Button', 'Record provider contact').onPress();
  assert.deepEqual(contact.calls, []);
  contact.render().get('DeskCheck').onChange(true);
  contact.render().get('Button', 'Record provider contact').onPress();
  assert.deepEqual(contact.calls, [{ action: 'provider_contacted' }]);
  const cancel = make('cancel', { ...item, kind: 'cancel' });
  cancel.render().get('DeskCheck').onChange(true);
  cancel.render().get('Button', 'Publish cancellation steps').onPress();
  assert.deepEqual(cancel.calls, [{ action: 'cancellation_steps', result: { next_step: 'cancel_online' } }]);
  const limit = make('unavailable', { ...item, kind: 'cancel' });
  assert.equal(limit.render().get('DeskChoice').options.some(({ value }) => value === 'no_eligible_offer'), false);
  limit.render().get('DeskChoice').onChange('owner_required');
  limit.render().get('Button', 'Publish limitation').onPress();
  assert.deepEqual(limit.calls, [{ action: 'unavailable', result: { reason: 'owner_required' } }]);
});

test('the route and discovery entry use guarded access, foreground-only workspace state, and shared focus restoration', () => {
  const route = source('app/service-desk.tsx');
  const layout = source('app/_layout.tsx');
  const settings = source('components/settings/SettingsLinks.tsx');
  assert.match(route, /<RequireAuth><StaffDeskRoute \/><\/RequireAuth>/);
  assert.match(route, /focused && queryViewer && !retainingSession/);
  assert.match(route, /foreground \? <DeskWorkspace \/> : null/);
  assert.match(route, /deviceLockCoversSession\(device/);
  assert.doesNotMatch(route, /persist|localStorage|AsyncStorage|useQuery/);
  assert.match(layout, /DeviceLockScene sensitive=\{\["service-desk"/);
  assert.match(layout, /name="service-desk" options=\{\{ presentation: "modal"/);
  assert.match(settings, /rpc\('assisted_bill_staff_access'\)/);
  assert.match(settings, /staffAccess\.data && !staffAccess\.isError/);
  assert.match(settings, /rememberRoute\('\/service-desk'/);
  assert.match(settings, /nativeFocus\.remember\('service-desk'\)/);
});

test('quote preview requires a separate written-terms attestation before publishing', () => {
  const published = [];
  const { screen } = deskUi('DeskQuoteForm');
  const props = { currency: 'CAD', today: '2026-12-22', busy: false, publish: (quote) => published.push(quote), onReview: empty };
  const render = () => screen(props);
  const fields = {
    'Ongoing monthly charge': quoteInput.monthly, 'Introductory monthly charge': quoteInput.intro,
    'Introductory months': quoteInput.introMonths, 'Combined one-time charges': quoteInput.setup,
    'Maximum early exit fee': quoteInput.exit, 'Commitment in months': quoteInput.commitment,
  };
  for (const [label, value] of Object.entries(fields)) render().get('Field', label).onChangeText(value);
  render().get('BillDateInput').onChange(quoteInput.expiry);
  const choose = (label) => render().tags.find(({ type, props }) =>
    type === 'Pressable' && props.accessibilityRole === 'radio' && props.children.props.children === label).props.onPress();
  choose('Renews monthly');
  choose('Same service');
  render().get('Button', 'Review offer').onPress();
  assert.equal(render().get('AssistedBillOffer').quote.monthly_cents, 3500);
  render().get('Button', 'Publish verified offer').onPress();
  assert.deepEqual(published, []);
  render().tags.find(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'checkbox').props.onPress();
  render().get('Button', 'Publish verified offer').onPress();
  assert.equal(published[0].verified_terms, true);
});

test('quote choice groups use arrow navigation and one tab stop on web', () => {
  const options = [{ value: 'same', label: 'Same service' }, { value: 'bundle', label: 'Bundled service' }];
  for (const platform of ['web', 'ios', 'android']) {
    const { screen } = deskUi('DeskChoice', { platform });
    for (const value of ['', 'bundle']) {
      const view = screen({ label: 'Change in service', value, options, onChange: empty });
      const group = view.tags.find(({ props }) => props.accessibilityRole === 'radiogroup').props;
      const choices = view.tags.filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props);
      assert.equal(group.onKeyDown, platform === 'web' ? moveInlineRadio : undefined);
      assert.deepEqual(choices.map(({ tabIndex }) => tabIndex), platform === 'web'
        ? (value ? [-1, 0] : [0, -1]) : [undefined, undefined]);
      assert.deepEqual(choices.map(({ accessibilityState }) => accessibilityState.checked), [false, Boolean(value)]);
    }
  }
});

test('offer amount fields stack on phones and large text and share rows at normal desktop size', () => {
  for (const [width, fontScale, paired] of [[320, 1, false], [820, 2, false], [1024, 1, true]]) {
    const { screen } = deskUi('DeskQuoteForm', { width, fontScale });
    const view = screen({ currency: 'CAD', today: '2026-12-22', busy: false, publish: empty, onReview: empty });
    for (const label of ['Introductory monthly charge', 'Combined one-time charges', 'Maximum early exit fee']) {
      const field = view.get('Field', label);
      assert.equal(field.className, paired ? 'min-w-0 flex-1' : '');
    }
  }
});
