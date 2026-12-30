import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { manualAccountRuleSource } from '../packages/core/src/domain/manualAccountRule.ts';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const relative = context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts');
  return nextResolve(relative ? `${specifier}.ts` : specifier, context);
} });
const { createManualAccountRule, readManualAccountRule } = await import(new URL('db/transactionRules.ts', core));
hooks.deregister();

const account = { id: 'account', household_id: 'home', owner_user_id: 'owner', visibility: 'private', is_manual: true,
  type: 'depository', currency: 'CAD' };
const transaction = { id: 'entry', household_id: 'home', account_id: 'account', updated_at: 'old-revision', amount_cents: -750,
  currency: 'CAD', original_description: '  SHOP   NAME ', description: 'Edited label', merchant_id: 'saved-merchant', category_id: 'saved-category' };
const source = manualAccountRuleSource(transaction, account, 'owner', 'expense');

test('manual rule scope uses the saved description and rejects unsupported transactions and ownership', () => {
  assert.deepEqual(source, {
    transactionId: 'entry', revision: 'old-revision', accountId: 'account', householdId: 'home', description: 'SHOP   NAME',
    currency: 'CAD', direction: 'outflow', merchantId: 'saved-merchant', categoryId: 'saved-category',
  });
  assert.equal(manualAccountRuleSource({ ...transaction, original_description: '   ', amount_cents: 750 }, account, 'owner', 'income').description, 'Edited label');
  for (const change of [{ plaid_transaction_id: 'provider' }, { transfer_pair_id: 'pair' }, { source_transfer: true }, { has_splits: true },
    { parent_id: 'parent' }, { is_pending: true }, { is_hidden: true }, { deleted_at: 'removed' }, { amount_cents: 0 }]) {
    assert.equal(manualAccountRuleSource({ ...transaction, ...change }, account, 'owner', 'expense'), null);
  }
  for (const change of [{ visibility: 'family' }, { type: 'loan' }, { is_manual: false }, { owner_user_id: 'other' }, { is_hidden: true }]) {
    assert.equal(manualAccountRuleSource(transaction, { ...account, ...change }, 'owner', 'expense'), null);
  }
  assert.equal(manualAccountRuleSource(transaction, account, 'owner', 'transfer'), null);
  assert.equal(manualAccountRuleSource(transaction, account, 'owner'), null);
});

