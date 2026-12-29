import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { emailWithdrawalPagePath } from '../supabase/functions/_shared/emailOrigin.ts';
import { accessNoticeEmail, notificationEmail, welcomeEmail } from '../supabase/functions/_shared/emailTemplates.ts';
import { weeklyReviewEmail } from '../supabase/functions/_shared/weeklyReviewEmail.ts';
import { authEmailTemplatePatch } from './sync-auth-email-templates.mjs';
import { channels, policyFor } from './financial-notices/policy.mjs';

// The renderers require an HTTPS DNS origin. Strip buttons' destinations and
// replace this reserved example.com host in any visible message text.
const fixtureOrigin = 'https://mintea.example.com';
const previewOrigin = 'https://mintea.example';
// Show the same footer a reviewed sender supplies to each optional message.
const optionalFooter = {
  withdrawalUrl: `${fixtureOrigin}${emailWithdrawalPagePath}#token=${'0'.repeat(64)}`,
  legalName: 'Example Finance LLC',
  postalAddress: '100 Example Avenue, Sample City, NY 00000, USA',
  contactEmail: 'support@example.test',
};
const emailPolicy = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const usage = 'Usage: node --experimental-strip-types scripts/preview-email.mjs [--output NEW_HTML_FILE]';

const authMessages = [
  ['confirmation', 'Signup confirmation'],
  ['recovery', 'Set or reset a password'],
  ['invite', 'Mintea account invitation'],
  ['email_change', 'Email change · Current address'],
  ['email_change', 'Email change · New address'],
  ['password_changed_notification', 'Password changed notice'],
  ['email_changed_notification', 'Email changed notice'],
  ['mfa_factor_enrolled_notification', 'Verification method added'],
  ['mfa_factor_unenrolled_notification', 'Verification method removed'],
  ['identity_linked_notification', 'Sign-in method linked'],
  ['identity_unlinked_notification', 'Sign-in method unlinked'],
];

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

const purposeLabels = {
  payer: 'The person who paid',
  authorized_saver: 'The person who authorized the transfer',
  credit_owner: 'The person who requested the report',
  case_owner: 'The person who requested help',
};
const channelNames = {
  stripe: 'Web subscription', apple: 'iPhone and iPad subscriptions', google: 'Android subscription',
  transfers: 'Savings transfers', credit: 'Credit reports', assistance: 'Bill negotiation and cancellation',
};
const proposedSenders = {
  stripe: 'Mintea via Stripe', apple: 'Apple', google: 'Google Play', dwolla: 'Dwolla',
  credit_provider: 'Licensed credit provider', service_desk: 'Authorized support team',
};

