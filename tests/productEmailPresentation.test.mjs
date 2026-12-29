import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'parse5';
import { accessNoticeEmail, notificationEmail, welcomeEmail } from '../supabase/functions/_shared/emailTemplates.ts';
import { weeklyReviewEmail } from '../supabase/functions/_shared/weeklyReviewEmail.ts';

const site = 'https://accounts.example.com';
const optional = {
  withdrawalUrl: site + '/static/email/withdrawal#token=' + 'b'.repeat(64),
  legalName: 'Fictional Mail & Notice Company', postalAddress: '1 Fixture Lane, Testville', contactEmail: 'help@example.test',
};
const messages = [
  { email: welcomeEmail(site), title: 'Welcome to Mintea', preview: 'A simple way to get started.', action: 'Open Mintea', path: '/' },
  ...[
    ['/budget', 'Open budget', '/budget?from=email'],
    ['/family', 'Review Family', '/family?from=email'],
    ['/settings?section=banks&task=connections', 'Review connections'],
    ['/notifications', 'Open Alerts'],
  ].map(([destination, action, path = destination]) => ({ email: notificationEmail(site, destination, optional), title: 'You have a Mintea alert',
    preview: 'Sign in to Mintea to review the details and decide what to do next. For your privacy, names, balances and transactions stay in the app.', action, path })),
  { email: weeklyReviewEmail(site, optional), title: 'Review your week in Mintea', preview: 'Check recent activity and upcoming bills.',
    action: 'Open weekly review', path: '/review?from=email' },
];

function* elements(node) {
  if (node.tagName) yield node;
  for (const child of node.childNodes ?? []) yield* elements(child);
}

const attr = (node, name) => node.attrs.find(attribute => attribute.name === name)?.value;
const text = node => node.value ?? (node.childNodes ?? []).map(text).join('');
const style = node => Object.fromEntries(attr(node, 'style').split(';').map(rule => rule.split(':')));

