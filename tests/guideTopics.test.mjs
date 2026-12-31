import assert from 'node:assert/strict';
import test from 'node:test';
import { guideResults, guides, guideTopic } from '../apps/mintea/lib/guideTopics.ts';
import { deletionSections, getPublicSupportContact, privacyPolicyRevision, publicContactCopy, publicContactVerification, publicProviderNotice } from '../apps/mintea/lib/publicResources.ts';
import { resolveSettingsTask, searchSettings } from '../apps/mintea/components/settings/settingsCatalog.ts';
import { searchWorkspaceCommands, submittedSearchResult, workspaceCommands } from '../apps/mintea/lib/workspaceCommands.ts';

test('help finds common tasks, including privacy questions, using only published text', () => {
  for (const [query, result] of [
    ['How can I delete my account?', 'delete'], ['forgot password', 'sign-in'],
    ['refund pending', 'totals'], ['savings rate', 'totals'], ['uncategorized inflows', 'totals'], ['Hidden ACCOUNT', 'restore'], ['cash shortfall', 'forecast'],
    ['CANCEL sub', 'subscriptions'], ['how do I track NET WÓRTH', 'worth'], ['csv upload', 'import'],
    ['log out', 'session'], ['switch user', 'session'], ['sign out', 'session'],
    ['sign out other devices', 'other-sessions'], ['shared computer', 'session'], ['sign out shared computer', 'session'],
    ['sign out of this browser', 'session'], ['sign out at this web address', 'session'],
    ['left shared computer', 'other-sessions'], ['logout everywhere', 'other-sessions'],
    ['change sign-in email', 'sign-in-email'], ['update email address', 'sign-in-email'],
    ['lost authenticator', 'authenticator'], ['lost phone', 'authenticator'], ['leave family', 'leave-family'],
    ['find exact amount', 'find-amount'], ['record activity', 'manual'],
    ['restore bank amount', 'bank-restore'], ['review bank date', 'bank-restore'], ['wrong charge', 'wrong-charge'], ['duplicate charge', 'wrong-charge'], ['dispute', 'wrong-charge'],
    ['unrecognized charge', 'wrong-charge'], ['mfa', 'sign-in'], ['receipt files', 'sharing'], ['export archive', 'export'],
  ]) assert.equal(guideResults('help', query)[0]?.id, result, query);
  assert.equal(guideResults('help', 'SimpleFIN Bridge')[0]?.id, 'simplefin');
  for (const query of ['import my statements', 'transactions file', 'Monarch Money', 'Rocket Money', 'rocketmoney', 'Mint CSV', 'import from Monarch', 'OFX', 'QFX', 'QBO', 'QuickBooks Web Connect',
    'CAMT.053', 'camt.053.001.08', 'camt.053.001.10', 'ISO 20022 XML']) {
    assert.equal(guideResults('help', query)[0]?.id, 'import', query);
  }
  assert.equal(guideResults('privacy', 'net worth').length, 0);
  assert.deepEqual(guideResults('help', '☕'), []);
  assert.deepEqual(guideResults('help', 'example@example.test'), []);
  assert.equal(guideResults('help', '  '), guides.help);
  assert.equal(guideResults('privacy', '  '), guides.privacy);
});

test('pricing searches open Household plan in Settings and retain a free-use answer in Help', () => {
  const href = { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'household-plan' } };
  const topic = guideTopic('help', 'pricing');
  assert.equal(topic.title, 'How much does Mintea cost?');
  for (const query of ['pricing', 'Mintea pricing', 'what is free', 'What’s free in Mintea?',
    'Is Mintea free to use?', topic.title, 'do I need to pay to use Mintea', 'Can I use Mintea without paying?',
    'free tier', 'free features', 'What’s included for free?', "What's included for free?", 'is there a free version',
    'How much is Mintea?', 'Is Mintea free or paid?', 'Does Mintea have a free plan?', 'Does Mintea charge?',
    'Do I need a credit card?', 'Can I sign up without a payment card?', 'Mintea subscription', 'Mintea Free',
    'What’s my Mintea plan?', 'Does Mintea renew automatically?', 'Am I paying for Mintea?',
    'How do I cancel my Mintea subscription?', 'Mintea billing', 'How can I cancel my Mintea trial?',
    'Billing', 'my billing details', 'billing settings', 'plan and billing', 'How do I manage billing?',
    'Stop my Mintea subscription', 'End my Mintea subscription', 'cancel my Mintea membership',
    'Household plan', 'Mintea Connect', 'Restore purchase']) {
    assert.equal(guideResults('help', query)[0], topic, query);
    assert.equal(guideResults('help', query, false)[0], topic, query);
    for (const native of [false, true]) {
      const search = (value) => searchWorkspaceCommands(value, native);
      assert.deepEqual(search(query)[0]?.href, href, query);
      assert.deepEqual(submittedSearchResult(query, '', 0, [], search)?.href, href, query);
      const result = searchSettings(query, native)[0];
      assert.equal(result?.label, 'Household plan', query);
      assert.equal(result?.section, 'profile', query);
      assert.equal(result?.topic, href.params.task, query);
      assert.equal(resolveSettingsTask(result.section, result.topic, native), 'household-plan');
    }
  }
  const answer = topic.paragraphs.join(' ');
  assert.match(answer, /Mintea Free without a trial or recurring charge/);
  assert.match(answer, /Mintea Connect is a proposed U\.S\. paid plan.*Public enrollment is closed/);
  assert.match(answer, /Existing Family members can sign in separately.*shared accounts private.*invitations and sharing additional accounts are paused/);
  assert.match(answer, /Manage that subscription directly with SimpleFIN/);
  assert.match(answer, /New accounts are paused.*sample household without a payment card.*sign in to an existing account/);
  assert.match(answer, /Manual accounts, statement imports, budgets, bills, savings goals, reports and data exports are included/);
  assert.match(answer, /record transactions, add memos and tags, create categories, split purchases and track net worth for free/);
  assert.match(answer, /In Overview, choose Import statements or Add manual account.*Download or Export transactions.*CSV, OFX, QFX, QBO or CAMT\.053.*review the entries before saving/);
  assert.match(answer, /private manual cash, bank or credit card account.*Under Organize, choose Set up a rule.*matching manual entries and supported statement imports in that account/);
  assert.match(answer, /Bank connections are optional.*SimpleFIN Bridge is a separate paid service/);
  assert.equal(workspaceCommands.find(({ id }) => id === topic.command)?.href, '/import');
});

test('the public privacy guide describes proposed billing separately from bank linking', () => {
  const entry = guideTopic('privacy', 'connect-billing-data');
  assert.ok(entry);
  const answer = entry.paragraphs.join(' ');
  assert.match(answer, /Public enrollment for Mintea Connect is closed/);
  assert.match(answer, /If Connect is offered.*Stripe’s hosted checkout/);
  assert.match(answer, /RevenueCat uses a pseudonymous billing identifier and store purchase data/);
  assert.match(answer, /does not send bank sign-in credentials, access tokens, balances or financial transaction history.*for Connect billing/);
  assert.ok(guideResults('privacy', 'RevenueCat').some(({ id }) => id === entry.id));
});
test('bank update help distinguishes a Plaid sync from reloading saved data', () => {
  const answer = guideTopic('help', 'bank').paragraphs.join(' ');
  assert.match(answer, /Refresh banks to sync transactions and check the latest balances available from Plaid/);
  assert.match(answer, /pulling down on Overview or Accounts reloads the data already saved in Mintea/);
  assert.match(answer, /Check your bank directly for current balances/);
});

