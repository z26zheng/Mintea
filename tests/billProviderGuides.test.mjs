import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as guideCatalog from '../packages/core/src/domain/billProviderGuides.ts';

const { searchBillProviderGuides, billProviderGuide, BILL_PROVIDER_GUIDE_GROUPS } = guideCatalog;
const { outputText } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/BillProviderDirectory.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
);

function directory(platform, { fail = false } = {}) {
  const state = [];
  const opens = [];
  const node = (type, props) => ({ type, props });
  let cursor = 0;
  const modules = {
    react: { useState(initial) {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], (value) => { state[slot] = value; }];
    } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', Platform: { OS: platform }, Linking: {
      async openURL(url) {
        opens.push(url);
        if (fail) throw new Error('open denied');
      },
    } },
    '@mintea/core': guideCatalog,
    '../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './ui': { Button: 'Button', DecorativeIcon: 'DecorativeIcon', ErrorNotice: 'ErrorNotice', Field: 'Field' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  function render(kind) {
    cursor = 0;
    const elements = [];
    const text = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string' || typeof element === 'number') { text.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports.BillProviderDirectory({ kind }));
    function contains(children, match) {
      if (Array.isArray(children)) return children.some((child) => contains(child, match));
      return children === match || Boolean(children?.props && contains(children.props.children, match));
    }
    return {
      text: text.join(' '),
      get: (type, id) => elements.find((entry) => entry.type === type && (id === undefined ||
        entry.props.label === id || entry.props.accessibilityRole === id || contains(entry.props.children, id)))?.props,
    };
  }
  return { opens, render };
}

test('the catalog distinguishes the customer’s direct biller, app store, internet provider, and wireless service', () => {
  assert.deepEqual(searchBillProviderGuides('cancel', 'iTunes').map(({ id }) => id), ['apple']);
  assert.deepEqual(searchBillProviderGuides('cancel', 'google', 'stores').map(({ id }) => id), ['google-play']);
  assert.deepEqual(searchBillProviderGuides('cancel', 'netflix', 'stores'), []);
  assert.deepEqual(searchBillProviderGuides('cancel', 'AT&T').map(({ id }) => id), ['att-internet', 'att-wireless']);
  assert.deepEqual(searchBillProviderGuides('cancel', 't-mobile').map(({ id }) => id), ['t-mobile']);
  assert.deepEqual(searchBillProviderGuides('cancel', 'verizon', 'internet').map(({ id }) => id), ['verizon-fios']);
  assert.deepEqual(searchBillProviderGuides('negotiate', 'verizon', 'wireless').map(({ id }) => id), ['verizon-mobile']);
  assert.deepEqual(searchBillProviderGuides('cancel', 'unverified synthetic merchant'), []);
  assert.equal(billProviderGuide('apple', 'negotiate'), undefined);
  assert.deepEqual([...new Set(searchBillProviderGuides('cancel').map(({ group }) => group))], BILL_PROVIDER_GUIDE_GROUPS.map(({ id }) => id));
});

test('new cancellation and billing guides are available under their own provider names and categories', () => {
  for (const [kind, query, group, id] of [
    ['cancel', 'YouTube TV', 'streaming', 'youtube-tv'],
    ['cancel', 'FuboTV', 'streaming', 'fubo'],
    ['cancel', 'Sirius XM', 'streaming', 'siriusxm'],
    ['cancel', 'Century Link', 'internet', 'centurylink'],
    ['negotiate', 'CenturyLink', 'internet', 'centurylink'],
    ['negotiate', 'Astound Broadband', 'internet', 'astound'],
    ['cancel', 'Office 365', 'other', 'microsoft-365'],
    ['cancel', 'GoogleOne', 'other', 'google-one'],
    ['cancel', 'NYT', 'other', 'nytimes'],
    ['cancel', 'Hulu Live TV', 'streaming', 'hulu'],
    ['cancel', 'Hulu + Live TV', 'streaming', 'hulu'],
    ['cancel', 'Disney+', 'streaming', 'disney-plus'],
    ['cancel', 'Disney Plus', 'streaming', 'disney-plus'],
    ['cancel', 'DisneyPlus', 'streaming', 'disney-plus'],
    ['cancel', 'Paramount+', 'streaming', 'paramount-plus'],
    ['cancel', 'Paramount Plus', 'streaming', 'paramount-plus'],
    ['cancel', 'Creative Cloud', 'other', 'adobe'],
    ['cancel', 'Adobe Acrobat', 'other', 'adobe'],
  ]) {
    const matches = searchBillProviderGuides(kind, query, group);
    assert.deepEqual(matches.map((match) => match.id), [id], query);
    assert.equal(matches[0].guide, billProviderGuide(id, kind));
  }
  assert.equal(billProviderGuide('astound', 'cancel'), undefined);
  assert.equal(billProviderGuide('fubo', 'negotiate'), undefined);
  assert.match(billProviderGuide('fubo', 'cancel').detail, /whether Fubo or Roku bills you/);
  assert.match(billProviderGuide('microsoft-365', 'cancel').detail, /contact the original biller/);
  assert.match(billProviderGuide('centurylink', 'cancel').detail, /US cancellation guide/);
});

test('similar or unrelated merchant descriptors do not substitute for the billing service', () => {
  const ids = (query, group) => searchBillProviderGuides('cancel', query, group).map(({ id }) => id);
  assert.deepEqual(ids('YouTube'), ['youtube', 'youtube-tv']);
  assert.deepEqual(ids('YouTube Music Premium'), ['youtube']);
  assert.deepEqual(ids('YouTube TV'), ['youtube-tv']);
  assert.deepEqual(ids('Google', 'stores'), ['google-play']);
  assert.deepEqual(ids('Google One'), ['google-one']);
  for (const query of ['Microsoft Xbox', 'Century 21', 'New York Post', 'Fubo Internet', 'Google One Wireless']) {
    assert.deepEqual(ids(query), [], query);
  }
});