function luminance(hex) {
  const [red, green, blue] = hex.slice(1).match(/../g).map(pair => {
    const channel = Number.parseInt(pair, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first, second) {
  const lights = [luminance(first), luminance(second)];
  return (Math.max(...lights) + 0.05) / (Math.min(...lights) + 0.05);
}

test('product mail has fixed notification previews and equivalent actions and copy in plain text', () => {
  for (const { email, title, subject = title, preview, action, path } of messages) {
    const nodes = [...elements(parse(email.html))];
    const find = tag => nodes.filter(node => node.tagName === tag);
    assert.equal(email.subject, subject);
    if (title === 'You have a Mintea alert') {
      assert.doesNotMatch(email.text.slice(0, 160), /family|budget|connection/i);
      assert.doesNotMatch(email.html.slice(0, email.html.indexOf('</h1>')), /family changed|budget|connections/i);
    }
    if (path !== '/') {
      assert.match(email.text, /Unsubscribe for free without signing in\. The link works for at least 60 days while the receiving address is your sign-in address/);
      assert.match(email.text, /covers topics you have kept on since this email\. Use Manage email preferences for later choices or a new address/);
      for (const copy of [email.html, email.text]) {
        assert.match(copy, /You chose optional alert emails\. Turning them off leaves your in-app choices unchanged\. Requested messages, account security emails and Family access notices are separate/);
      }
      for (const value of [optional.legalName, optional.postalAddress, optional.contactEmail]) assert.ok(email.text.includes(value));
    } else {
      assert.doesNotMatch(email.text, /Unsubscribe/);
    }
    if (path === '/settings?section=banks&task=connections') {
      for (const copy of [email.text, email.html]) {
        assert.match(copy, /Reconnecting live banks is paused\. You can disconnect a bank or import a statement\./);
      }
    }
    if (path === '/family?from=email') {
      assert.match(email.text, /Membership in your Family changed.*People.*Account sharing/);
    }
    assert.deepEqual(find('title').map(text), [title]);
    assert.deepEqual(find('h1').map(text), [title]);
    assert.equal(style(find('h1')[0])['overflow-wrap'], 'anywhere');
    const [preheader] = nodes.filter(node => attr(node, 'aria-hidden') === 'true');
    assert.equal(text(preheader), preview);
    assert.equal(style(preheader).display, 'none');
    assert.equal(style(preheader)['mso-hide'], 'all');

    const links = find('a');
    assert.deepEqual(links.map(link => [text(link), attr(link, 'href')]), [
      [action, site + path], ...(path !== '/' ? [['Turn off optional alert emails', optional.withdrawalUrl]] : []),
      ['Manage email preferences', site + '/notifications?pane=preferences'],
      ...(path !== '/' ? [[optional.contactEmail, 'mailto:' + optional.contactEmail]] : []),
    ]);
    for (const link of links.filter(link => !attr(link, 'href').startsWith('mailto:'))) {
      assert.ok(email.text.includes(`${text(link)}: ${attr(link, 'href')}`));
    }
    for (const node of find('p')) {
      for (const child of node.childNodes) {
        if (child.nodeName === '#text') assert.ok(email.text.includes(text(child)));
      }
    }
    assert.equal(find('img').length + find('script').length + find('link').length, 0);
  }
});

test('both Family access notices link to the fixed Family task and public Help', () => {
  const expected = [['Review Family access', site + '/family?from=email'], ['Get help', site + '/help']];
  for (const kind of ['role', 'shared-reader']) {
    const email = accessNoticeEmail(site, kind);
    for (const copy of [email.text, email.html]) {
      assert.match(copy, /Family → People/);
      if (kind === 'shared-reader') assert.match(copy, /Account sharing/);
    }
    const links = [...elements(parse(email.html))].filter(node => node.tagName === 'a');
    assert.deepEqual(links.map(link => [text(link), attr(link, 'href')]), expected);
    for (const [label, url] of expected) assert.ok(email.text.includes(`${label}: ${url}`));
  }
});

test('product mail uses fluid presentation tables, readable type, strong contrast and a large main action', () => {
  for (const { email } of messages) {
    const nodes = [...elements(parse(email.html))];
    const [root] = nodes.filter(node => node.tagName === 'html');
    assert.equal(attr(root, 'lang'), 'en');
    assert.ok(nodes.some(node => node.tagName === 'meta' && attr(node, 'name') === 'viewport' &&
      attr(node, 'content').includes('width=device-width')));
    const tables = nodes.filter(node => node.tagName === 'table');
    assert.ok(tables.every(table => attr(table, 'role') === 'presentation'));
    const panel = tables.find(table => attr(table, 'style')?.includes('max-width:560px'));
    assert.equal(attr(panel, 'width'), '100%');
    assert.ok(email.html.includes('@media screen and (max-width:480px)'));
    assert.ok(email.html.includes('<!--[if mso]><table'));

    const panelColor = attr(panel, 'bgcolor');
    const [action, preferences] = nodes.filter(node => node.tagName === 'a');
    const actionStyle = style(action);
    const actionHeight = Number.parseInt(actionStyle.padding, 10) * 2 + Number.parseInt(actionStyle['line-height'], 10);
    assert.ok(actionHeight >= 44);
    assert.equal(actionStyle['font-size'], '16px');
    assert.ok(contrast(actionStyle.color, attr(action.parentNode, 'bgcolor')) >= 4.5);
    const footer = nodes.find(node => attr(node, 'class') === 'email-footer');
    assert.equal(style(footer)['font-size'], '14px');
    assert.equal(style(preferences)['text-decoration'], 'underline');
    for (const node of [footer, preferences, ...nodes.filter(node => node.tagName === 'p' && attr(node, 'style').includes('color:'))]) {
      assert.ok(contrast(style(node).color, panelColor) >= 4.5);
    }
  }
});