test('plain split and purchase organization searches work in Help and the workspace', () => {
  for (const [id, queries] of [
    ['split-purchase', ['split transaction', 'How do I split a purchase?', 'Add split', 'edit transaction split']],
    ['organize-purchase', ['add a note', 'add a memo to my purchase', 'add tags to a transaction', 'edit transaction memo']],
  ]) {
    const topic = guideTopic('help', id);
    for (const query of [topic.title, ...queries]) {
      assert.equal(guideResults('help', query)[0], topic, query);
      for (const native of [false, true]) {
        assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, { pathname: '/help', params: { topic: id } }, query);
      }
    }
  }
  assert.equal(guideResults('help', 'split purchase using a receipt')[0]?.id, 'receipt-prices');
  assert.equal(guideResults('help', 'create a custom category')[0]?.id, 'organize-purchase');
  assert.equal(searchWorkspaceCommands('create a custom category')[0]?.href, '/categories');
});

test('no-bank and manual rule questions open the relevant Help on web and mobile', () => {
  for (const [topicId, queries] of [
    ['manual', ['no bank connection', 'Can I use Mintea without a bank?', 'How do I start without connecting a bank?',
      'Do I have to connect my bank?', 'Do I have to link my bank account?', 'Is a bank connection required?',
      'Is bank sync required?', 'Use without a bank account', 'Start without linking a bank account']],
    ['manual-rules', ['manual rules', 'free rules', 'Can I use rules without connecting my bank?',
      'Do manual rules work with statement imports?', 'free manual transaction rules', 'private manual account rules']],
  ]) {
    const topic = guideTopic('help', topicId);
    const href = { pathname: '/help', params: { topic: topicId } };
    for (const query of [...queries, topic.title]) {
      assert.equal(guideResults('help', query)[0], topic, query);
      assert.equal(guideResults('help', query, false)[0], topic, query);
      for (const native of [false, true]) {
        const search = (value) => searchWorkspaceCommands(value, native);
        assert.deepEqual(search(query)[0]?.href, href, query);
        assert.deepEqual(submittedSearchResult(query, '', 0, [], search)?.href, href, query);
      }
    }
  }

  const manual = guideTopic('help', 'manual');
  assert.match(manual.paragraphs.join(' '), /Add manual account.*Import statements.*add a manual account while your file is open/);
  assert.match(manual.paragraphs.join(' '), /Bank linking availability.*manual accounts and free statement imports/);
  assert.equal(manual.command, 'add-account');
  const rules = guideTopic('help', 'manual-rules');
  assert.match(rules.paragraphs.join(' '), /In Activity, open a saved purchase or deposit.*account you own.*Under Organize, choose Set up a rule/);
  assert.match(rules.paragraphs.join(' '), /future entries you record by hand or import from a supported statement file in that account.*chosen category takes priority.*existing transactions keep their saved details/);
  assert.equal(workspaceCommands.find(({ id }) => id === rules.command)?.href, '/(tabs)/transactions');
  assert.equal(guideResults('help', 'transaction rules')[0], rules);
  for (const native of [false, true]) {
    assert.equal(searchWorkspaceCommands('transaction rules', native)[0]?.href, '/rules');
  }
});

test('bank-linking searches lead to a status check and statement imports retain a free route', () => {
  for (const query of ['connect bank', 'connect a bank', 'link bank', 'bank linking availability']) {
    assert.equal(searchWorkspaceCommands(query)[0]?.label, 'Bank linking availability', query);
    assert.equal(searchSettings(query, false)[0]?.label, 'Bank linking availability', query);
  }
  for (const search of [searchWorkspaceCommands, searchSettings]) {
    assert.match(search('import transactions', false)[0]?.detail, /without linking a bank/);
  }
});

test('requests to import a file or edit a saved rule lead to the action and its matching Help topic', () => {
  for (const [topicId, route, queries] of [
    ['import', '/import', ['Can I import without linking my bank?', 'Upload a CSV without a bank connection',
      'Import statements without connecting a bank account', 'import transactions without bank sync']],
    ['manual-rules', '/rules', ['edit manual rules', 'Manage saved rule', 'Pause manual account rule', 'edit manual transaction rules']],
  ]) {
    for (const query of queries) {
      for (const available of [false, true]) assert.equal(guideResults('help', query, available)[0]?.id, topicId, query);
      for (const native of [false, true]) assert.equal(searchWorkspaceCommands(query, native)[0]?.href, route, query);
    }
  }
});

test('the public import guide explains what a migration CSV brings over', () => {
  const topic = guideTopic('help', 'import');
  const answer = topic.paragraphs.join(' ');
  assert.match(answer, /Plan next import.*Monthly for 6 months.*Review the dates and import the calendar file yourself/);
  assert.match(answer, /File imports are free and work without bank linking.*transaction CSV from your bank, Monarch Money or Rocket Money/);
  assert.match(answer, /Preview sends the selected account details and currency.*server to check for matches.*dates, amount and descriptions.*original statement text.*hidden, transfer or card payment flags.*transaction and clearing dates.*Only transactions you approve/);
  assert.equal(guideResults('help', 'Check for imported rows')[0]?.id, 'import');
  assert.match(answer, /Import sends the included rows again.*skipped some rows after preview.*Check for imported rows sends those details again.*no transactions.*open Activity instead/);
  assert.match(answer, /Skip flagged rows when offered.*narrower export.*copy of your CSV.*Apple Card.*deselect individual entries before previewing/);
  assert.match(answer, /checks both descriptions on this device.*miss a number or flag a reference.*Skip rows with possible card numbers.*corrected file.*Preview, Import and Check/);
  assert.match(answer, /Keep full text sends those references for matching.*cannot override the card warning/);
  for (const query of ['possible full payment card numbers', 'skip rows with possible card numbers', 'choose corrected file']) {
    assert.equal(guideResults('help', query)[0]?.id, 'import', query);
  }
  assert.match(answer, /review one account at a time.*keep matching categories after preview.*Notes and tags stay in your file.*Enter balances separately/);
  assert.equal(workspaceCommands.find(({ id }) => id === topic.command)?.href, '/import');
});

test('bill and bank cost searches keep their existing results', () => {
  assert.equal(guideResults('help', 'subscription price')[0]?.id, 'subscriptions');
  assert.equal(guideResults('help', 'compare prices')[0]?.id, 'negotiate-bills');
  assert.equal(guideResults('help', 'bank charge')[0]?.id, 'wrong-charge');
  assert.equal(guideResults('help', 'SimpleFIN fee')[0]?.id, 'simplefin');
  for (const native of [false, true]) {
    assert.equal(searchWorkspaceCommands('compare prices', native)[0]?.id, 'bill-negotiation');
    assert.equal(searchWorkspaceCommands('bank fee', native)[0]?.id, 'import');
    for (const query of ['tracked subscription prices', 'bank fees', 'Where can I get a free credit score without a credit card?',
      'Get a free credit report', 'Do I need a credit card for SimpleFIN?', 'Can I connect my bank without Plaid?',
      'Manage bank connections', 'transaction rules', 'billing error', 'billing cycle', 'cancel my subscription',
      'Cancel my internet subscription', 'phone bill', 'SimpleFIN billing']) {
      assert.ok(!guideResults('help', query).some(({ id }) => id === 'pricing'), query);
      assert.ok(!searchWorkspaceCommands(query, native).some(({ id }) => id === 'household-plan'), query);
      assert.ok(!searchSettings(query, native).some(({ id }) => id === 'household-plan'), query);
    }
  }
});

test('no-bank and manual rule guidance stays out of other workspace tasks', () => {
  for (const query of ['Manage bank connections', 'bank connection interrupted', 'Can I connect my bank without Plaid?',
    'statement import', 'pay my credit card', 'transfer between manual accounts', 'automatic savings rules']) {
    assert.ok(!guideResults('help', query).some(({ id }) => id === 'manual-rules'), query);
    for (const native of [false, true]) {
      assert.ok(!searchWorkspaceCommands(query, native).some(({ id }) => id === 'no-bank-guide' || id === 'manual-rules-guide'), query);
    }
  }
});