// Compare the same fictional events. These examples never control delivery.
function exampleWeek() {
  const profiles = [
    ['held', 'Product mail paused'],
    ['off', 'Optional off'],
    ['weekly', 'Weekly only'],
    ['all', 'All four topics'],
  ];
  const events = [
    ['Mon · 9 AM', 'Weekly review', 'weekly', 'Review reminder'],
    ['Mon · 4 PM', 'Budget warning', 'limit', 'Already sent a reminder within 24 hours'],
    ['Tue · 8 AM', '40 purchases imported', 'app', 'Purchases stay in the app'],
    ['Wed · 10:30 PM', 'A bank needs attention', 'wait', 'Quiet hours until 7 AM'],
    ['Wed · 10:45 PM', 'You request a password reset', 'account', 'Reset link'],
    ['Thu · 7:15 AM', 'The bank still needs attention', 'alert', 'Connection alert'],
    ['Fri · 10 AM', 'A new budget warning', 'alert', 'Budget alert'],
    ['Sat · 3 PM', 'A Family member leaves', 'limit', 'Already sent three alerts within seven days'],
    ['Sun · 6 PM', 'Your Family role changes', 'access', 'Essential access notice'],
  ];
  const views = profiles.map(([key, label]) => {
    const rows = events.map(([time, event, type, explanation]) => {
      const held = key === 'held' && type !== 'account' && type !== 'app';
      const selected = ['account', 'access', 'app'].includes(type) || key === 'all' || (key === 'weekly' && type === 'weekly');
      const mail = !held && selected && ['account', 'access', 'weekly', 'alert'].includes(type);
      const reason = held ? (type === 'access' ? 'See the change in Alerts' : 'Optional delivery paused')
        : selected ? explanation : 'Topic off';
      return { type, mail, item: `<li class="${mail ? 'sent' : 'skipped'}"><span>${time}</span><strong>${event}</strong>
        <span>${mail ? 'Email' : 'No email'} · ${reason}</span></li>` };
    });
    const sent = rows.filter(row => row.mail);
    const total = sent.length === 1 ? '1 email' : sent.length + ' emails';
    const optional = sent.filter(row => row.type === 'weekly' || row.type === 'alert').length;
    const family = key === 'held' ? 'Family changes in Alerts' : '1 Family access notice';
    return {
      control: `<label><input type="radio" name="cadence" value="${key}"${key === 'held' ? ' checked' : ''} aria-label="${label}, ${total} in this example"> ${label}</label>`,
      panel: `<section class="week ${key}"><h3>${total} this week</h3>
        <p>${optional} optional · 1 reset link · ${family}</p><ol>${rows.map(row => row.item).join('\n')}</ol></section>`,
    };
  });
  return `<details id="cadence"><summary>Compare a week of email</summary>
    <p>With product mail paused, the only email in this example is the reset link you requested. You don’t finish the reset. Changing the password would trigger a separate security notice.</p>
    <p>The other three views assume Family access email is available. Each optional alert is checked at the time shown. Quiet hours run from 10 PM to 7 AM. The example starts with no optional emails in the previous seven days.</p>
    <fieldset><legend>Delivery in this example</legend>${views.map(view => view.control).join('\n')}</fieldset>
    ${views.map(view => view.panel).join('\n')}
    <p>Mintea checks its sends over the previous 24 hours and seven days before starting a new optional email. When a check hits a limit, that alert stays in the app if its in-app topic is on. Messages already on their way can still arrive during quiet hours.</p>
  </details>`;
}

// Show proposed copy without resembling an approved seller receipt. The
// offline policy is the same inventory used by the delivery evidence check.
function financialReview() {
  let total = 0;
  const groups = channels.map(channel => {
    const { notices, provider, role } = policyFor(channel);
    const recipient = purposeLabels[role];
    const sender = proposedSenders[provider];
    if (!channelNames[channel] || !sender || !recipient) throw new Error('Unreviewed financial notice channel.');
    const entries = Object.entries(notices);
    total += entries.length;
    const examples = entries.map(([purpose, copy]) => {
      const timing = { at_event: 'After confirmation', before_execution: 'Before the debit' }[copy.timing];
      if (!timing) throw new Error('Unreviewed financial notice timing.');
      const event = purpose.replace(/^(?:transfer|credit|assistance)_/, '').replaceAll('_', ' ');
      return `<li data-notice="${escapeHtml(channel + '-' + purpose)}">
        <div class="eyebrow">${escapeHtml(event)} · ${timing}</div>
        <h3>${escapeHtml(copy.subject)}</h3>
        <p class="snippet">${escapeHtml(copy.preview)}</p>
        <p>${escapeHtml(copy.body)}</p>
        <strong>${escapeHtml(copy.action)}</strong>
      </li>`;
    }).join('\n');
    return `<details class="channel"><summary>${channelNames[channel]} · ${entries.length}</summary>
      <dl><dt>Recipient</dt><dd>${recipient}</dd><dt>Proposed sender</dt><dd>${sender}</dd></dl>
      <ol class="notices">${examples}</ol></details>`;
  }).join('\n');
  return `<details id="financial"><summary>Financial notices · ${total} proposed messages across ${channels.length} delivery channels</summary>
    <p>These drafts are on hold. The seller or provider must confirm delivery, timing and required disclosures. If they cover an event, Mintea should not send a second copy.</p>
    <p>Only the person who paid should receive a billing notice, through their own purchase channel. Replaying an event or restoring a purchase should never create an extra receipt.</p>
    ${groups}</details>`;
}

