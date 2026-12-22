import assert from 'node:assert/strict';
import test from 'node:test';
import { createModalRouteFocus, focusReturnedControl } from '../apps/mintea/lib/modalRouteFocus.ts';

const route = (key, name = key) => ({ key, name });
const tabs = (tab) => ({ ...route('tabs', '(tabs)'), state: { routes: [route(tab)] } });
const stack = (...routes) => ({ routes: [{ name: '__root', state: { routes } }] });
const editor = { ...route('edit-one', 'transaction/[id]'), params: { id: 'sample' } };
const transaction = { name: 'transaction/[id]', id: 'sample' };

test('closing a launched editor restores its exact originating tab and URL once', () => {
  const focus = createModalRouteFocus();
  const settings = tabs('settings');
  focus.arm(stack(settings), 'settings', '/settings?section=banks', transaction, 'correction button');
  focus.observe(stack(settings, editor));
  assert.equal(focus.pending(), null);
  focus.observe(stack(settings));
  assert.equal(focus.pending()?.focus, 'correction button');
  assert.equal(focus.matches(stack(settings), '/settings?section=profile'), false);
  assert.equal(focus.matches(stack(settings), '/settings?section=banks'), true);
  focus.finish();
  focus.observe(stack(settings));
  assert.equal(focus.pending(), null);
});

test('nested Back restores each modal opener while keeping the outer origin', () => {
  const focus = createModalRouteFocus();
  const accounts = tabs('accounts');
  const account = route('account-one', 'account/[id]');
  const history = route('history-one', 'account/history');
  focus.arm(stack(accounts), 'accounts', '/accounts', { name: 'account/[id]' }, 'account row');
  focus.observe(stack(accounts, account));
  focus.arm(stack(accounts, account), 'account-one', '/account/sample', { name: 'account/history' }, 'history button');
  focus.observe(stack(accounts, account, history));
  focus.observe(stack(accounts, account));
  assert.equal(focus.pending()?.focus, 'history button');
  focus.finish();
  focus.observe(stack(accounts));
  assert.equal(focus.pending()?.focus, 'account row');
});

test('deep links, a different tab, another modal and an expired push leave focus alone', () => {
  let now = 0;
  const focus = createModalRouteFocus(() => now);
  const ledger = tabs('transactions');
  const settings = tabs('settings');
  const statement = route('statement', 'account/statement');

  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, editor));
  focus.observe(stack(settings));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger, statement));
  assert.equal(focus.pending(), null);
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);

  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  now = 1_000;
  focus.observe(stack(ledger, editor));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);
});

test('a different transaction replacing an interrupted push cannot adopt its opener', () => {
  const focus = createModalRouteFocus();
  const ledger = tabs('transactions');
  focus.arm(stack(ledger), 'transactions', '/transactions', transaction, 'ledger transaction');
  focus.observe(stack(ledger, { ...editor, key: 'edit-other', params: { id: 'other' } }));
  focus.observe(stack(ledger));
  assert.equal(focus.pending(), null);
});

function documentFixture() {
  const doc = { body: {}, visibilityState: 'visible', dialogs: [] };
  class Element {
    ownerDocument = doc;
    isConnected = true;
    disabled = false;
    hidden = false;
    scrolled = false;
    contains() { return false; }
    closest(selector) { return this.disabled && selector.includes(':disabled') ? this : null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    focus() { doc.activeElement = this; }
    scrollIntoView() { this.scrolled = true; }
  }
  doc.activeElement = doc.body;
  doc.defaultView = { HTMLElement: Element, getComputedStyle: () => ({ visibility: 'visible' }) };
  doc.querySelectorAll = () => doc.dialogs;
  return { doc, Element };
}

test('focuses the actual opener, then falls back when it is removed, disabled or hidden', () => {
  const { doc, Element } = documentFixture();
  const opener = new Element();
  const heading = new Element();
  const targets = { opener, fallback: () => heading };
  assert.equal(focusReturnedControl(targets, doc), 'focused');
  assert.equal(doc.activeElement, opener);
  assert.equal(opener.scrolled, true);
  for (const change of [{ isConnected: false }, { disabled: true }, { hidden: true }]) {
    Object.assign(opener, { isConnected: true, disabled: false, hidden: false }, change);
    doc.activeElement = doc.body;
    assert.equal(focusReturnedControl(targets, doc), 'focused');
    assert.equal(doc.activeElement, heading);
  }
});

test('never steals existing focus, restores behind another dialog or focuses a hidden browser tab', () => {
  const { doc, Element } = documentFixture();
  const opener = new Element();
  const other = new Element();
  const targets = { opener, fallback: () => null };
  doc.activeElement = other;
  assert.equal(focusReturnedControl(targets, doc), 'skip');
  assert.equal(doc.activeElement, other);
  doc.activeElement = doc.body;
  doc.visibilityState = 'hidden';
  assert.equal(focusReturnedControl(targets, doc), 'skip');
  doc.visibilityState = 'visible';
  doc.dialogs = [other];
  assert.equal(focusReturnedControl(targets, doc), 'wait');
  assert.equal(doc.activeElement, doc.body);
  other.contains = (element) => element === opener;
  assert.equal(focusReturnedControl(targets, doc), 'focused');
  assert.equal(doc.activeElement, opener);
});

test('sidebar modal links and search restore only the original tab and route', async () => {
  const { modalRouteName } = await import('../apps/mintea/lib/modalRouteFocus.ts');
  const focus = createModalRouteFocus();
  const dashboard = tabs('dashboard');
  for (const name of ['family', 'holdings', 'tags', 'categories', 'rules', 'export', 'import']) {
    const target = modalRouteName('/' + name);
    assert.equal(target, name + '/index');
    focus.arm(stack(dashboard), 'tabs', '/dashboard', { name: target }, name);
    focus.observe(stack(dashboard, route('sheet', target)));
    focus.observe(stack(dashboard));
    assert.equal(focus.pending()?.focus, name);
    focus.finish();
    focus.arm(stack(dashboard), 'tabs', '/dashboard', { name: target }, name);
    focus.observe(stack(dashboard, route('sheet', target)));
    focus.observe(stack(tabs('transactions')));
    assert.equal(focus.pending(), null);
  }
  assert.equal(modalRouteName('/family/accept'), 'family/accept');
  assert.equal(modalRouteName('/account/history'), 'account/history');
  assert.equal(modalRouteName('/review'), 'review');
});