test('Wallet statement help explains Apple Card file review and where payments belong', () => {
  for (const query of ['Apple Card', 'Wallet monthly statement']) {
    assert.equal(guideResults('help', query)[0]?.id, 'import', query);
    for (const native of [false, true]) {
      assert.equal(searchWorkspaceCommands(query, native)[0]?.href, '/import', query);
      assert.equal(searchSettings(query, native)[0]?.path, '/import', query);
    }
  }
  const details = guideTopic('help', 'import').paragraphs.join(' ');
  assert.match(details, /Card Balance.*Export Transactions.*USD credit card you own.*Purchased By.*each month/);
  assert.match(details, /payments count as transfers.*link each card payment.*Refunds and credits reduce spending.*does not update your balance/);
});

test('duplicate deposit and card payment help explains the review and reversible hide', () => {
  for (const query of ['pending refund', 'refund pending']) assert.equal(guideResults('help', query)[0].id, 'totals');
  for (const query of ['duplicate card payment', 'duplicate refund', 'duplicate deposit', 'double counted deposit', 'bank posted twice']) {
    assert.equal(guideResults('help', query)[0].id, 'import');
  }
  const guide = guideResults('help', 'duplicate card payment')[0];
  assert.match(guide.paragraphs.join(' '), /Review overlaps.*refunds and card payments.*deposits and refunds in linked checking and savings.*check Activity.*bank entry stays visible.*undo a hide/);
});

test('SimpleFIN help explains already imported and changed transactions', () => {
  const topic = guideTopic('help', 'simplefin');
  for (const query of ['SimpleFIN already imported', 'SimpleFIN changed transaction', 'SimpleFIN duplicate transaction', 'SimpleFIN import receipt', 'check import receipt', 'SimpleFIN import interrupted']) {
    assert.equal(guideResults('help', query)[0], topic, query);
  }
  const help = topic.paragraphs.join(' ');
  assert.match(help, /New SimpleFIN setup, previews and imports are paused.*manage a saved connection.*Statement files are free/);
  assert.match(help, /private import receipt.*posting could be skipped.*edited, moved, split or deleted.*different destination/);
  assert.match(help, /date, amount, currency and description with Activity.*correction manually/);
  assert.match(help, /check Activity.*before importing a statement/);
  assert.match(help, /Forget SimpleFIN connection.*revoke access in SimpleFIN.*imported transactions and private import receipts stay/);
});

test('interrupted bank help points to the saved connections and distinguishes importing a statement', () => {
  const topic = guideTopic('help', 'bank-return');
  for (const query of ['bank connection interrupted', 'expired bank sign in', 'different bank', 'lost bank connection',
    'bank sign in stuck', 'Plaid timed out', 'check bank connections']) {
    assert.equal(guideResults('help', query)[0]?.id, 'bank-return', query);
  }
  assert.equal(topic.command, 'bank-settings');
  assert.deepEqual(workspaceCommands.find(({ id }) => id === topic.command)?.href,
    { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } });
  const help = topic.paragraphs.join(' ');
  assert.match(help, /Check bank connections.*can still finish.*avoid adding the same bank twice/);
  assert.equal(guideResults('help', 'retry this bank connection')[0]?.id, 'bank-return');
  assert.match(help, /New live connections and reconnecting are paused.*check its status or disconnect/);
  assert.doesNotMatch(help, /Retry this bank connection|Continue to connect/);
  assert.match(help, /unfinished sign-in.*bank limit.*leaving a Family or deleting your account.*contact support/);
  assert.match(help, /Import statements.*existing account.*manual account/);
  assert.equal(guideResults('help', 'missing new transactions')[0].id, 'bank');
  assert.equal(guideResults('help', 'SimpleFIN Bridge')[0].id, 'simplefin');
  assert.equal(guideResults('help', 'QFX')[0].id, 'import');
});

test('an unsupported bank leads to free statement import across Help and Search', () => {
  for (const query of ["can't find my bank", 'can’t find my bank', 'cannot find my bank', 'unsupported bank',
    'bank not supported', 'bank unavailable', 'bank not listed', 'my bank isn’t listed']) {
    assert.equal(guideResults('help', query)[0]?.id, 'unsupported-bank', query);
    for (const native of [false, true]) {
      assert.equal(searchWorkspaceCommands(query, native)[0]?.href, '/import', query);
      assert.equal(searchSettings(query, native)[0]?.path, '/import', query);
    }
  }
  const topic = guideTopic('help', 'unsupported-bank');
  assert.equal(topic.command, 'import');
  assert.match(topic.paragraphs.join(' '), /File imports are free.*existing account.*manual account.*separate paid SimpleFIN/);
  assert.match(topic.paragraphs.join(' '), /support address is configured.*Prepare bank coverage email.*public name, country or market, and account type.*your email app/);
  for (const query of ['CSV', 'OFX', 'QFX', 'QBO', 'QuickBooks Web Connect', 'CAMT.053', 'camt.053.001.10', 'ISO 20022 XML', 'SimpleFIN Bridge']) {
    assert.ok(searchSettings(query, false).some((result) => result.path === '/import'), query);
  }
});

test('bank alternative searches show public guidance and explicit SimpleFIN searches find the matching help', () => {
  for (const allowsActivity of [true, false]) {
    for (const phrase of ['alternative to Plaid', 'Plaid alternative', 'other bank provider', 'another bank connection method',
      'How can I link my bank without Plaid?']) {
      const topic = guideResults('help', phrase, allowsActivity)[0];
      assert.equal(topic?.id, 'unsupported-bank', phrase);
      assert.match(topic.paragraphs.join(' '), /Download or Export transactions.*File imports are free.*only offers PDFs.*record transactions by hand in Activity/);
      if (!allowsActivity) assert.doesNotMatch(topic.paragraphs.join(' '), /subscribe|setup token|preview with SimpleFIN/i);
    }
    for (const phrase of ['Open SimpleFIN', 'check my SimpleFIN access', 'manage SimpleFIN connection']) {
      const topic = guideResults('help', phrase, allowsActivity)[0];
      assert.equal(topic?.id, 'simplefin', phrase);
      if (!allowsActivity) assert.match(topic.paragraphs.join(' '), /Manage SimpleFIN connection/);
    }
  }
});

test('Settings and Help distinguish sign-out at one web address from sign-out on other devices', () => {
  for (const [topic, queries] of [
    ['session', [
      'log out of all tabs', 'How do I log out of all tabs in this browser?', 'log off all tabs', 'logout all browser tabs',
      'switch user', 'switch to another account', 'sign in as a different user', 'sign in with another account', 'sign out here too',
      'log out of every tab', 'log out only this browser', 'switch user without signing out', 'switch to a different account',
    ]],
    ['other-sessions', [
      'sign out on another device', 'log out of another device', 'log out on another phone',
      'logout everywhere', 'sign out everywhere', 'log out all devices', 'How do I sign out on all devices?',
      'log out of all my devices', 'log out of all tabs on another device', 'sign out of every device',
      'sign out on another computer', 'log out all sessions', 'sign out everywhere except here', 'log out from another device',
      'logout everywhere except this device',
    ]],
  ]) {
    for (const query of queries) {
      assert.equal(guideResults('help', query)[0]?.id, topic, query);
      for (const native of [false, true]) {
        const result = searchSettings(query, native)[0];
        assert.equal(result?.topic, topic, query);
        assert.equal(result.section, 'access', query);
      }
    }
  }
  const help = guideTopic('help', 'session').paragraphs.join(' ');
  assert.match(help, /all tabs at the same Mintea web address.*signed in at another Mintea web address, sign out there too/);
});

test('Help explains how to end both the other sessions and the current sign-in', () => {
  const result = guideResults('help', 'logout everywhere')[0];
  const help = result.paragraphs.join(' ');
  assert.match(help, /Settings → Access → Sign out other devices.*Confirm sign-out.*tabs sharing this login stay signed in/);
  assert.match(help, /Sign out here too after Mintea confirms the other-device sign-out.*opens the usual sign-out review for this device.*Check your email and confirm/);
  assert.match(help, /Other sessions cannot renew.*current access expires/);
  assert.equal(result.command, 'other-sessions');
});

