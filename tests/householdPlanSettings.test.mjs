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
const sourceFor = { web: 'stripe', ios: 'apple', android: 'google' };
const providerName = { web: 'the Mintea billing portal', ios: 'the App Store', android: 'Google Play' };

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
    '../PublicResources': { PublicResourceLink: 'Link', PublicSupportContact: 'Support' },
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
    assert.match(text, /Current household plan/);
    assert.match(text, /import bank statements.*rules and split transactions.*household.*Export/i);
    assert.match(text, /Review who in your household can see shared accounts/);
    assert.doesNotMatch(text, /Share accounts you choose/);
    assert.match(text, /New Connect subscriptions are paused/);
    assert.match(text, /Set budgets, track goals/);
    assert.match(text, /SimpleFIN Bridge has its own subscription, billed separately by SimpleFIN/);
    assert.doesNotMatch(text, /\$4\.99|\$49\.99|checkout|restore purchase|legacy worker/i);
    assert.deepEqual(controls.filter(({ type }) => type === 'Link').map(({ props }) => [props.label, props.href]),
      [['Import statements', '/import'], ['Add manual account', '/account/new']]);
    assert.equal(controls.filter(({ type }) => type === 'Button').length, 0);
  });

  test(`${platform}: choosing an annual term exposes the exact price and only checkout opens a purchase`, () => {
    const view = fixture(platform);
    const purchases = [];
    const billing = { state: { kind: 'available', offer }, source: sourceFor[platform], checkout: (sku) => purchases.push(sku) };
    const initial = view.plan(billing);
    assert.match(initial.text, /Two eligible U\.S\. bank logins per household, with multiple accounts per login/);
    assert.match(initial.text, /cached data from Plaid/);
    assert.match(initial.text, /Choose one bank for a current balance check per household each UTC month\. No overage fees/);
    assert.match(initial.text, /import statements for the rest/);
    assert.match(initial.text, /\$4\.99 \/ month.*\$49\.99 \/ year.*About \$4\.17 \/ month.*Save \$9\.89 a year/);
    assert.match(initial.text, /\$4\.99 USD per household per month, plus applicable taxes\. Renews automatically until canceled/);
    assert.match(initial.choice('Monthly').accessibilityLabel, /\$4\.99 USD per household per month/);
    assert.equal(initial.choice('Monthly').accessibilityState.selected, true);
    assert.equal(initial.choice('Annual')['aria-pressed'], false);
    initial.choice('Annual').onPress();
    assert.deepEqual(purchases, []);
    const annual = view.plan(billing);
    assert.equal(annual.choice('Monthly')['aria-pressed'], false);
    assert.equal(annual.choice('Annual').accessibilityState.selected, true);
    assert.equal(annual.button('Continue to checkout').describedBy, 'plan-renewal');
    assert.match(annual.text, /\$49\.99 USD per household per year, plus applicable taxes\. Renews automatically until canceled/);
    assert.match(annual.text, /Disconnecting a bank won’t free up that login until the provider’s next billing period/);
    assert.match(annual.text, /two attempts to deliver one current balance check.*both attempts fail.*unavailable until the next UTC month/i);
    assert.match(annual.text, /paid access ends, Connect’s automatic bank updates stop.*saved history.*available on Free/i);
    assert.deepEqual(annual.controls.filter(({ type }) => type === 'Link').map(({ props }) => props.href).slice(-3),
      ['/privacy', '/terms', { pathname: '/help', params: { topic: 'pricing' } }]);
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
      source: sourceFor[platform], isBillingOwner: true, renewalAmountCents: 4999,
      remainingBalanceChecks: 0, balanceResetAt: '2027-01-01T00:00:00Z',
      manage: () => actions.push('manage'), restore: () => actions.push('restore'),
    };
    const payer = view.plan(billing);
    assert.match(payer.text, /Active for your household.*Annual · Paid through Jan 4, 2027 \(UTC\)/);
    assert.ok(payer.text.indexOf('Manage Connect') < payer.text.indexOf('Mintea Free'));
    const offline = view.plan({ ...billing, manage: undefined, renewalAmountCents: undefined });
    assert.doesNotMatch(offline.text, /Renews |Manage payment|Plan price|Manage Connect/);
    assert.match(offline.text, platform === 'web' ? /temporarily unavailable.*Contact Mintea support/ : /cancel in your subscriptions/);
    assert.ok(offline.controls.some(node => node.type === 'Support'));
    if (platform === 'web') assert.match(payer.text, /Plan price is \$49\.99 USD before tax/);
    else assert.doesNotMatch(payer.text, /Plan price|\$49\.99/);
    if (platform !== 'web') {
      const storeOnWeb = fixture('web').plan(billing);
      assert.doesNotMatch(storeOnWeb.text, /Plan price|\$49\.99/);
    }
    assert.match(payer.text, /Current balance check used this month.*Resets Jan 1, 2027 \(UTC\)/);
    assert.ok(payer.text.includes(`through ${providerName[platform]}`));
    assert.doesNotMatch(payer.text, /Current household plan/);
    payer.button('Manage Connect').onPress();
    payer.button('Restore purchase').onPress();
    assert.deepEqual(actions, ['manage', 'restore']);
    const member = view.plan({ ...billing, isBillingOwner: false });
    assert.match(member.text, /Connect benefits are shared\. The person who purchased Connect manages payments and renewal/);
    assert.doesNotMatch(member.text, /billing portal|App Store|Google Play|Annual|Paid through Jan 4|Next renewal|\$49\.99|Manage Connect|Restore purchase/);
    const canceled = view.plan({ ...billing, state: { ...billing.state, kind: 'cancelled' } });
    if (platform === 'web') {
      assert.match(canceled.text, /Renewal canceled.*Access ends Jan 4, 2027/);
    } else {
      assert.match(canceled.text, /Check renewal status.*Annual · Paid through Jan 4, 2027/);
      assert.doesNotMatch(canceled.text, /Renewal canceled|Access ends/);
    }
    assert.doesNotMatch(canceled.text, /Next renewal/);
    const memberWithRenewalChange = view.plan({
      ...billing, isBillingOwner: false, source: undefined, state: { ...billing.state, kind: 'cancelled' },
    });
    assert.match(memberWithRenewalChange.text, /Current paid period.*Paid through Jan 4, 2027/);
    assert.doesNotMatch(memberWithRenewalChange.text, /Renewal canceled|Access ends|Annual|App Store|Google Play/);
    const grace = view.plan({ ...billing, isBillingOwner: false, remainingBalanceChecks: 1,
      state: { kind: 'grace', term: 'annual', accessEndsAt: '2027-01-05T00:00:00Z' } });
    assert.match(grace.text, /Grace period ends Jan 5, 2027/);
    assert.match(grace.text, /1 unused current balance check.*Choose an eligible bank you’ve linked/);
    assert.doesNotMatch(grace.text, /check available/);
    const review = grace.controls.find(n => n.props.label === 'Review bank connections');
    assert.deepEqual(review.props.href, { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } });
    assert.doesNotMatch(payer.text, /Review bank connections/);
  });

  test(`${platform}: the original payer can check and manage a renewal after access has ended`, () => {
    const view = fixture(platform);
    const actions = [];
    const status = {
      state: { kind: 'ended', reason: 'lapsed' }, source: sourceFor[platform], isBillingOwner: true,
      manage: () => actions.push('manage'), refresh: () => actions.push('refresh'),
    };
    const ended = view.plan(status);
    assert.match(ended.text, /pending renewal/);
    ended.button('Check plan status').onPress();
    ended.button('Manage Connect').onPress();
    assert.deepEqual(actions, ['refresh', 'manage']);
    assert.equal(ended.button('Continue to checkout'), undefined);
    assert.equal(view.plan({ ...status, isBillingOwner: false }).button('Manage Connect'), undefined);
  });

  test(`${platform}: pending and stale states offer a status check and free actions without checkout`, () => {
    const view = fixture(platform);
    const actions = [];
    const pending = view.plan({
      state: { kind: 'pending' }, source: sourceFor[platform], checkout: () => assert.fail('pending payment cannot start checkout'),
      refresh: () => actions.push('refresh'), restore: () => actions.push('restore'),
    });
    assert.match(pending.text, /awaiting purchase confirmation.*using Free/);
    assert.doesNotMatch(pending.text, /checkout|purchase history|order history|\$49\.99/);
    const ownerStatus = { state: { kind: 'pending' }, isBillingOwner: true };
    const paymentCheck = {
      web: 'Check the status of your original Stripe checkout.',
      ios: 'Check your App Store purchase history.',
      android: 'Check your Google Play order history.',
    };
    const owner = view.plan({ ...ownerStatus, source: sourceFor[platform] });
    assert.ok(owner.text.includes(paymentCheck[platform]));
    assert.match(owner.text, /contact Mintea support\. Keep any receipt you received/);
    const unknownChannel = view.plan(ownerStatus);
    assert.match(unknownChannel.text, /Check with your original billing provider/);
    assert.doesNotMatch(unknownChannel.text, /Stripe|App Store|Google Play/);
    pending.button('Check plan status').onPress();
    pending.button('Restore purchase').onPress();
    assert.deepEqual(actions, ['refresh', 'restore']);
    const stale = view.plan({ state: { kind: 'available', offer }, stale: true, checkout: () => {}, restore: () => {}, refresh: () => {} });
    assert.match(stale.text, /Refresh to confirm your current household plan/);
    assert.doesNotMatch(stale.text, /checkout|Restore purchase|\$49\.99/);
    const ended = view.plan({ state: { kind: 'ended', reason: 'refunded' } });
    assert.match(ended.text, /Banks linked through Connect stopped updating automatically\. Your saved history is still available on Free/);
    assert.doesNotMatch(ended.text, /refund/i);
  });

  test(`${platform}: only source-matched purchase and management capabilities become actions`, () => {
    const view = fixture(platform);
    const unexpected = () => assert.fail('an unverified source must not offer a payment action');
    for (const source of [undefined, ...Object.values(sourceFor).filter((candidate) => candidate !== sourceFor[platform])]) {
      const available = view.plan({ state: { kind: 'available', offer }, source, checkout: unexpected });
      assert.equal(available.button('Continue to checkout'), undefined);
      assert.doesNotMatch(available.text, /\$4\.99|\$49\.99/);
      const active = view.plan({
        state: { kind: 'active', term: 'monthly', periodEndsAt: '2027-01-04T00:00:00Z' },
        source, isBillingOwner: true, manage: unexpected, restore: unexpected,
      });
      assert.match(active.text, /Active for your household/);
      assert.equal(active.button('Manage Connect'), undefined);
      assert.equal(active.button('Restore purchase'), undefined);
      if (source) assert.match(active.text, /To manage payments, renewal and cancellation, open Mintea/);
    }
  });

  if (platform !== 'web') test(`${platform}: restoring a prior purchase does not turn Free into a service error`, () => {
    const view = fixture(platform);
    let restores = 0;
    const current = view.plan({
      state: { kind: 'free' }, source: sourceFor[platform], restore: () => restores++,
    });
    assert.match(current.text, /Current household plan/);
    assert.match(current.text, /Restore it with the original store account/);
    assert.doesNotMatch(current.text, /temporarily unavailable|Continue to checkout|Manage Connect/);
    current.button('Restore purchase').onPress();
    assert.equal(restores, 1);
  });

  test(`${platform}: pending checkout resumes only verified owner's Stripe checkout on web`, () => {
    const view = fixture(platform);
    const actions = [];
    const billing = { state: { kind: 'pending' }, source: 'stripe', isBillingOwner: true,
      resume: () => actions.push('resume'), refresh: () => actions.push('refresh') };
    const pending = view.plan(billing);
    if (platform === 'web') {
      pending.button('Resume Stripe checkout').onPress();
      assert.match(pending.text, /After you return, check plan status/);
      assert.equal(view.plan({ ...billing, action: 'resume' }).button('Resume Stripe checkout').loading, true);
    } else assert.equal(pending.button('Resume Stripe checkout'), undefined);
    pending.button('Check plan status').onPress();
    assert.deepEqual(actions, platform === 'web' ? ['resume', 'refresh'] : ['refresh']);
    for (const data of [{ stale: true }, { isBillingOwner: false }, { resume: undefined }, { source: 'apple' }]) {
      const blocked = view.plan({ ...billing, ...data });
      assert.equal(blocked.button('Resume Stripe checkout'), undefined);
      assert.ok(blocked.button('Check plan status'));
    }
  });

  test(`${platform}: missing or temporarily unavailable balance allowance is not a delivered check`, () => {
    const view = fixture(platform);
    const billing = {
      state: { kind: 'active', term: 'monthly', periodEndsAt: '2027-01-04T00:00:00Z' },
      balanceResetAt: '2027-01-01T00:00:00Z',
    };
    assert.doesNotMatch(view.plan(billing).text, /Current balance check used/);
    const unavailable = view.plan({ ...billing, remainingBalanceChecks: 0, balanceStatus: 'unavailable' });
    assert.match(unavailable.text, /Current balance check temporarily unavailable.*Resets Jan 1, 2027 \(UTC\)/);
    assert.doesNotMatch(unavailable.text, /Current balance check used|Review bank connections/);
    const inProgress = view.plan({ ...billing, balanceStatus: 'in_progress' });
    assert.match(inProgress.text, /Current balance check in progress/);
    assert.doesNotMatch(inProgress.text, /Current balance check used/);
  });
}
