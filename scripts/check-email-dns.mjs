#!/usr/bin/env node
// Advisory comparison with the reviewed Mintea routes. A match is not proof
// of provider ownership, SMTP credentials, header alignment or inbox delivery.
import { createPublicKey } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { pathToFileURL } from 'node:url';
import identity from './production-identity.json' with { type: 'json' };

const domain = new URL(identity.origin).hostname;
const host = name => name.toLowerCase().replace(/\.$/, '');
const only = (values, expected) => values.length === 1 && values[0] === expected;
const alias = target => records => only(records.map(host), target);
const mx = (...expected) => records => {
  const routes = records.map(({ priority, exchange }) => priority + ' ' + host(exchange)).sort();
  return routes.length === expected.length && routes.every((route, i) => route === expected[i]);
};
const txt = chunks => chunks.map(parts => parts.join('').trim());
const spf = include => records => {
  const policies = txt(records).map(record => record.toLowerCase().replace(/\s+/g, ' ')).filter(value => /^v=spf1(?: |$)/.test(value));
  return only(policies, 'v=spf1 include:' + include + ' ~all');
};

// Check the form published by this selector. A rotation may change the key.
// Never print the value, unrelated verification records or resolver errors.
function publishedKey(records) {
  const values = txt(records);
  if (values.length !== 1) return false;
  const encoded = /^p=([a-z0-9+/]+={0,2});?$/i.exec(values[0])?.[1];
  if (!encoded) return false;
  try {
    const key = Buffer.from(encoded, 'base64');
    const publicKey = createPublicKey({ key, format: 'der', type: 'spki' });
    return publicKey.asymmetricKeyType === 'rsa' &&
      publicKey.export({ format: 'der', type: 'spki' }).toString('base64') === encoded;
  } catch {
    return false;
  }
}

function policy(records) {
  const policies = txt(records).filter(record => /^v=DMARC1\b/i.test(record));
  if (policies.length !== 1) return false;
  // Recognize only the simple baseline. Review custom policies manually.
  const mode = /^v=DMARC1\s*;\s*p=(none|quarantine|reject)\s*;?$/.exec(policies[0])?.[1];
  return mode || false;
}

const checks = [
  ['ImprovMX routes', '', 'MX', mx('10 mx1.improvmx.com', '20 mx2.improvmx.com')],
  ['Forwarding SPF', '', 'TXT', spf('spf.improvmx.com')],
  ['Resend send alias', 'send.', 'CNAME', alias('send.forge.rmta.net')],
  ['Resend send MX', 'send.', 'MX', mx('10 feedback.forge.rmta.net')],
  ['Resend send SPF', 'send.', 'TXT', spf('_spf.forge.rmta.net')],
  ['Resend rsend alias', 'rsend.', 'CNAME', alias('rsend.forge.rmta.net')],
  ['Resend rsend MX', 'rsend.', 'MX', mx('10 feedback-smtp.us-east-1.amazonses.com')],
  ['Resend rsend SPF', 'rsend.', 'TXT', spf('amazonses.com')],
  ['Resend DKIM key shape', 'resend._domainkey.', 'TXT', publishedKey],
  ['DMARC policy', '_dmarc.', 'TXT', policy],
];

export async function checkEmailDns(resolver = new Resolver({ timeout: 2500, tries: 2 })) {
  return Promise.all(checks.map(async ([label, prefix, type, compare]) => {
    let records;
    try {
      records = await resolver.resolve(prefix + domain + '.', type);
    } catch (error) {
      const missing = ['ENOTFOUND', 'ENODATA'].includes(error?.code);
      return { label, matches: false, result: missing ? 'missing' : 'lookup unavailable' };
    }
    const result = compare(records);
    return { label, matches: Boolean(result), result: result === true ? 'matches' : result || 'review records' };
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) {
    console.error('Usage: node scripts/check-email-dns.mjs');
    process.exitCode = 2;
  } else {
    const results = await checkEmailDns();
    console.log('Public mail DNS for ' + domain);
    for (const { label, result } of results) console.log(label.padEnd(25), result);
    console.log('Verify sender alignment, links and delivery in controlled inboxes separately.');
    if (results.some(check => !check.matches)) process.exitCode = 1;
  }
}