test('Help and account deletion explain how to recover an existing Google or Apple sign-in', () => {
  const signIn = guideTopic('help', 'sign-in');
  for (const query of ['Continue with Google', 'Previously used Google?', 'Used Google on the web?']) {
    assert.equal(guideResults('help', query)[0], signIn, query);
  }
  const help = signIn.paragraphs.join(' ');
  const deletion = deletionSections.find(({ title }) => title === 'If you can’t sign in or finish').paragraphs.join(' ');
  for (const copy of [help, deletion]) {
    assert.match(copy, /If you use a Mintea password, choose Forgot your password\?/);
    assert.match(copy, /Continue with Google or Sign in with Apple when available, then select the same account/);
    assert.match(copy, /If Continue with Google is unavailable, choose Previously used Google\? on the web or Used Google on the web\? in the iOS or Android app/);
    assert.match(copy, /Enter the verified email address you used with Google and choose Send reset link.*newest link in the browser or on the device that requested it.*Mintea password for your existing account/);
    assert.match(copy, /If Sign in with Apple is unavailable, choose Forgot your password\?.*exact email on your Mintea account.*Hide My Email.*Apple Account settings.*relay address.*browser or Mintea app where you requested it/);
    assert.match(copy, /If you enabled two-factor sign-in, use an enrolled authenticator/);
  }
  assert.match(help, /If sign-in fails while opening the iOS or Android app, choose Home when it appears to return to Welcome/);
  for (const query of ['expired signup link', 'already used confirmation link', 'password reset link in mail app']) {
    assert.equal(guideResults('help', query)[0], signIn, query);
  }
  assert.match(help, /Resend confirmation on the sign-in screen.*link expired, was already used, or failed after opening inside your mail app.*fresh confirmation or password reset.*newest link in the browser or Mintea app where you made the request/);
  for (const query of ['Apple relay recovery', 'Hide My Email', 'Apple relay forwarding']) {
    assert.equal(guideResults('help', query)[0], signIn, query);
  }
  assert.match(help, /check spam or use Account support on this page without signing in/);
  assert.match(deletion, /If forwarding fails, you can request deletion by email without signing in/);
  assert.match(guideTopic('help', 'session').paragraphs.join(' '), /When you see Choose a Google account, use it to select the other account/);
});

test('Help finds balance privacy and opens the existing Overview control', () => {
  const topic = guideTopic('privacy', 'screen');
  for (const kind of ['help', 'privacy']) {
    for (const query of ['hide balances', 'How do I hide my balances?', 'show balance', 'mask balances', 'screen privacy']) {
      assert.equal(guideResults(kind, query)[0], topic, query);
    }
  }
  assert.deepEqual(workspaceCommands.find(({ id }) => id === topic.command)?.href,
    { pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } });
  assert.match(topic.paragraphs.join(' '), /Other pages still show your records.*Device app lock/);
});

test('everyday help follows current search, account and recovery controls', () => {
  const help = (query, id) => {
    const result = guideResults('help', query)[0];
    assert.equal(result?.id, id, query);
    return result.paragraphs.join(' ');
  };
  assert.match(help('merchant search', 'find-purchase'), /Search transactions.*Start new search.*Keep current search/);
  assert.match(help('find amount currency', 'find-amount'), /CHF -12.34.*Across currencies.*clears the previous currency filter/);
  assert.match(help('check update', 'category-update'), /Actions → Categorize.*Check update.*does not send the edit again.*Undo/);
  assert.match(help('switch account locked', 'session'), /Switch account or Sign out on the lock screen/);
  assert.match(help('switch account', 'session'), /clears savings goals and scenarios kept only for this session.*keep synced goals.*Save on this device/);
  assert.match(guideTopic('help', 'session').paragraphs.join(' '), /check account access.*Switch account or Sign out.*sign out offline/);
  assert.match(help('cancel reading receipt', 'receipt-prices'), /uploads and scanning are paused.*Paste receipt text/);
  assert.match(help('view accounts chart', 'worth'), /View accounts below the chart/);
  const subscription = guideTopic('help', 'subscriptions');
  assert.equal(subscription.command, 'bill-cancellation');
  assert.equal(subscription.billGuide, 'cancel');
  assert.match(subscription.paragraphs.join(' '), /without tracking.*under Active.*Cancellation options.*once the provider confirms/);
  assert.match(help('negotiate bills', 'negotiate-bills'), /written quote.*directly with your provider.*Compare prices/);
});

test('privacy search routes local sign-out and account switches to the session controls', () => {
  for (const query of ['sign out', 'log out', 'log off', 'logout', 'switch account', 'switch accounts',
    'switch user', 'sign out of this browser', 'sign out at this web address', 'log out on my phone']) {
    assert.equal(guideResults('privacy', query)[0]?.id, 'device-session', query);
  }
  const topic = guideTopic('privacy', 'device-session');
  const text = topic.paragraphs.join(' ');
  assert.match(text, /Profile or Settings → Access.*Sign out or Switch account.*check the current email address/);
  assert.match(text, /all tabs at the same Mintea web address.*Mintea stays signed in elsewhere.*unsaved drafts.*savings goals or scenarios kept only for this session.*synced goals and plans saved on this device.*Files you downloaded remain/);
  assert.deepEqual(workspaceCommands.find((command) => command.id === topic.command)?.href,
    { pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } });
});

test('public Help separates finding a score from getting an official report and links to the private journal', () => {
  const topic = guideTopic('help', 'credit-score');
  for (const query of ['get my credit score', 'free credit score', 'credit score reporting', 'export credit history',
    'where can I find my credit score?', 'FICO score', 'VantageScore', 'check my credit score']) {
    assert.equal(guideResults('help', query)[0], topic, query);
  }
  assert.equal(guideResults('help', 'get my free credit report')[0]?.id, 'free-credit-reports');
  assert.equal(topic.creditReportLinkLabel, undefined);
  assert.equal(workspaceCommands.find(({ id }) => id === topic.command)?.href, '/credit');
  const copy = topic.paragraphs.join(' ');
  assert.match(copy, /bank or credit card app.*score date.*bureau.*scoring model/);
  assert.match(copy, /does not pull your credit file or calculate a score/);
  assert.match(copy, /private to you.*Export review dates/);
  assert.match(copy, /Plan a report check-in.*future date.*Personal check-in.*may see it/);
});

test('Help and Search separate scores, official reports and recorded dates in everyday questions', () => {
  for (const [topic, queries] of [
    ['credit-score', ['get my free credit score', 'What is my credit score?', 'check my credit score for free',
      'where can I get my FICO score?', 'show me my VantageScore', 'how do I find my free Vantage Score?',
      'request my credit score', 'where can I request a free FICO score?']],
    ['free-credit-reports', ['review my credit report', 'show my free credit report', 'get my credit reports for free',
      'where can I view my credit reports?', 'get a copy of my credit report',
      'get a free copy of my credit report', 'request a copy of my free credit report',
      'where can I get a copy of my credit report for free?']],
  ]) {
    for (const query of queries) {
      assert.equal(guideResults('help', query)[0]?.id, topic, query);
      for (const native of [false, true]) {
        assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, { pathname: '/help', params: { topic } }, query);
      }
    }
  }
  for (const query of ['record my credit report review date', 'edit my review date', 'log a report review date']) {
    assert.equal(guideResults('help', query)[0]?.command, 'credit', query);
    assert.equal(searchWorkspaceCommands(query)[0]?.href, '/credit', query);
  }
});