const file = new URL('../apps/mintea/components/ManualAccountRuleAction.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function view({ existing, respond = async () => ({ data: 'saved-rule', error: null }) } = {}) {
  const state = [];
  let slot;
  let reader = {};
  const requests = [];
  const routes = [];
  const focusTargets = [];
  let visibleRule = existing ?? null;
  const props = { source, accountName: 'Everyday', accountRevision: 'account-revision', merchant: 'Bakery', category: 'Food',
    tags: [{ id: 'same-home', household_id: 'home', name: 'Weekend' }, { id: 'unrelated', household_id: 'other', name: 'Unrelated' }],
    disabled: false, hasUnsavedEdits: false, canContinue: () => true };
  const mutation = { reset() { mutation.error = null; mutation.isError = false; } };
  let completion;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useRef(value) { return state[slot++] ?? (state[slot - 1] = { current: value }); },
      useState(value) {
        const index = slot++;
        if (!(index in state)) state[index] = value;
        return [state[index], (current) => { state[index] = current; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@tanstack/react-query': {
      useQuery: () => ({ isSuccess: true, data: visibleRule }),
      useQueryClient: () => ({ invalidateQueries() {} }),
      useMutation(options) {
        return Object.assign(mutation, { mutate(request) {
          mutation.isPending = true;
          completion = options.mutationFn(request).then((id) => { options.onSuccess(id, request); }, (error) => {
            mutation.error = error;
            mutation.isError = true;
          })
            .finally(() => { mutation.isPending = false; options.onSettled(undefined, mutation.error, request); });
        } });
      },
    },
    '../lib/routeModal': { useRouteModal: () => (destination, opener, fallback) => {
      routes.push(destination);
      focusTargets.push({ opener, fallback });
    } },
    '@mintea/core': { createManualAccountRule, readManualAccountRule, queryKeys: { transactionRules: ['transaction-rules'] } },
    '../lib/auth': { useAuth: () => ({ sessionScope: reader, isCurrentSession: () => true, client: {
      rpc(name, args) {
        requests.push({ name, args });
        return { abortSignal: async () => {
          const result = await respond();
          if (!result.error && result.data) visibleRule = { id: result.data, manual_account_only: true };
          return result;
        } };
      },
    } }) },
    '../lib/choiceKeyboard': {}, '../lib/requestDeadline': { withRequestDeadline },
    './DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './Switch': { Switch: 'Switch' },
    './ui': Object.fromEntries(['Button', 'Divider', 'ErrorNotice', 'Field', 'SettingRow'].map((name) => [name, name])),
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  function walk(node) {
    if (Array.isArray(node)) return node.flatMap(walk);
    if (typeof node?.type === 'function') return walk(node.type(node.props));
    return node?.props ? [node, ...walk(node.props.children), ...walk(node.props.right)] : [];
  }
  function find(type, label) {
    slot = 0;
    return walk(exports.ManualAccountRuleAction(props)).find((node) => node.type === type &&
      (node.props.label === label || node.props.accessibilityLabel === label || node.props.children === label ||
        (Array.isArray(node.props.children) && node.props.children.join('') === label)))?.props;
  }
  return { find, props, requests, routes, focusTargets, changeReader: () => { reader = {}; }, completion: () => completion };
}

test('Back from rules returns to the editor control even when review closes or the button is replaced', async () => {
  for (const existing of [{ id: 'existing', manual_account_only: true }, null]) {
    const screen = view({ existing, respond: async () => ({ data: null, error: { code: '23505' } }) });
    const trigger = screen.find('Button', existing ? 'Manage saved rule' : 'Set up a rule');
    const opener = {};
    trigger.ref.current = opener;
    trigger.onPress();
    if (!existing) {
      screen.find('Switch', 'Flag for review').onValueChange(true);
      screen.find('Button', 'Create rule').onPress();
      await screen.completion();
      screen.find('Button', 'Open Transaction rules').onPress();
      assert.equal(screen.find('Button', 'Create rule'), undefined);
    }
    assert.equal(screen.focusTargets.length, 1);
    const [target] = screen.focusTargets;
    assert.equal(target.opener, opener);
    const replacement = {};
    trigger.ref.current = replacement;
    assert.equal(target.fallback(), replacement);
  }
});

test('manual rule review submits one exact saved-source request and follows the returned rule ID', async () => {
  const screen = view();
  screen.find('Button', 'Set up a rule').onPress();
  assert.ok(screen.find('Text', 'SHOP   NAME'));
  assert.ok(screen.find('Text', 'Matches future manual entries and supported statement imports in this account. The description must match exactly, ignoring case and extra spaces. Existing transactions keep their saved details.'));
  assert.ok(screen.find('Text', 'Everyday · CAD · Money out'));
  assert.equal(screen.find('Button', 'Create rule').disabled, true);
  assert.equal(screen.find('Pressable', 'Unrelated'), undefined);
  screen.find('Switch', 'Set merchant to Bakery').onValueChange(true);
  screen.find('Switch', 'Flag for review').onValueChange(true);
  screen.find('Pressable', 'Weekend').onPress();
  const confirm = screen.find('Button', 'Create rule');
  confirm.onPress();
  confirm.onPress();
  await screen.completion();
  assert.deepEqual(screen.requests, [{ name: 'create_manual_account_rule', args: {
    p_transaction_id: 'entry', p_source_revision: 'old-revision', p_account_id: 'account', p_match_description: 'SHOP   NAME',
    p_merchant_id: 'saved-merchant', p_category_id: null, p_tag_id: 'same-home', p_flag_for_review: true,
  } }]);
  assert.ok(screen.find('Text', 'Rule saved.'));
  screen.find('Button', 'Manage saved rule').onPress();
  assert.deepEqual(screen.routes, [{ pathname: '/rules', params: { ruleId: 'saved-rule' } }]);
});

test('a rule review with no saved labels explains how to add them and uses the newly saved category', async () => {
  const screen = view();
  const { props } = screen;
  props.source = { ...source, categoryId: null, merchantId: null };
  props.category = undefined;
  props.merchant = undefined;
  props.tags = [];
  screen.find('Button', 'Set up a rule').onPress();
  const guide = (labels) => `To fill in ${labels} on future matches, choose it under Organize, save the transaction, and reopen Set up a rule.`;
  assert.ok(screen.find('Text', guide('a category or merchant')));
  assert.ok(screen.find('Switch', 'Flag for review'));
  assert.equal(screen.find('Button', 'Create rule').disabled, true);
  screen.find('Button', 'Cancel').onPress();

  props.source = { ...props.source, revision: 'saved-revision', categoryId: 'groceries' };
  props.category = 'Groceries';
  screen.find('Button', 'Set up a rule').onPress();
  assert.ok(screen.find('Text', guide('a merchant')));
  screen.find('Switch', 'Set category to Groceries').onValueChange(true);
  screen.find('Button', 'Create rule').onPress();
  await screen.completion();
  assert.deepEqual(screen.requests, [{ name: 'create_manual_account_rule', args: {
    p_transaction_id: 'entry', p_source_revision: 'saved-revision', p_account_id: 'account', p_match_description: 'SHOP   NAME',
    p_merchant_id: null, p_category_id: 'groceries', p_tag_id: null, p_flag_for_review: false,
  } }]);
});

test('rule setup explains why unsaved edits must be resolved before opening the review', () => {
  const screen = view();
  const hint = 'Save or reset your edits to continue.';
  screen.props.disabled = true;
  screen.props.hasUnsavedEdits = true;
  assert.ok(screen.find('Text', hint));
  const trigger = screen.find('Button', 'Set up a rule');
  assert.equal(trigger.disabled, true);
  trigger.onPress();
  assert.equal(screen.find('Button', 'Create rule'), undefined);

  screen.props.disabled = false;
  screen.props.hasUnsavedEdits = false;
  assert.equal(screen.find('Text', hint), undefined);
  assert.equal(screen.find('Button', 'Set up a rule').disabled, false);
});

test('an existing manual rule opens management and stale source reviews cannot create a rule', () => {
  const saved = view({ existing: { id: 'existing', manual_account_only: true } });
  assert.equal(saved.find('Button', 'Set up a rule'), undefined);
  saved.find('Button', 'Manage saved rule').onPress();
  assert.deepEqual(saved.routes, [{ pathname: '/rules', params: { ruleId: 'existing' } }]);
  for (const change of [
    (screen) => { screen.props.source = { ...source, revision: 'new-revision' }; },
    (screen) => screen.changeReader(),
    (screen) => { screen.props.canContinue = () => false; },
  ]) {
    const screen = view();
    screen.find('Button', 'Set up a rule').onPress();
    screen.find('Switch', 'Flag for review').onValueChange(true);
    const confirm = screen.find('Button', 'Create rule');
    change(screen);
    screen.find('Button', 'Cancel');
    confirm.onPress();
    assert.deepEqual(screen.requests, []);
  }
});

test('an earlier rule reserves the description and a racing duplicate opens rule management', async () => {
  const reserved = view({ existing: { id: 'existing', manual_account_only: false } });
  assert.ok(reserved.find('Text', 'An earlier rule uses this description. Remove it in Transaction rules before setting up a rule for manual entries and file imports.'));
  assert.equal(reserved.find('Button', 'Set up a rule'), undefined);
  reserved.find('Button', 'Manage saved rule').onPress();
  assert.deepEqual(reserved.routes, [{ pathname: '/rules', params: { ruleId: 'existing' } }]);

  const screen = view({ respond: async () => ({ data: null, error: { code: '23505', message: 'A rule already exists.' } }) });
  screen.find('Button', 'Set up a rule').onPress();
  screen.find('Switch', 'Flag for review').onValueChange(true);
  screen.find('Button', 'Create rule').onPress();
  await screen.completion();
  assert.equal(screen.find('Button', 'Create rule').disabled, true);
  screen.find('Button', 'Open Transaction rules').onPress();
  assert.deepEqual(screen.routes, ['/rules']);
});

test('Unicode rule management uses the server lookup for the saved transaction revision', async () => {
  const rule = { id: 'unicode-rule', manual_account_only: true };
  const unicodeSource = { ...source, description: 'ΙΣΤΑΝΒΟΥΛ ΟΣ' };
  const signal = new AbortController().signal;
  let data = [rule];
  const requests = [];
  const client = { rpc(name, args) {
    requests.push({ name, args });
    return { abortSignal(actualSignal) {
      assert.equal(actualSignal, signal);
      return Promise.resolve({ data, error: null });
    } };
  } };
  const existing = await readManualAccountRule(client, unicodeSource, signal);
  assert.deepEqual(requests, [{ name: 'read_manual_account_rule',
    args: { p_transaction_id: unicodeSource.transactionId, p_source_revision: unicodeSource.revision } }]);
  const screen = view({ existing });
  screen.props.source = unicodeSource;
  screen.find('Button', 'Manage saved rule').onPress();
  assert.deepEqual(screen.routes, [{ pathname: '/rules', params: { ruleId: 'unicode-rule' } }]);
  assert.equal(screen.find('Button', 'Set up a rule'), undefined);
  data = [];
  assert.equal(await readManualAccountRule(client, unicodeSource, signal), null);
});

test('an unconfirmed rule save directs the reader to the rules list before retrying', async () => {
  const screen = view({ respond: async () => ({ data: null, error: { message: 'Simulated connection interruption' } }) });
  screen.find('Button', 'Set up a rule').onPress();
  screen.find('Switch', 'Flag for review').onValueChange(true);
  const confirm = screen.find('Button', 'Create rule');
  confirm.onPress();
  await screen.completion();
  assert.equal(screen.find('Button', 'Create rule').disabled, true);
  screen.find('Button', 'Create rule').onPress();
  assert.equal(screen.requests.length, 1);
  screen.find('Button', 'Open Transaction rules').onPress();
  assert.deepEqual(screen.routes, ['/rules']);
});
