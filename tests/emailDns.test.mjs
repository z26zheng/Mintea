import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkEmailDns } from '../scripts/check-email-dns.mjs';

const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
  .export({ format: 'der', type: 'spki' }).toString('base64');
const records = {
  'MX': [{ priority: 20, exchange: 'MX2.ImprovMX.com.' }, { priority: 10, exchange: 'mx1.improvmx.com' }],
  'TXT': [['private-verification'], ['v=spf1 include:', 'spf.improvmx.com ~all']],
  'send.CNAME': ['send.forge.rmta.net.'],
  'send.MX': [{ priority: 10, exchange: 'feedback.forge.rmta.net' }],
  'send.TXT': [['v=spf1 include:_spf.forge.rmta.net ~all']],
  'rsend.CNAME': ['rsend.forge.rmta.net'],
  'rsend.MX': [{ priority: 10, exchange: 'feedback-smtp.us-east-1.amazonses.com' }],
  'rsend.TXT': [['v=spf1 include:amazonses.com ~all']],
  'resend._domainkey.TXT': [['p=' + key.slice(0, 175), key.slice(175)]],
  '_dmarc.TXT': [['v=DMARC1; p=none;']],
};
async function assess(changes = {}) {
  const answers = { ...records, ...changes };
  const queries = [];
  const results = await checkEmailDns({
    async resolve(name, type) {
      const id = name.replace(/mintea-ai\.app\.$/, '') + type;
      queries.push(id);
      if (answers[id] instanceof Error) throw answers[id];
      return answers[id];
    },
  });
  assert.deepEqual(queries.sort(), Object.keys(records).sort());
  assert.equal(JSON.stringify(results).includes(key.slice(0, 30)), false);
  assert.doesNotMatch(JSON.stringify(results), /private-verification|private resolver|unknown\.example/);
  return results;
}

test('mail DNS inspects only the reviewed routes and assembles split TXT records privately', async () => {
  for (const mode of ['none', 'quarantine', 'reject']) {
    const result = await assess({ '_dmarc.TXT': [['v=DMARC1; p=', mode, ';']] });
    assert.equal(result.length, 10);
    assert.ok(result.every(row => row.matches));
    assert.equal(result.find(row => row.label === 'DMARC policy').result, mode);
  }
});

test('extra mail routing, duplicate policies, unrecognized keys and changed return paths need review', async () => {
  for (const [id, value] of [
    ['MX', records.MX.concat({ priority: 99, exchange: 'unknown.example' })],
    ['TXT', [...records.TXT, ['V=SPF1 -all']]],
    ['send.TXT', [['v=spf1 include:_spf.forge.rmta.net +all']]],
    ['rsend.CNAME', ['rsend.forge.rmta.net.unknown.example']],
    ['rsend.MX', [{ priority: 1, exchange: 'feedback-smtp.us-east-1.amazonses.com' }]],
    ['resend._domainkey.TXT', [['p=']]],
    ['resend._domainkey.TXT', [['p=YWJjZA==']]],
    ['resend._domainkey.TXT', [...records['resend._domainkey.TXT'], ['p=' + key]]],
    ['_dmarc.TXT', [['v=DMARC1; p=none'], ['v=DMARC1; p=reject']]],
    ['_dmarc.TXT', [['v=DMARC1; p=none; p=reject']]],
  ]) {
    const results = await assess({ [id]: value });
    assert.deepEqual(results.filter(row => !row.matches).map(row => row.result), ['review records'], id);
  }
});

test('missing DNS and a temporary resolver failure are distinct and never expose the raw reply', async () => {
  const error = code => Object.assign(new Error('private resolver'), { code });
  const rows = await assess({ '_dmarc.TXT': error('ENODATA'), 'send.CNAME': error('ENOTFOUND'), TXT: error('ETIMEOUT') });
  assert.deepEqual(rows.filter(row => !row.matches).map(row => row.result), ['lookup unavailable', 'missing', 'missing']);
});

test('the mail check cannot be redirected to a different domain', () => {
  const cli = fileURLToPath(new URL('../scripts/check-email-dns.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'unknown.example'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'Usage: node scripts/check-email-dns.mjs');
});