test('credit report protections and card disputes lead to different instructions', () => {
  for (const query of ['dispute credit report', 'dispute an error on my credit report',
    'dispute a credit report error', 'dispute errors on my credit reports', 'freeze my credit',
    'credit freeze', 'how do I unfreeze my credit?', 'credit fraud alert', 'fraud alert', 'Equifax freeze']) {
    assert.equal(guideResults('help', query)[0]?.id, 'credit-protection', query);
    assert.equal(searchWorkspaceCommands(query)[0]?.href, '/credit', query);
  }
  const protection = guideTopic('help', 'credit-protection');
  assert.equal(protection.command, 'credit');
  assert.match(protection.paragraphs.join(' '), /You do not need a Mintea account.*Dispute an error.*Freeze or unfreeze.*Fraud alert/);
  for (const query of ['dispute Experian credit report', 'dispute an error with Experian',
    'dispute credit report with TransUnion', 'Equifax report dispute']) {
    assert.equal(guideResults('help', query)[0], protection, query);
    for (const native of [false, true]) {
      assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, { pathname: '/help', params: { topic: 'credit-protection' } }, query);
    }
  }
  for (const query of ['dispute a debit card charge', 'dispute credit card payment', 'dispute a transaction',
    'credit card dispute', 'debit card charge dispute', 'dispute a charge on my credit card',
    'how do I dispute a payment on my debit card?', 'card transaction dispute']) {
    assert.equal(guideResults('help', query)[0]?.id, 'wrong-charge', query);
    assert.deepEqual(searchWorkspaceCommands(query)[0]?.href, { pathname: '/help', params: { topic: 'wrong-charge' } }, query);
  }
  assert.equal(guideResults('help', 'dispute')[0]?.id, 'wrong-charge');
  assert.ok(!searchWorkspaceCommands('freeze credit card').some(({ id }) => id === 'credit'));
  assert.ok(!searchWorkspaceCommands('fraud alert reader@example.test').some(({ id }) => id === 'credit'));
});

test('bill status searches lead to history while starting a cancellation still opens provider steps', () => {
  for (const query of ['check my cancellation request', 'cancel subscription status', 'subscription cancellation history',
    'check the status of my cancellation request', 'check the status of my negotiation request',
    'negotiation request status', 'what is the status of my bill negotiation request?', 'cancellation status',
    'cancellation request history', 'negotiation request history', 'my subscription cancellation requests']) {
    const help = guideResults('help', query)[0];
    assert.equal(help?.id, 'bill-request-status', query);
    assert.equal(help.command, 'bill-requests');
    assert.deepEqual(searchWorkspaceCommands(query)[0]?.href,
      { pathname: '/(tabs)/bills', params: { fromOverview: 'requests' } }, query);
    assert.match(help.paragraphs.join(' '), /Bill requests.*provider.*schedule/);
  }
  assert.equal(guideResults('privacy', 'bill concierge')[0]?.id, 'bill-requests');
  assert.equal(guideResults('help', 'stop a subscription')[0]?.id, 'subscriptions');
  assert.equal(guideResults('help', 'cancel a subscription')[0]?.id, 'subscriptions');
  assert.equal(searchWorkspaceCommands('cancel a subscription')[0]?.id, 'bill-cancellation');
  for (const query of ['cancel subscriptions', 'cancel my subscriptions', 'stop my subscriptions']) {
    assert.equal(guideResults('help', query)[0]?.id, 'subscriptions', query);
  }
  for (const query of ['negotiate bills', 'compare bills', 'compare a bill', 'compare my bills']) {
    assert.equal(guideResults('help', query)[0]?.id, 'negotiate-bills', query);
  }
});

test('everyday questions about a service or free score open fixed guidance in Help and Search', () => {
  const cancellation = { pathname: '/(tabs)/bills', params: { fromOverview: 'cancel' } };
  const negotiation = { pathname: '/(tabs)/bills', params: { fromOverview: 'compare-prices' } };
  const score = { pathname: '/help', params: { topic: 'credit-score' } };
  for (const [query, topic, href] of [
    ['Cancel my Netflix subscription!', 'subscriptions', cancellation],
    ['negotiate my internet bill', 'negotiate-bills', negotiation],
    ['How do I lower my phone bill?', 'negotiate-bills', negotiation],
    ['Reduce my cell-phone bill', 'negotiate-bills', negotiation],
    ["what's my credit score", 'credit-score', score],
    ['What’s my credit score?', 'credit-score', score],
    ['Where can I get a free credit score without a credit card?', 'credit-score', score],
  ]) {
    assert.equal(guideResults('help', query)[0]?.id, topic, query);
    for (const native of [false, true]) {
      assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, href, query);
    }
  }
});

test('related tasks do not trigger cancellation, negotiation or a public credit score lookup', () => {
  const topics = ['subscriptions', 'negotiate-bills', 'credit-score'];
  const commands = ['bill-cancellation', 'bill-negotiation', 'credit-score-guide'];
  for (const query of [
    'cancel tracking my Netflix subscription',
    'cancel notifications for my Netflix subscription',
    'cancel my Netflix subscription reminder',
    'cancel my subscription and add another subscription',
    'stop my credit card payment',
    'negotiate my internet service',
    'pay my phone bill',
    'lower my credit card interest',
    'where can I get a free credit score without a credit card reader@example.test',
    'what is my credit score 751',
  ]) {
    assert.ok(!guideResults('help', query).some(({ id }) => topics.includes(id)), query);
    for (const native of [false, true]) {
      assert.ok(!searchWorkspaceCommands(query, native).some(({ id }) => commands.includes(id)), query);
    }
  }
});

test('public Help explains where to get free credit reports without a Mintea account', () => {
  const topic = guideTopic('help', 'free-credit-reports');
  assert.equal(guideResults('help', 'get my credit report')[0], topic);
  assert.equal(guideResults('help', 'AnnualCreditReport.com')[0], topic);
  assert.equal(guideResults('help', 'Get a free US credit report')[0], topic);
  assert.equal(topic.creditReportLinkLabel, 'Open AnnualCreditReport.com');
  assert.equal(topic.command, undefined);
  assert.match(topic.paragraphs.join(' '), /free U\.S\. credit reports.*Equifax, Experian, and TransUnion each week.*Credit scores are separate.*do not need a Mintea account.*directly on AnnualCreditReport\.com/);
});

test('saved receipt access and manual splits remain reachable without promising capture', () => {
  assert.equal(guideResults('help', 'scan saved receipt')[0]?.id, 'receipt-prices');
  const help = guideTopic('help', 'receipt-prices').paragraphs.join(' ');
  assert.match(help, /uploads and scanning are paused.*open a saved receipt.*enter its prices by hand/);
  assert.match(help, /Calculate from receipt.*Paste receipt text.*assign a category/);
  assert.doesNotMatch(help, /Save receipt during review|Read item prices on this device/);
  assert.match(help, /Review allocation.*one category.*Details.*Save split/);
  assert.match(guideTopic('privacy', 'receipt-storage').paragraphs.join(' '), /downloads a copy after an access check.*Saving a split stores the reviewed category amounts/);
});

