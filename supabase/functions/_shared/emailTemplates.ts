import { emailOrigin } from './emailOrigin.ts';

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>'"]/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        "'": '&#39;',
        '"': '&quot;',
      })[character] ?? character,
  );

type EmailLink = { label: string; url: string };

type BrandedEmailInput = {
  preheader: string;
  title: string;
  body: string;
  action?: EmailLink;
  footer?: { reason: string } & ({ preferencesUrl: string } | { help: EmailLink });
};

const preferencesLabel = 'Manage email preferences';
const preferencesInstruction = 'Use the account that received this email.';
export const alertEmailReason = 'You chose these alerts. Use Unsubscribe in this inbox within 45 days if this is still your sign-in address. '
  + 'It stops topics that have stayed on since we sent this email. To stop all optional alerts by email, open Preferences. Security notices continue.';

/** Produces inbox-safe table markup with inline styles and a plaintext peer. */
export function brandedEmail(input: BrandedEmailInput): {
  html: string;
  text: string;
} {
  const preheader = escapeHtml(input.preheader);
  const title = escapeHtml(input.title);
  const body = escapeHtml(input.body);
  const action = input.action
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:24px"><tr>
<td bgcolor="#006342" style="border-radius:12px;mso-padding-alt:14px 22px"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;padding:14px 22px;color:#FFFFFF;font-size:16px;font-weight:700;line-height:20px;text-decoration:none">${escapeHtml(input.action.label)}</a></td>
</tr></table>`
    : '';
  const footerLink = input.footer && ('preferencesUrl' in input.footer
    ? { label: preferencesLabel, url: input.footer.preferencesUrl, detail: preferencesInstruction }
    : { ...input.footer.help, detail: '' });
  const footer = input.footer && footerLink
    ? `<tr><td class="email-footer" style="padding:20px 28px;border-top:1px solid #DFE6E2;color:#495851;font-size:14px;line-height:22px">
<p style="margin:0 0 8px">${escapeHtml(input.footer.reason)}</p>
<p style="margin:0"><a href="${escapeHtml(footerLink.url)}" style="display:inline-block;padding:3px 0;color:#006342;font-weight:700;line-height:22px;text-decoration:underline">${escapeHtml(footerLink.label)}</a>${footerLink.detail ? '<br>' + footerLink.detail : ''}</p>
</td></tr>`
    : '';

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>@media screen and (max-width:480px){.email-outer{padding:16px 8px!important}.email-content{padding:24px 20px!important}.email-footer{padding:16px 20px!important}}</style>
</head><body style="margin:0;background:#F5F7F6;color:#17221E;font-family:Arial,sans-serif">
<div aria-hidden="true" style="display:none;mso-hide:all;max-width:0;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F5F7F6"><tr><td class="email-outer" align="center" style="padding:28px 16px">
<!--[if mso]><table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#FFFFFF" style="max-width:560px;table-layout:fixed;background:#FFFFFF;border:1px solid #DFE6E2;border-top:4px solid #006342;border-radius:16px;font-family:Arial,sans-serif">
<tr><td class="email-content" style="padding:28px">
<p style="margin:0 0 24px;color:#006342;font-size:22px;font-weight:700;line-height:26px">Mintea</p>
<h1 style="margin:0 0 12px;color:#17221E;font-size:28px;line-height:34px;overflow-wrap:anywhere">${title}</h1>
<p style="margin:0;color:#495851;font-size:16px;line-height:25px;overflow-wrap:anywhere">${body}</p>
${action}
</td></tr>
${footer}
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;

  const text = [
    'Mintea',
    '',
    input.title,
    '',
    input.preheader,
    '',
    input.body,
    ...(input.action ? ['', `${input.action.label}: ${input.action.url}`] : []),
    ...(input.footer && footerLink
      ? ['', input.footer.reason, `${footerLink.label}: ${footerLink.url}`, ...(footerLink.detail ? [footerLink.detail] : [])]
      : []),
  ].join('\n');

  return { html, text };
}

const alertDestinations = ['/settings?section=banks&task=connections', '/budget', '/family', '/notifications'] as const;
const alertEmailPaths = { '/budget': '/budget?from=email', '/family': '/family?from=email' } as const;
type ProductEmailPath = '/' | '/review?from=email' | typeof alertDestinations[number] | typeof alertEmailPaths[keyof typeof alertEmailPaths];

export function productEmail(appUrl: string | undefined, input: Omit<BrandedEmailInput, 'action' | 'footer'> & {
  action: { label: string; path: ProductEmailPath };
  reason: string;
}) {
  const origin = emailOrigin(appUrl);
  const { preheader, title, body, action, reason } = input;
  return { subject: title, ...brandedEmail({
    preheader, title, body,
    action: { label: action.label, url: origin + action.path },
    footer: { reason, preferencesUrl: origin + '/notifications?pane=preferences' },
  }) };
}

export function welcomeEmail(appUrl?: string) {
  return productEmail(appUrl, {
    preheader: 'A simple way to get started.',
    title: 'Welcome to Mintea',
    body: 'Start with one account. Add it manually, then enter a transaction or import a statement when you’re ready.',
    action: { label: 'Open Mintea', path: '/' },
    reason: 'You’re receiving this welcome email because you created a Mintea account.',
  });
}

// Use only reviewed, static instructions. Never interpolate alert titles,
// payloads, balances, people or institution names into inbox content.
const alertCopy = {
  '/settings?section=banks&task=connections': {
    body: 'Review the status of your connections before relying on the latest balances. Mintea will show you if you need to reconnect.',
    label: 'Review connections',
  },
  '/budget': {
    body: 'Compare recent activity with this month’s budget and see where you might want to adjust your plan.',
    label: 'Open budget',
  },
  '/family': {
    body: 'Membership in your Family changed. Check who can see shared accounts and review your sharing choices.',
    label: 'Review Family',
  },
  '/notifications': {
    body: 'Open Alerts to see what changed and decide what needs your attention.',
    label: 'Open Alerts',
  },
} as const;

export function notificationEmail(appUrl?: string, destination?: string) {
  const path = alertDestinations.find(allowed => allowed === destination) ?? '/notifications';
  const copy = alertCopy[path];
  // Some inboxes build their own snippets. Keep the subject, title and
  // opening text generic. No part of either message contains private data.
  return productEmail(appUrl, {
    preheader: 'Sign in to Mintea to review the details and decide what to do next. For your privacy, names, balances and transactions stay in the app.',
    title: 'You have a Mintea alert',
    body: copy.body,
    action: { label: copy.label, path: path === '/budget' || path === '/family' ? alertEmailPaths[path] : path },
    reason: alertEmailReason,
  });
}

export type AccessNoticeKind = 'role' | 'shared-reader';

const accessNoticeCopy: Record<AccessNoticeKind, string> = {
  role: 'Your role in Family changed. Open Family to review what you can manage.',
  'shared-reader': 'Access to records you share in Family changed. Open Family to review who can see them.',
};

export function accessNoticeEmail(appUrl: string | undefined, kind: AccessNoticeKind) {
  const origin = emailOrigin(appUrl);
  const subject = 'Mintea security notice';
  return { subject, ...brandedEmail({
    preheader: 'Sign in to Mintea to review an access change.',
    title: subject,
    body: accessNoticeCopy[kind],
    action: { label: 'Review Family access', url: origin + alertEmailPaths['/family'] },
    footer: {
      reason: 'If this change was unexpected, contact Mintea support.',
      help: { label: 'Get help', url: origin + '/help' },
    },
  }) };
}
