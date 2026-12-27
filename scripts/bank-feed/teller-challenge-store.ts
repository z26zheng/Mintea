import { createHash, createHmac, type KeyObject } from 'node:crypto';
import type { TellerSandboxChallengeStore } from './teller-enrollment.ts';

type Query = (sql: string, parameters: (string | number)[]) => Promise<{ rows: Record<string, unknown>[] }>;
type Scope = Parameters<TellerSandboxChallengeStore['consume']>[0];

const maxLifetimeMs = 5 * 60 * 1000;
const pruneLimit = 128;
const nonceFormat = /^[A-Za-z0-9_-]{43}$/;
const providerId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const dbNowMs = 'pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp()) * 1000)::bigint';
const dbStatementMs = 'pg_catalog.floor(extract(epoch from pg_catalog.statement_timestamp()) * 1000)::bigint';

function validScope({ ownerId, sessionId, nonce }: Scope) {
  return typeof nonce === 'string' && nonce.length === 43 && nonceFormat.test(nonce) &&
    [ownerId, sessionId].every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128 &&
      id.trim() === id && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(id));
}

function nonceDigest(nonce: string) {
  return createHash('sha256').update(nonce).digest('hex');
}

export function createTellerPostgresChallengeStore(query: Query, bindingKey: KeyObject): TellerSandboxChallengeStore & {
  pruneExpired(): Promise<number>;
} {
  if (bindingKey?.type !== 'secret' || (bindingKey.symmetricKeySize ?? 0) < 32) {
    throw new Error('A Teller challenge binding key is required.');
  }

  function scopeDigest({ ownerId, sessionId }: Scope) {
    return createHmac('sha256', bindingKey).update('mintea-teller-sandbox-challenge\0')
      .update(JSON.stringify([ownerId, sessionId])).digest('hex');
  }

  async function pruneExpired() {
    try {
      const { rows } = await query(`
        delete from mintea_teller_sandbox.challenges
        where expires_at_ms <= ${dbStatementMs}
          and nonce_digest in (
            select nonce_digest from mintea_teller_sandbox.challenges
            where expires_at_ms <= ${dbStatementMs}
            order by expires_at_ms, nonce_digest limit $1
          ) returning true as removed`, [pruneLimit]);
      return rows.length;
    } catch {
      throw new Error('Could not clear expired Teller challenges.');
    }
  }

  return {
    pruneExpired,
    async insert(challenge) {
      const { accountId, institutionId, expiresAt, nonce } = challenge;
      if (!validScope(challenge) || typeof accountId !== 'string' || !providerId.test(accountId) ||
          typeof institutionId !== 'string' || !providerId.test(institutionId) ||
          !Number.isSafeInteger(expiresAt) || expiresAt > Date.now() + maxLifetimeMs) {
        throw new Error('Could not store the Teller challenge.');
      }

      const scope = scopeDigest(challenge);
      try {
        await pruneExpired();
        // The indexed purge may have left this session's expired row behind.
        await query(`delete from mintea_teller_sandbox.challenges
          where scope_digest = pg_catalog.decode($1, 'hex') and expires_at_ms <= ${dbNowMs}`, [scope]);
        // The unique scope and nonce indexes arbitrate simultaneous issuers.
        // A current challenge is left intact if another request already issued one.
        const { rows } = await query(`
          insert into mintea_teller_sandbox.challenges (nonce_digest, scope_digest, account_id, institution_id, expires_at_ms)
          select pg_catalog.decode($1, 'hex'), pg_catalog.decode($2, 'hex'), $3, $4,
            least($5::bigint, clock.now_ms + $6::integer)
          from (select ${dbNowMs} as now_ms) clock
          where $5::bigint > clock.now_ms
          returning true as inserted`, [nonceDigest(nonce), scope, accountId, institutionId, expiresAt, maxLifetimeMs]);
        if (rows.length !== 1) throw new Error('The Teller challenge expired before issuance.');
      } catch {
        throw new Error('Could not store the Teller challenge.');
      }
    },

    async consume({ ownerId, sessionId, nonce }) {
      const scope = { ownerId, sessionId, nonce };
      if (!validScope(scope)) return null;
      try {
        // Evaluate expiry in RETURNING, after acquiring the row, so a wait
        // behind another transaction cannot turn an expired nonce into a grant.
        const { rows: [record] } = await query(`
          delete from mintea_teller_sandbox.challenges
          where nonce_digest = pg_catalog.decode($1, 'hex') and scope_digest = pg_catalog.decode($2, 'hex')
          returning account_id, institution_id, expires_at_ms::text as expires_at_ms, expires_at_ms > ${dbNowMs} as unexpired`,
        [nonceDigest(nonce), scopeDigest(scope)]);
        if (!record || record.unexpired !== true || typeof record.account_id !== 'string' ||
            typeof record.institution_id !== 'string' || typeof record.expires_at_ms !== 'string') return null;
        const expiresAt = Number(record.expires_at_ms);
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
        return { ...scope, expiresAt, accountId: record.account_id, institutionId: record.institution_id };
      } catch {
        throw new Error('Could not consume the Teller challenge.');
      }
    },
  };
}