test('access and correction guides describe the limits of a local change', () => {
  const help = (id) => guideTopic('help', id).paragraphs.join(' ');
  assert.match(help('manual'), /Add manual account.*Record activity.*manual balance is a separate reading/);
  assert.match(help('find-amount'), /Find exact amount.*money out.*money in.*other filters stay in place/);
  assert.match(help('find-purchase'), /coffee seattle.*note.*reverse order.*digits or punctuation/);
  assert.match(help('find-amount'), /split purchase.*amount of each matching part.*total on your statement/);
  assert.match(help('wrong-charge'), /contact the issuer.*cannot reverse a charge or open a dispute/);
  assert.match(help('bank-restore'), /Review bank amount.*Review bank date.*restore one field.*future bank updates/);
  assert.match(help('sign-in-email'), /Settings → Access → Sign-in email.*both inboxes.*confirmed email in People/);
  assert.match(help('sign-in-email'), /requires a Mintea account that signs in only with email/);
  assert.match(help('sign-in-email'), /all four optional alert email topics turn off.*stay off if you change back.*Alerts → Preferences/);
  assert.match(help('sign-in-email'), /New Family invitations and joining are paused.*older links/);
  assert.doesNotMatch(help('sign-in-email'), /resend|resent/i);
  assert.match(guideTopic('privacy', 'storage').paragraphs.join(' '), /current inbox and your proposed address/);
  assert.match(guideTopic('privacy', 'providers').paragraphs.join(' '), /latest date, amount and currency.*separately from your edits/);
  assert.match(help('authenticator'), /Keep that session open.*Two-factor sign-in.*password reset cannot replace/);
  assert.equal(guideTopic('help', 'authenticator').command, undefined);
  assert.match(help('session'), /Before you uninstall Mintea.*sign out and wait for the sign-in screen.*Sign out other devices/);
  assert.match(guideTopic('privacy', 'site-storage').paragraphs.join(' '), /iPhone or iPad.*after you uninstall.*before restoring.*sign in again/);
  assert.match(help('other-sessions'), /Settings → Access → Sign out other devices.*tabs sharing this login stay signed in.*cannot renew.*current access expires.*does not erase files/);
  assert.match(help('invitation'), /never joins a Family automatically.*Family → People.*Switch account.*sign-in email/);
  assert.match(help('invitation'), /invitations and joining are paused.*older link.*revoke a pending invitation/);
  assert.doesNotMatch(help('invitation'), /paste the link|Check invitation|accept the invitation/i);
  assert.match(help('leave-family'), /Signing out keeps your Family membership.*Separation review.*lose access/);
  assert.match(guideTopic('privacy', 'family').paragraphs.join(' '), /People shows your sign-in email.*does not hide your email/);
});

test('public disclosures describe private scores, device-only receipt scans, and sandbox services', () => {
  const text = (id) => guideTopic('privacy', id).paragraphs.join(' ');
  assert.match(text('credit'), /private Credit center.*excluded from shared reports.*eligible for removal in a cleanup run 30 days after provider cleanup/);
  assert.match(text('receipt-storage'), /paused on iOS and Android.*paused on the web.*recognized text on your device.*private Supabase storage/);
  assert.match(text('receipt-storage'), /Existing attachments remain available to open, download or remove/);
  assert.match(text('device'), /temporary workspace.*secure storage.*Synced goals are stored online/);
  assert.match(text('bill-requests'), /time-limited.*confirm cancellation or accept a quote yourself/);
  assert.match(text('test-transfers'), /New Dwolla Sandbox transfers are paused.*synthetic accounts.*Dwolla Sandbox.*No real funds move/);
});

test('account email delivery is visible separately from optional notifications', () => {
  const storage = guideTopic('privacy', 'storage');
  for (const phrase of ['account email', 'Resend password reset']) {
    assert.equal(guideResults('privacy', phrase)[0]?.id, storage.id, phrase);
  }
  assert.match(storage.paragraphs.join(' '), /Resend.*recipient address.*message.*delivery status.*reminders/i);
  assert.match(guideTopic('help', 'sign-in').paragraphs.join(' '), /can’t send account email.*Account support.*passwords/i);
  assert.match(guideTopic('help', 'invitation').paragraphs.join(' '), /Privacy contact.*without forwarding the private link/);
  assert.match(storage.paragraphs.join(' '), /ImprovMX to a Gmail inbox.*anything you attach.*verification links/);
});

test('support mail distinguishes forwarding records, inbox copies and replies from account email', () => {
  const storage = guideTopic('privacy', 'storage');
  for (const kind of ['help', 'privacy']) {
    for (const phrase of ['support email privacy', 'email logs', 'support replies']) {
      assert.equal(guideResults(kind, phrase)[0]?.id, storage.id, phrase);
    }
  }
  const text = storage.paragraphs.join(' ');
  assert.match(text, /ImprovMX keeps delivery logs for seven days.*subject line, message ID, sender, recipient and forwarding address/);
  assert.match(text, /seven days apply only to these logs.*Messages can stay in mailboxes longer/);
  assert.match(text, /When Mintea uses Resend for a support reply.*email address, the reply, any quoted messages and delivery information/);
  assert.match(publicProviderNotice, /Use a general subject line because email providers can log it/);
});

test('email opt-out searches open the same reviewable preferences on web and mobile', () => {
  const href = { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } };
  const topic = guideTopic('help', 'alert-email');
  assert.deepEqual(workspaceCommands.find(({ id }) => id === topic.command)?.href, href);
  for (const query of [topic.title, 'stop alert emails', 'unsubscribe from Mintea emails', 'email notifications',
    'weekly review email', 'Family access notice', 'opt out of optional emails', 'Turn off optional alert emails']) {
    assert.equal(guideResults('help', query)[0]?.id, topic.id, query);
    for (const native of [false, true]) {
      assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, href, query);
      assert.deepEqual(searchSettings(query, native)[0]?.path, href, query);
    }
  }
  const copy = topic.paragraphs.join(' ');
  assert.match(copy, /All four start off.*Mintea starts sending at most one new optional email in any 24 hours.*three in any seven days.*Emails can reach your inbox later.*Monday at 9 AM/);
  assert.match(copy, /past optional alert email.*Unsubscribe in your inbox/);
  assert.match(copy, /Eligible links work without signing in for at least 60 days.*current address/);
  assert.match(copy, /stops topics that have stayed on since the email.*older links were already removed/);
  assert.match(copy, /link is unavailable.*later choice, open Alerts → Preferences.*can’t sign in, use Account support/);
  assert.match(copy, /Where available, Family access emails are separate from optional alerts and Quiet hours/);
  const privacy = guideTopic('privacy', 'alerts').paragraphs.join(' ');
  assert.match(privacy, /75 days after the last send attempt or a later verified report of sending, delay or delivery/);
  assert.match(privacy, /sent does not confirm it reached your inbox/);
  assert.match(privacy, /always appears in Alerts.*When Family access email is available/);
  assert.equal(guideResults('privacy', 'alert emails')[0]?.id, 'alerts');
  assert.match(guideTopic('privacy', 'alerts').paragraphs.join(' '),
    /saves which alerts you read, snooze or dismiss.*across devices.*notifications off.*weekly review.*stop a pending reminder/);
  assert.match(guideTopic('privacy', 'alerts').paragraphs.join(' '), /Resend.*delivery reference.*permanent bounce.*75 days.*90 days/);
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /Check a recent deletion.*same browser tab or app.*seven days/);
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /before signing in again.*Retry device cleanup.*does not request another account deletion/);
  assert.equal(searchWorkspaceCommands('change my email')[0]?.id, 'email');
  assert.equal(searchSettings('unsubscribe', true)[0]?.id, topic.command);
  assert.equal(searchWorkspaceCommands('unsubscribe')[0]?.id, 'bill-cancellation');
  assert.equal(searchWorkspaceCommands('cancel Mintea subscription')[0]?.id, 'household-plan');
  assert.ok(!searchWorkspaceCommands('unsubscribe reader@example.test').some(({ id }) => id === topic.command));
});

test('quiet hours searches explain the personal schedule and open Alerts preferences', () => {
  const topic = guideTopic('help', 'alert-email');
  const href = { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } };
  for (const query of ['quiet hours', 'pause alert emails at night', 'How do I set quiet hours?', 'mute phone notifications overnight',
    'turn on quiet hours', 'turn off quiet hours', 'quiet hours for email', 'pause emails at night', 'quiet hours for notification emails']) {
    assert.equal(guideResults('help', query)[0], topic, query);
    for (const native of [false, true]) {
      const workspace = searchWorkspaceCommands(query, native)[0];
      const settings = searchSettings(query, native)[0];
      assert.deepEqual(workspace?.href, href, query);
      assert.deepEqual(settings?.path, href, query);
      assert.match(workspace.detail, /Quiet hours/);
      assert.match(settings.detail, /Quiet hours/);
    }
  }
  const copy = topic.paragraphs.join(' ');
  assert.match(copy, /Connection health, Budget updates, Family membership and Weekly review reminder.*delivery are paused.*Quiet hours to pause delivery of those four optional emails and matching phone notifications before Mintea sends them\. Messages already on their way can still arrive/);
  assert.match(copy, /records your household’s current time zone.*personal schedule when you travel/);
  assert.match(copy, /topic choices still apply.*check your Alerts inbox anytime.*Requested messages and account security emails can still arrive.*Family access notices in Alerts are always available/);
});

