import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { publicSupportEmail, publicSenderName } from '../supabase/functions/_shared/publicSender.mjs';
import { canonicalMinteaOrigin, legacyMinteaOrigin, publishedMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import project from './production-supabase.json' with { type: 'json' };
import { checkProductionClientTarget } from './public-client.cjs';
import { checkPublishedAuthAction } from './check-client-export.mjs';
import { hostedAction } from './auth-email-action.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMPLATES = join(ROOT, 'supabase', 'templates');
const deadlineMs = 10_000;
const managementReplyLimit = 256 * 1024;
const publicReplyLimit = 32 * 1024;

class AuthEmailCommandError extends Error {}

const definitions = [
  ['confirmation', 'Confirm your Mintea email', 'confirmation.html'],
  ['recovery', 'Set or reset your Mintea password', 'recovery.html'],
  ['email_change', 'Confirm your Mintea email change', 'email_change.html'],
  ['invite', 'You’re invited to Mintea', 'invite.html'],
  [
    'password_changed_notification',
    'Your Mintea password was changed',
    'password_changed_notification.html',
  ],
  [
    'email_changed_notification',
    'Your Mintea email was changed',
    'email_changed_notification.html',
  ],
  ['mfa_factor_enrolled_notification', 'A verification method was added to Mintea', 'mfa_factor_enrolled_notification.html'],
  ['mfa_factor_unenrolled_notification', 'A Mintea verification method was removed', 'mfa_factor_unenrolled_notification.html'],
  ['identity_linked_notification', 'A new way to sign in to Mintea', 'identity_linked_notification.html'],
  ['identity_unlinked_notification', 'A sign-in method was unlinked from Mintea', 'identity_unlinked_notification.html'],
];

const securityNotices = definitions.filter(([name]) => name.endsWith('_notification'))
  .map(([name]) => name.slice(0, -'_notification'.length));

export async function authEmailTemplatePatch(siteUrl, projectRef = project.projectRef) {
  const site = publishedMinteaOrigin(siteUrl ?? '');
  const supportUrl = site + '/help';
  const protect = projectRef === project.projectRef && site === canonicalMinteaOrigin;
  const patch = {};
  for (const [name, subject, filename] of definitions) {
    patch[`mailer_subjects_${name}`] = subject;
    let template = await readFile(join(TEMPLATES, filename), 'utf8');
    if (protect && !name.endsWith('_notification')) {
      if (template.split('{{ .ConfirmationURL }}').length !== 2 || !template.includes('href="{{ .ConfirmationURL }}"')) {
        throw new Error('Expected a single Auth action link.');
      }
      template = template.replace('{{ .ConfirmationURL }}', hostedAction);
    }
    // The checked-in templates also run directly on local and self-hosted Auth.
    patch[`mailer_templates_${name}_content`] = template.replaceAll('{{ .SiteURL }}/help', supportUrl);
  }

  for (const name of securityNotices) patch[`mailer_notifications_${name}_enabled`] = true;
  return patch;
}

async function boundedBody(response, maxBytes, decode) {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new Error();
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = decode ? new TextDecoder('utf-8', { fatal: true }) : null;
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error();
      if (decoder) text += decoder.decode(value, { stream: true });
    }
    return decoder ? text + decoder.decode() : '';
  } finally {
    // Do not wait on a slow producer when rejecting a reply.
    void reader.cancel().catch(() => {});
  }
}

