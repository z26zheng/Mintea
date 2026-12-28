// Deliberately sandbox-only. No production host or user-provided destination.
// References: docs.spinwheel.io/reference/{connect-with-sms,verify-code,
// fetch-debt-profile,get-user-profile,get-credit-report-pdf,delete}.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

export type Bureau = 'Equifax' | 'TransUnion';
export type Mode = 'simulator' | 'spinwheel-sandbox';
export type Operation = 'connect' | 'verify' | 'pull' | 'read' | 'pdf' | 'revoke';
export type Claim = {
  id: string;
  claim: string;
  bureau: Bureau | null;
  mode: Mode;
  providerUser: string | null;
  connectionId: string | null;
  acceptedAt: string | null;
  expiresAt: string;
  challengeUntil?: string;
  leasedUntil: string;
  remoteCreation?: 'possible' | 'known' | 'none';
};
export type Connection = { providerUser: string; connectionId: string; challengeUntil: string };
export type Report = {
  bureau: Bureau;
  model: 'VANTAGE_SCORE_4_0';
  score: number | null;
  asOf: string | null;
  // This date records provider file activity. The score has its own date.
  reportedOn: string;
  fileDateKind?: 'created' | 'updated';
  fileRevision?: string;
  inquiries: number | null;
  bankruptcies: number | null;
  secured: number | null;
  unsecured: number | null;
  factors: string[];
};
type ReportState = 'pending' | 'frozen' | 'unavailable';
export type Result = {
  connection?: Connection;
  connectOutcome?: 'not-started';
  cleanupOutcome?: 'deleted' | 'absent' | 'confirmed-absent';
  report?: Report;
  reportState?: ReportState;
  pdfState?: 'review-required';
  pdf?: Uint8Array;
};
type ProviderInput = { code?: string; fileRevision?: string };
export type Provider = (task: Claim, operation: Operation, input?: ProviderInput) => Promise<Result>;

type Fields = Record<string, unknown>;
const origin = 'https://sandbox-api.spinwheel.io/v1';
export function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
}
export function isFileRevision(value: unknown): value is string {
  return typeof value === 'string' && value.length === 67 && /^r1\.[a-f0-9]{64}$/.test(value);
}
export function creditReviewKey(secret: string | undefined, ...otherKeys: (string | undefined)[]) {
  if (!secret || secret.length !== 64 || !/^[a-f0-9]+$/.test(secret) || otherKeys.includes(secret)) return undefined;
  return Buffer.from(secret, 'hex');
}
function requireData(valid: unknown): asserts valid {
  if (!valid) throw new Error('Credit request could not be verified');
}
function fields(raw: unknown): Fields {
  requireData(raw && typeof raw === 'object' && !Array.isArray(raw));
  return raw as Fields;
}
const count = (values: unknown) => Array.isArray(values) ? values.length : null;
const items = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 10000 ? value : null;
const isoDay = (value: unknown) => {
  requireData(
    typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
      new Date(value).toISOString().slice(0, 10) === value,
  );
  return value;
};
function optionalField(raw: unknown): Fields {
  return raw == null ? {} : fields(raw);
}
function scoreFactors(value: unknown) {
  if (!Array.isArray(value)) return [];
  // Only concise explanatory factors are useful. Never forward the raw file,
  // lender labels, identity fields, payment history or provider diagnostics.
  return value.slice(0, 8).flatMap((f) => {
    const description = optionalField(f).description;
    if (typeof description !== 'string') return [];
    const factor = (/(?:^| )factor:\s*(.+?)(?=\s+cando:|$)/i.exec(description)?.[1] ?? description).trim();
    if (!factor || factor.length > 250 || /[\p{Cc}\p{Cf}<>@]|\d{4,}|https?:/iu.test(factor)) return [];
    return [factor];
  });
}

function requestedReports(data: Fields, task: Claim) {
  requireData(
    (task.bureau === 'TransUnion' || task.bureau === 'Equifax') &&
      data.userId === task.providerUser && data.extUserId === task.id &&
      (data.connectionId == null || data.connectionId === task.connectionId),
  );
  const reports = data.creditReports ?? [];
  requireData(Array.isArray(reports));
  return reports.map(fields).filter((r) =>
    r.sourceBureau === task.bureau && r.type === '1_BUREAU.FULL'
  );
}