test('privacy explains invitation address retention even when an invitee never joins', () => {
  const topic = guideTopic('privacy', 'family');
  assert.equal(guideResults('privacy', 'invitation email')[0], topic);
  assert.match(topic.paragraphs.join(' '), /saves the invited email address.*no account.*expires.*revokes.*deletes their account/);
});

test('privacy search explains how Plaid phone labels and access tokens are used and removed', () => {
  const plaid = guideTopic('privacy', 'providers');
  assert.equal(guideResults('privacy', 'Plaid phone number')[0], plaid);
  const text = plaid.paragraphs.join(' ');
  assert.match(text, /Plaid can send spending categories.*correct it if needed.*Older records.*original category/);
  for (const [guide, topic] of [['privacy', 'storage'], ['help', 'import']]) {
    assert.match(guideTopic(guide, topic).paragraphs.join(' '),
      /can reveal medical care, donations.*Leave those rows out before Preview.*shared account/);
  }
  assert.match(text, /connect or reconnect a bank.*sends your Mintea user ID to Plaid/);
  assert.match(text, /bank username, password or verification code only in the Plaid or bank sign-in flow.*Mintea does not receive those details/);
  assert.match(text, /choose to enter a phone number.*sends it to Plaid.*connection owner/);
  assert.match(text, /add, change or remove.*Settings → Banks.*saved in Mintea.*doesn’t update.*Plaid or your bank/);
  assert.match(text, /keeps an access token on its server.*sync.*completed disconnection removes the token and the phone label.*Plaid and your bank handle their own records/);
  assert.match(text, /disconnect in Settings → Banks.*revoke access with Plaid or your bank.*does not by itself erase data already received/);
});

test('privacy search finds policy notice, site storage and signed-out rights guidance', () => {
  const revisionDate = new Date(`${privacyPolicyRevision.date}T00:00:00Z`);
  assert.equal(privacyPolicyRevision.displayDate, new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long', timeZone: 'UTC',
  }).format(revisionDate));
  const policy = guideTopic('privacy', 'policy-changes');
  assert.equal(guideResults('privacy', 'material change')[0], policy);
  assert.match(policy.paragraphs.join(' '), /revision date.*print or save.*earlier version.*Before a material change.*what is changing, why and when.*notify affected account holders.*ask before applying it/);
  const storage = guideTopic('privacy', 'site-storage');
  for (const query of ['cookies', 'tracking', 'site storage', 'Do Not Track', 'cross-site tracking', 'request logs', 'search privacy']) {
    assert.equal(guideResults('privacy', query)[0], storage);
  }
  assert.match(storage.paragraphs.join(' '), /tag or category group, Supabase checks the previous label.*search by amount.*URL used for a request.*earlier versions.*support messages/i);
  assert.match(storage.paragraphs.join(' '), /does not add advertising trackers.*same sign-in and preference storage.*Do Not Track/);
  assert.match(storage.paragraphs.join(' '), /browser storage.*appearance preferences.*keep you signed in.*clearing Mintea’s site data.*device secure storage/i);
  assert.match(storage.paragraphs.join(' '), /network, device and delivery information.*whether a message bounced.*does not sell your financial records or use them for targeted advertising/);
  for (const kind of ['help', 'privacy']) {
    for (const query of ['statement data', 'how is my statement processed?', 'statement privacy', 'what does preview send?']) {
      assert.equal(guideResults(kind, query)[0]?.id, 'storage', query);
    }
  }
  const filePrivacy = guideTopic('privacy', 'storage').paragraphs;
  for (const guidance of guideTopic('help', 'import').paragraphs.filter(line => /Preview sends|Import sends the included rows|Skip flagged rows|Skip rows with possible card numbers/.test(line))) {
    assert.ok(filePrivacy.includes(guidance));
  }
  assert.match(filePrivacy.join(' '), /Check for imported rows sends those details again.*adds no transactions.*open Activity instead/);
  assert.match(filePrivacy.join(' '), /reads statement files on your device.*Preview sends.*original statement text.*account or reference number.*after preview does not undo sending it.*copy of your CSV/);
  assert.match(filePrivacy.join(' '), /Older versions may send the text.*don’t remove earlier records.*without sending the number/);
  const request = guideTopic('privacy', 'privacy-request');
  for (const query of ['privacy rights', 'correct my data', 'withdraw consent', 'privacy complaint']) {
    assert.equal(guideResults('privacy', query)[0], request);
  }
  assert.match(request.paragraphs.join(' '), /Privacy contact.*access, a correction, withdrawal or deletion.*Family invitation even if you never joined Mintea.*case reference.*privacy review.*authority for your location/);
  assert.match(guideTopic('privacy', 'export').paragraphs.join(' '), /can’t sign in.*outside these exports.*Privacy contact/);
  assert.match(publicContactVerification, /verify your identity.*Wait for instructions before sending any documents.*Never send sign-in or reset links/);
});

test('foreign processing guidance identifies the responsible role and the public request route', () => {
  const foreign = guideTopic('privacy', 'foreign-providers');
  for (const kind of ['help', 'privacy']) {
    for (const query of ['outside Canada', 'foreign service providers', 'cross-border processing', 'privacy officer', 'Privacy and Security Lead']) {
      assert.equal(guideResults(kind, query)[0], foreign);
    }
  }
  const guidance = foreign.paragraphs.join(' ');
  assert.match(guidance, /outside Canada.*courts or government agencies.*access/);
  assert.match(guidance, /Privacy policy → Privacy contact.*Privacy and Security Lead.*written copy.*policies and practices.*countries.*collect, use, share or store/);
  assert.match(guidance, /don’t need an account or any financial details.*withdraw permission.*sample household/);
  assert.match(publicProviderNotice, /Service providers outside Canada.*Privacy and Security Lead.*written policies and practices/);
});

test('privacy search explains optional property providers and the SimpleFIN preview lifecycle', () => {
  const property = guideTopic('privacy', 'property-services');
  for (const query of ['Photon', 'Census Geocoder', 'RentCast']) {
    assert.equal(guideResults('privacy', query)[0], property);
  }
  const propertyText = property.paragraphs.join(' ');
  assert.match(propertyText, /External address searches and property estimates are paused.*typed to Photon.*no usable match.*U\.S\. Census Geocoder.*coordinates/);
  assert.match(propertyText, /U\.S\. addresses and USD values.*Canadian property.*Add manual account → Other asset.*CAD.*without an address or estimates/);
  assert.match(propertyText, /turn off monthly estimates.*RentCast estimate.*address and any property type, bedroom count, bathroom count and square footage/);
  const simplefin = guideTopic('privacy', 'simplefin-data');
  assert.equal(guideResults('privacy', 'SimpleFIN Bridge')[0], simplefin);
  const simplefinText = simplefin.paragraphs.join(' ');
  assert.match(simplefinText, /one-time setup token.*read-only access.*credential encrypted/);
  assert.match(simplefinText, /connection, account and transaction identifiers into comparison references.*raw identifiers stay out of the app preview and Mintea’s import receipts/);
  assert.match(simplefinText, /Older previews cannot authorize new imports.*Preview references can remain on the server until you remove the connection/);
  assert.match(simplefinText, /saved to the selected Mintea account.*access to a shared account can see them/);
  assert.match(simplefinText, /receipt stays after you delete the transaction or forget the connection.*removes the receipt when your membership in that household ends/);
  assert.match(simplefinText, /New SimpleFIN setup, previews and imports are paused/);
  assert.match(simplefinText, /remove the saved credential and preview references.*Revoke access separately in SimpleFIN.*Imported transactions stay in Activity/);
});