test('every directory result points to a static public help URL without account context or action parameters', () => {
  const expectedHosts = new Set([
    'support.apple.com', 'support.google.com', 'support.roku.com', 'help.netflix.com', 'help.hbomax.com',
    'www.peacocktv.com', 'support.spotify.com', 'www.xfinity.com', 'www.verizon.com', 'www.att.com',
    'frontier.com', 'www.optimum.net', 'www.t-mobile.com', 'www.cricketwireless.com',
    'help.openai.com', 'support.patreon.com', 'help.dropbox.com', 'www.playstation.com',
    'support.fubo.tv', 'www.siriusxm.com', 'www.centurylink.com', 'www.astound.com', 'support.microsoft.com', 'help.nytimes.com',
    'help.disneyplus.com', 'help.hulu.com', 'help.paramountplus.com', 'helpx.adobe.com',
  ]);
  for (const kind of ['cancel', 'negotiate']) for (const { guide } of searchBillProviderGuides(kind)) {
    const url = new URL(guide.url);
    assert.equal(url.protocol, 'https:', guide.url);
    assert.ok(expectedHosts.has(url.hostname), guide.url);
    for (const field of ['username', 'password', 'port', 'search', 'hash']) assert.equal(url[field], '', guide.url);
    assert.doesNotMatch(url.pathname, /^(?:\/account\/subscriptions|\/store\/account|\/signin|\/checkout|\/form)/i);
  }
});

test('a web search exposes the official guide link only after choosing the matching biller', () => {
  const { render, opens } = directory('web');
  const screen = () => render('cancel');
  assert.equal(screen().get('Field'), undefined);
  screen().get('Pressable', 'Find official cancellation guides').onPress();
  screen().get('Field', 'Search billers').onChangeText('Google');
  assert.match(screen().text, /Google Play/);
  assert.match(screen().text, /Google Fi Wireless/);
  assert.equal(screen().get('Pressable', 'link'), undefined);

  assert.equal(screen().get('View', 'radiogroup').onKeyDown.name, 'moveInlineRadio');
  assert.equal(screen().get('Pressable', 'All categories').tabIndex, 0);
  assert.equal(screen().get('Pressable', 'App stores and devices').tabIndex, -1);
  screen().get('Pressable', 'App stores and devices').onPress();
  assert.equal(screen().get('Pressable', 'App stores and devices').tabIndex, 0);
  assert.doesNotMatch(screen().text, /Google Fi Wireless/);
  screen().get('Pressable', 'Google Play').onPress();
  const link = screen().get('Pressable', 'link');
  assert.match(link.className, /max-w-full/);
  assert.match(screen().get('Text', billProviderGuide('google-play', 'cancel').title).className, /overflow-wrap:anywhere/);
  assert.equal(link.href, 'https://support.google.com/googleplay/answer/7018481');
  assert.deepEqual(link.hrefAttrs, { target: '_blank', rel: 'noopener noreferrer' });
  assert.deepEqual(opens, []);
  screen().get('Field', 'Search billers').onChangeText('Unknown');
  assert.equal(screen().get('Pressable', 'link'), undefined);
  assert.match(screen().text, /No verified guide found/);
});

test('a Disney Bundle leaves the choice of billing service to the reader', () => {
  const { render, opens } = directory('web');
  const screen = () => render('cancel');
  screen().get('Pressable', 'Find official cancellation guides').onPress();
  screen().get('Field', 'Search billers').onChangeText('Disney Bundle');
  assert.match(screen().text, /2\s+billers\s+found/);
  assert.equal(screen().get('Pressable', 'link'), undefined);
  screen().get('Pressable', 'Hulu').onPress();
  assert.equal(screen().get('Pressable', 'link').href, 'https://help.hulu.com/article/hulu-cancel-hulu-subscription');
  screen().get('Pressable', 'Disney+').onPress();
  assert.equal(screen().get('Pressable', 'link').href, 'https://help.disneyplus.com/article/disneyplus-cancel');
  assert.deepEqual(opens, []);
});

test('a shared YouTube merchant name leaves the two cancellation guides as separate choices', () => {
  const { render } = directory('web');
  const screen = () => render('cancel');
  screen().get('Pressable', 'Find official cancellation guides').onPress();
  screen().get('Field', 'Search billers').onChangeText('YouTube');
  assert.match(screen().text, /2\s+billers\s+found/);
  assert.equal(screen().get('Pressable', 'link'), undefined);
  screen().get('Pressable', 'YouTube TV').onPress();
  assert.equal(screen().get('Pressable', 'link').href, 'https://support.google.com/youtubetv/answer/7129668');
  screen().get('Pressable', 'YouTube Premium').onPress();
  assert.equal(screen().get('Pressable', 'link').href, 'https://support.google.com/youtube/answer/6308278');
});

test('native billing support opens only the expressly selected public document and offers a safe fallback on failure', async () => {
  for (const platform of ['ios', 'android']) {
    const { render, opens } = directory(platform, { fail: true });
    const screen = () => render('negotiate');
    screen().get('Pressable', 'Find official billing support').onPress();
    screen().get('Field', 'Search billers').onChangeText('Xfinity');
    assert.deepEqual(opens, []);
    screen().get('Pressable', 'Xfinity').onPress();
    const link = screen().get('Pressable', 'link');
    assert.equal(link.href, undefined);
    assert.deepEqual(opens, []);
    link.onPress();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(opens, ['https://www.xfinity.com/support/articles/new-bill-design']);
    assert.match(screen().get('ErrorNotice').message, /bill(er)’s official help center/);
  }
});