function reportState(report: Fields, partialProfile: boolean): ReportState | undefined {
  const status = optionalField(report.reportStatus).status;
  const connection = optionalField(report.connectionStatus);
  // A partial profile can carry cached report data marked SUCCESS even when
  // the connection description identifies the selected file as frozen.
  if (status === 'FROZEN_REPORT' || connection.description === 'Frozen credit report detected.') return 'frozen';
  if (partialProfile || (status != null && status !== 'SUCCESS') ||
      connection.isValid === false || connection.isAuthSuccessful === false ||
      connection.isSecurityStepPending === true) return 'unavailable';
  const dataStatus = optionalField(connection.dataStatus).status;
  if (dataStatus === 'IN_PROGRESS') return 'pending';
  if (status !== 'SUCCESS' || (dataStatus != null && dataStatus !== 'COMPLETED' && dataStatus !== 'Success')) return 'unavailable';
}

export function summarizeReport(data: Fields, task: Claim, now: number): Report {
  const reports = requestedReports(data, task);
  const bureau = task.bureau;
  requireData(bureau);
  requireData(reports.length === 1);
  const report = reports[0];
  requireData(!reportState(report, false));
  const summary = optionalField(report.summary);
  const fileDateKind = report.updatedOn == null ? 'created' : 'updated';
  const date = fileDateKind === 'updated' ? report.updatedOn : report.createdOn;
  requireData(
    typeof date === 'number' && Number.isSafeInteger(date) && date >= Date.UTC(1990, 0) && date <= now + 60000,
  );
  const suppliedDetails = report.creditScoreDetails ?? [];
  requireData(Array.isArray(suppliedDetails));
  const details = suppliedDetails.map(fields).filter((score) =>
    score.sourceBureau === bureau && score.model === 'VANTAGE_SCORE_4_0'
  );
  requireData(details.length <= 1);
  let score: number | null = null, asOf: string | null = null;
  let factors: string[] = [];
  const detail = details[0];
  if (detail && detail.creditScore != null && detail.reportedDate != null) {
    const value = detail.creditScore;
    requireData(typeof value === 'number' && Number.isInteger(value) && value >= 300 && value <= 850);
    asOf = isoDay(detail.reportedDate);
    requireData(asOf <= new Date(now).toISOString().slice(0, 10));
    score = value;
    factors = scoreFactors(detail.factors);
  }
  return {
    bureau,
    model: 'VANTAGE_SCORE_4_0',
    score,
    asOf,
    reportedOn: new Date(date).toISOString().slice(0, 10),
    fileDateKind,
    inquiries: count(report.inquiries),
    bankruptcies: count(report.bankruptcies),
    secured: items(summary.securedDebtLiabilitiesCount),
    unsecured: items(summary.unsecuredDebtLiabilitiesCount),
    factors,
  };
}

function observeReport(data: Fields, task: Claim, now: number, partialProfile = false): Result {
  const candidates = requestedReports(data, task);
  if (!candidates.length) return { reportState: partialProfile || count(data.creditReports) ? 'unavailable' : 'pending' };
  requireData(candidates.length === 1);
  const state = reportState(candidates[0], partialProfile);
  return state ? { reportState: state } : { report: summarizeReport(data, task, now) };
}

function canonicalFile(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalFile).join(',') + ']';
  if (value && typeof value === 'object') {
    const record = value as Fields;
    const entries = Object.keys(record).sort().map((name) => JSON.stringify(name) + ':' + canonicalFile(record[name]));
    return '{' + entries.join(',') + '}';
  }
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  return JSON.stringify(value);
}

function fileRevision(key: Uint8Array, session: string, task: Claim, file: unknown) {
  // Object keys have stable ordering and report entries keep their sequence.
  // The opaque marker keeps the scope and credit file server-side.
  const scope = [session, task.id, task.mode, task.bureau, task.expiresAt, task.providerUser, task.connectionId];
  return 'r1.' + createHmac('sha256', key)
    .update('mintea:spinwheel:pdf-review:v1\0')
    .update(JSON.stringify(scope))
    .update('\0')
    .update(canonicalFile(file))
    .digest('hex');
}

async function bytes(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    if (Number(response.headers.get('content-length') ?? '0') > max) return null;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > max) return null;
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

async function jsonBody(response: Response) {
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null;
  const payload = await bytes(response, 8 * 1024 * 1024);
  if (!payload) return null;
  try {
    return fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)));
  } catch {
    return null;
  }
}