async function requestAuth(url, options, { request, label, maxBytes }) {
  const readJson = options.method === 'GET';
  const signal = AbortSignal.timeout(deadlineMs);
  let response;
  try {
    response = await request(url, {
      ...options,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    signal.throwIfAborted();
    if (response.redirected || !response.ok || (readJson && (
      response.status !== 200 ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    ))) throw new Error();
    const body = await boundedBody(response, maxBytes, readJson);
    signal.throwIfAborted();
    if (!readJson) return;
    const value = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new AuthEmailCommandError(`${label} could not be confirmed.`);
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
  }
}

const attempt = '????????-????-4???-[89ab]???-????????????';
// A request that begins on the earlier web host needs its own browser's
// verifier. A fallback to the canonical site cannot complete that request.
const returnPrefixes = [canonicalMinteaOrigin + '/', legacyMinteaOrigin + '/', 'mintea://'];
function hasEmailReturns(rules) {
  const paths = [
    `auth/callback[?]flow=signup&attempt=mail.${attempt}`,
    `reset-password[?]flow=recovery&attempt=mail.${attempt}`,
    `reset-password[?]flow=recovery&attempt=signed-in.${attempt}`,
  ];
  return paths.every(path => returnPrefixes.every(prefix => rules.has(prefix + path)));
}

// This check precedes the change to sign-in options. It has no dependency
// on the new templates, the confirmation page or the state of new signup.
function senderSettings(config, settings) {
  return {
    resendSmtpConfigured: config.smtp_host === 'smtp.resend.com' &&
      (config.smtp_port === '465' || config.smtp_port === 465) && config.smtp_user === 'resend',
    approvedSender: config.smtp_sender_name === publicSenderName && config.smtp_admin_email === publicSupportEmail,
    emailSignIn: settings.external?.email === true,
    emailConfirmationRequired: settings.mailer_autoconfirm === false,
  };
}

function publicationSettings(config, settings, emailChangeRequired) {
  const redirectRules = new Set(typeof config.uri_allow_list === 'string'
    ? config.uri_allow_list.split(',').map((rule) => rule.trim()) : []);
  return {
    ...senderSettings(config, settings),
    canonicalSite: config.site_url === canonicalMinteaOrigin || config.site_url === `${canonicalMinteaOrigin}/`,
    emailReturns: hasEmailReturns(redirectRules),
    secureEmailChange: config.mailer_secure_email_change_enabled === true,
    emailChangeRequired,
    emailChangeReturns: returnPrefixes.every(prefix => redirectRules.has(prefix + 'auth/email-change')),
    signupDisabled: typeof settings.disable_signup === 'boolean' ? settings.disable_signup : null,
    anonymousDisabled: settings.external?.anonymous_users === false,
  };
}

function canPublish(report) {
  return report.resendSmtpConfigured && report.approvedSender && report.canonicalSite &&
    report.emailReturns && report.emailSignIn && report.emailConfirmationRequired &&
    report.secureEmailChange && report.signupDisabled === true && report.anonymousDisabled &&
    (!report.emailChangeRequired || report.emailChangeReturns);
}

function templateSettings(config, patch) {
  const templates = Object.fromEntries(definitions.map(([name]) => [name,
    config[`mailer_subjects_${name}`] === patch[`mailer_subjects_${name}`] &&
    config[`mailer_templates_${name}_content`] === patch[`mailer_templates_${name}_content`],
  ]));
  return {
    templates,
    passwordChangeNotice: config.mailer_notifications_password_changed_enabled === true,
    emailChangeNotice: config.mailer_notifications_email_changed_enabled === true,
    securityNotices: Object.fromEntries(securityNotices.map(name =>
      [name, config[`mailer_notifications_${name}_enabled`] === true])),
  };
}

export async function runAuthEmailTemplates(args, env, request = fetch) {
  const [mode] = args;
  if (args.length > 1 || (args.length === 1 && !['--dry-run', '--check-transport', '--check-production'].includes(mode))) {
    throw new AuthEmailCommandError('Use no arguments to sync, --dry-run to validate, --check-transport for the sender or --check-production to inspect.');
  }
  const projectRef = env.SUPABASE_PROJECT_REF;
  if (typeof projectRef !== 'string' || !/^[a-z0-9]{20}$/.test(projectRef)) {
    throw new AuthEmailCommandError('Set SUPABASE_PROJECT_REF to a valid Supabase project reference.');
  }
  const accessToken = env.SUPABASE_ACCESS_TOKEN?.trim();
  if (mode !== '--dry-run' && (!accessToken || !/^[\x21-\x7e]{1,4096}$/.test(accessToken))) {
    throw new AuthEmailCommandError('Set SUPABASE_ACCESS_TOKEN in the private process environment.');
  }
  if (mode !== '--dry-run' && env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new AuthEmailCommandError('Enable TLS certificate verification before contacting Supabase.');
  }

  let site;
  let patch;
  try {
    site = publishedMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL ?? '');
    if (mode !== '--check-transport') patch = await authEmailTemplatePatch(site, projectRef);
  } catch {
    throw new AuthEmailCommandError('Could not prepare the local Auth templates. Check the site origin and template files.');
  }
  if (mode === '--dry-run') {
    return { exitCode: 0, output: `Validated ${definitions.length} templates for project ${projectRef.slice(0, 4)}…${projectRef.slice(-4)}.` };
  }

  const managementUrl = `https://api.supabase.com/v1/projects/${projectRef}/config/auth`;
  const managementHeaders = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  if (mode === '--check-production' || mode === '--check-transport' || projectRef === project.projectRef) {
    if (!mode && site !== canonicalMinteaOrigin) throw new AuthEmailCommandError('Use the canonical Mintea site for production Auth email.');
    try {
      if (projectRef !== project.projectRef || site !== canonicalMinteaOrigin) throw new Error();
      checkProductionClientTarget(env);
    } catch {
      throw new AuthEmailCommandError('Check the pinned production project, public client settings and canonical site origin.');
    }
    // Never send an operator credential to the page, and check the page
    // before using management access for a production write.
    if (!mode) {
      try {
        await checkPublishedAuthAction(request);
      } catch {
        throw new AuthEmailCommandError('Verify the protected email confirmation page before publishing Auth templates.');
      }
    }
    const [config, settings, protectedActionPage] = await Promise.all([
      requestAuth(managementUrl, { method: 'GET', headers: managementHeaders }, {
        request, label: 'Supabase Auth configuration', maxBytes: managementReplyLimit,
      }),
      requestAuth(`https://${project.projectRef}.supabase.co/auth/v1/settings`, {
        method: 'GET', headers: { apikey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY, Accept: 'application/json' },
      }, { request, label: 'Public Auth settings', maxBytes: publicReplyLimit }),
      mode === '--check-production' ? checkPublishedAuthAction(request).then(() => true, () => false) : undefined,
    ]);
    if (mode === '--check-transport') {
      const transport = senderSettings(config, settings);
      const transportSettingsMatch = Object.values(transport).every(Boolean);
      return { exitCode: transportSettingsMatch ? 0 : 1, output: JSON.stringify({ transportSettingsMatch, ...transport }, null, 2) };
    }
    const publication = publicationSettings(config, settings, env.EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE === 'true');
    if (mode === '--check-production') {
      const report = { ...templateSettings(config, patch), ...publication, protectedActionPage };
      const configurationMatches = protectedActionPage && canPublish(publication) &&
        Object.values(report.templates).every(Boolean) && Object.values(report.securityNotices).every(Boolean);
      return { exitCode: configurationMatches ? 0 : 1, output: JSON.stringify({ configurationMatches, ...report }, null, 2) };
    }
    if (!canPublish(publication)) {
      throw new AuthEmailCommandError('Verify production sender, sign-in, signup hold and both web and native return settings before publishing Auth templates.');
    }
  }
  await requestAuth(managementUrl, {
    method: 'PATCH',
    headers: { ...managementHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }, { request, label: 'Auth template sync', maxBytes: managementReplyLimit });
  return { exitCode: 0, output: `Published ${definitions.length} Mintea Auth email templates.` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { output, exitCode } = await runAuthEmailTemplates(process.argv.slice(2), process.env);
    console.log(output);
    process.exitCode = exitCode;
  } catch (error) {
    console.error(error instanceof AuthEmailCommandError ? error.message : 'Auth email command could not be completed.');
    process.exitCode = 1;
  }
}