test('native management-only Help retains free imports and existing access controls without setup copy', () => {
  const bank = guideTopic('help', 'unsupported-bank', false);
  const help = guideTopic('help', 'simplefin', false);
  const privacy = guideTopic('privacy', 'simplefin-data', false);
  assert.equal(guideResults('help', 'SimpleFIN Bridge', false)[0], help);
  assert.equal(guideResults('privacy', 'SimpleFIN Bridge', false)[0], privacy);
  assert.equal(guideResults('help', 'OFX', false)[0].id, 'import');
  assert.equal(bank.command, 'import');
  const guidance = bank.paragraphs.join(' ');
  assert.match(guidance, /CSV, OFX, QFX, QBO or CAMT\.053/);
  assert.match(guidance, /File imports are free/);
  assert.match(guidance, /only offers PDFs, record transactions by hand in Activity/);
  assert.match(guidance, /support address is configured.*Prepare bank coverage email/);
  assert.match(help.paragraphs.join(' '), /Manage SimpleFIN connection.*Forget SimpleFIN connection.*imported transactions and private import receipts stay/);
  assert.match(privacy.paragraphs.join(' '), /Previously imported transactions stay.*check or forget access/);
  assert.match(privacy.paragraphs.join(' '), /receipt stays after you delete the transaction or forget the connection.*removes the receipt when your membership in that household ends/);
  assert.match(privacy.paragraphs.join(' '), /Forget removes the saved credential and any server preview references.*Revoke access separately in SimpleFIN/);
  for (const entry of [bank, help, privacy]) {
    assert.doesNotMatch(entry.paragraphs.join(' '), /setup token|paid service|request a preview|subscribe|refresh once an hour/i);
  }
});

test('Help and Privacy separate recovery windows from erasure and describe the scope of statement retries', () => {
  const help = guideTopic('help', 'restore').paragraphs.join(' ');
  assert.match(help, /up to 30 days.*Recently removed.*Review removed accounts.*Restore privately.*leaves Recently removed.*history and import records.*Privacy contact/);
  const retention = guideTopic('privacy', 'retention');
  for (const phrase of ['removed manual account', 'removed transactions', 'import records', 'restore window']) {
    assert.equal(guideResults('privacy', phrase)[0], retention, phrase);
  }
  const text = retention.paragraphs.join(' ');
  assert.match(text, /30-day window.*restore.*descriptions and notes.*after an undo or restore deadline passes/);
  assert.match(text, /OFX, QFX, QBO, CAMT\.053 or Apple Card.*links your profile and the destination account.*saved line numbers/);
  assert.match(text, /digital fingerprint.*rows you skipped after preview.*can remain after you remove/);
  assert.match(text, /Family invitation.*email address.*billing reference/);
  assert.match(guideTopic('privacy', 'receipt-storage').paragraphs.join(' '), /account ID and the upload request ID.*delayed retry.*no longer contains the receipt ID or the file fingerprint/);
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /removed or merged accounts.*disconnects Plaid.*SimpleFIN credential.*revoke access there separately/);
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /Check a recent deletion.*Choose Check deletion status.*seven days.*Check before signing in again.*workspace won’t open.*Check account deletion status.*Resume deletion.*type DELETE again/);
  const deletion = deletionSections.flatMap(({ paragraphs }) => paragraphs).join(' ');
  assert.match(deletion, /active systems.*shared history.*manual accounts you previously removed.*30-day restore window/);
});

test('public account deletion explains support for lockouts and records that may remain', () => {
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /public Delete account page in a browser.*can’t sign in or finish.*request account deletion by email/);
  const retention = guideTopic('privacy', 'retention');
  assert.equal(guideResults('privacy', 'retention')[0], retention);
  assert.match(retention.paragraphs.join(' '), /Service logs and backups may retain information.*Copies you downloaded or shared/);
  assert.match(retention.paragraphs.join(' '), /bank connection pilot.*provider charges.*after account deletion.*no bank passwords/);
  assert.match(retention.paragraphs.join(' '), /expiry.*confirmation of cleanup.*resolving open requests.*billing period/);
  assert.match(retention.paragraphs.join(' '), /New live bank connections and repairs are paused.*in memory for up to two minutes.*does not save.*device storage/);
  assert.match(deletionSections.flatMap(({ paragraphs }) => paragraphs).join(' '), /bank sign-in was interrupted.*before deletion can finish.*contact support/);
  assert.match(deletionSections.flatMap(({ paragraphs }) => paragraphs).join(' '), /bank connection pilot.*after deletion.*provider charges/);
  assert.match(deletionSections.flatMap(({ paragraphs }) => paragraphs).join(' '), /service logs, backups or records held by providers.*outside Mintea/);
  assert.match(publicContactCopy['delete-account'].description, /can’t sign in or finish the review.*email this address to request deletion/);
});

test('privacy describes the search text sent to Supabase and the searches handled on the device', () => {
  const text = guideTopic('privacy', 'device').paragraphs.join(' ');
  assert.match(text, /Ask Mintea.*answered on this device.*Help searches also run here/);
  assert.match(text, /search Activity or Account activity while signed in.*sends your search text to Supabase.*Saving an Activity search stores its filters and search text/);
});

test('guide topics and task links are allowlisted and never execute a change', () => {
  const ids = new Set();
  for (const kind of ['help', 'privacy']) {
    for (const entry of guides[kind]) {
      assert.equal(ids.has(entry.id), false);
      ids.add(entry.id);
      assert.equal(guideTopic(kind, entry.id), entry);
      if (!entry.command) continue;
      const action = workspaceCommands.find((command) => command.id === entry.command);
      assert.ok(action, entry.command);
      const path = typeof action.href === 'string' ? action.href : action.href.pathname;
      assert.doesNotMatch(path, /\/dev\/|delete-account|family\/accept|\(auth\)/);
    }
  }
  for (const value of ['sign-in', ['delete'], undefined, '__proto__', '/security/delete-account', 'https://example.com']) {
    assert.equal(guideTopic('privacy', value), undefined);
  }
  assert.match(guideTopic('privacy', 'delete').paragraphs.join(' '), /Review account deletion.*shared history.*cannot be undone/);
  assert.equal(guideTopic('privacy', 'delete').command, 'access-settings');
});

test('help and privacy remain discoverable through command and settings searches', () => {
  for (const [query, href] of [['support', '/help'], ['privacy policy', '/privacy'], ['privacy and data', '/privacy']]) {
    assert.equal(searchWorkspaceCommands(query)[0].href, href);
    assert.equal(searchSettings(query, true)[0].path, href);
    assert.equal(searchSettings(query, false)[0].path, href);
  }
  assert.equal(searchSettings('delete account', false)[0].path, '/security/delete-account');
});

test('public contact requires a publisher and a single safe mailbox and opens a blank draft', () => {
  const publisherName = '  Société d’Essai & Fils "Test"  ';
  const email = '  help+mintea@publisher.example.test  ';
  assert.deepEqual(getPublicSupportContact({ publisherName, email }), {
    publisher: publisherName.trim(), email: email.trim(), href: 'mailto:help%2Bmintea@publisher.example.test',
  });
  for (const badPublisher of ['', ' ', '  <script>', 'Publisher\nName', 'Publisher\u202eName', 'p'.repeat(121)]) {
    assert.equal(getPublicSupportContact({ publisherName: badPublisher, email }), null);
  }
  for (const badEmail of [
    '', 'help', 'mailto:help@publisher.example.test', '"Help" <help@publisher.example.test>',
    'help@publisher.example.test,other@example.test', 'help@publisher.example.test?body=fixture',
    'help@publisher.example.test#fragment', 'help%0A@example.test', 'help@example.test\r\n',
    'help..desk@example.test', 'help@-publisher.example.test', 'f'.repeat(65) + '@example.test',
  ]) assert.equal(getPublicSupportContact({ publisherName, email: badEmail }), null);
});
