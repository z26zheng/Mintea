import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  approvedDeliverySender,
  EmailDeliveryError,
  getEmailProviderStatus,
  notificationDeliveryReference,
  prepareEmail,
  sendEmail,
} from '../supabase/functions/_shared/email.ts';
import {
  brandedEmail,
  notificationEmail,
  welcomeEmail,
} from '../supabase/functions/_shared/emailTemplates.ts';
import { emailOrigin } from '../supabase/functions/_shared/emailOrigin.ts';
import { configuredMinteaOrigin, publishedMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { authEmailTemplatePatch } from '../scripts/sync-auth-email-templates.mjs';

test('deployed notices require the same exact public sender and reply address, independently of delivery flags', () => {
  const approved = { from: 'Mintea <support@mintea-ai.app>', replyTo: 'support@mintea-ai.app' };
  const published = '20261229000500@' + 'a'.repeat(40);
  assert.equal(approvedDeliverySender(approved, published), true);
  for (const changed of [
    { from: 'Other <support@mintea-ai.app>' }, { from: 'Mintea <fixture@mintea-ai.app>' },
    { from: 'Mintea <support@notify.mintea-ai.app>' }, { replyTo: 'support@notify.mintea-ai.app' },
    { replyTo: 'other@mintea-ai.app' }, { replyTo: '' }, { replyTo: undefined },
  ]) {
    assert.equal(approvedDeliverySender({ ...approved, ...changed }, published), false);
  }
  assert.equal(approvedDeliverySender({ from: 'Mintea <fixture@example.test>' }, 'local'), true);
});

test('brandedEmail escapes user-controlled content and includes a text fallback', () => {
  const result = brandedEmail({
    preheader: 'A <private> update',
    title: 'Hello <script>alert(1)</script>',
    body: 'Account & balance are ready.',
    action: { label: 'Open Mintea', url: 'https://example.com/?a=1&b=2' },
  });

  assert.match(result.html, /Hello &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(result.html, /Account &amp; balance/);
  assert.match(result.html, /a=1&amp;b=2/);
  assert.doesNotMatch(result.html, /<script>alert/);
  assert.match(result.text, /Open Mintea: https:\/\/example.com\/\?a=1&b=2/);
});

test('sendEmail keeps secrets server-side and sends HTML plus plaintext', async (t) => {
  const log = t.mock.method(console, 'info', () => {});
  let request;
  const result = await sendEmail(
    {
      to: 'person@example.com',
      subject: 'Welcome',
      html: '<p>Welcome</p>',
      text: 'Welcome',
      idempotencyKey: 'notification/event-123',
    },
    {
      config: {
        apiKey: 'server-secret',
        from: 'Mintea <notifications@example.com>',
        replyTo: 'support@example.com',
      },
      fetcher: async (url, init) => {
        request = { url, init };
        return new Response(JSON.stringify({ id: 'email_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );

  assert.deepEqual(result, { id: 'email_123' });
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [['[email:provider-accepted]']]);
  assert.equal(request.init.redirect, 'error');
  assert.equal(request.init.signal.aborted, false);
  assert.equal(request.url, 'https://api.resend.com/emails');
  assert.equal(request.init.headers.Authorization, 'Bearer server-secret');
  assert.equal(request.init.headers['Idempotency-Key'], 'notification/event-123');
  assert.equal(request.init.headers['User-Agent'], 'Mintea/transactional-email');
  assert.equal(request.init.body, JSON.stringify({
    from: 'Mintea <notifications@example.com>',
    to: 'person@example.com',
    subject: 'Welcome',
    html: '<p>Welcome</p>',
    text: 'Welcome',
    reply_to: 'support@example.com',
  }));
});

test('a delivery fingerprint covers the exact provider body even if the caller changes its inputs', async () => {
  const config = { apiKey: 'local-only', from: 'Mintea <alert@example.test>', replyTo: 'help@example.test' };
  const id = 'DD5A0000-0310-4000-A000-000000000001';
  const reference = await notificationDeliveryReference(id, 3);
  assert.equal(reference, createHash('sha256').update('mintea-mail:v1:dd5a0000-0310-4000-a000-000000000001:3').digest('hex'));
  const message = { to: 'reader@example.test', subject: 'Title', html: '<p>Original</p>', text: 'Original',
    idempotencyKey: 'first', deliveryReference: reference };
  let request;
  const prepared = await prepareEmail(message, { config, fetcher: async (_url, init) => {
    request = init;
    return Response.json({ id: 'accepted' });
  } });
  assert.equal(request, undefined);
  message.text = 'Changed';
  message.idempotencyKey = 'different';
  message.deliveryReference = await notificationDeliveryReference(id, 4);
  assert.notEqual(message.deliveryReference, reference);
  config.replyTo = 'another@example.test';
  assert.notEqual((await prepareEmail(message, { config })).payloadDigest, prepared.payloadDigest);
  await prepared.send();
  assert.equal(prepared.payloadDigest, createHash('sha256').update(request.body).digest('hex'));
  assert.equal(request.headers['Idempotency-Key'], 'first');
  assert.equal(JSON.parse(request.body).reply_to, 'help@example.test');
  assert.equal(JSON.parse(request.body).text, 'Original');
  assert.deepEqual(JSON.parse(request.body).tags, [{ name: 'mintea_delivery', value: reference }]);
});

test('getEmailProviderStatus reads the provider lifecycle event without exposing message data', async () => {
  let request;
  const result = await getEmailProviderStatus('email_123', {
    config: {
      apiKey: 'server-secret',
      from: 'Mintea <notifications@example.com>',
    },
    fetcher: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify({
        id: 'email_123',
        last_event: 'delivered',
        to: ['person@example.com'],
        html: '<p>private</p>',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  assert.deepEqual(result, { id: 'email_123', lastEvent: 'delivered' });
  assert.equal(request.url, 'https://api.resend.com/emails/email_123');
  assert.equal(request.init.headers.Authorization, 'Bearer server-secret');
  assert.equal(request.init.headers['User-Agent'], 'Mintea/transactional-email');
});

test('sendEmail is log-only without contacting Resend when configured for local/E2E', async () => {
  let requestCount = 0;
  const logCalls = [];
  const originalInfo = console.info;
  console.info = (...args) => logCalls.push(args);

  try {
    const result = await sendEmail(
      {
        to: 'mintea-e2e@example.com',
        subject: 'Welcome',
        html: '<p>Welcome</p>',
        text: 'Welcome',
        idempotencyKey: 'notification/e2e',
      },
      {
        config: { deliveryMode: 'log' },
        fetcher: async () => {
          requestCount += 1;
          throw new Error('fetch must not run in log-only mode');
        },
      },
    );

    assert.deepEqual(result, { id: 'log-only' });
    assert.equal(requestCount, 0);
    assert.deepEqual(logCalls, [['[email:log-only]']]);
  } finally {
    console.info = originalInfo;
  }
});

test('sendEmail preserves the failure status and discards provider diagnostics', async () => {
  await assert.rejects(
    sendEmail(
      {
        to: 'person@example.com',
        subject: 'Welcome',
        html: '<p>Welcome</p>',
        text: 'Welcome',
        idempotencyKey: 'notification/event-123',
      },
      {
        config: { apiKey: 'server-secret', from: 'Mintea <x@example.com>' },
        fetcher: async () =>
          new Response(JSON.stringify({ message: 'Private diagnostic for person@example.com' }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          }),
      },
    ),
    (error) =>
      error instanceof EmailDeliveryError &&
      error.status === 422 &&
      error.message === 'Email provider returned 422',
  );
});

test('sendEmail rejects invalid idempotency keys before making a request', async () => {
  await assert.rejects(
    sendEmail(
      {
        to: 'person@example.com',
        subject: 'Welcome',
        html: '<p>Welcome</p>',
        text: 'Welcome',
        idempotencyKey: '',
      },
      {
        config: { apiKey: 'server-secret', from: 'Mintea <x@example.com>' },
        fetcher: async () => {
          throw new Error('fetch must not run');
        },
      },
    ),
    /idempotencyKey must contain 1 to 256 characters/,
  );
});

test('hosted Auth template patch contains every branded lifecycle email', async () => {
  const patch = await authEmailTemplatePatch();

  for (const name of [
    'confirmation',
    'recovery',
    'email_change',
    'invite',
    'password_changed_notification',
    'email_changed_notification',
    'mfa_factor_enrolled_notification',
    'mfa_factor_unenrolled_notification',
    'identity_linked_notification',
    'identity_unlinked_notification',
  ]) {
    assert.equal(typeof patch[`mailer_subjects_${name}`], 'string');
    assert.match(patch[`mailer_templates_${name}_content`], /Mintea/);
  }

  assert.equal(patch.mailer_notifications_password_changed_enabled, true);
  assert.equal(patch.mailer_notifications_email_changed_enabled, true);
});

test('Auth email cards keep their width and text wrapping in inline styles', async () => {
  const patch = await authEmailTemplatePatch();
  for (const [key, html] of Object.entries(patch)) {
    if (!key.startsWith('mailer_templates_')) continue;
    const card = html.match(/<table\b[^>]*\bstyle="([^"]*max-width:560px[^"]*)"/)?.[1];
    assert.ok(card, key);
    assert.match(card, /(?:^|;)width:100%(?:;|$)/, key);
    assert.match(card, /(?:^|;)table-layout:fixed(?:;|$)/, key);
    assert.match(card, /(?:^|;)overflow-wrap:anywhere(?:;|$)/, key);
  }
});

test('Auth security notices show a trusted support URL and warn against sharing secrets', async () => {
  const official = await authEmailTemplatePatch();
  const selfHosted = await authEmailTemplatePatch('HTTPS://Budget.Example.com/');
  const links = (html) => Array.from(html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g), ([, href, label]) => [href, label]);
  const officialHelp = 'https://mintea-ai.app/help';
  const selfHostedHelp = 'https://budget.example.com/help';
  for (const name of [
    'password_changed_notification', 'email_changed_notification',
    'mfa_factor_enrolled_notification', 'mfa_factor_unenrolled_notification',
    'identity_linked_notification', 'identity_unlinked_notification',
  ]) {
    const key = `mailer_templates_${name}_content`;
    assert.deepEqual(links(official[key]), [[officialHelp, officialHelp]]);
    assert.deepEqual(links(selfHosted[key]), [[selfHostedHelp, selfHostedHelp]]);
    assert.match(official[key], /Never share your password, verification codes, or sign-in links/);
    assert.doesNotMatch(official[key], /{{|mailto:/);

    const template = await readFile(new URL(`../supabase/templates/${name}.html`, import.meta.url), 'utf8');
    const localHelp = '{{ .SiteURL }}/help';
    assert.deepEqual(links(template), [[localHelp, localHelp]]);
  }
  assert.match(official.mailer_templates_confirmation_content, /href="https:\/\/mintea-ai\.app\/auth\/confirm#{{ \.ConfirmationURL \| urlquery }}"/);
  assert.match(selfHosted.mailer_templates_confirmation_content, /href="{{ \.ConfirmationURL }}"/);
  for (const origin of ['http://budget.example.com', 'https://budget.example.com/private?code=example']) {
    await assert.rejects(authEmailTemplatePatch(origin), /Set EXPO_PUBLIC_MINTEA_SITE_URL/);
  }
});

test('Auth confirmation and recovery use readable branded actions and explain where to open them', async () => {
  const patch = await authEmailTemplatePatch();
  const luminance = (hex) => {
    const channels = hex.slice(1).match(/../g).map((value) => Number.parseInt(value, 16) / 255);
    const [red, green, blue] = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return red * 0.2126 + green * 0.7152 + blue * 0.0722;
  };
  for (const name of ['confirmation', 'recovery', 'email_change', 'invite']) {
    const html = patch[`mailer_templates_${name}_content`];
    const action = html.match(/<td bgcolor="(#[\da-f]{6})"[^>]*>\s*<a href="https:\/\/mintea-ai\.app\/auth\/confirm#{{ \.ConfirmationURL \| urlquery }}" style="[^"]*;color:(#[\da-f]{6});font-size:16px/);
    assert.ok(action, name);
    assert.ok((luminance(action[2]) + 0.05) / (luminance(action[1]) + 0.05) >= 4.5, name);
    assert.match(html, /role="presentation"/);
    assert.match(html, /<p[^>]+>Mintea<\/p>/);
  }
  for (const name of ['confirmation', 'recovery']) {
    const html = patch[`mailer_templates_${name}_content`];
    assert.match(html, /Open the newest link in the same browser profile or private window where you requested/);
    assert.match(html, /If you used the Mintea app, open the link on the device you used to request it\./);
  }
  assert.match(patch.mailer_templates_confirmation_content, /device you want to use.*Resend confirmation/);
  assert.match(patch.mailer_templates_invite_content, /Set a Mintea password.*this email address.*Forgot your password\?/);
  assert.equal(patch.mailer_subjects_recovery, 'Set or reset your Mintea password');
  assert.match(patch.mailer_templates_recovery_content, /Set your first Mintea password or replace your current one/);
  assert.match(patch.mailer_templates_recovery_content, /your Google password stays the same/);
  assert.match(patch.mailer_templates_recovery_content, />Choose a password<\/a>/);
  assert.match(patch.mailer_templates_recovery_content, /If you requested the reset in Settings, stay signed in until you finish\./);

  const selfHosted = await authEmailTemplatePatch('https://budget.example.com');
  for (const [templates, help] of [[patch, 'https://mintea-ai.app/help'], [selfHosted, 'https://budget.example.com/help']]) {
    const change = templates.mailer_templates_email_change_content;
    const support = change.match(/do not confirm it\. Contact <a href="([^"]+)"[^>]*>Mintea account support<\/a>/);
    assert.equal(support?.[1], help);
  }
});

test('welcome email includes Mintea branding, CTA, HTML, and plaintext', () => {
  const email = welcomeEmail();

  assert.equal(email.subject, 'Welcome to Mintea');
  assert.match(email.html, /Welcome to Mintea/);
  assert.match(email.html, /https:\/\/mintea-ai\.app\//);
  assert.match(email.text, /Open Mintea: https:\/\/mintea-ai\.app\//);
  assert.match(email.text, /then enter a transaction or import a statement/);
});

test('welcome links normalize the configured public origin without carrying a private route', () => {
  const site = 'HTTPS://Accounts.Example.com/';
  const email = welcomeEmail(site);
  assert.equal(emailOrigin(site), 'https://accounts.example.com');
  assert.match(email.text, /Open Mintea: https:\/\/accounts\.example\.com\//);
  assert.ok(email.html.includes('href="https://accounts.example.com/"'));
  assert.throws(() => welcomeEmail('https://accounts.example.com/private?token=discard'), /^Error: Set MINTEA_APP_URL /);
});

test('Edge email and the client accept the same canonical public site origins', () => {
  for (const unset of [undefined, '']) {
    assert.equal(configuredMinteaOrigin(unset), null);
    assert.equal(emailOrigin(unset), publishedMinteaOrigin(''));
  }
  for (const valid of ['https://example.com', 'HTTPS://MINTEA.EXAMPLE.COM/', 'https://xn--bcher-kva.example.com',
    'https://example.xn--p1ai']) {
    assert.ok(configuredMinteaOrigin(valid));
    assert.equal(emailOrigin(valid), configuredMinteaOrigin(valid));
  }
  const host = 'https://mintea.example.com';
  for (const invalid of [' ', 'https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://foo',
    ...['example', 'home', 'internal', 'invalid', 'lan', 'local', 'localhost', 'onion', 'test'].map((suffix) => `https://host.${suffix}`),
    'https://-bad.example.com', 'https://bad-.example.com', 'https://bad..example.com', 'https://bad.example.com.',
    'https://xn--a.example.com',
    `https://${'a'.repeat(64)}.example.com`, `https://${Array(4).fill('a'.repeat(63)).join('.')}.com`,
    'https://user:password@company.com', 'https://%6din.example.com', 'http://example.com', 'file:///home',
    `${host}:443`, `${host}:8000`, `${host}/.`, `${host}/archive`, `${host}?`, `${host}#`, `${host}\\`, `${host}\n`, ` ${host}`]) {
    assert.throws(() => configuredMinteaOrigin(invalid), /^Error: Set EXPO_PUBLIC_MINTEA_SITE_URL /);
    assert.throws(() => emailOrigin(invalid), /^Error: Set MINTEA_APP_URL /);
  }
});

test('notification email uses fixed copy and only known authenticated destinations', () => {
  const site = 'https://mintea.example.com';
  const fallback = notificationEmail(site);
  for (const [destination, label, path = destination] of [['/budget', 'Open budget', '/budget?from=email'], ['/family', 'Review Family', '/family?from=email'],
    ['/settings?section=banks&task=connections','Review connections'], ['/notifications','Open Alerts']]) {
    const email = notificationEmail(site, destination);
    assert.equal(email.subject, 'You have a Mintea alert');
    assert.ok(email.html.includes(`href="${site}${path.replaceAll('&', '&amp;')}"`));
    assert.ok(email.text.includes(`${label}: ${site}${path}`));
  }
  for (const destination of ['/settings', '/settings?section=banks&task=connections&redirect=/private',
    '/budget?account=private', '/family#private', '//elsewhere.example.com/notifications',
    'https://elsewhere.example.com/notifications', 'javascript:alert(1)', '/private/$87.50']) {
    assert.deepEqual(notificationEmail(site, destination), fallback);
  }
});

test('weekly review email uses a fixed authenticated path and carries no financial data', async () => {
  const { weeklyReviewEmail } = await import('../supabase/functions/_shared/weeklyReviewEmail.ts');
  const email = weeklyReviewEmail('HTTPS://MINTEA.example.com/');
  assert.equal(email.subject, 'Review your week in Mintea');
  assert.ok(email.html.includes('href="https://mintea.example.com/review?from=email"'));
  assert.ok(email.text.includes('Open weekly review: https://mintea.example.com/review?from=email'));
  assert.ok(weeklyReviewEmail('').text.includes('Open weekly review: https://mintea-ai.app/review?from=email'));
  for (const unsafe of ['javascript:alert(1)', 'https://account:secret@mintea.example.com', 'http://mintea.example.com',
    'https://mintea.example.com/private/?token=secret#fragment']) {
    assert.throws(() => weeklyReviewEmail(unsafe), /^Error: Set MINTEA_APP_URL /);
  }
});
