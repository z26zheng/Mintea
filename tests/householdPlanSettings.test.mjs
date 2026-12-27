import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

import { settingsTopics } from '../apps/mintea/components/settings/settingsCatalog.ts';

const source = await readFile(new URL('../apps/mintea/components/settings/HouseholdPlanSettings.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

const offer = {
  monthly: { id: 'fixture-monthly', amountCents: 499, currency: 'USD' },
  annual: { id: 'fixture-annual', amountCents: 4999, currency: 'USD' },
};

function fixture(platform) {
  let selected = 'monthly';
  let focused = true;
  let reads = 0;
  const updates = [];
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useId: () => 'plan-renewal', useState: () => [selected, (value) => { selected = value; }] },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused },
    '../../lib/connectBilling': { useConnectBilling: () => { reads++; return { state: { kind: 'off' } }; } },
    '../PublicResources': { PublicResourceLink: 'Link' },
    '../ui': { Button: 'Button', Card: 'Card' },
    './SettingsLinks': { SettingsDisclosure: 'SettingsDisclosure' },
    './settingsCatalog': { settingsTopics },
  };
  const components = {};
  new Function('require', 'exports', outputText)((id) => modules[id], components);

  function render(component) {
    const controls = [];
    function collect(node) {
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(collect).filter(Boolean).join(' ');
      if (typeof node.type === 'function') return collect(node.type(node.props));
      controls.push(node);
      const children = node.type === 'Text' && Array.isArray(node.props.children)
        ? node.props.children.map(collect).join('')
        : collect(node.props.children);
      return [node.props.label, children].filter(Boolean).join(' ');
    }
    const text = collect(component);
    return {
      text, controls,
      button: (label) => controls.find((node) => node.type === 'Button' && node.props.label === label)?.props,
      choice: (prefix) => controls.find((node) => node.type === 'Pressable' && node.props.accessibilityLabel?.startsWith(prefix))?.props,
    };
  }
  return {
    plan: (billing) => render(jsx(components.HouseholdPlanView, { billing })),
    disclosure: (topic, targetRef) => render(jsx(components.HouseholdPlanSettings, {
      topic, onTopic: (next) => updates.push(next), targetRef,
    })),
    focus: (value) => { focused = value; },
    readCount: () => reads,
    updates,
  };
}

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform}: a closed or hidden Household plan never reads billing status`, () => {
    const view = fixture(platform);
    const target = { current: null };
    const trigger = () => view.disclosure(null, target).controls.find(({ type }) => type === 'SettingsDisclosure').props;
    assert.equal(trigger().label, 'Household plan');
    assert.equal(trigger().expanded, false);
    trigger().onToggle();
    assert.deepEqual(view.updates, ['household-plan']);
    assert.equal(view.readCount(), 0);
    view.focus(false);
    view.disclosure('household-plan', target);
    assert.equal(view.readCount(), 0);
    view.focus(true);
    const expanded = view.disclosure('household-plan', target).controls.find(({ type }) => type === 'SettingsDisclosure').props;
    assert.equal(expanded.expanded, true);
    assert.equal(expanded.targetRef, target);
    assert.equal(view.readCount(), 1);
    expanded.onToggle();
    assert.deepEqual(view.updates, ['household-plan', null]);
    view.disclosure(null, target);
    assert.equal(view.readCount(), 1);
  });

  test(`${platform}: Free is useful on its own when sales are off`, () => {
    const view = fixture(platform);
    const unexpected = () => assert.fail('billing action is inapplicable when sales are off');
    const { text, controls } = view.plan({
      state: { kind: 'off' }, checkout: unexpected, manage: unexpected, restore: unexpected, refresh: unexpected,
      feedback: { kind: 'error', message: 'A legacy worker did not recognize the status request.' },
    });
    assert.match(text, /Mintea Free \$0 per household/);
    assert.match(text, /import bank statements.*rules and split transactions.*household.*Export/i);
    assert.match(text, /Connect is not for sale/);
    assert.match(text, /SimpleFIN Bridge has its own subscription, billed separately by SimpleFIN/);
    assert.doesNotMatch(text, /\$4\.99|\$49\.99|checkout|restore purchase|legacy worker/i);
    assert.deepEqual(controls.filter(({ type }) => type === 'Link').map(({ props }) => [props.label, props.href]),
      [['Import statements', '/import'], ['Add manual account', '/account/new']]);
    assert.equal(controls.filter(({ type }) => type === 'Button').length, 0);
  });

  test(`${platform}: choosing an annual term exposes the exact price and only checkout opens a purchase`, () => {
    const view = fixture(platform);
    const purchases = [];
    const billing = { state: { kind: 'available', offer }, checkout: (sku) => purchases.push(sku) };
    const initial = view.plan(billing);
    assert.match(initial.text, /Two eligible U\.S\. bank logins per household, with multiple accounts per login/);
    assert.match(initial.text, /cached data from Plaid/);
    assert.match(initial.text, /Choose one bank for a current balance check per household each UTC month\. No overage fees/);
    assert.match(initial.text, /import statements for the rest/);
    assert.match(initial.text, /\$4\.99 \/ month.*\$49\.99 \/ year.*Save \$9\.89 a year/);
    assert.match(initial.choice('Monthly').accessibilityLabel, /\$4\.99 per household per month/);
    assert.equal(initial.choice('Monthly').accessibilityState.selected, true);
    assert.equal(initial.choice('Annual')['aria-pressed'], false);
    initial.choice('Annual').onPress();
    assert.deepEqual(purchases, []);
    const annual = view.plan(billing);
    assert.equal(annual.choice('Monthly')['aria-pressed'], false);
    assert.equal(annual.choice('Annual').accessibilityState.selected, true);
    assert.equal(annual.button('Continue to checkout').describedBy, 'plan-renewal');
    assert.match(annual.text, /\$49\.99 per household per year\. Renews until canceled/);
    annual.button('Continue to checkout').onPress();
    assert.deepEqual(purchases, ['fixture-annual']);
    const opening = view.plan({ ...billing, action: 'checkout' });
    assert.equal(opening.button('Continue to checkout').loading, true);
    opening.button('Continue to checkout').onPress();
    assert.deepEqual(purchases, ['fixture-annual']);
  });

  test(`${platform}: active, grace, and canceled access show dates and keep purchase details private`, () => {
    const view = fixture(platform);
    const actions = [];
    const billing = {
      state: { kind: 'active', term: 'annual', periodEndsAt: '2027-01-04T00:00:00Z' },
      source: 'apple', isBillingOwner: true, remainingBalanceChecks: 0, balanceResetAt: '2027-01-01T00:00:00Z',
      manage: () => actions.push('manage'), restore: () => actions.push('restore'),
    };
    const payer = view.plan(billing);
    assert.match(payer.text, /Active for your household.*Annual · Renews Jan 4, 2027/);
    assert.match(payer.text, /Current balance check used.*Resets Jan 1, 2027 \(UTC\)/);
    assert.match(payer.text, /through the App Store/);
    payer.button('Manage Connect').onPress();
    payer.button('Restore purchase').onPress();
    assert.deepEqual(actions, ['manage', 'restore']);
    const member = view.plan({ ...billing, isBillingOwner: false });
    assert.match(member.text, /Connect benefits are shared\. The person who purchased Connect manages payments and renewal/);
    assert.doesNotMatch(member.text, /App Store|Annual|Renews Jan 4|Manage Connect|Restore purchase/);
    const canceled = view.plan({ ...billing, state: { ...billing.state, kind: 'cancelled' } });
    assert.match(canceled.text, /Renewal canceled.*Access ends Jan 4, 2027/);
    const grace = view.plan({ ...billing, isBillingOwner: false, remainingBalanceChecks: 1,
      state: { kind: 'grace', term: 'annual', accessEndsAt: '2027-01-05T00:00:00Z' } });
    assert.match(grace.text, /Grace period ends Jan 5, 2027/);
    assert.match(grace.text, /1 current balance check available/);
  });

  test(`${platform}: pending and stale states offer a status check and free actions without checkout`, () => {
    const view = fixture(platform);
    const actions = [];
    const pending = view.plan({
      state: { kind: 'pending' }, checkout: () => assert.fail('pending payment cannot start checkout'),
      refresh: () => actions.push('refresh'), restore: () => actions.push('restore'),
    });
    assert.match(pending.text, /awaiting purchase confirmation.*using Free/);
    assert.doesNotMatch(pending.text, /checkout|\$49\.99/);
    pending.button('Check plan status').onPress();
    pending.button('Restore purchase').onPress();
    assert.deepEqual(actions, ['refresh', 'restore']);
    const stale = view.plan({ state: { kind: 'available', offer }, stale: true, checkout: () => {}, restore: () => {}, refresh: () => {} });
    assert.match(stale.text, /Refresh to confirm your current household plan/);
    assert.doesNotMatch(stale.text, /checkout|Restore purchase|\$49\.99/);
    const ended = view.plan({ state: { kind: 'ended', reason: 'refunded' } });
    assert.match(ended.text, /Connect access ended.*keep using Free/);
    assert.doesNotMatch(ended.text, /refund/i);
  });
}
