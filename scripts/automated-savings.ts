import { parseArgs } from 'node:util';
import { createDwollaSandboxProcessor } from '../supabase/functions/savings-transfer-worker/dwollaSandbox.ts';

type Requester = (url: string, init: RequestInit) => Promise<Response>;
type Environment = (name: string) => string | undefined;
type OperatorDependencies = { env: Environment; request: Requester };
type OperatorResult = { output: string; exitCode: 0 | 2 | 3 };

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const reviewPageSize = 50;
const snapshotId = /^[a-f0-9]{64}$/;
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);

class OperatorError extends Error {}

const usage = [
  'Usage with existing test records',
  '  attest --household UUID --owner UUID --customer UUID --attestation UUID --confirm-same-owner',
  '  enroll --household UUID --owner UUID --customer UUID --attestation UUID',
  '         --checking UUID --savings UUID --checking-funding UUID --savings-funding UUID [--check]',
  '  revoke --household UUID --owner UUID --customer UUID --attestation UUID',
  '  check-worker [--project-origin ORIGIN]',
  '  run --provider dwolla-sandbox|simulator [--project-origin ORIGIN]',
  '  Hosted worker commands require --project-origin.',
  '  review',
  '  resolve --occurrence UUID --evidence UUID --resolution no-transfer|returned|recheck --confirm-provider-evidence',
].join('\n');

function requireEnv(env: Environment, name: string): string {
  const value = env(name)?.trim();
  if (!value || /[\r\n]/.test(value)) throw new OperatorError(`Set ${name} in the server environment.`);
  return value;
}

function supabaseEndpoint(env: Environment): URL {
  let url: URL;
  try {
    url = new URL(requireEnv(env, 'SUPABASE_URL'));
  } catch {
    throw new OperatorError('Set SUPABASE_URL to the project origin or an isolated local Supabase URL.');
  }
  const hosted = url.protocol === 'https:' && !url.port && /^[a-z0-9-]+\.supabase\.co$/.test(url.hostname);
  const local = url.protocol === 'http:' && loopback.has(url.hostname);
  if (!(hosted || local) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new OperatorError('Use an HTTPS Supabase project origin or a loopback HTTP origin.');
  }
  return url;
}

function parseOperatorArgs(args: string[]) {
  const [command, ...rest] = args;
  try {
    const projectOrigin = { 'project-origin': { type: 'string' } } as const;
    if (command === 'run') {
      const { values } = parseArgs({ args: rest, options: { ...projectOrigin, provider: { type: 'string' } } });
      if (values.provider !== 'dwolla-sandbox' && values.provider !== 'simulator') throw new Error();
      return { command, provider: values.provider, projectOrigin: values['project-origin'] } as const;
    }
    if (command === 'check-worker') {
      const { values } = parseArgs({ args: rest, options: projectOrigin });
      return { command, projectOrigin: values['project-origin'] } as const;
    }
    if (command === 'review') {
      if (rest.length) throw new Error();
      return { command } as const;
    }
    if (command === 'resolve') {
      const { values } = parseArgs({ args: rest, options: {
        occurrence: { type: 'string' }, evidence: { type: 'string' }, resolution: { type: 'string' },
        'confirm-provider-evidence': { type: 'boolean' },
      } });
      const { occurrence, evidence, resolution } = values;
      if (!occurrence || !uuid.test(occurrence) || !evidence || !uuid.test(evidence) ||
          (resolution !== 'no-transfer' && resolution !== 'returned' && resolution !== 'recheck') ||
          values['confirm-provider-evidence'] !== true) throw new Error();
      return { command, occurrence: occurrence.toLowerCase(), evidence: evidence.toLowerCase(), resolution } as const;
    }
    if (command !== 'attest' && command !== 'enroll' && command !== 'revoke') throw new Error();
    const base = {
      household: { type: 'string' }, owner: { type: 'string' },
      customer: { type: 'string' }, attestation: { type: 'string' },
    } as const;
    const enrollOptions = {
      checking: { type: 'string' }, savings: { type: 'string' },
      'checking-funding': { type: 'string' }, 'savings-funding': { type: 'string' },
      check: { type: 'boolean' },
    } as const;
    const options = command === 'attest' ? { ...base, 'confirm-same-owner': { type: 'boolean' } as const }
      : command === 'enroll' ? { ...base, ...enrollOptions } : base;
    const values: Record<string, unknown> = parseArgs({ args: rest, options }).values;
    const readId = (flag: string) => {
      const value = values[flag];
      if (typeof value !== 'string' || !uuid.test(value)) throw new Error();
      return value.toLowerCase();
    };
    const customer = {
      p_household_id: readId('household'),
      p_owner_user_id: readId('owner'),
      p_customer_reference: readId('customer'),
      p_attestation_reference: readId('attestation'),
    };
    if (command === 'enroll') {
      const pair = {
        p_checking_account_id: readId('checking'),
        p_savings_account_id: readId('savings'),
        p_checking_funding_reference: readId('checking-funding'),
        p_savings_funding_reference: readId('savings-funding'),
      };
      if (pair.p_checking_account_id === pair.p_savings_account_id ||
          pair.p_checking_funding_reference === pair.p_savings_funding_reference) throw new Error();
      return { command, customer, pair, checkOnly: values.check === true } as const;
    }
    if (command === 'attest') {
      if (values['confirm-same-owner'] !== true) throw new Error();
      return { command, customer } as const;
    }
    return { command: 'revoke', customer } as const;
  } catch {
    // Strict argument validation also keeps accidentally pasted secrets and
    // raw provider errors out of logs and command validation messages.
    throw new OperatorError(usage);
  }
}

