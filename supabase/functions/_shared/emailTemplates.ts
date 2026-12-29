import { emailOrigin, emailPreferencesPath } from './emailOrigin.ts';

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
export type OptionalEmailFooter = {
  withdrawalUrl: string;
  legalName: string;
  postalAddress: string;
  contactEmail: string;
};

type BrandedEmailInput = {
  preheader: string;
  title: string;
  body: string;
  action?: EmailLink;
  footer?: { reason: string } & ({ preferencesUrl: string; detail?: string; optional?: OptionalEmailFooter } | { help: EmailLink });
};

const preferencesLabel = 'Manage email preferences';
const preferencesInstruction = 'Use the account that received this email.';
export const alertEmailFooter = {
  reason: 'You chose optional alert emails. Turning them off leaves your in-app choices unchanged. Requested messages, account security emails and Family access notices are separate.',
  detail: 'Unsubscribe for free without signing in. The link works for at least 60 days while the receiving address is your sign-in address. '
    + 'It covers topics you have kept on since this email. Use Manage email preferences for later choices or a new address.',
};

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
<td bgcolor="#006342" class="email-action" style="border-radius:10px;mso-padding-alt:14px 22px"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;padding:14px 22px;color:#FFFFFF;font-size:16px;font-weight:700;line-height:20px;text-decoration:none">${escapeHtml(input.action.label)}</a></td>
</tr></table>`
    : '';
  const footerLink = input.footer && ('preferencesUrl' in input.footer
    ? { label: preferencesLabel, url: input.footer.preferencesUrl, detail: input.footer.detail ?? preferencesInstruction }
    : { ...input.footer.help, detail: '' });
  const optional = input.footer && 'optional' in input.footer ? input.footer.optional : undefined;
  const unsubscribeLabel = 'Turn off optional alert emails';
  const optionalFooter = optional ? `<p style="margin:0"><a href="${escapeHtml(optional.withdrawalUrl)}" style="display:inline-block;padding:9px 0;color:#006342;font-weight:700;line-height:22px;text-decoration:underline">${unsubscribeLabel}</a></p>` : '';
  const contact = optional ? `<p style="margin:12px 0 0;overflow-wrap:anywhere">${escapeHtml(optional.legalName)}<br>${escapeHtml(optional.postalAddress)}<br><a href="mailto:${escapeHtml(encodeURIComponent(optional.contactEmail).replace('%40', '@'))}" style="color:#006342;text-decoration:underline">${escapeHtml(optional.contactEmail)}</a></p>` : '';
  const footer = input.footer && footerLink
    ? `<tr><td class="email-footer" style="padding:20px 28px;border-top:1px solid #DFE6E2;color:#495851;font-size:14px;line-height:22px">
<p style="margin:0 0 2px">${escapeHtml(input.footer.reason)}</p>
${optionalFooter}
<p style="margin:0"><a href="${escapeHtml(footerLink.url)}" style="display:inline-block;padding:9px 0;color:#006342;font-weight:700;line-height:22px;text-decoration:underline">${escapeHtml(footerLink.label)}</a></p>
${footerLink.detail ? '<p style="margin:2px 0 0">' + escapeHtml(footerLink.detail) + '</p>' : ''}
${contact}
</td></tr>`
    : '';

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<style>
  @media (prefers-color-scheme:dark) {
    .email-canvas { background-color:#0d1713!important }
    .email-card { background-color:#17251f!important;border-color:#385246!important }
    .email-card h1 { color:#f3faf6!important }
    .email-card p,.email-footer { color:#c8dbd0!important }
    .email-footer { border-color:#385246!important }
    .email-card .email-brand,.email-card a,.email-card span { color:#8ce6bc!important }
    .email-bar { border-top-color:#8ce6bc!important }
    .email-action { background-color:#8ce6bc!important }
    .email-action a,.email-action span { color:#0e3725!important }
  }
</style>
<style>@media screen and (max-width:480px){.email-outer{padding:16px 8px!important}.email-content{padding:24px 20px!important}.email-footer{padding:16px 20px!important}}</style>
</head><body class="email-canvas" style="margin:0;background:#F5F7F6;color:#17221E;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif">
<div aria-hidden="true" style="display:none;mso-hide:all;max-width:0;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F5F7F6" class="email-canvas"><tr><td class="email-outer" align="center" style="padding:28px 16px">
<!--[if mso]><table role="presentation" width="560" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#FFFFFF" class="email-card email-bar" style="width:100%;max-width:560px;table-layout:fixed;background:#FFFFFF;border:1px solid #DFE6E2;border-top:4px solid #006342;border-radius:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,Helvetica,sans-serif">
<tr><td class="email-content" style="padding:28px">
<p class="email-brand" style="margin:0 0 24px;color:#006342;font-size:22px;font-weight:700;line-height:26px">Mintea</p>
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
      ? ['', input.footer.reason, ...(optional ? [`${unsubscribeLabel}: ${optional.withdrawalUrl}`] : []),
        `${footerLink.label}: ${footerLink.url}`, ...(footerLink.detail ? [footerLink.detail] : []),
        ...(optional ? ['', optional.legalName, optional.postalAddress, optional.contactEmail] : [])]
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
  detail?: string;
  optional?: OptionalEmailFooter;
}) {
  const origin = emailOrigin(appUrl);
  const { preheader, title, body, action, reason } = input;
  return { subject: title, ...brandedEmail({
    preheader, title, body,
    action: { label: action.label, url: origin + action.path },
    footer: { reason, detail: input.detail, preferencesUrl: origin + emailPreferencesPath, optional: input.optional },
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
    body: 'Check your connections before relying on the latest balances. Reconnecting live banks is paused. You can disconnect a bank or import a statement.',
    label: 'Review connections',
  },
  '/budget': {
    body: 'Compare recent activity with this month’s budget and see where you might want to adjust your plan.',
    label: 'Open budget',
  },
  '/family': {
    body: 'Membership in your Family changed. Check Family → People to see who has access. Choose Account sharing to review which accounts you share.',
    label: 'Review Family',
  },
  '/notifications': {
    body: 'Open Alerts to see what changed and decide what needs your attention.',
    label: 'Open Alerts',
  },
} as const;

export function notificationEmail(appUrl?: string, destination?: string, optional?: OptionalEmailFooter) {
  const path = alertDestinations.find(allowed => allowed === destination) ?? '/notifications';
  const copy = alertCopy[path];
  // Some inboxes build their own snippets. Keep the subject, title and
  // opening text generic. No part of either message contains private data.
  return productEmail(appUrl, {
    preheader: 'Sign in to Mintea to review the details and decide what to do next. For your privacy, names, balances and transactions stay in the app.',
    title: 'You have a Mintea alert',
    body: copy.body,
    action: { label: copy.label, path: path === '/budget' || path === '/family' ? alertEmailPaths[path] : path },
    ...alertEmailFooter,
    optional,
  });
}

export type AccessNoticeKind = 'role' | 'shared-reader';

const accessNoticeCopy: Record<AccessNoticeKind, string> = {
  role: 'Your role in Family changed. Open Family → People to check your role and what you can manage.',
  'shared-reader': 'Access to records you share in Family changed. Open Family → People to see who has access. Choose Account sharing to review which accounts you share.',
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