export function fillAuthPreview(template) {
  // The existing Auth patch already resolves the trusted support links.
  const html = template.replaceAll('{{ .ConfirmationURL }}', '#preview-action');
  if (html.includes('{{')) throw new Error('An Auth template contains a field the offline preview cannot render.');
  return html;
}

function framePreview(source) {
  const html = source.replaceAll(fixtureOrigin, previewOrigin)
    .replace(/<a\b[^>]*>/gi, (tag) => `<span${tag.match(/\sstyle="[^"]*"/i)?.[0] ?? ''}>`)
    .replace(/<\/a\s*>/gi, '</span>');
  const preheader = /<div\b[^>]*\baria-hidden="true"[^>]*>([^<]+)<\/div>/i.exec(html)?.[1];
  if (!preheader || !/<head>/i.test(html)) throw new Error('An email is missing its preview text or document head.');
  if (/<(?:base|embed|form|iframe|img|link|object|script|source|video|audio)\b|\b(?:href|src|srcset|http-equiv)\s*=|\burl\s*\(|@import\b/i.test(html)) {
    throw new Error('An email contains content the offline preview cannot display without external resources.');
  }
  return {
    preheader,
    html: html.replace(/<head>/i, `<head><meta http-equiv="Content-Security-Policy" content="${emailPolicy}">`),
  };
}

// Use the same fictional messages for browser layout checks and the
// gallery. Only the gallery strips the destinations from all its links.
export async function sampleEmailMessages() {
  const patch = await authEmailTemplatePatch(fixtureOrigin);
  const messages = authMessages.map(([name, label]) => ({
    label,
    layout: name === 'recovery' ? 'recovery' : 'standard',
    subject: patch[`mailer_subjects_${name}`],
    html: fillAuthPreview(patch[`mailer_templates_${name}_content`]),
  }));
  messages.push(
    { label: 'Family role changed', ...accessNoticeEmail(fixtureOrigin, 'role') },
    { label: 'New reader of shared accounts', ...accessNoticeEmail(fixtureOrigin, 'shared-reader') },
    { label: 'Welcome', ...welcomeEmail(fixtureOrigin) },
  );

  const optionalMessages = [
    { label: 'Connection alert', ...notificationEmail(fixtureOrigin, '/settings?section=banks&task=connections', optionalFooter) },
    { label: 'Budget update', ...notificationEmail(fixtureOrigin, '/budget', optionalFooter) },
    { label: 'Family change', ...notificationEmail(fixtureOrigin, '/family', optionalFooter) },
    { label: 'General alert fallback', ...notificationEmail(fixtureOrigin, undefined, optionalFooter) },
    { label: 'Weekly review', ...weeklyReviewEmail(fixtureOrigin, optionalFooter) },
  ];
  return messages.concat(optionalMessages.map(message => ({
    ...message,
    layout: 'optional',
    from: `Mintea <${optionalFooter.contactEmail}>`,
  })));
}

export async function renderEmailGallery() {
  const messages = await sampleEmailMessages();
  const navigation = messages.map(({ label }, index) => `<a href="#email-${index + 1}">${escapeHtml(label)}</a>`).join('\n');
  const previews = messages.map(({ label, subject, from, html, text, layout = 'standard' }, index) => {
    const frame = framePreview(html);
    const id = `email-${index + 1}`;
    const sender = from ? `<dt>From</dt><dd>${escapeHtml(from)}</dd>` : '';
    const previewText = text?.replaceAll(optionalFooter.withdrawalUrl, previewOrigin + emailWithdrawalPagePath)
      .replaceAll(fixtureOrigin, previewOrigin);
    const plainText = previewText === undefined ? '' : `
      <details><summary>Plain text</summary><pre>${escapeHtml(previewText)}</pre></details>`;
    return `
    <article id="${id}" aria-labelledby="${id}-title">
      <h2 id="${id}-title">${escapeHtml(label)}</h2>
      <dl><dt>Subject</dt><dd>${escapeHtml(subject)}</dd>${sender}<dt>Preview text</dt><dd>${frame.preheader}</dd></dl>
      <div class="inbox">
        <iframe class="message ${layout}" title="${escapeHtml(label)} email" sandbox loading="lazy" srcdoc="${escapeHtml(frame.html)}"></iframe>
      </div>${plainText}
    </article>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${emailPolicy}; frame-src about:">
<title>Mintea email previews</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #f5f7f6; color: #17221e; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
  main { width: min(100% - min(2rem, 8vw), 64rem); margin: 2rem auto; }
  h1, h2, p { margin: 0 0 .75rem; }
  a { color: #006342; }
  a:focus-visible, input:focus-visible, summary:focus-visible { outline: 2px solid #006342; outline-offset: 3px; }
  nav { display: flex; flex-wrap: wrap; gap: .4rem 1rem; margin: 1rem 0; }
  .policy { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap: .75rem; }
  .policy p, #financial, #cadence, .notices li { padding: min(1rem, 4vw); background: #fff; border: 1px solid #dfe6e2; border-radius: .75rem; }
  .policy p { margin: 0; }
  .policy strong, .notices strong { display: block; color: #006342; margin-bottom: .25rem; }
  #financial { margin: .75rem 0 1.5rem; }
  #cadence { margin-top: .75rem; }
  #financial summary, #cadence summary { font-weight: 650; }
  details[open] > summary { margin-bottom: .75rem; }
  #cadence fieldset { border: 0; padding: 0; width: 100%; margin-bottom: .5rem; }
  #cadence legend { font-weight: 600; padding: 0; }
  label { display: inline-flex; gap: .35rem; align-items: center; min-height: 2.75rem; max-width: 100%; cursor: pointer; padding-right: .75rem; }
  input { flex: none; accent-color: #006342; margin: 0; }
  .week { display: none; }
  #cadence:has([value=held]:checked) .held, #cadence:has([value=off]:checked) .off, #cadence:has([value=weekly]:checked) .weekly, #cadence:has([value=all]:checked) .all { display: block; }
  .week h3 { color: #006342; font-size: 1.5rem; }
  .week ol { margin: 1rem 0; padding: 0; list-style: none; }
  .week li { display: grid; grid-template-columns: 10rem 1fr 1.2fr; gap: .6rem; border-top: 1px solid #dfe6e2; padding: .75rem 0; }
  .week li span { color: #495851; }
  .week li.sent span:last-child { font-weight: 650; color: #006342; }
  @media (max-width: 720px) { .week li { grid-template-columns: 1fr; gap: .1rem; } }
  .channel { border-top: 1px solid #dfe6e2; padding-top: .75rem; }
  .notices { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,22rem),1fr)); gap: .75rem; list-style: none; padding: 0; }
  .notices li { background: #f5f7f6; }
  .eyebrow { font-size: .8rem; color: #006342; letter-spacing: .035em; text-transform: uppercase; font-weight: 650; }
  h3 { font-size: 1.2rem; line-height: 1.3; margin: .6rem 0 .3rem; }
  .snippet { font-size: .9rem; color: #495851; border-bottom: 1px solid #dfe6e2; padding-bottom: .8rem; }
  fieldset { width: fit-content; min-width: 0; max-width: 100%; margin: 0 0 1.25rem; border: 1px solid #abb9b2; border-radius: .5rem; }
  legend { max-width: 100%; }
  article { background: #fff; border: 1px solid #dfe6e2; border-radius: .75rem; padding: clamp(.75rem, 2vw, 1.5rem); margin-bottom: 1.25rem; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem .75rem; margin: 0 0 1rem; }
  dt { font-weight: 600; }
  dd { margin: 0; }
  .inbox { container-type: inline-size; margin: 0 auto; }
  main:has(#phone:checked) .inbox { max-width: 390px; }
  /* Sandboxed samples use pixel-based inbox type. Leave room for wrapping
     and the full footer without scripting the frame or hiding scrollbars. */
  .message { display: block; width: 100%; height: calc(var(--base, 520px) + var(--wrap, 0px)); border: 1px solid #dfe6e2; border-radius: .5rem; background: #f5f7f6; }
  .message.recovery { --base: 600px; }
  .message.optional { --base: 792px; }
  @container (max-width: 480px) { .message { --wrap: 120px; } }
  @container (max-width: 360px) { .message { --wrap: 210px; } }
  @container (max-width: 300px) { .message { --wrap: 325px; } }
  @container (max-width: 255px) { .message { --wrap: 470px; } }
  @container (max-width: 230px) { .message { --wrap: 620px; } }
  @media (max-width: 480px) {
    dl { display: block; }
    dd { margin-bottom: .4rem; }
  }
  details { margin-top: 1rem; }
  summary { cursor: pointer; color: #006342; }
  pre { padding: .75rem; background: #f5f7f6; white-space: pre-wrap; }
  @media (prefers-color-scheme:dark) {
    :root { color-scheme: dark; }
    body, .message, .notices li, pre { background: #0d1713; color: #f3faf6; }
    article, .policy p, #financial, #cadence { background: #17251f; }
    .policy p, article, .message, #financial, #cadence, .channel, .notices li, .snippet, .week li { border-color: #385246; }
    .snippet, .week li span { color: #c8dbd0; }
    a, summary, .policy strong, .notices strong, .eyebrow, .week h3, .week li.sent span:last-child { color: #8ce6bc; }
    a:focus-visible, input:focus-visible, summary:focus-visible { outline-color: #8ce6bc; }
    input { accent-color: #8ce6bc; }
  }
</style>
</head>
<body>
<main>
  <h1>Mintea email previews</h1>
  <p>These messages use fictional data. Email links are inactive. This review sends nothing.</p>
  <section class="policy" aria-label="When Mintea emails you">
    <p><strong>Account and security</strong>Existing readers can request a password link or confirm an address change. Security notices are separate. Family access changes appear in Alerts while Family email is paused. New signups, account invitations and Family invitations are paused.</p>
    <p><strong>Only if you opt in</strong>Mintea starts sending at most one new optional email in any 24 hours and three in any seven days across all four topics. Emails can reach your inbox later. Weekly reminders are eligible once per household week, starting Monday at 9 AM in your household’s time zone. Turn off optional email for free without signing in. Live optional sends require sender and delivery approval.</p>
    <p><strong>In the app</strong>Everyday purchases, imports and balance changes stay out of your inbox. The welcome example is for design review. Standalone welcome mail is off for launch.</p>
  </section>
  ${exampleWeek()}
  ${financialReview()}
  <nav aria-label="Email previews">${navigation}</nav>
  <fieldset>
    <legend>Preview width</legend>
    <label><input type="radio" name="width" value="desktop" checked> Desktop</label>
    <label><input type="radio" name="width" value="phone" id="phone"> Phone</label>
  </fieldset>${previews}
</main>
</body>
</html>
`;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return process.stdout.write(`${usage}\n`);
  const [option, output] = args;
  if (args.length && (args.length !== 2 || option !== '--output' || !output || output.startsWith('--'))) {
    throw new Error(usage);
  }
  const html = await renderEmailGallery();
  if (args.length === 0) return process.stdout.write(html);
  try {
    await writeFile(output, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('Could not create the output file. Choose a new local path.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