type Options = {
  apiKey: string;
  phone?: string;
  reviewKey?: Uint8Array;
  reviewSession?: string | null;
  request?: typeof fetch;
  now?: () => number;
};
export function spinwheelSandbox({ apiKey, phone, reviewKey, reviewSession, request = fetch, now = Date.now }: Options): Provider {
  return async (task, action, input) => {
    requireData(task.mode === 'spinwheel-sandbox' && identifier(task.id) && !!apiKey && !/\s/.test(apiKey));
    let connectDispatched = false;
    // The client reserves 30 seconds for the entire download, including
    // Edge authorization and release. Bound all three provider calls together.
    const download = action === 'pdf' ? AbortSignal.timeout(24_000) : null;
    async function send(path: string, method = 'GET', body?: Fields, pdf = false) {
      const moment = now();
      requireData(
        moment < Date.parse(task.leasedUntil) && (action === 'revoke' || moment < Date.parse(task.expiresAt)) &&
          (action !== 'verify' || moment < Date.parse(task.challengeUntil ?? '')),
      );
      if (action === 'connect') connectDispatched = true;
      return await request(origin + path, {
        method,
        redirect: 'error',
        cache: 'no-store',
        signal: download ? AbortSignal.any([download, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
        headers: {
          Authorization: 'Bearer ' + apiKey,
          Accept: pdf ? 'application/pdf' : 'application/json',
          'Content-Type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    async function receiveJson(path: string, method: string, body?: Fields) {
      const res = await send(path, method, body);
      const doc = await jsonBody(res);
      requireData(doc);
      return { httpStatus: res.status, doc };
    }
    async function json(path: string, method = 'GET', body?: Fields) {
      const { httpStatus, doc } = await receiveJson(path, method, body);
      const status = fields(doc.status);
      if (
        action === 'revoke' && httpStatus === 404 && status.code === 404 &&
        (status.desc === 'User not found' || (status.desc === 'Not found' && Array.isArray(status.messages) &&
          status.messages.some((m) => optionalField(m).desc === 'User not found')))
      ) return null;
      const partialProfile = method === 'GET' && path.startsWith('/users?extUserId=') && httpStatus === 206 &&
        (status.code === 200 || status.code === 206);
      requireData(partialProfile || (httpStatus === (action === 'connect' ? 201 : 200) && status.code === httpStatus));
      return { data: method === 'DELETE' ? {} : fields(doc.data), partialProfile };
    }
    function reviewReport(data: Fields, partialProfile = false): Result {
      const result = observeReport(data, task, now(), partialProfile);
      // The PDF endpoint takes a user ID. Only a profile with one full file
      // can offer a download.
      if (result.report && reviewKey && identifier(reviewSession) &&
          Array.isArray(data.creditReports) && data.creditReports.length === 1) {
        result.report.fileRevision = fileRevision(reviewKey, reviewSession, task, data.creditReports[0]);
      }
      return result;
    }
    const byExternalId = '/users?extUserId=' + task.id;
    if (action === 'revoke') {
      // A timeout during creation can leave a remote identity without a
      // local ID. Resolve it using the random per-consent reference first.
      const existing = (await json(byExternalId))?.data;
      let id = task.providerUser;
      if (existing) {
        requireData(
          existing.extUserId === task.id && identifier(existing.userId) &&
            (!task.providerUser || task.providerUser === existing.userId),
        );
        id = existing.userId;
      }
      if (!id) return { cleanupOutcome: 'absent' };
      requireData(identifier(id));
      const deleted = await json('/users/' + id, 'DELETE');
      if (deleted) return { cleanupOutcome: 'deleted' };
      // A 404 by itself cannot prove absence in the original provider context.
      // A matched lookup immediately followed by a canonical 404 can.
      return { cleanupOutcome: existing ? 'confirmed-absent' : 'absent' };
    }
    requireData(task.bureau === 'TransUnion' || task.bureau === 'Equifax');
    if (action === 'connect') {
      try {
        requireData(task.acceptedAt && !task.providerUser && typeof phone === 'string' && /^\+1[2-9]\d{9}$/.test(phone));
        const response = await json('/users/connect/sms', 'POST', {
          extUserId: task.id,
          phoneNumber: phone,
          // Spinwheel's documented synthetic default identity. The caller
          // cannot enter an SSN, date of birth or phone number.
          dateOfBirth: '1967-06-08',
          audit: {
            consentTimestamp: new Date(task.acceptedAt).toISOString(),
            tosLanguage: 'en',
            tosVersion: 'v1.1',
            consentType: 'WRITTEN',
          },
        });
        const data = response?.data;
        requireData(
          data && data.extUserId === task.id && identifier(data.userId) && identifier(data.connectionId) &&
            data.connectionStatus === 'IN_PROGRESS',
        );
        const until = fields(data.sms).codeExpiresAt;
        // An elapsed challenge still proves which identity must be removed.
        // The database closes access while retaining the provider mapping.
        requireData(typeof until === 'number' && Number.isSafeInteger(until));
        return {
          connection: {
            providerUser: data.userId,
            connectionId: data.connectionId,
            challengeUntil: new Date(until).toISOString(),
          },
        };
      } catch (error) {
        if (!connectDispatched) return { connectOutcome: 'not-started' };
        throw error;
      }
    }
    requireData(identifier(task.providerUser) && identifier(task.connectionId));
    const user = '/users/' + task.providerUser;
    if (action === 'verify') {
      const code = input?.code;
      requireData(typeof code === 'string' && /^\d{6}$/.test(code));
      const data = (await json(user + '/connect/sms/verify', 'POST', { code }))?.data;
      requireData(
        data && data.userId === task.providerUser && data.extUserId === task.id &&
          data.connectionId === task.connectionId && data.connectionStatus === 'SUCCESS',
      );
      return {};
    }
    if (action === 'pdf') {
      const reviewed = input?.fileRevision;
      requireData(isFileRevision(reviewed));
      if (!reviewKey || !identifier(reviewSession)) return { pdfState: 'review-required' };
      const reviewedBytes = Buffer.from(reviewed);
      // Check the file the tester reviewed on both sides of the PDF fetch.
      // The user-scoped endpoint provides no independent PDF revision.
      async function matchesReview() {
        // Request and stream failures remain retryable. A successful profile
        // response must prove the reviewed identity and file again.
        const response = await send(byExternalId);
        requireData(response.ok);
        if (response.status !== 200) return false;
        const profile = await jsonBody(response);
        if (!profile) return false;
        try {
          if (fields(profile.status).code !== 200) return false;
          const current = reviewReport(fields(profile.data)).report?.fileRevision;
          return current !== undefined && timingSafeEqual(Buffer.from(current), reviewedBytes);
        } catch {
          // Ambiguous files, changed identities and malformed summaries
          // invalidate the visible review. Never return previously read bytes.
          return false;
        }
      }
      if (!await matchesReview()) return { pdfState: 'review-required' };
      const response = await send(user + '/creditReport', 'GET', undefined, true);
      requireData(
        response.status === 200 &&
          response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/pdf',
      );
      const pdf = await bytes(response, 5 * 1024 * 1024);
      requireData(pdf);
      requireData(
        new TextDecoder().decode(pdf.slice(0, 5)) === '%PDF-' &&
          new TextDecoder().decode(pdf.slice(-1024)).trimEnd().endsWith('%%EOF'),
      );
      const stillReviewed = await matchesReview();
      requireData(!download?.aborted &&
        now() < Date.parse(task.leasedUntil) && now() < Date.parse(task.expiresAt));
      return stillReviewed ? { pdf } : { pdfState: 'review-required' };
    }
    if (action === 'pull') {
      const { httpStatus, doc } = await receiveJson(user + '/debtProfile', 'POST', {
        creditReport: { sourceBureau: task.bureau, type: '1_BUREAU.FULL' },
        creditScore: { sourceBureau: task.bureau, model: 'VANTAGE_SCORE_4_0' },
      });
      if (httpStatus === 429 && doc.status === 429 && doc.error === 'Only one concurrent request is allowed per user') {
        return { reportState: 'pending' };
      }
      const status = fields(doc.status);
      requireData(status.code === httpStatus);
      if (httpStatus === 400 && status.desc === 'FROZEN_REPORT') return { reportState: 'frozen' };
      if ((httpStatus === 400 && (status.desc === 'LOCKED_REPORT' || status.desc === 'MANUAL_REVIEW_REQUIRED')) ||
          (httpStatus === 404 && status.desc === 'CREDIT_REPORT_NOT_FOUND') ||
          (httpStatus === 409 && status.desc === 'REFERRED_FILE')) return { reportState: 'unavailable' };
      requireData(httpStatus === 200);
      return reviewReport(fields(doc.data));
    }
    requireData(action === 'read');
    const profile = await json(byExternalId);
    requireData(profile);
    return reviewReport(profile.data, profile.partialProfile);
  };
}