export async function runSavingsOperator(args: string[], { env, request }: OperatorDependencies): Promise<OperatorResult> {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { output: usage, exitCode: 0 };
  const options = parseOperatorArgs(args);
  const project = supabaseEndpoint(env);
  if (options.command === 'run' || options.command === 'check-worker') {
    if (options.command === 'run' && options.provider === 'simulator' && !loopback.has(project.hostname)) {
      throw new OperatorError('The simulator requires an isolated local Supabase URL.');
    }
    if ((options.projectOrigin !== undefined || !loopback.has(project.hostname)) && options.projectOrigin !== project.origin) {
      throw new OperatorError('Set --project-origin to the independently verified project origin and confirm it matches SUPABASE_URL.');
    }
  }
  const serviceKey = requireEnv(env, 'SUPABASE_SERVICE_ROLE_KEY');
  const headers = {
    Authorization: `Bearer ${serviceKey}`,
    apikey: serviceKey,
    'Content-Type': 'application/json',
  };

  async function call(path: string, body: object, failure: string, extraHeaders?: Record<string, string>) {
    try {
      const result = await request(project.origin + path, {
        method: 'POST',
        headers: { ...headers, ...extraHeaders },
        body: JSON.stringify(body),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(60_000),
      });
      if (!result.ok) throw new Error();
      return await result.json();
    } catch {
      throw new OperatorError(failure);
    }
  }

  if (options.command === 'run' || options.command === 'check-worker') {
    const workerSecret = requireEnv(env, 'MINTEA_SAVINGS_WORKER_SECRET');
    if (workerSecret === serviceKey) throw new OperatorError('Use separate service credentials.');
    const checkOnly = options.command === 'check-worker';
    const failure = checkOnly
      ? 'The worker did not verify Dwolla Sandbox access. Check the deployed worker and its server configuration.'
      : 'The worker did not confirm this invocation. Check its server configuration and review outstanding outcomes.';
    const result = await call('/functions/v1/savings-transfer-worker', checkOnly ? { mode: 'check' } : { provider: options.provider },
      failure,
      { 'x-mintea-savings-worker-secret': workerSecret });
    if (checkOnly) {
      if (result?.environment !== 'sandbox' || result?.status !== 'verified') throw new OperatorError(failure);
      return { output: JSON.stringify({ environment: 'sandbox', status: 'verified' }), exitCode: 0 };
    }
    const counters = ['staged', 'submitted', 'reconciled', 'skipped', 'uncertain', 'unsuccessful'] as const;
    if (!result || typeof result !== 'object' ||
        counters.some((name) => !Number.isSafeInteger(result[name]) || result[name] < 0)) {
      throw new OperatorError('The worker did not return a valid invocation summary.');
    }
    return {
      output: JSON.stringify(Object.fromEntries(counters.map((name) => [name, result[name]]))),
      exitCode: result.uncertain > 0 ? 2 : result.unsuccessful > 0 ? 3 : 0,
    };
  }

  async function verify(name: string, body: object, failure: string): Promise<void> {
    if (await call('/rest/v1/rpc/' + name, body, failure) !== true) throw new OperatorError(failure);
  }

  if (options.command === 'review') {
    const failure = 'Could not read the complete Sandbox savings recovery queue. Check the backend version and run review again.';
    const rows = [];
    const seen = new Set<string>();
    let after: string | null = null;
    let snapshot: string | null = null;
    let total: number | null = null;
    do {
      const page = await call('/rest/v1/rpc/automated_savings_review_queue_page',
        { p_after_id: after, p_snapshot: snapshot }, failure);
      if (!page || typeof page !== 'object' || !Array.isArray(page.rows) ||
          typeof page.snapshot !== 'string' || !snapshotId.test(page.snapshot) ||
          !Number.isSafeInteger(page.total) || page.total < 0 ||
          (snapshot !== null && (page.snapshot !== snapshot || page.total !== total)) ||
          page.rows.length !== Math.min(reviewPageSize, page.total - rows.length)) {
        throw new OperatorError(failure);
      }
      snapshot = page.snapshot;
      total = page.total;
      for (const row of page.rows) {
        if (!row || typeof row !== 'object' || typeof row.occurrence_id !== 'string' || !uuid.test(row.occurrence_id) ||
            typeof row.due_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.due_on) || !['submitting', 'pending', 'unknown'].includes(row.status) ||
            typeof row.verified_provider_id !== 'boolean' || typeof row.operator_review_required !== 'boolean' ||
            (row.next_check_at !== null && (typeof row.next_check_at !== 'string' || !Number.isFinite(Date.parse(row.next_check_at))))) {
          throw new OperatorError(failure);
        }
        const occurrence = row.occurrence_id.toLowerCase();
        if (seen.has(occurrence)) throw new OperatorError(failure);
        seen.add(occurrence);
        rows.push({
          occurrence, scheduledOn: row.due_on, status: row.status,
          providerIdVerified: row.verified_provider_id, requiresReview: row.operator_review_required, nextCheck: row.next_check_at,
        });
      }
      after = rows.length === total ? null : rows.at(-1)?.occurrence ?? null;
      if (page.next !== after || (after === null && rows.length !== total)) throw new OperatorError(failure);
    } while (after !== null);
    return { output: JSON.stringify(rows), exitCode: 0 };
  }

  if (options.command === 'resolve') {
    await verify('record_automated_savings_recovery', {
      p_occurrence_id: options.occurrence, p_evidence_id: options.evidence,
      p_resolution: options.resolution, p_provider_evidence_confirmed: true,
    }, 'Could not record provider evidence. Review the current Sandbox outcome and whether another worker is checking it.');
    return { exitCode: 0, output: options.resolution === 'recheck'
      ? 'Provider evidence recorded. The next worker invocation will recheck the existing transfer.'
      : 'Provider evidence recorded. The occurrence is closed.' };
  }

  if (options.command === 'revoke') {
    await verify('revoke_automated_savings_sandbox_enrollment', options.customer,
      'Could not revoke this enrollment. Review the current Sandbox customer attestation.');
    return { exitCode: 0, output: 'Sandbox enrollment revoked. Previously authorized transfers remain eligible for reconciliation.' };
  }

  if (options.command === 'enroll') {
    await verify('check_automated_savings_customer_attestation', options.customer,
      'Record a current same-owner attestation for the existing Sandbox customer before enrollment.');
  }

  async function verifiedSandboxProcessor() {
    const processor = createDwollaSandboxProcessor({
      key: requireEnv(env, 'MINTEA_DWOLLA_SANDBOX_KEY'),
      secret: requireEnv(env, 'MINTEA_DWOLLA_SANDBOX_SECRET'),
      request,
    });
    const access = await processor.verifyAccess(env('MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID'));
    if (access.status !== 'verified') {
      if (access.error === 'invalid_configuration') {
        throw new OperatorError('Check the local Dwolla Sandbox configuration, including the optional application account UUID.');
      }
      if (access.error === 'sandbox_account_mismatch') {
        throw new OperatorError('Dwolla Sandbox returned a different application account. Verify the expected account and credentials.');
      }
      throw new OperatorError('Could not verify the Dwolla Sandbox application account.');
    }
    return processor;
  }

  if (options.command === 'attest') {
    const processor = await verifiedSandboxProcessor();
    if (!await processor.verifyCustomer(options.customer.p_customer_reference)) {
      throw new OperatorError('Could not verify the existing personal customer in Dwolla Sandbox.');
    }
    await verify('record_automated_savings_customer_attestation', { ...options.customer, p_same_legal_owner_confirmed: true },
      'Could not record this attestation. Review the Sandbox workspace, owner and prior evidence.');
    return { exitCode: 0, output: 'Existing Dwolla Sandbox customer attested for this Mintea owner.' };
  }

  const { pair, customer, checkOnly } = options;
  const enrollment = { ...customer, ...pair };
  const configure = 'configure_automated_savings_sandbox_enrollment';
  const rejection = 'Could not verify both existing Mintea accounts for this Sandbox owner and funding pair.';
  // Enforce local ownership and account compatibility before contacting the
  // Sandbox funding sources. Recheck atomically when recording the bindings.
  await verify(configure, { ...enrollment, p_record: false }, rejection);
  const processor = await verifiedSandboxProcessor();
  const funding = await processor.verifyEnrollment({
    customerReference: customer.p_customer_reference,
    source: { reference: pair.p_checking_funding_reference },
    destination: { reference: pair.p_savings_funding_reference },
  });
  if ('error' in funding) {
    if (funding.error === 'sandbox_bank_balance_scope_missing') {
      throw new OperatorError('Dwolla Sandbox denied checking availability. Confirm the application has Bank Balance Check permission before retrying enrollment.');
    }
    throw new OperatorError('Could not verify the two Sandbox funding sources and their checking availability.');
  }

  if (checkOnly) return { exitCode: 0, output: 'Sandbox enrollment verified.' };
  await verify(configure, { ...enrollment, p_record: true }, rejection);
  return { exitCode: 0, output: 'Sandbox accounts enrolled. A healthy worker enables schedule review after linking the savings account to a private goal.' };
}

if (import.meta.main) {
  try {
    const { output, exitCode } = await runSavingsOperator(Deno.args, { env: (name) => Deno.env.get(name), request: fetch });
    console.log(output);
    Deno.exitCode = exitCode;
  } catch (cause) {
    console.error(cause instanceof OperatorError ? cause.message : 'Could not run the automated savings operator command.');
    Deno.exitCode = 1;
  }
}
