#!/usr/bin/env node
// Run from the project root on the main branch deployment job. Never install
// old-schema workers after starting an upgrade, including on a failed retry.
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import project from './production-supabase.json' with { type: 'json' };
import { balanceCoverageGuard, plaidBalanceCostGuard, propertyEstimateGuard } from './release/balance-coverage.mjs';
import { categorySuggestionGuard } from './release/category-suggestion.mjs';
import { connectBalanceGuard, connectBalanceRelease } from './release/connect-balance.mjs';
import { connectPlaidRetirementGuard } from './release/connect-plaid-retirement.mjs';
import { connectBillingGuard } from './release/connect-billing.mjs';
import { creditConsentGuard } from './release/credit-consent.mjs';
import { accessNoticeGuard } from './release/access-notices.mjs';
import { familyRoleGuard } from './release/family-role.mjs';
import { familyLaunchGuard, familyVisibilityGuard } from './release/family-visibility.mjs';
import { bindingRelease, deletionReceiptGuard } from './release/deletion-receipts.mjs';
import { manualCaptureSkipApplied, manualRuleGuard, manualRulesApplied, withManualRules } from './release/manual-account-rules.mjs';
import { migrationDigest } from './release/migration-digest.mjs';
import { checkMigrationHistory, pushMigrations } from './release/migration-history.mjs';
import { plaidExchangeGuard, plaidPilotGuard } from './release/plaid-exchange.mjs';
import { monthlyConsentRelease, plaidCutoverRelease } from './release/privacy-guards.mjs';
import { capacityRelease, notificationEmailGuard } from './release/notification-email.mjs';
import { receiptBudgetGuard, receiptPrivacyGuard } from './release/receipt-budget.mjs';
import { distributionGuardSql, launchCutoverWorkers, launchHoldSql } from './release/launch-scope.mjs';
import { registrationBudgetGuard } from './release/registration-budget.mjs';
import { serviceConsentGuard } from './release/service-consent.mjs';
import { subscriptionRateReviewGuard } from './release/subscription-rate-review.mjs';
import { statementCutoverWorkers, statementTextGuardSql } from './release/statement-text.mjs';
import { ledgerLabelGuardSql } from './release/ledger-labels.mjs';
import { transactionMoveGuard } from './release/transaction-move.mjs';
import { checkProductionClientTarget } from './public-client.cjs';
import { checkWorkers, clientFunctions, legacyFunctions, publicSignupHeld, release, releaseRevision, upstreamSignupHeld, waitForRelease } from './verify-production-readiness.mjs';

// The maximum documented hosted worker lifetime is 400 seconds. Start the
// drain clock after the last endpoint has switched, then confirm it again.
// https://supabase.com/docs/guides/functions/limits
const drainMs = 420000;
const maintenanceRelease = 'updating-20261225081000';
// Before retiring the unfenced exchange protocol on an existing installation,
// stop new authorizations and every worker that may release the same Item.
export const bankCutoverFunctions = ['plaid-link-token', 'plaid-exchange', 'plaid-remove', 'delete-account'];

class DeploymentError extends Error {}

function cliStep(args) {
  if (args[0] === 'link') return 'project link';
  if (args[0] === 'functions') return 'Edge deployment';
  if (args[1] === 'push') return args.includes('--dry-run') ? 'migration dry run' : 'migration push';
  return args.includes('--file') && args.at(-1) === 'scripts/release/hold-writes.sql'
    ? 'legacy write hold' : 'linked database query';
}

function cliHint(error) {
  if (error.code === 'ENOENT') return ' Check that the pinned Supabase CLI is installed.';
  if (error.code === 'ENOBUFS') return ' The CLI exceeded the output limit. Inspect diagnostics privately.';
  const diagnostics = String(error.stderr ?? '') + '\n' + String(error.stdout ?? '');
  if (/unauthorized|invalid access token|invalid jwt/i.test(diagnostics)) {
    return ' Check the deployment token and its project access.';
  }
  if (/password authentication|failed SASL|database password/i.test(diagnostics)) {
    return ' Check the linked database authentication.';
  }
  if (/remote migration|migration history/i.test(diagnostics)) {
    return ' Compare the hosted and local migration histories.';
  }
  if (/lock timeout|could not obtain lock|deadlock detected/i.test(diagnostics)) {
    return ' Check for conflicting database activity before retrying.';
  }
  return ' Check the project status and inspect diagnostics privately.';
}

function cli(args, capture = false) {
  try {
    // PostgreSQL errors and provider responses can contain private data.
    const output = execFileSync('supabase', args, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    return capture ? output : '';
  } catch (error) {
    throw new DeploymentError('Supabase failed the ' + cliStep(args) + '.' + cliHint(error));
  }
}

function checkCurrentMain() {
  const stale = 'The deployment checkout is no longer the current main revision.';
  try {
    execFileSync('/bin/sh', ['scripts/check-current-main.sh'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
    });
  } catch (error) {
    throw new DeploymentError(error.stderr?.trim() === stale
      ? stale
      : 'Could not verify the current main revision. Check GitHub access before retrying.');
  }
}

function deploymentErrorMessage(error) {
  if (error instanceof DeploymentError) return error.message;
  if (error instanceof SyntaxError) return 'Supabase returned invalid JSON for a linked database query. Check the CLI and project status.';
  switch (error?.message) {
    case 'A matching full Git commit is required to verify this Mintea release.':
    case 'The required Mintea backend version is unavailable. Check the backend deployment before retrying.':
      return error.message;
  }
  if (/^Unexpected migration (?:catalog|history)\b/.test(error?.message ?? '')) {
    return 'Could not verify migration history or catalog prerequisites. Run the read-only hosted preflight.';
  }
  return 'The Mintea backend deployment stopped unexpectedly. Check the linked project and worker status.';
}

function linkedQueryRows(run, sql) {
  const args = ['db', 'query', '--linked', '--output', 'json', '--agent', 'no'];
  // Linux limits each argument to 32 pages, even when the complete command
  // fits ARG_MAX. Keep the final schema check together in one transaction.
  let output;
  if (Buffer.byteLength(sql, 'utf8') >= 64 * 1024) {
    const directory = mkdtempSync(join(tmpdir(), 'mintea-release-query-'));
    try {
      const path = join(directory, 'query.sql');
      writeFileSync(path, sql, { flag: 'wx', mode: 0o600 });
      output = run([...args, '--file', path], true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  } else {
    output = run([...args, sql], true);
  }
  const result = JSON.parse(output);
  // Supabase CLI emits a bare array in standard mode and a rows envelope in agent mode.
  const rows = Array.isArray(result) ? result : result?.rows;
  return Array.isArray(rows) ? rows : [];
}

export function readUpgradeState(run) {
  const rows = linkedQueryRows(run, `
    with gateway as (
      select oid from pg_roles where rolname = 'authenticator'
    ), hooks as (
      select c.setrole, c.setdatabase, setting
      from pg_db_role_setting c cross join unnest(c.setconfig) setting
      where c.setrole in (0, (select oid from gateway))
        and c.setdatabase in (0, (select oid from pg_database where datname = current_database()))
        and setting like 'pgrst.db_pre_request=%'
    )
    select to_regclass('public.accounts') is not null as populated,
      to_regclass('mintea_deploy.backend') is not null as upgraded,
      pg_catalog.current_setting('server_version_num')::integer >= 170000 as postgres_17_or_later,
      pg_catalog.to_regcollation('pg_catalog.pg_c_utf8') is not null as activity_search_collation,
      to_regclass('mintea_plaid_escrow.removed_items') is not null
        and to_regprocedure('public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text)') is not null
        and to_regprocedure('public.close_plaid_exchange(uuid,text,uuid,boolean)') is null as exchange_fenced,
      exists (select from gateway) and not exists (
        select from hooks
        where setting <> 'pgrst.db_pre_request=public.enforce_financial_mfa'
          and (setting <> 'pgrst.db_pre_request=' or (setrole <> 0 and setdatabase <> 0))
      ) as compatible,
      to_regprocedure('public.enforce_financial_mfa()') is not null and exists (
        select from hooks where setrole <> 0 and setting = 'pgrst.db_pre_request=public.enforce_financial_mfa'
      ) as protected
  `);
  const [state] = rows;
  const checks = ['populated', 'upgraded', 'compatible', 'protected', 'exchange_fenced', 'postgres_17_or_later', 'activity_search_collation'];
  if (rows.length !== 1 || checks.some((key) => typeof state?.[key] !== 'boolean')) {
    throw new DeploymentError('Could not verify the linked database state.');
  }
  if (!state.postgres_17_or_later || !state.activity_search_collation) {
    throw new DeploymentError('Mintea requires PostgreSQL 17 or later with the pg_catalog.pg_c_utf8 collation for Activity search.');
  }
  if (!state.compatible || (state.upgraded && !state.protected)) {
    throw new DeploymentError('Verify the effective PostgREST pre-request hook for the Mintea MFA gate.');
  }
  return state;
}

// Shared with the disposable release rehearsal. Only the caller can upload.
export function prepareWorkerProject(dir, version, pauseNames) {
  // Retain all JWT validation settings. Never copy a developer environment
  // or local access tokens into the disposable project.
  const base = join(dir, 'supabase');
  mkdirSync(base);
  copyFileSync('supabase/config.toml', join(base, 'config.toml'));
  cpSync('supabase/templates', join(base, 'templates'), { recursive: true });
  if (version) {
    const functions = join(base, 'functions');
    cpSync('supabase/functions', functions, {
      recursive: true,
      filter: (path) => {
        const entry = lstatSync(path);
        const name = basename(path);
        return entry.isDirectory() ? !name.startsWith('.') && !name.endsWith('node_modules')
          : entry.isFile() && /\.(?:ts|mjs)$|^deno\.(?:jsonc?|lock)$/.test(name);
      },
    });
    writeFileSync(join(functions, '_shared', 'release.ts'), `export const workerRelease = ${JSON.stringify(version)};\n`);
    return;
  }
  for (const name of pauseNames) {
    const entry = join(base, 'functions', name);
    mkdirSync(entry, { recursive: true });
    copyFileSync('scripts/release/maintenance.ts', join(entry, 'index.ts'));
  }
}

function deployWorkers(run, deploy, version, pauseNames) {
  const dir = mkdtempSync(join(tmpdir(), 'mintea-upgrade-'));
  try {
    prepareWorkerProject(dir, version, pauseNames);
    run([...deploy, '--workdir', dir, ...(version ? [] : pauseNames)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Keep the job dependency-free. The SDK parity test catches new regions.
// A preflight served elsewhere cannot confirm the requested region is ready.
export const edgeRegions = [
  'ap-northeast-1', 'ap-northeast-2', 'ap-south-1', 'ap-southeast-1', 'ap-southeast-2',
  'ca-central-1', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'sa-east-1',
  'us-east-1', 'us-west-1', 'us-west-2',
];

export async function checkRegions(names, expected, request = fetch) {
  for (const region of edgeRegions) {
    if (!await checkWorkers(names, expected, request, region)) {
      console.log('Waiting for the expected Mintea worker version in ' + region + '.');
      return false;
    }
  }
  return true;
}

function hasPublishedRevision(run) {
  const rows = linkedQueryRows(run, `
    select exists (
      select from mintea_deploy.backend where singleton and revision is not null
    ) as published
  `);
  if (rows.length !== 1 || typeof rows[0]?.published !== 'boolean') {
    throw new DeploymentError('Could not verify whether the populated backend has a published revision.');
  }
  return rows[0].published;
}

function invalidateRevision(run) {
  const rows = linkedQueryRows(run, `
    update mintea_deploy.backend set revision = null
    where singleton returning revision
  `);
  if (rows.length !== 1 || rows[0]?.revision !== null) {
    throw new DeploymentError('The prior backend revision could not be cleared before deployment.');
  }
}

// Only validated release identifiers reach this deployment-only SQL command.
export function confirmRevision(run, env) {
  const revision = releaseRevision(env);
  const rows = linkedQueryRows(run, `
    update mintea_deploy.backend set revision = '${revision}'
    where singleton and contract = '${release}' and (${launchHoldSql}) returning revision
  `);
  if (rows.length !== 1 || rows[0]?.revision !== revision) {
    throw new DeploymentError('The verified revision could not be recorded for this schema.');
  }
}

const previousCaptureRpc = 'public.capture_manual_transaction(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid[],uuid,text,text)';
const skipRulesCaptureRpc = 'public.capture_manual_transaction(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid[],uuid,text,text,boolean)';
const skipRulesCaptureDigest = migrationDigest('20261227130000_skip_manual_rules_for_capture.sql', 'capture_manual_transaction');
const searchDigest = migrationDigest('20261225180000_normalize_activity_search.sql', 'ledger_matches_literal');
const renewalMigration = '20261225164000_review_detected_subscription_payments.sql';
const subscriptionTransferEvidenceMigration = '20261226233000_exclude_transfers_from_subscription_evidence.sql';
const paymentAmountDigest = migrationDigest(renewalMigration, 'reviewed_bill_payment_amount');
const paymentClaimDigest = migrationDigest(subscriptionTransferEvidenceMigration, 'reviewed_bill_payment_other_claim');
const paymentCandidatesDigest = migrationDigest('20261224070000_review_private_bill_payments.sql', 'list_reviewed_bill_payment_candidates');
const paymentSaveDigest = migrationDigest(renewalMigration, 'save_reviewed_bill_payment_match');
const paymentEvidenceDigest = migrationDigest(subscriptionTransferEvidenceMigration, 'reviewed_bill_payment_evidence');
const paymentRetirementDigest = migrationDigest(renewalMigration, 'retire_reviewed_bill_payment_matches');
const subscriptionPriceDigest = migrationDigest(renewalMigration, 'record_manual_subscription_price');
const receiptUploadDigest = migrationDigest('20261225165000_signal_retired_receipt_upload.sql', 'reserve_transaction_receipt_upload_v2');
const receiptRetirementDigest = migrationDigest('20261221012610_bind_receipt_upload_requests.sql', 'retire_receipt_upload_request');
const finalChargeDigest = migrationDigest('20261225235000_review_final_bill_charge.sql', 'save_reviewed_final_bill_charge');
const finalChargeReadMigration = '20261226083000_read_final_bill_charge.sql';
const finalChargeReadDigest = migrationDigest(finalChargeReadMigration, 'read_reviewed_final_bill_charge');
const finalChargeRequestDigest = migrationDigest(finalChargeReadMigration, 'check_reviewed_final_bill_charge_request');
const billMemberDigest = migrationDigest('20261221032000_review_family_bill_sharing.sql', 'family_bill_member');
const statementMigration = '20261225231000_review_apple_card_statements.sql';
const statementDigest = migrationDigest(statementMigration, 'import_reviewed_bank_statement');
const withoutBridge = (body) =>
  body.replace("p_format not in ('simplefin', 'ofx', 'qfx', 'camt', 'apple-card')", "p_format not in ('ofx', 'qfx', 'camt', 'apple-card')");
const guardedStatementDigest = migrationDigest(statementMigration, 'import_reviewed_bank_statement', 'public', withoutBridge);
const ruleStatementDigest = migrationDigest(statementMigration, 'import_reviewed_bank_statement', 'public',
  (body) => withManualRules(withoutBridge(body)));
const simplefinPostingMigration = '20261226113000_review_simplefin_posting_receipts.sql';
const simplefinReceiptMigration = '20261226130500_check_simplefin_import_receipt.sql';
const simplefinLedgerLockMigration = '20261226160000_serialize_simplefin_ledger_review.sql';
const simplefinLedgerLock = readFileSync(new URL('../supabase/migrations/' + simplefinLedgerLockMigration, import.meta.url), 'utf8')
  .split('$ledger_lock$')[1]?.replaceAll('\r\n', '\n');
if (!simplefinLedgerLock) throw new Error('Could not identify the SimpleFIN ledger lock in the release migration.');
const simplefinLedgerMatch = '  select result.pending_match_lines, result.pending_match_deadlines into pending, deadlines';
const simplefinOverlapMigration = '20261227003000_review_simplefin_linked_account_holds.sql';
const simplefinOverlapSource = readFileSync(new URL('../supabase/migrations/' + simplefinOverlapMigration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const [overlapDeclarations, overlapLock, oldMatch, overlapMatch, overlapPossible] =
  ['overlap_declarations', 'overlap_lock', 'old_match', 'overlap_match', 'overlap_possible']
    .map((name) => simplefinOverlapSource.split('$' + name + '$')[1]);
if (![overlapDeclarations, overlapLock, oldMatch, overlapMatch, overlapPossible].every(Boolean)) {
  throw new Error('Could not identify the SimpleFIN overlap review in the release migration.');
}
const pendingFactsRelease = '20261227010000';
const pendingFactsMigration = pendingFactsRelease + '_preserve_simplefin_pending_bank_facts.sql';
const pendingFactsSource = readFileSync(new URL('../supabase/migrations/' + pendingFactsMigration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const [bankQuery, bankEvidence, oldFacts, newFacts, holdRank, rankedHold, holdFilter, verifiedHold, holdEnd, readPending, writePending] =
  ['bank_query', 'bank_evidence', 'old_facts', 'new_facts', 'hold_rank', 'ranked_hold', 'hold_filter', 'verified_hold', 'hold_end',
    'read_pending_revisions', 'write_pending_observations'].map((name) => pendingFactsSource.split('$' + name + '$')[1]);
if (![bankQuery, bankEvidence, oldFacts, newFacts, holdRank, rankedHold, holdFilter, verifiedHold, holdEnd, readPending, writePending].every(Boolean)) {
  throw new Error('Could not identify the pending bank observations in the release migration.');
}
const pendingFactsApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${pendingFactsRelease}')`;
const transactionRevisionDigest = migrationDigest('20261221005900_guard_split_child_revisions.sql', 'advance_transaction_revision');
const pendingFactsWriterDigest = migrationDigest('20261222147000_preserve_plaid_transaction_observations.sql',
  'apply_plaid_transaction_delta_internal', 'public', (body) => body
    .replace('  before_revisions jsonb;', '  before_revisions jsonb;\n  before_pending_revisions jsonb;')
    .replace('  select * into result from public.apply_plaid_transaction_delta_ledger(', (call) => readPending + call)
    .replace('  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported;',
      (result) => writePending + result));
const simplefinReviewDigest = migrationDigest(simplefinPostingMigration, 'stage_simplefin_posting_reviews');
const simplefinImportBody = (body) =>
  body.replace('changed_lines, pending_lines, pending_deadlines)',
    'changed_lines, pending_lines, pending_deadlines, destination_id, destination_visibility)')
    .replace('changed, pending, deadlines);', 'changed, pending, deadlines, destination.id, destination.visibility);')
    .replace('  if prior.request_id is not null then', `  if prior.request_id is not null then
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', prior.connection_id, null, prior.calendar);`)
    .replace('  if p_approved_lines is null then', `  if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
  perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
  if p_approved_lines is null then`)
    .replace(simplefinLedgerMatch, simplefinLedgerLock + simplefinLedgerMatch)
    .replace('  pending integer[];', overlapDeclarations)
    .replace('  select * into destination from public.accounts account where account.id = p_account_id',
      (lookup) => overlapLock + lookup)
    .replace(oldMatch, overlapMatch)
    .replace('  available := array(select unnest(requested_lines) as line except select unnest(exact || changed || possible || pending) order by line);',
      (availability) => overlapPossible + availability);
const simplefinImportDigest = migrationDigest(simplefinPostingMigration, 'import_reviewed_simplefin_statement', 'public', simplefinImportBody);
const simplefinPendingFactsBody = (body) =>
  simplefinImportBody(body).replace(bankQuery, bankEvidence).replace(oldFacts, newFacts)
    .replace(holdRank, rankedHold).replace(holdFilter, verifiedHold).replace(holdEnd, holdEnd + '))');
const simplefinPendingFactsDigest = migrationDigest(simplefinPostingMigration, 'import_reviewed_simplefin_statement', 'public', simplefinPendingFactsBody);
const simplefinReviewBindingRelease = '20261227021000';
const simplefinReviewBindingMigration = simplefinReviewBindingRelease + '_bind_simplefin_changed_preview_evidence.sql';
const simplefinReviewBindingSource = readFileSync(new URL('../supabase/migrations/' + simplefinReviewBindingMigration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const [oldAmount, bankAmount, oldAccountScope, bankAccountScope, oldPreview, currentPreview] =
  ['old_amount', 'bank_amount', 'old_account_scope', 'bank_account_scope', 'old_preview', 'current_preview']
    .map((name) => simplefinReviewBindingSource.split('$' + name + '$')[1]);
if (![oldAmount, bankAmount, oldAccountScope, bankAccountScope, oldPreview, currentPreview].every(Boolean)) {
  throw new Error('Could not identify the changed SimpleFIN review in the release migration.');
}
const simplefinReviewBindingApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${simplefinReviewBindingRelease}')`;
const simplefinReviewBindingBody = (body) =>
  simplefinPendingFactsBody(body).replace(oldAmount, bankAmount).replace(oldAccountScope, bankAccountScope)
    .replace(oldPreview, currentPreview);
const simplefinReviewBindingDigest = migrationDigest(simplefinPostingMigration, 'import_reviewed_simplefin_statement', 'public',
  simplefinReviewBindingBody);
const simplefinStopRelease = '20261227054000';
const simplefinStopMigration = simplefinStopRelease + '_stop_simplefin_activity.sql';
const simplefinStopSource = readFileSync(new URL('../supabase/migrations/' + simplefinStopMigration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const simplefinStopApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${simplefinStopRelease}')`;
function stoppedSimplefinBody(body, replacements) {
  for (const [previous, current] of replacements) {
    const oldBody = simplefinStopSource.split('$' + previous + '$')[1];
    const newBody = simplefinStopSource.split('$' + current + '$')[1];
    if (!oldBody || !newBody || body.split(oldBody).length !== 2) throw new Error('Could not identify the SimpleFIN stop boundary.');
    body = body.replace(oldBody, () => newBody);
  }
  return body;
}
const simplefinStoppedConnectionDigest = migrationDigest('20261224100000_private_simplefin_bridge.sql',
  'simplefin_connection_action', 'public', (body) => stoppedSimplefinBody(body, [
    ['old_begin', 'guarded_begin'], ['old_read', 'guarded_read'], ['old_eligibility', 'guarded_eligibility'],
  ]));
const simplefinStoppedStageDigest = migrationDigest(simplefinPostingMigration, 'stage_simplefin_posting_reviews', 'public', (body) =>
  stoppedSimplefinBody(body, [['old_variable', 'revision_variable'], ['old_stage', 'guarded_stage'], ['old_insert', 'stamped_insert']]));
const simplefinStoppedImportDigest = migrationDigest(simplefinPostingMigration, 'import_reviewed_simplefin_statement', 'public', (body) =>
  stoppedSimplefinBody(simplefinReviewBindingBody(body), [['old_review', 'guarded_review']]));
const simplefinActivityFenceDigest = migrationDigest(simplefinStopMigration, 'require_activity', 'mintea_bridge');
const simplefinActivityOperatorDigest = migrationDigest(simplefinStopMigration, 'set_activity_enabled', 'mintea_bridge');
const simplefinReceiptDigest = migrationDigest(simplefinReceiptMigration, 'check_simplefin_import_receipt');
const savingsReviewQueueDigest = migrationDigest('20261222121000_automated_savings_recovery.sql', 'automated_savings_review_queue');
const savingsReviewPageDigest = migrationDigest('20261226011000_page_sandbox_savings_recovery_queue.sql', 'automated_savings_review_queue_page');
const savingsReturnCheckDigest = migrationDigest('20261227004500_confirm_final_savings_return_check.sql', 'record_automated_savings_observation');
const legacySavingsReturnRelease = '20261227020000';
const creditSandboxRelease = '20261227030500';
const creditSandboxDigest = migrationDigest(creditSandboxRelease + '_inspect_credit_sandbox.sql', 'inspect_credit_sandbox');
const savingsReadDigests = [
  '20261226101000_automated_savings_attention.sql',
  '20261222110200_verified_savings_sandbox_enrollment.sql',
  '20261222110000_automated_savings_rules.sql',
].map((migration) => migrationDigest(migration, 'read_automated_savings'));
const environmentMergeMigration = '20261226013500_guard_cross_environment_account_merges.sql';
const connectionEnvironmentDigest = migrationDigest(environmentMergeMigration, 'get_visible_bank_connections_with_environment');
const accountMergePreviewDigest = migrationDigest(environmentMergeMigration, 'account_merge_preview');
const walletPaymentDigest = migrationDigest('20261226002000_classify_wallet_card_payments.sql', 'import_reviewed_apple_card');
const ruleWalletDigest = migrationDigest('20261226002000_classify_wallet_card_payments.sql', 'import_reviewed_apple_card',
  'public', withManualRules);
const walletSeedDigest = migrationDigest('20261226002000_classify_wallet_card_payments.sql', 'seed_card_credits', 'mintea_statement_import');
const creditOverlapMigration = '20261226000500_review_late_card_credits.sql';
const depositoryOverlapMigration = '20261226212000_review_late_depository_credits.sql';
const depositoryCreditEvidenceMigration = '20261226225000_review_depository_transfer_evidence.sql';
const overlapApiMigration = '20261221026010_review_posted_purchase_overlaps.sql';
const creditOverlapDigest = migrationDigest(creditOverlapMigration, 'card_credit_overlap_candidates', 'mintea_statement_import');
const depositoryOverlapDigest = migrationDigest(depositoryCreditEvidenceMigration, 'depository_credit_overlap_candidates', 'mintea_statement_import');
const transactionOverlapDigest = migrationDigest(depositoryOverlapMigration, 'transaction_overlap_candidates', 'mintea_statement_import');
const transactionReadDigest = migrationDigest(creditOverlapMigration, 'read_csv_transaction_overlaps');
const transactionHideDigest = migrationDigest(creditOverlapMigration, 'hide_reviewed_csv_transaction_overlap');
const overlapUndoDigest = migrationDigest(creditOverlapMigration, 'undo_ledger_bulk_change');
const previousUndoDigest = migrationDigest('20261223022000_reversible_bulk_categories.sql', 'undo_ledger_bulk_change');
const overlapCandidatesDigest = migrationDigest('20261221038010_review_cross_window_csv_overlaps.sql', 'csv_purchase_overlap_candidates');
const overlapEvidenceDigest = migrationDigest('20261221038010_review_cross_window_csv_overlaps.sql', 'csv_purchase_overlap_evidence');
const overlapReadDigest = migrationDigest(overlapApiMigration, 'read_csv_purchase_overlaps');
const overlapHideDigest = migrationDigest(overlapApiMigration, 'hide_reviewed_csv_purchase_overlap');
const csvDigest = migrationDigest('20261225080000_review_camt_bank_statement_imports.sql', 'import_reviewed_csv_transactions_v3');
const ruleCsvDigest = migrationDigest('20261225080000_review_camt_bank_statement_imports.sql', 'import_reviewed_csv_transactions_v3',
  'public', withManualRules);
const adjacentCsvRelease = '20261227160000';
const adjacentCsvMigration = adjacentCsvRelease + '_review_adjacent_csv_postings.sql';
const adjacentCsvApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${adjacentCsvRelease}')`;
const adjacentCsvSource = readFileSync(new URL('../supabase/migrations/' + adjacentCsvMigration, import.meta.url), 'utf8');
const adjacentCsvDigest = migrationDigest(adjacentCsvMigration, 'import_reviewed_csv_transactions_v3');
const csvMatcherDigest = migrationDigest(adjacentCsvMigration, 'review_csv_rows', 'mintea_statement_import');
const csvStatementDigest = migrationDigest(statementMigration, 'import_reviewed_bank_statement', 'public', (body) =>
  withManualRules(withoutBridge(body)).replace(adjacentCsvSource.split('$previous$')[1], adjacentCsvSource.split('$statement$')[1]));
const csvOverrideRelease = '20261227180000';
const csvOverrideMigration = `${csvOverrideRelease}_bind_csv_override_evidence.sql`;
const csvOverrideApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${csvOverrideRelease}')`;
const csvOverrideEvidenceDigest = migrationDigest(csvOverrideMigration, 'csv_override_evidence', 'mintea_statement_import');
const csvOverrideImportDigest = migrationDigest(csvOverrideMigration, 'import_reviewed_csv_transactions_v5');
const csvPostingLockRelease = '20261227210000';
const csvPostingLockMigration = `${csvPostingLockRelease}_stabilize_csv_override_postings.sql`;
const csvPostingLockApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${csvPostingLockRelease}')`;
const csvPostingLockDigest = migrationDigest(csvPostingLockMigration, 'import_reviewed_csv_transactions_v5');

const ruleCategoryDigest = migrationDigest('20261221051000_review_csv_import_categories.sql', 'import_reviewed_csv_transactions_v4',
  'public', withManualRules);
const balanceHistoryExportDigest = migrationDigest('20261225081500_verify_balance_history_export.sql', 'verify_balance_history_export');
const manualCorrection = '20261224060000_reverse_private_goal_contribution.sql';
const plannedCorrection = '20261226075000_reverse_planned_savings_contribution.sql';
const versionedCorrection = '20261226170000_version_planned_contribution_undo.sql';
const plannedOutcome = '20261226173000_check_planned_contribution_outcome.sql';
const recurringSavingsMigration = '20261221015400_private_recurring_savings_contributions.sql';
const savingsMonthDate = 'public.savings_contribution_month_date(date,date)';
const savingsCanReverse = 'public.savings_contribution_can_reverse(public.savings_goals,public.savings_goal_contributions)';
const savingsCanReverseV2 = 'public.savings_contribution_can_reverse_v2(public.savings_goals,public.savings_goal_contributions)';
const reverseSavingsV2 = 'public.reverse_reviewed_savings_contribution_v2(uuid,uuid,integer,uuid,bigint,date)';
const savingsPlanDigest = migrationDigest('20261225082000_preserve_due_savings_contributions.sql', 'save_savings_contribution_plan');
const savingsPlanLockDigest = migrationDigest(recurringSavingsMigration, 'lock_savings_contribution_plan_goal');
const scopedSavingsGoalMigration = '20261225083000_scope_private_savings_goal_edits.sql';
const legacySavingsGoalMigration = '20261221000400_private_savings_goals.sql';
const financialMfaMigration = '20261221002900_financial_mfa_gate.sql';
const deletionRecoveryMigration = '20261226231500_fence_interrupted_native_account_deletion.sql';

// The release marker can exist even if an applied migration or RPC has drifted.
export const releasedSchemaSql = `
  select public.mintea_release_version() as contract,
    to_regprocedure('public.mintea_hold_upgrade_writes()') is null as released,
    (${distributionGuardSql}) as distribution_guard,
    (${statementTextGuardSql}) as statement_text_guard,
    (${ledgerLabelGuardSql}) as ledger_label_guard,
    (${registrationBudgetGuard(migrationDigest)}) as registration_budget_guard,
    ((${receiptBudgetGuard(migrationDigest)}) and (${receiptPrivacyGuard(migrationDigest)})) as receipt_budget_guard,
    (${connectBalanceGuard(migrationDigest)}) as connect_balance_guard,
    (${notificationEmailGuard(migrationDigest)}) as notification_email_guard,
    (${accessNoticeGuard(migrationDigest)}) as access_notice_guard,
    (${familyRoleGuard(migrationDigest)}) as family_role_guard,
    ((${familyVisibilityGuard(migrationDigest)}) and (${familyLaunchGuard(migrationDigest)})) as family_visibility_guard,
    (${deletionReceiptGuard(migrationDigest)}) as deletion_receipt_guard,
    (${connectBillingGuard(migrationDigest)}) as connect_billing_guard,
    exists (
      select 1 from pg_catalog.pg_trigger
      where tgrelid = 'public.recurring_bill_plans'::regclass
        and tgname = 'recurring_bill_account_guard'
        and tgfoid = to_regprocedure('public.lock_recurring_bill_evidence_account()')
        and tgenabled in ('O', 'A')
    ) as bill_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261222154500'
    ) and has_function_privilege('service_role', 'public.finish_account_deletion(uuid)', 'EXECUTE')
      and not has_function_privilege('anon', 'public.finish_account_deletion(uuid)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.finish_account_deletion(uuid)', 'EXECUTE')
      as deletion_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226231500'
    ) and exists (
      select 1 from pg_catalog.pg_class generations
      where generations.oid = to_regclass('mintea_account_deletion.review_generations')
        and generations.relkind = 'r' and generations.relrowsecurity
        and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = generations.oid)
        and not exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as client(role_name)
          where has_schema_privilege(client.role_name, generations.relnamespace, 'USAGE,CREATE')
            or has_table_privilege(client.role_name, generations.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(client.role_name, generations.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
        )
    ) and not exists (
      select 1 from (values
        ('public.review_account_deletion(uuid)', 's', '${migrationDigest(deletionRecoveryMigration, 'review_account_deletion')}'),
        ('public.prepare_reviewed_account_deletion(uuid,text)', 'v', '${migrationDigest(deletionRecoveryMigration, 'prepare_reviewed_account_deletion')}'),
        ('public.recover_native_account_deletion(uuid)', 'v', '${migrationDigest(deletionRecoveryMigration, 'recover_native_account_deletion')}')
      ) as expected(signature, volatility, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
          and rpc.prorettype = 'jsonb'::regtype and not rpc.proretset and not rpc.proisstrict
          and rpc.provolatile::text = expected.volatility and rpc.prosecdef and 'search_path=""' = any(rpc.proconfig)
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
      )
    ) and not exists (
      select 1 from (values ('public.preview_account_deletion(uuid)'), ('public.prepare_account_deletion(uuid)'),
        ('public.prepare_household_deletion(uuid)')) as legacy(signature)
      cross join (values ('anon'), ('authenticated'), ('service_role')) as client(role_name)
      where has_function_privilege(client.role_name, to_regprocedure(legacy.signature), 'EXECUTE') is distinct from false
    ) as deletion_recovery_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261223014000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261223015000'
    ) and to_regprocedure('public.capture_manual_transaction(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid[],uuid)') is null
      and to_regprocedure(capture.rpc) is not null
      and has_function_privilege('authenticated', to_regprocedure(capture.rpc), 'EXECUTE')
      and not has_function_privilege('authenticated', to_regprocedure(capture.rpc), 'EXECUTE WITH GRANT OPTION')
      and not has_function_privilege('anon', to_regprocedure(capture.rpc), 'EXECUTE')
      and not has_function_privilege('service_role', to_regprocedure(capture.rpc), 'EXECUTE')
      and ${manualCaptureSkipApplied} = (split_part(public.mintea_release_version(), '@', 1) >= '20261227130000')
      and (not ${manualCaptureSkipApplied} or (
        to_regprocedure('${previousCaptureRpc}') is null
        and exists (
          select 1 from pg_catalog.pg_proc rpc
          where rpc.oid = to_regprocedure(capture.rpc) and rpc.prosecdef and rpc.proretset
            and rpc.prokind = 'f' and not rpc.proisstrict and rpc.provolatile = 'v' and not rpc.proleakproof
            and rpc.proparallel = 'u' and rpc.prolang = (select oid from pg_catalog.pg_language where lanname = 'plpgsql')
            and rpc.prorettype = 'record'::regtype and rpc.pronargdefaults = 7
            and pg_get_function_arguments(rpc.oid) ~ 'p_skip_saved_rules boolean DEFAULT false$'
            and rpc.proargnames = array['p_household_id','p_request_id','p_kind','p_account_id','p_currency','p_date',
              'p_amount_cents','p_description','p_notes','p_category_id','p_tag_ids','p_transfer_account_id',
              'p_expected_account_visibility','p_expected_transfer_visibility','p_skip_saved_rules','transaction_id','counterpart_id']
            and rpc.proconfig = array['search_path=pg_catalog, public, pg_temp']
            and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${skipRulesCaptureDigest}'
            and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
              and other.proname = rpc.proname and other.oid <> rpc.oid)
        )
        and exists (
          select 1 from pg_catalog.pg_class receipt
          join pg_catalog.pg_attribute col on col.attrelid = receipt.oid
          join pg_catalog.pg_attrdef d on d.adrelid = col.attrelid and d.adnum = col.attnum
          where receipt.oid = to_regclass('public.manual_transaction_requests') and receipt.relrowsecurity
            and not receipt.relforcerowsecurity
            and col.attname = 'skip_saved_rules' and not col.attisdropped and col.attnotnull
            and col.atttypid = 'boolean'::regtype and pg_get_expr(d.adbin, d.adrelid) = 'false'
            and not has_column_privilege('authenticated', receipt.oid, col.attnum, 'SELECT,INSERT,UPDATE')
            and not has_column_privilege('anon', receipt.oid, col.attnum, 'SELECT,INSERT,UPDATE')
        )
      ))
      as capture_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224020000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224030000'
    ) and not exists (
      select 1
      from (values
        ('public.record_reviewed_savings_contribution(uuid,uuid,integer,bigint,text)',
          array['p_household_id', 'p_goal_id', 'p_revision', 'p_amount_cents', 'p_request_id']),
        ('public.list_unread_savings_contributions(uuid)', array['p_household_id']),
        ('public.acknowledge_savings_contribution(uuid,uuid,uuid)',
          array['p_household_id', 'p_goal_id', 'p_contribution_id']),
        ('public.check_savings_contribution(uuid,uuid,text,bigint)',
          array['p_household_id', 'p_goal_id', 'p_request_id', 'p_amount_cents'])
      ) as savings(signature, argument_names)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(savings.signature)
      where rpc.oid is null or rpc.prokind <> 'f'
        or rpc.proargnames[1:rpc.pronargs] is distinct from savings.argument_names
        or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) as savings_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225082000'
    ) and not exists (
      select 1 from (values
        ('public.save_savings_contribution_plan(uuid,uuid,integer,text,bigint,date)', 'void'::regtype,
          array['p_household_id', 'p_goal_id', 'p_revision', 'p_cadence', 'p_amount_cents', 'p_first_due_on'],
          '${savingsPlanDigest}', true),
        ('public.lock_savings_contribution_plan_goal(uuid,uuid)', to_regtype('public.savings_goals'),
          array['p_household_id', 'p_goal_id'], '${savingsPlanLockDigest}', false)
      ) as expected(signature, result_type, argument_names, digest, reader)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature)
          and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile = 'v'
          and rpc.prosecdef and not rpc.proretset and not rpc.proisstrict
          and rpc.prorettype = expected.result_type and rpc.proargmodes is null
          and rpc.proargnames = expected.argument_names and rpc.pronargdefaults = 0 and rpc.provariadic = 0
          and rpc.proconfig = array['search_path=""']
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not exists (
            select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
          )
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
      )
    ) and not exists (
      select 1 from (values ('public.savings_contribution_plans'), ('public.savings_contribution_plan_entries')) as expected(name)
      where not exists (
        select 1 from pg_catalog.pg_class relation where relation.oid = to_regclass(expected.name)
          and relation.relkind = 'r' and relation.relrowsecurity
          and not exists (
            select 1 from (values ('anon'), ('authenticated')) as reader(name)
            where has_table_privilege(reader.name, relation.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
              or has_any_column_privilege(reader.name, relation.oid, 'INSERT, UPDATE')
          )
      )
    ) and not exists (
      select 1 from pg_catalog.pg_roles role where role.rolname = 'authenticated' and (role.rolsuper or role.rolbypassrls)
    ) and not exists (
      -- The entry policy reads the parent goal under the same reader's RLS.
      select 1 from (values
        ('public.savings_contribution_plan_entries', 'savings_contribution_plan_entries_read_owner',
          '(EXISTS(SELECT1FROMsavings_goalsgoalWHERE((goal.id=savings_contribution_plan_entries.goal_id)'
            || 'AND(goal.owner_user_id=(SELECTauth.uid()))AND(goal.household_id=(SELECTcurrent_savings_household_id())))))'),
        ('public.savings_goals', 'savings_goals_read_owner',
          '((owner_user_id=(SELECTauth.uid()))AND(household_id=(SELECTcurrent_savings_household_id())))')
      ) as expected(table_name, policy_name, predicate)
      where not exists (
        select 1 from pg_catalog.pg_class relation
        where relation.oid = to_regclass(expected.table_name) and relation.relkind = 'r' and relation.relrowsecurity
          and not pg_has_role('authenticated', relation.relowner, 'USAGE')
          and not has_any_column_privilege('anon', relation.oid, 'SELECT')
          and exists (
            select 1 from pg_catalog.pg_policy policy
            where policy.polrelid = relation.oid and policy.polname = expected.policy_name
              and policy.polcmd = 'r' and policy.polpermissive and policy.polroles = array['authenticated'::regrole::oid]
              and regexp_replace(replace(regexp_replace(pg_get_expr(policy.polqual, policy.polrelid),
                ' AS (uid|current_savings_household_id)', '', 'g'), 'public.', ''), '[[:space:]]', '', 'g') = expected.predicate
              and exists (
                select 1 from pg_catalog.pg_depend dependency
                where dependency.classid = 'pg_catalog.pg_policy'::regclass and dependency.objid = policy.oid
                  and dependency.refclassid = 'pg_catalog.pg_proc'::regclass
                  and dependency.refobjid = to_regprocedure('public.current_savings_household_id()')
              )
              and (expected.table_name = 'public.savings_goals' or exists (
                select 1 from pg_catalog.pg_depend dependency
                where dependency.classid = 'pg_catalog.pg_policy'::regclass and dependency.objid = policy.oid
                  and dependency.refclassid = 'pg_catalog.pg_class'::regclass
                  and dependency.refobjid = to_regclass('public.savings_goals')
              ))
          )
          and exists (
            select 1 from pg_catalog.pg_policy gate
            where gate.polrelid = relation.oid and gate.polname = 'financial_mfa_gate'
              and gate.polcmd = '*' and not gate.polpermissive and gate.polroles = array['authenticated'::regrole::oid]
              and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
                ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
                in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
              and regexp_replace(replace(pg_get_expr(gate.polwithcheck, gate.polrelid),
                ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
                in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
              and exists (
                select 1 from pg_catalog.pg_depend dependency
                where dependency.classid = 'pg_catalog.pg_policy'::regclass and dependency.objid = gate.oid
                  and dependency.refclassid = 'pg_catalog.pg_proc'::regclass
                  and dependency.refobjid = to_regprocedure('public.financial_mfa_authorized()')
              )
          )
          and not exists (
            select 1 from pg_catalog.pg_policy other
            where other.polrelid = relation.oid and other.polcmd in ('r', '*')
              and other.polname not in (expected.policy_name, 'financial_mfa_gate')
          )
      )
    ) and not exists (
      select 1 from (values
        ('public.savings_contribution_plan_entries', 'goal_id', 'uuid'::regtype, true, true),
        ('public.savings_contribution_plan_entries', 'contribution_id', 'uuid'::regtype, false, true),
        ('public.savings_contribution_plan_entries', 'due_on', 'date'::regtype, true, true),
        ('public.savings_contribution_plan_entries', 'plan_id', 'uuid'::regtype, true, false),
        ('public.savings_goals', 'id', 'uuid'::regtype, true, true),
        ('public.savings_goals', 'owner_user_id', 'uuid'::regtype, true, true),
        ('public.savings_goals', 'household_id', 'uuid'::regtype, true, true),
        ('public.savings_goals', 'revision', 'integer'::regtype, true, true),
        ('public.savings_goals', 'create_request_id', 'text'::regtype, true, true),
        ('public.savings_goals', 'name', 'text'::regtype, true, true),
        ('public.savings_goals', 'target_cents', 'bigint'::regtype, true, true),
        ('public.savings_goals', 'saved_cents', 'bigint'::regtype, true, true),
        ('public.savings_goals', 'monthly_cents', 'bigint'::regtype, true, true),
        ('public.savings_goals', 'target_date', 'date'::regtype, false, true),
        ('public.savings_goals', 'created_at', 'timestamptz'::regtype, true, true),
        ('public.savings_goals', 'updated_at', 'timestamptz'::regtype, true, true)
      ) as expected(table_name, column_name, result_type, not_null, reader)
      where not exists (
        select 1 from pg_catalog.pg_attribute attribute
        where attribute.attrelid = to_regclass(expected.table_name) and attribute.attname = expected.column_name
          and not attribute.attisdropped and attribute.atttypid = expected.result_type and attribute.attnotnull = expected.not_null
          and has_column_privilege('authenticated', attribute.attrelid, attribute.attnum, 'SELECT') = expected.reader
      )
    ) and not exists (
      select 1 from (values
        ('public.current_savings_household_id()', 'uuid'::regtype, false, true,
          '${migrationDigest(legacySavingsGoalMigration, 'current_savings_household_id')}'),
        ('public.financial_mfa_authorized()', 'boolean'::regtype, true, true,
          '${migrationDigest(financialMfaMigration, 'financial_mfa_authorized')}'),
        ('public.financial_mfa_authorized_for_session(uuid,uuid,text)', 'boolean'::regtype, true, false,
          '${migrationDigest(financialMfaMigration, 'financial_mfa_authorized_for_session')}')
      ) as expected(signature, result_type, definer, reader, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature) and lang.lanname = 'sql'
          and rpc.prokind = 'f' and rpc.provolatile = 's' and rpc.prorettype = expected.result_type
          and rpc.prosecdef = expected.definer and not rpc.proisstrict and not rpc.proretset
          and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proconfig = array['search_path=""']
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
      )
    ) as savings_plan_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225083000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226062000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226064500'
    ) and exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure('public.find_recent_savings_contribution(uuid,uuid,uuid,integer,bigint,timestamptz)')
        and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile = 's'
        and rpc.prosecdef and rpc.proretset and not rpc.proisstrict and rpc.prorettype = 'record'::regtype
        and rpc.proargnames = array['p_reader_id','p_household_id','p_goal_id','p_revision','p_amount_cents','p_cutoff','id','created_at']
        and rpc.proargmodes = '{i,i,i,i,i,i,t,t}'::"char"[]
        and rpc.proallargtypes = array['uuid'::regtype,'uuid'::regtype,'uuid'::regtype,'integer'::regtype,
          'bigint'::regtype,'timestamptz'::regtype,'uuid'::regtype,'timestamptz'::regtype]::oid[]
        and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proconfig = array['search_path=""']
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') =
          '${migrationDigest('20261226064500_find_recent_savings_contribution.sql', 'find_recent_savings_contribution')}'
    ) and exists (
      select 1 from pg_catalog.pg_index idx
      join pg_catalog.pg_class idx_class on idx_class.oid = idx.indexrelid
      join pg_catalog.pg_am am on am.oid = idx_class.relam
      where idx.indexrelid = to_regclass('public.savings_contribution_active_match_idx')
        and idx.indrelid = to_regclass('public.savings_goal_contributions')
        and idx.indisvalid and idx.indisready and idx.indislive and am.amname = 'btree'
        and idx.indnkeyatts = 4 and idx.indnatts = 4 and idx.indoption::text = '0 0 3 3'
        and pg_get_indexdef(idx.indexrelid, 1, true) = 'goal_id'
        and pg_get_indexdef(idx.indexrelid, 2, true) = 'amount_cents'
        and pg_get_indexdef(idx.indexrelid, 3, true) = 'created_at'
        and pg_get_indexdef(idx.indexrelid, 4, true) = 'id'
        and regexp_replace(pg_get_expr(idx.indpred, idx.indrelid), '[[:space:]()]', '', 'g') = 'reversed_atISNULL'
    ) and not exists (
      select 1 from (values
        ('public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date)', to_regtype('public.savings_goals'),
          array['p_reader_id', 'p_household_id', 'p_goal_id', 'p_revision', 'p_request_id', 'p_name',
            'p_target_cents', 'p_saved_cents', 'p_monthly_cents', 'p_target_date'],
          '${migrationDigest(scopedSavingsGoalMigration, 'save_scoped_savings_goal')}', true, true, true, true),
        ('public.delete_scoped_savings_goal(uuid,uuid,uuid,integer)', 'void'::regtype,
          array['p_reader_id', 'p_household_id', 'p_goal_id', 'p_revision'],
          '${migrationDigest(scopedSavingsGoalMigration, 'delete_scoped_savings_goal')}', true, false, true, true),
        ('public.lock_savings_goal_edit_scope(uuid,uuid)', 'void'::regtype,
          array['p_reader_id', 'p_household_id'],
          '${migrationDigest(scopedSavingsGoalMigration, 'lock_savings_goal_edit_scope')}', false, false, false, true),
        ('public.save_savings_goal(uuid,integer,text,text,bigint,bigint,bigint,date)', to_regtype('public.savings_goals'),
          array['p_goal_id', 'p_revision', 'p_request_id', 'p_name', 'p_target_cents', 'p_saved_cents', 'p_monthly_cents', 'p_target_date'],
          '${migrationDigest(legacySavingsGoalMigration, 'save_savings_goal')}', true, true, true, false),
        ('public.delete_savings_goal(uuid,integer)', 'void'::regtype, array['p_goal_id', 'p_revision'],
          '${migrationDigest('20261226062000_preserve_savings_return_checks.sql', 'delete_savings_goal')}', true, false, true, false)
      ) as expected(signature, result_type, argument_names, digest, definer, returns_rows, reader, restrict_worker)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature)
          and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile = 'v'
          and rpc.prosecdef = expected.definer and rpc.proretset = expected.returns_rows and not rpc.proisstrict
          and rpc.prorettype = expected.result_type and rpc.proargmodes is null
          and rpc.proargnames = expected.argument_names and rpc.pronargdefaults = 0 and rpc.provariadic = 0
          and rpc.proconfig = array['search_path=""']
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and (not expected.restrict_worker or not has_function_privilege('service_role', rpc.oid, 'EXECUTE'))
          and not exists (
            select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
          )
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
      )
    ) and exists (
      select 1 from pg_catalog.pg_class relation where relation.oid = to_regclass('public.savings_goals')
        and relation.relkind = 'r' and relation.relrowsecurity
        and not exists (
          select 1 from (values ('anon'), ('authenticated')) as reader(name)
          where has_table_privilege(reader.name, relation.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
            or has_any_column_privilege(reader.name, relation.oid, 'INSERT, UPDATE')
        )
    ) as savings_goal_scope_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224040000'
    ) and not exists (
      select 1
      from (values
        ('public.import_reviewed_csv_transactions_v3(uuid,text,jsonb,integer[],integer[],integer[],integer[])', '{}'::text[]),
        ('public.import_reviewed_csv_transactions_v4(uuid,text,jsonb,integer[],integer[],integer[],integer[],jsonb)', array['p_category_review'])
      ) as csv(signature, extra_arguments)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(csv.signature)
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.prosecdef
        or (rpc.proname = 'import_reviewed_csv_transactions_v3' and (
          rpc.proisstrict or ('search_path=""' = any(rpc.proconfig)) is distinct from true
          or rpc.provolatile <> 'v' or rpc.pronargdefaults <> 4 or not rpc.proretset
          or rpc.prolang <> (select oid from pg_catalog.pg_language
            where lanname = case when ${adjacentCsvApplied} then 'sql' else 'plpgsql' end)
          or encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') <>
            case when ${adjacentCsvApplied} then '${adjacentCsvDigest}'
              when ${manualRulesApplied} then '${ruleCsvDigest}' else '${csvDigest}' end))
        or (rpc.proname = 'import_reviewed_csv_transactions_v4' and ${manualRulesApplied} and (
          rpc.proisstrict or rpc.proconfig is distinct from array['search_path=""']
          or rpc.provolatile <> 'v' or rpc.pronargdefaults <> 0 or not rpc.proretset
          or rpc.prolang <> (select oid from pg_catalog.pg_language where lanname = 'plpgsql')
          or encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') <> '${ruleCategoryDigest}'))
        or rpc.proargnames[1:rpc.pronargs] is distinct from (array['p_account_id', 'p_currency', 'p_rows', 'p_approved_lines',
          'p_reviewed_possible_lines', 'p_override_lines', 'p_reviewed_pending_lines'] || csv.extra_arguments)
        or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) and (not ${adjacentCsvApplied} or exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure('mintea_statement_import.review_csv_rows(uuid,text,jsonb,boolean,integer[],integer[],integer[],integer[])')
        and rpc.prokind = 'f' and lang.lanname = 'plpgsql' and rpc.provolatile = 'v'
        and not rpc.prosecdef and not rpc.proisstrict and rpc.proretset and rpc.prorettype = 'record'::regtype
        and rpc.pronargdefaults = 4 and rpc.provariadic = 0
        and rpc.proconfig = array['search_path=""']
        and rpc.proargnames = array['p_account_id','p_currency','p_rows','p_match_nearby','p_approved_lines',
          'p_reviewed_possible_lines','p_override_lines','p_reviewed_pending_lines','new_lines','exact_match_lines',
          'possible_match_lines','pending_match_lines','pending_match_deadlines','inserted_count','preview_changed']
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${csvMatcherDigest}'
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    )) and (split_part(public.mintea_release_version(), '@', 1) < '${csvPostingLockRelease}' or ${csvPostingLockApplied}) and (
      (not ${csvOverrideApplied} and split_part(public.mintea_release_version(), '@', 1) < '${csvOverrideRelease}')
      or (${csvOverrideApplied} and not exists (
        select 1 from (values
          ('mintea_statement_import.csv_override_evidence(uuid,text,jsonb,integer[])', 'sql', 0, false, 'jsonb'::regtype,
            array['p_account_id','p_currency','p_rows','p_possible_lines'], '${csvOverrideEvidenceDigest}'),
          ('public.import_reviewed_csv_transactions_v5(uuid,text,jsonb,integer[],integer[],integer[],integer[],jsonb,jsonb)',
            'plpgsql', 6, true, 'record'::regtype, array['p_account_id','p_currency','p_rows','p_approved_lines',
              'p_reviewed_possible_lines','p_override_lines','p_reviewed_pending_lines','p_category_review','p_override_evidence',
              'new_lines','exact_match_lines','possible_match_lines','pending_match_lines','pending_match_deadlines',
              'inserted_count','preview_changed','possible_match_evidence'],
            case when ${csvPostingLockApplied} then '${csvPostingLockDigest}' else '${csvOverrideImportDigest}' end)
        ) expected(signature, language, defaults, returns_set, return_type, argnames, digest)
        left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(expected.signature)
        left join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid is null or rpc.prokind <> 'f' or lang.lanname <> expected.language
          or rpc.provolatile <> 'v' or rpc.prosecdef or rpc.proisstrict or rpc.provariadic <> 0
          or rpc.proretset <> expected.returns_set or rpc.prorettype <> expected.return_type
          or rpc.pronargdefaults <> expected.defaults or rpc.proargnames is distinct from expected.argnames
          or rpc.proconfig is distinct from array['search_path=""']
          or encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') <> expected.digest
          or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
          or has_function_privilege('authenticated', rpc.oid, 'EXECUTE WITH GRANT OPTION')
          or has_function_privilege('anon', rpc.oid, 'EXECUTE') or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          or exists (
            select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
          )
      ))
    ) as csv_guard,
    (${manualRuleGuard(migrationDigest)}) as manual_account_rule_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224050000'
    ) and not exists (
      select 1
      from (values
        ('public.read_reviewed_transaction_edit_snapshot(uuid)', array['p_transaction_id'], false, 0),
        ('public.save_reviewed_transaction_edit(uuid,timestamptz,text,uuid[],jsonb,timestamptz,boolean,boolean)',
          array['p_transaction_id', 'p_expected_updated_at', 'p_expected_audience_stamp', 'p_expected_tag_ids', 'p_patch',
            'p_expected_counterpart_updated_at', 'p_allow_unlink', 'p_is_undo'], true, 3),
        ('public.transaction_edit_audience_stamp(uuid)', array['p_transaction_id'], true, 0)
      ) as edit(signature, argument_names, security_definer, default_count)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(edit.signature)
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.prosecdef <> edit.security_definer
        or rpc.proargnames[1:rpc.pronargs] is distinct from edit.argument_names
        or rpc.pronargdefaults <> edit.default_count
        or ('search_path=""' = any(rpc.proconfig)) is distinct from true
        or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) and (${categorySuggestionGuard(migrationDigest)}) as transaction_edit_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224060000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226075000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226170000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226173000'
    ) and exists (
      select 1 from pg_catalog.pg_attribute attribute
      where attribute.attrelid = to_regclass('public.savings_goal_contributions')
        and attribute.attname = 'reviewed_revision' and attribute.attnum > 0 and not attribute.attisdropped
        and attribute.atttypid = 'integer'::regtype and not attribute.attnotnull
    ) and not exists (
      select 1
      from (values
        ('public.list_savings_contribution_activity(uuid,uuid,integer,uuid)',
          array['p_household_id', 'p_after_id', 'p_limit', 'p_goal_id', 'id', 'goal_id', 'amount_cents', 'created_at', 'reversed_at', 'can_reverse'],
          's', 'record'::regtype,
          array['i', 'i', 'i', 'i', 't', 't', 't', 't', 't', 't']::"char"[],
          array['uuid', 'uuid', 'bigint', 'timestamptz', 'timestamptz', 'boolean']::regtype[],
          '${migrationDigest(manualCorrection, 'list_savings_contribution_activity')}', true, false),
        ('public.list_savings_contributions(uuid,uuid,integer,uuid)',
          array['p_household_id', 'p_after_id', 'p_limit', 'p_goal_id', 'id', 'goal_id', 'amount_cents', 'created_at'],
          's', 'record'::regtype, '{i,i,i,i,t,t,t,t}'::"char"[],
          array['uuid', 'uuid', 'bigint', 'timestamptz']::regtype[],
          '${migrationDigest(manualCorrection, 'list_savings_contributions')}', true, false),
        ('public.reverse_reviewed_savings_contribution(uuid,uuid,integer,uuid,bigint)',
          array['p_household_id', 'p_goal_id', 'p_revision', 'p_contribution_id', 'p_amount_cents'],
          'v', 'boolean'::regtype, null, null, '${migrationDigest(versionedCorrection, 'reverse_reviewed_savings_contribution')}', true, false),
        ('public.list_savings_contribution_activity_v2(uuid,uuid,integer,uuid)',
          array['p_household_id', 'p_after_id', 'p_limit', 'p_goal_id', 'id', 'goal_id', 'amount_cents', 'created_at', 'reversed_at', 'can_reverse', 'due_on'],
          's', 'record'::regtype, '{i,i,i,i,t,t,t,t,t,t,t}'::"char"[],
          array['uuid', 'uuid', 'bigint', 'timestamptz', 'timestamptz', 'boolean', 'date']::regtype[],
          '${migrationDigest(versionedCorrection, 'list_savings_contribution_activity_v2')}', true, false),
        ('${reverseSavingsV2}',
          array['p_household_id', 'p_goal_id', 'p_revision', 'p_contribution_id', 'p_amount_cents', 'p_due_on'],
          'v', 'boolean'::regtype, null, null, '${migrationDigest(versionedCorrection, 'reverse_reviewed_savings_contribution_v2')}', true, false),
        ('public.read_savings_contribution_plan(uuid,uuid,integer)',
          array['p_household_id', 'p_goal_id', 'p_revision', 'id', 'cadence', 'amount_cents', 'first_due_on', 'next_due_on',
            'reporting_date', 'last_resolved_on', 'due_count', 'recorded_count', 'linked'],
          's', 'record'::regtype, '{i,i,i,t,t,t,t,t,t,t,t,t,t}'::"char"[],
          array['uuid', 'text', 'bigint', 'date', 'date', 'date', 'date', 'integer', 'integer', 'boolean']::regtype[],
          '${migrationDigest(plannedCorrection, 'read_savings_contribution_plan')}', true, false),
        ('public.check_savings_contribution_plan_occurrence(uuid,uuid,uuid,integer,uuid,date,bigint)',
          array['p_reader_id', 'p_household_id', 'p_goal_id', 'p_revision', 'p_plan_id', 'p_due_on', 'p_amount_cents'],
          's', 'text'::regtype, null, null, '${migrationDigest(plannedOutcome, 'check_savings_contribution_plan_occurrence')}', true, false),
        ('public.resolve_savings_contribution_plan_occurrence(uuid,uuid,integer,uuid,date,bigint,boolean)',
          array['p_household_id', 'p_goal_id', 'p_revision', 'p_plan_id', 'p_due_on', 'p_amount_cents', 'p_record'],
          'v', 'boolean'::regtype, null, null, '${migrationDigest(plannedCorrection, 'resolve_savings_contribution_plan_occurrence')}', true, false),
        ('${savingsCanReverse}',
          array['goal', 'contribution'], 's', 'boolean'::regtype, null, null,
          '${migrationDigest(versionedCorrection, 'savings_contribution_can_reverse')}', false, false),
        ('${savingsCanReverseV2}',
          array['goal', 'contribution'], 's', 'boolean'::regtype, null, null,
          '${migrationDigest(versionedCorrection, 'savings_contribution_can_reverse_v2')}', false, false),
        ('${savingsMonthDate}',
          array['p_month', 'p_anchor'], 'i', 'date'::regtype, null, null,
          '${migrationDigest(recurringSavingsMigration, 'savings_contribution_month_date')}', false, true)
      ) as correction(signature, argument_names, volatility, result_type, argument_modes, output_types, digest, reader, strict)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(correction.signature)
      left join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.proisstrict <> correction.strict or rpc.prosecdef <> correction.reader
        or lang.lanname is distinct from (case when correction.reader then 'plpgsql' else 'sql' end)::name
        or encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') <> correction.digest
        or rpc.provolatile::text <> correction.volatility or rpc.prorettype <> correction.result_type
        or rpc.proretset <> (correction.output_types is not null)
        or rpc.proargnames is distinct from correction.argument_names
        or rpc.proargmodes is distinct from correction.argument_modes
        or rpc.proallargtypes[rpc.pronargs + 1:]::regtype[] is distinct from correction.output_types
        or rpc.pronargdefaults <> 0 or rpc.provariadic <> 0
        or rpc.proconfig is distinct from array['search_path=""']
        or has_function_privilege('authenticated', rpc.oid, 'EXECUTE') <> correction.reader
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        -- The original date helper retains compatible hosted defaults for the worker role.
        or (correction.signature <> '${savingsMonthDate}' and has_function_privilege('service_role', rpc.oid, 'EXECUTE'))
        or (rpc.proname = 'check_savings_contribution_plan_occurrence' and exists (
          select 1 from (values ('public.savings_goals'), ('public.savings_contribution_plans'),
              ('public.savings_contribution_plan_entries'), ('public.savings_goal_contributions')) as required(relation)
          where has_table_privilege(rpc.proowner, to_regclass(required.relation), 'SELECT') is not true
        ))
        or exists (
          select 1 from (values
            ('list_savings_contribution_activity', '${savingsCanReverse}'),
            ('savings_contribution_can_reverse', '${savingsCanReverseV2}'),
            ('list_savings_contribution_activity_v2', '${savingsCanReverseV2}'),
            ('reverse_reviewed_savings_contribution', '${reverseSavingsV2}'),
            ('reverse_reviewed_savings_contribution_v2', '${savingsCanReverseV2}'),
            ('read_savings_contribution_plan', '${savingsMonthDate}'),
            ('check_savings_contribution_plan_occurrence', 'public.current_savings_household_id()'),
            ('check_savings_contribution_plan_occurrence', 'public.financial_mfa_authorized()'),
            ('resolve_savings_contribution_plan_occurrence', '${savingsMonthDate}')
          ) as dependency(caller, signature)
          where rpc.proname = dependency.caller
            and (has_function_privilege(rpc.proowner, to_regprocedure(dependency.signature), 'EXECUTE') is not true
              or has_schema_privilege(rpc.proowner, rpc.pronamespace, 'USAGE') is not true)
        )
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) as private_goal_correction_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224070000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225164000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226233000'
    ) and not exists (
      select 1 from (values
        ('public.reviewed_bill_payment_amount(public.recurring_bill_plans,date)',
          'bigint', 'sql', 'i', false, false, false, '${paymentAmountDigest}'),
        ('public.reviewed_bill_payment_other_claim(public.recurring_bill_plans,public.transactions,date,date)',
          'boolean', 'sql', 's', false, false, false, '${paymentClaimDigest}'),
        ('public.reviewed_bill_payment_evidence(public.recurring_bill_plans,public.recurring_bill_occurrences,public.accounts,public.transactions,date,uuid,text,boolean)',
          'public.reviewed_bill_payment_proof', 'sql', 's', true, false, true, '${paymentEvidenceDigest}'),
        ('public.retire_reviewed_bill_payment_matches()', 'trigger', 'plpgsql', 'v', false, true, false, '${paymentRetirementDigest}'),
        ('public.record_manual_subscription_price()', 'trigger', 'plpgsql', 'v', false, false, false, '${subscriptionPriceDigest}')
      ) as expected(signature, result_type, language, volatility, returns_rows, definer, requires_utc, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
          and rpc.prorettype = to_regtype(expected.result_type) and rpc.proretset = expected.returns_rows
          and lang.lanname = expected.language and rpc.provolatile::text = expected.volatility
          and rpc.prosecdef = expected.definer and not rpc.proisstrict
          and rpc.pronargdefaults = 0 and rpc.provariadic = 0
          and 'search_path=""' = any(rpc.proconfig)
          and (not expected.requires_utc or 'TimeZone=UTC' = any(rpc.proconfig))
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not exists (
            select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
          )
      )
    ) and exists (
      select 1 from pg_catalog.pg_trigger price
      where price.tgrelid = to_regclass('public.recurring_bill_plans')
        and price.tgname = 'record_manual_subscription_price'
        and price.tgfoid = to_regprocedure('public.record_manual_subscription_price()')
        -- Before every insert and update, exactly once for each row.
        and price.tgtype = 23 and price.tgenabled in ('O', 'A') and not price.tgisinternal
        and price.tgqual is null and price.tgnargs = 0 and price.tgattr = ''::int2vector
    ) and not exists (
      select 1
      from (values
        ('public.reviewed_bill_payment_matches'),
        ('public.reviewed_bill_payment_requests')
      ) as storage(relation)
      left join pg_catalog.pg_class rel on rel.oid = to_regclass(storage.relation)
      where rel.oid is null or rel.relkind <> 'r' or not rel.relrowsecurity
        or not exists (
          select 1 from pg_catalog.pg_policy gate
          where gate.polrelid = rel.oid and gate.polname = 'financial_mfa_gate'
            and not gate.polpermissive and gate.polcmd = '*'
            and 'authenticated'::regrole::oid = any(gate.polroles)
            and pg_catalog.pg_get_expr(gate.polqual, gate.polrelid) like '%financial_mfa_authorized()%'
            and pg_catalog.pg_get_expr(gate.polwithcheck, gate.polrelid) like '%financial_mfa_authorized()%'
        )
        or exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(role)
          where has_table_privilege(api.role, rel.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            or has_any_column_privilege(api.role, rel.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        )
    ) and not exists (
      select 1
      from (values
        ('public.accounts', 'retire_bill_matches_for_account', 'public.retire_reviewed_bill_payment_matches()'),
        ('public.accounts', 'retire_bill_matches_for_account_deletion', 'public.retire_reviewed_bill_payment_matches()'),
        ('public.recurring_bill_occurrences', 'retire_bill_matches_for_occurrence', 'public.retire_reviewed_bill_payment_matches()'),
        ('public.recurring_bill_plans', 'retire_bill_matches_for_plan', 'public.retire_reviewed_bill_payment_matches()'),
        ('public.recurring_bill_occurrences', 'guard_reviewed_bill_payment_occurrence', 'public.guard_reviewed_bill_payment_occurrence()')
      ) as expected(relation, trigger_name, handler)
      where not exists (
        select 1 from pg_catalog.pg_trigger trigger
        join pg_catalog.pg_proc handler on handler.oid = trigger.tgfoid
        where trigger.tgrelid = to_regclass(expected.relation) and trigger.tgname = expected.trigger_name
          and trigger.tgfoid = to_regprocedure(expected.handler) and trigger.tgenabled in ('O', 'A')
          and handler.prosecdef and ('search_path=""' = any(handler.proconfig)) is true
          and not has_function_privilege('authenticated', handler.oid, 'EXECUTE')
          and not has_function_privilege('anon', handler.oid, 'EXECUTE')
          and not has_function_privilege('service_role', handler.oid, 'EXECUTE')
      )
    ) and not exists (
      select 1
      from (
        select signature, input_names, volatility, true as security_definer,
          array['bill_id', 'nominal_date', 'payment_id', 'payment_date', 'amount_cents', 'plan_revision',
            'occurrence_revision', 'payment_revision', 'review_token', 'payment_description'] as output_names,
          array['uuid', 'date', 'uuid', 'date', 'bigint', 'timestamptz', 'timestamptz', 'timestamptz', 'text', 'text']::regtype[] as output_types
        from (values
          ('public.list_reviewed_bill_payment_candidates(uuid,uuid,date,integer)',
            array['p_household_id', 'p_bill_id', 'p_nominal_date', 'p_limit'], 's'),
          ('public.read_reviewed_bill_payment_matches(uuid)', array['p_household_id'], 's'),
          ('public.save_reviewed_bill_payment_match(uuid,uuid,date,timestamptz,timestamptz,uuid,timestamptz,text,boolean,uuid)',
            array['p_household_id', 'p_bill_id', 'p_nominal_date', 'p_plan_revision', 'p_occurrence_revision',
              'p_payment_id', 'p_payment_revision', 'p_review_token', 'p_remove', 'p_request_id'], 'v')
        ) as match(signature, input_names, volatility)
        union all select 'public.confirm_bill_reminder_candidates(jsonb)', array['p_candidates'], 's', false,
          array['plan_id', 'nominal_date', 'due_date'], array['uuid', 'date', 'date']::regtype[]
      ) as payment
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(payment.signature)
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.prosecdef <> payment.security_definer
        or (rpc.proname in ('list_reviewed_bill_payment_candidates', 'save_reviewed_bill_payment_match') and (
          rpc.proisstrict or rpc.prolang <> (select oid from pg_catalog.pg_language where lanname = 'plpgsql')
          or encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex')
            <> case when rpc.proname = 'list_reviewed_bill_payment_candidates'
                then '${paymentCandidatesDigest}' else '${paymentSaveDigest}' end
          or exists (
            select 1 from (values
              ('public.reviewed_bill_payment_amount(public.recurring_bill_plans,date)'),
              ('public.reviewed_bill_payment_evidence(public.recurring_bill_plans,public.recurring_bill_occurrences,public.accounts,public.transactions,date,uuid,text,boolean)'),
              ('public.reviewed_bill_payment_other_claim(public.recurring_bill_plans,public.transactions,date,date)'),
              ('public.current_reviewed_bill_payment_evidence(uuid,uuid)'),
              ('public.list_reviewed_bill_payment_candidates(uuid,uuid,date,integer)')
            ) dependency(signature)
            where has_function_privilege(rpc.proowner, to_regprocedure(dependency.signature), 'EXECUTE') is not true
          )
          or (rpc.proname = 'save_reviewed_bill_payment_match' and ('TimeZone=UTC' = any(rpc.proconfig)) is not true)
        ))
        or rpc.provolatile::text <> payment.volatility or rpc.prorettype <> 'record'::regtype or not rpc.proretset
        or rpc.proargnames is distinct from (payment.input_names || payment.output_names)
        or rpc.proargmodes is distinct from (
          array_fill('i'::"char", array[cardinality(payment.input_names)]) ||
          array_fill('t'::"char", array[cardinality(payment.output_names)])
        )
        or rpc.proallargtypes[rpc.pronargs + 1:]::regtype[] is distinct from payment.output_types
        or rpc.pronargdefaults <> 0 or rpc.provariadic <> 0
        or ('search_path=""' = any(rpc.proconfig)) is distinct from true
        or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) as private_bill_payment_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224080000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224090000'
    ) and not exists (
      select 1
      from (values
        ('public.activity_recorded_at(public.transactions)', 's', 'timestamptz'::regtype),
        ('public.activity_purchase_id(public.transactions)', 'i', 'uuid'::regtype)
      ) as projection(signature, volatility, return_type)
      left join pg_catalog.pg_proc field on field.oid = to_regprocedure(projection.signature)
      where field.oid is null or field.prokind <> 'f' or field.prosecdef
        or field.provolatile::text <> projection.volatility or field.proretset or field.prorettype <> projection.return_type
        or field.proargnames is distinct from array['p_entry'] or field.proargmodes is not null
        or field.pronargdefaults <> 0 or field.provariadic <> 0
        or ('search_path=""' = any(field.proconfig)) is distinct from true
        or not has_function_privilege('authenticated', field.oid, 'EXECUTE')
        or has_function_privilege('anon', field.oid, 'EXECUTE')
        or has_function_privilege('service_role', field.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = field.pronamespace and other.proname = field.proname and other.oid <> field.oid
        )
    ) and not exists (
      select 1
      from (values
        ('public.read_ledger_transaction_page_v3(integer,text,integer,date,timestamptz,uuid,uuid,text,uuid[],uuid[],uuid[],uuid[],uuid,boolean,date,date,bigint,bigint,boolean,text,text)',
          array['p_limit', 'p_currency', 'p_offset', 'p_before_date', 'p_before_created_at', 'p_before_purchase_id', 'p_before_id',
            'p_search', 'p_account_ids', 'p_category_ids', 'p_merchant_ids', 'p_tag_ids', 'p_family_member_id',
            'p_assigned_review', 'p_start_date', 'p_end_date', 'p_min_cents', 'p_max_cents',
            'p_needs_review', 'p_visibility', 'p_direction'], 19),
        ('public.read_saved_activity_transaction_page_v2(uuid,uuid,uuid,integer,date,timestamptz,uuid,uuid)',
          array['p_household_id', 'p_id', 'p_revision', 'p_limit', 'p_before_date', 'p_before_created_at', 'p_before_purchase_id', 'p_before_id'], 4)
      ) as activity(signature, argument_names, default_count)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(activity.signature)
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.prosecdef
        or rpc.provolatile <> 's' or not rpc.proretset or rpc.prorettype <> 'public.transactions'::regtype
        or rpc.proargnames is distinct from activity.argument_names or rpc.proargmodes is not null
        or rpc.pronargdefaults <> activity.default_count or rpc.provariadic <> 0
        or ('search_path=""' = any(rpc.proconfig)) is distinct from true
        or not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        or has_function_privilege('anon', rpc.oid, 'EXECUTE')
        or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (
          select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid
        )
    ) as chronological_activity_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225060000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225180000'
    ) and exists (
      select 1 from pg_catalog.pg_proc matcher
      join pg_catalog.pg_language lang on lang.oid = matcher.prolang
      where matcher.oid = to_regprocedure('public.ledger_matches_literal(public.transactions,text)')
        and lang.lanname = 'sql' and matcher.prokind = 'f' and matcher.provolatile = 's'
        and not matcher.prosecdef and not matcher.proretset and not matcher.proisstrict
        and matcher.prorettype = 'boolean'::regtype
        and matcher.proargnames = array['p_entry','p_search'] and matcher.proargmodes is null
        and matcher.pronargdefaults = 0 and matcher.provariadic = 0
        and ('search_path=""' = any(matcher.proconfig)) is true
        and has_function_privilege('authenticated', matcher.oid, 'EXECUTE')
        and not has_function_privilege('anon', matcher.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = matcher.pronamespace
          and other.proname = matcher.proname and other.oid <> matcher.oid)
        and encode(sha256(convert_to(replace(matcher.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${searchDigest}'
    ) as activity_search_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224100000'
    ) and exists (
      select 1 from pg_catalog.pg_class vault
      join pg_catalog.pg_namespace ns on ns.oid = vault.relnamespace
      where ns.nspname = 'mintea_bridge' and vault.relname = 'connections'
        and vault.relkind = 'r' and vault.relrowsecurity
        and not exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as reader(role_name)
          where has_schema_privilege(reader.role_name, ns.oid, 'USAGE, CREATE')
            or has_table_privilege(reader.role_name, vault.oid, 'SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRUNCATE, TRIGGER')
            or has_any_column_privilege(reader.role_name, vault.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        )
        and exists (
          select 1 from pg_catalog.pg_constraint fk
          where fk.conrelid = vault.oid and fk.confrelid = 'public.household_members'::regclass
            and fk.contype = 'f' and fk.confdeltype = 'c' and fk.convalidated
        )
        and (select count(*) from pg_catalog.pg_trigger t
          join pg_catalog.pg_proc cleanup on cleanup.oid = t.tgfoid
          where t.tgrelid = 'public.profiles'::regclass
            and t.tgname in ('clear_previous_bridge_household', 'clear_deleted_bridge_profile')
            and t.tgenabled in ('O','A') and not t.tgisinternal
            and cleanup.pronamespace = ns.oid and cleanup.proname = 'drop_old_connection'
            and cleanup.prosecdef and 'search_path=""' = any(cleanup.proconfig)) = 2
    ) and exists (
      select 1 from pg_catalog.pg_proc f
      where f.oid = to_regprocedure('public.simplefin_connection_action(text,uuid,uuid,uuid,text,uuid,text,text)')
        and f.prokind = 'f' and f.prosecdef and f.provolatile = 'v'
        and not f.proretset and f.prorettype = 'jsonb'::regtype and 'search_path=""' = any(f.proconfig)
        and f.proargnames = array['p_action','p_owner','p_household','p_session','p_aal','p_connection','p_envelope','p_calendar']
        and f.pronargdefaults = 0 and f.provariadic = 0 and f.proargmodes is null
        and has_function_privilege('service_role', f.oid, 'EXECUTE')
        and not has_function_privilege('anon', f.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', f.oid, 'EXECUTE')
        and (not (${simplefinStopApplied}) or
          encode(sha256(convert_to(replace(f.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${simplefinStoppedConnectionDigest}')
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = f.pronamespace and other.proname = f.proname and other.oid <> f.oid)
    ) as private_bridge_guard,
    exists (select 1 from supabase_migrations.schema_migrations where version = '20261226113000')
    and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226130500')
    and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226145500')
    and exists (select 1 from supabase_migrations.schema_migrations where version = '20261226160000')
    and exists (select 1 from supabase_migrations.schema_migrations where version = '20261227003000')
    and (split_part(public.mintea_release_version(), '@', 1) < '${pendingFactsRelease}' or ${pendingFactsApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${simplefinReviewBindingRelease}' or ${simplefinReviewBindingApplied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${simplefinStopRelease}' or ${simplefinStopApplied})
    and (not (${simplefinStopApplied}) or (
      exists (
        select 1 from pg_catalog.pg_class relation
        join pg_catalog.pg_attribute enabled on enabled.attrelid = relation.oid and enabled.attname = 'enabled'
        join pg_catalog.pg_attrdef initial on initial.adrelid = relation.oid and initial.adnum = enabled.attnum
        where relation.oid = to_regclass('mintea_bridge.activity_control')
          and relation.relkind = 'r' and relation.relrowsecurity
          and enabled.atttypid = 'boolean'::regtype and enabled.attnotnull and pg_get_expr(initial.adbin, initial.adrelid) = 'false'
          and not exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid)
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_table_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      ) and 2 = (
        select count(*) from (values ('mintea_bridge.connections', 'read_activity_revision'),
          ('mintea_bridge.posting_reviews', 'activity_revision')) required(relation, column_name)
        join pg_catalog.pg_attribute attribute on attribute.attrelid = to_regclass(required.relation)
          and attribute.attname = required.column_name and attribute.attnum > 0 and not attribute.attisdropped
          and attribute.atttypid = 'uuid'::regtype
      ) and 2 = (
        select count(*) from (values
          ('mintea_bridge.set_activity_enabled(boolean)', 'void'::regtype, '${simplefinActivityOperatorDigest}'),
          ('mintea_bridge.require_activity()', 'uuid'::regtype, '${simplefinActivityFenceDigest}')
        ) expected(signature, return_type, digest)
        join pg_catalog.pg_proc f on f.oid = to_regprocedure(expected.signature)
        where f.prokind = 'f' and f.provolatile = 'v' and not f.prosecdef and not f.proretset
          and f.prorettype = expected.return_type and f.proconfig = array['search_path=""']
          and encode(sha256(convert_to(replace(f.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_function_privilege(api.role, f.oid, 'EXECUTE'))
      )
    ))
    and (not (${pendingFactsApplied}) or (
      exists (
        select 1 from pg_catalog.pg_proc rpc
        where rpc.oid = to_regprocedure('public.apply_plaid_transaction_delta_internal(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])')
          and rpc.prosecdef and rpc.proconfig = array['search_path=""']
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${pendingFactsWriterDigest}'
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_function_privilege(api.role, rpc.oid, 'EXECUTE'))
      ) and exists (
        select 1 from pg_catalog.pg_trigger revision_trigger
        join pg_catalog.pg_proc revision_writer on revision_writer.oid = revision_trigger.tgfoid
        where revision_trigger.tgrelid = 'public.transactions'::regclass
          and revision_trigger.tgname = 'transactions_updated_at' and not revision_trigger.tgisinternal
          and revision_trigger.tgenabled in ('O', 'A') and revision_trigger.tgtype = 19
          and revision_trigger.tgattr = ''::int2vector and revision_trigger.tgnargs = 0 and revision_trigger.tgqual is null
          and revision_writer.oid = to_regprocedure('public.advance_transaction_revision()')
          and revision_writer.proconfig = array['search_path=""']
          and encode(sha256(convert_to(replace(revision_writer.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${transactionRevisionDigest}'
      ) and exists (
        select 1 from pg_catalog.pg_class relation
        where relation.oid = to_regclass('mintea_bank.pending_transaction_observations')
          and relation.relkind = 'r' and relation.relrowsecurity
          and not exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid)
          and not exists (
            select 1 from (values ('transaction_id', 'public.transactions'::regclass), ('item_id', 'public.plaid_items'::regclass))
              as required(column_name, parent)
            where not exists (
              select 1 from pg_catalog.pg_constraint fk
              join pg_catalog.pg_attribute child_key on child_key.attrelid = relation.oid and child_key.attname = required.column_name
              join pg_catalog.pg_attribute parent_key on parent_key.attrelid = required.parent and parent_key.attname = 'id'
              where fk.conrelid = relation.oid and fk.confrelid = required.parent
                and fk.conkey = array[child_key.attnum] and fk.confkey = array[parent_key.attnum]
                and fk.contype = 'f' and fk.confdeltype = 'c' and fk.convalidated
            )
          )
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_schema_privilege(api.role, relation.relnamespace, 'USAGE, CREATE')
              or has_table_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
              or has_any_column_privilege(api.role, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      )
    ))
    and 3 = (
      select count(*) from (values
        ('public.stage_simplefin_posting_reviews(uuid,uuid,uuid,text,uuid,text,jsonb)', 'jsonb'::regtype, false, 0, false,
          array['p_owner','p_household','p_session','p_aal','p_connection','p_calendar','p_accounts'],
          case when ${simplefinStopApplied} then '${simplefinStoppedStageDigest}' else '${simplefinReviewDigest}' end),
        ('public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)',
          'record'::regtype, true, 5, true,
          array['p_account_id','p_currency','p_rows','p_reader_id','p_request_id','p_destination','p_simplefin_review_id',
            'p_approved_lines','p_reviewed_possible_lines','p_override_lines','p_reviewed_pending_lines','p_previous_request_id',
            'new_lines','exact_match_lines','possible_match_lines','changed_posting_lines','pending_match_lines',
            'pending_match_deadlines','inserted_count','preview_changed','statement_saved'],
          case when ${simplefinStopApplied} then '${simplefinStoppedImportDigest}'
            when ${simplefinReviewBindingApplied} then '${simplefinReviewBindingDigest}'
            when ${pendingFactsApplied} then '${simplefinPendingFactsDigest}' else '${simplefinImportDigest}' end),
        ('public.check_simplefin_import_receipt(uuid,uuid)', 'integer'::regtype, false, 0, true,
          array['p_household_id','p_request_id'], '${simplefinReceiptDigest}')
      ) as expected(signature, return_type, returns_rows, defaults, reader, argument_names, digest)
      join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(expected.signature)
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.prosecdef and rpc.provolatile = 'v'
        and not rpc.proisstrict and rpc.prorettype = expected.return_type and rpc.proretset = expected.returns_rows
        and rpc.pronargdefaults = expected.defaults and rpc.provariadic = 0 and rpc.proargnames = expected.argument_names
        and rpc.proconfig = array['search_path=""']
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.reader
        and has_function_privilege('service_role', rpc.oid, 'EXECUTE') = (not expected.reader)
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
          and other.proname = rpc.proname and other.oid <> rpc.oid)
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
    ) and 2 = (
      select count(*) from (values ('destination_id', 'uuid'::regtype), ('destination_visibility', 'text'::regtype)) required(name, type)
      join pg_catalog.pg_attribute attribute on attribute.attname = required.name and attribute.atttypid = required.type
      where attribute.attrelid = to_regclass('mintea_bridge.posting_imports') and attribute.attnum > 0 and not attribute.attisdropped
    ) and exists (
      select 1 from pg_catalog.pg_constraint guard
      where guard.conrelid = to_regclass('mintea_bridge.posting_imports')
        and guard.conname = 'posting_imports_destination_scope' and guard.contype = 'c' and guard.convalidated
    ) and not exists (
      select 1 from (values ('posting_reviews'), ('review_postings'), ('posting_receipts'), ('posting_imports'),
        ('linked_overlap_previews')) as required(name)
      left join pg_catalog.pg_class relation on relation.oid = to_regclass('mintea_bridge.' || required.name)
      where relation.oid is null or relation.relkind <> 'r' or not relation.relrowsecurity
        or exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid)
        or exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(name)
          where has_table_privilege(api.name, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            or has_any_column_privilege(api.name, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
    ) as simplefin_posting_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224110000'
    ) and not exists (
      select 1
      from (values ('mintea_credit.reviews'), ('mintea_credit.entries')) as journal(relation)
      left join pg_catalog.pg_class relation on relation.oid = to_regclass(journal.relation)
      where relation.oid is null or relation.relkind <> 'r' or not relation.relrowsecurity
        or exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as reader(role_name)
          where has_schema_privilege(reader.role_name, relation.relnamespace, 'USAGE, CREATE')
            or has_table_privilege(reader.role_name, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, REFERENCES, TRUNCATE, TRIGGER')
            or has_any_column_privilege(reader.role_name, relation.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        )
    ) and exists (
      select 1 from pg_catalog.pg_attribute date_column
      join pg_catalog.pg_attribute revision_column on revision_column.attrelid = date_column.attrelid
      join pg_catalog.pg_attrdef revision_default on revision_default.adrelid = revision_column.attrelid
        and revision_default.adnum = revision_column.attnum
      where date_column.attrelid = to_regclass('mintea_credit.reviews')
        and date_column.attname = 'reviewed_on' and date_column.atttypid = 'date'::regtype and not date_column.attnotnull
        and revision_column.attname = 'revision' and revision_column.atttypid = 'integer'::regtype and revision_column.attnotnull
        and pg_get_expr(revision_default.adbin, revision_default.adrelid) = '1'
        and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = revision_column.attrelid
          and c.contype = 'c' and c.convalidated and pg_get_expr(c.conbin, c.conrelid) = '(revision > 0)')
    ) and not exists (
      select 1 from (values
        ('public.read_credit_journal(uuid)', array['p_viewer'], 'jsonb'::regtype, true, true),
        ('public.set_credit_review(uuid,text,date,boolean)', array['p_viewer','p_bureau','p_expected','p_reviewed'], 'void'::regtype, true, true),
        ('public.set_credit_review_date(uuid,text,date,integer)',
          array['p_viewer','p_bureau','p_reviewed_on','p_expected_revision'], 'void'::regtype, true, true),
        ('mintea_credit.valid_day(uuid)', array['p_viewer'], 'date'::regtype, true, false),
        ('mintea_credit.write_review(uuid,text,date)', array['p_viewer','p_bureau','p_reviewed_on'], 'void'::regtype, false, false)
      ) as journal(signature, argument_names, return_type, definer, exposed)
      left join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(journal.signature)
      where rpc.oid is null or rpc.prokind <> 'f' or rpc.prosecdef <> journal.definer
        or rpc.provolatile <> 'v' or rpc.proretset or rpc.prorettype <> journal.return_type
        or rpc.proargnames is distinct from journal.argument_names or rpc.proargmodes is not null
        or rpc.pronargdefaults <> 0 or rpc.provariadic <> 0
        or ('search_path=""' = any(rpc.proconfig)) is distinct from true
        or has_function_privilege('authenticated', rpc.oid, 'EXECUTE') is distinct from journal.exposed
        or has_function_privilege('anon', rpc.oid, 'EXECUTE') or has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        or exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
    ) and (
      split_part(public.mintea_release_version(), '@', 1) < '${creditSandboxRelease}'
      or (exists (select 1 from supabase_migrations.schema_migrations where version = '${creditSandboxRelease}')
        and exists (
          select 1 from pg_catalog.pg_proc rpc
          where rpc.oid = to_regprocedure('public.inspect_credit_sandbox(uuid)')
            and rpc.prokind = 'f' and rpc.prosecdef and rpc.provolatile = 's'
            and not rpc.proretset and rpc.prorettype = 'jsonb'::regtype
            and rpc.proargnames = array['p_tester'] and rpc.proargmodes is null
            and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and 'search_path=""' = any(rpc.proconfig)
            and rpc.prolang = (select oid from pg_catalog.pg_language where lanname = 'sql')
            and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${creditSandboxDigest}'
            and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
            and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
            and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
            and not exists (select 1 from pg_catalog.pg_proc other
              where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
        ))
    ) and (${creditConsentGuard(migrationDigest)}) as credit_review_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261224120000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225080000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225152000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225161000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225231000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226000500'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226002000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226212000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226225000'
    ) and exists (
      select 1 from pg_catalog.pg_trigger
      where tgrelid = 'public.categories'::regclass and tgname = 'seed_card_credits'
        and tgfoid = to_regprocedure('mintea_statement_import.seed_card_credits()')
        and tgtype = 5 and tgqual is null and tgenabled in ('O', 'A') and not tgisinternal
    ) and exists (
      select 1 from pg_catalog.pg_class receipt
      where receipt.oid = to_regclass('mintea_statement_import.overlap_undo_audiences')
        and receipt.relkind = 'r' and receipt.relrowsecurity
        and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = receipt.oid)
        and not exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as client(role_name)
          where has_table_privilege(client.role_name, receipt.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(client.role_name, receipt.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
        )
    ) and not exists (
      -- Installed clients still use the purchase-only endpoints. The new
      -- endpoints include credits and check who can see an account on Undo.
      select 1 from (values
        ('mintea_statement_import.seed_card_credits()',
          'trigger', false, 'plpgsql', 'v', false, false, '${walletSeedDigest}'),
        ('mintea_statement_import.card_credit_overlap_candidates(uuid,uuid,text,date,date)',
          'record', true, 'sql', 's', false, false, '${creditOverlapDigest}'),
        ('mintea_statement_import.depository_credit_overlap_candidates(uuid,uuid,text,date,date)',
          'record', true, 'sql', 's', false, false, '${depositoryOverlapDigest}'),
        ('mintea_statement_import.transaction_overlap_candidates(uuid,uuid,text,date,date)',
          'record', true, 'sql', 's', false, false, '${transactionOverlapDigest}'),
        ('public.csv_purchase_overlap_candidates(uuid,uuid,text,date,date)',
          'record', true, 'sql', 's', false, false, '${overlapCandidatesDigest}'),
        ('public.csv_purchase_overlap_evidence(date,date,boolean,date,date,boolean)',
          'text', false, 'sql', 'i', false, false, '${overlapEvidenceDigest}'),
        ('public.read_csv_purchase_overlaps(uuid,date,date)',
          'record', true, 'plpgsql', 's', true, true, '${overlapReadDigest}'),
        ('public.hide_reviewed_csv_purchase_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz)',
          'text', false, 'plpgsql', 'v', true, true, '${overlapHideDigest}'),
        ('public.read_csv_transaction_overlaps(uuid,date,date)',
          'record', true, 'plpgsql', 's', true, true, '${transactionReadDigest}'),
        ('public.hide_reviewed_csv_transaction_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz,text,text)',
          'text', false, 'plpgsql', 'v', true, true, '${transactionHideDigest}'),
        ('public.undo_ledger_bulk_change(uuid)',
          'jsonb', false, 'plpgsql', 'v', true, true, '${overlapUndoDigest}'),
        ('mintea_statement_import.undo_ledger_bulk_change_existing(uuid)',
          'jsonb', false, 'plpgsql', 'v', true, false, '${previousUndoDigest}')
      ) as expected(signature, result_type, returns_rows, language, volatility, definer, exposed, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
          and rpc.prorettype = to_regtype(expected.result_type) and rpc.proretset = expected.returns_rows
          and lang.lanname = expected.language and rpc.provolatile::text = expected.volatility
          and rpc.prosecdef = expected.definer and not rpc.proisstrict
          and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and 'search_path=""' = any(rpc.proconfig)
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.exposed
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
      )
    ) and (
      select count(*) = 2 from (values
        ('public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)',
          case when ${adjacentCsvApplied} then '${csvStatementDigest}'
            when ${manualRulesApplied} then '${ruleStatementDigest}'
            when exists (select 1 from supabase_migrations.schema_migrations where version = '20261226113000')
            then '${guardedStatementDigest}' else '${statementDigest}' end),
        ('public.import_reviewed_apple_card(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)',
          case when ${manualRulesApplied} then '${ruleWalletDigest}' else '${walletPaymentDigest}' end)
      ) as expected(signature, digest)
      join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(expected.signature)
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where lang.lanname = 'plpgsql' and not rpc.proisstrict
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and rpc.prokind = 'f' and not rpc.prosecdef and rpc.proretset and rpc.prorettype = 'record'::regtype
        and rpc.provolatile = 'v' and rpc.pronargdefaults = 5 and rpc.provariadic = 0
        and rpc.proargnames = array['p_account_id','p_currency','p_rows','p_format','p_reader_id','p_request_id','p_destination',
          'p_approved_lines','p_reviewed_possible_lines','p_override_lines','p_reviewed_pending_lines','p_previous_request_id',
          'new_lines','exact_match_lines','possible_match_lines','pending_match_lines','pending_match_deadlines','inserted_count','preview_changed','statement_saved']
        and ('search_path=""' = any(rpc.proconfig)) is true
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE') and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
          and other.proname = rpc.proname and other.oid <> rpc.oid)
    ) and exists (
      select 1 from pg_catalog.pg_proc normalizer
      where normalizer.oid = to_regprocedure('mintea_statement_import.payee_key(text)')
        and normalizer.prokind = 'f' and normalizer.provolatile = 'i' and normalizer.proisstrict
        and normalizer.prorettype = 'text'::regtype and not normalizer.proretset and not normalizer.prosecdef
        and normalizer.pronargdefaults = 0 and normalizer.provariadic = 0
        and ('search_path=""' = any(normalizer.proconfig)) is true
        and has_function_privilege('authenticated', normalizer.oid, 'EXECUTE')
        and not has_function_privilege('anon', normalizer.oid, 'EXECUTE')
        and not has_function_privilege('service_role', normalizer.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = normalizer.pronamespace
          and other.proname = normalizer.proname and other.oid <> normalizer.oid)
    ) and exists (
      select 1 from pg_catalog.pg_class relation
      where relation.oid = to_regclass('mintea_statement_import.receipts') and relation.relkind = 'r' and relation.relrowsecurity
        and has_schema_privilege('authenticated', relation.relnamespace, 'USAGE')
        and not has_schema_privilege('authenticated', relation.relnamespace, 'CREATE')
        and has_table_privilege('authenticated', relation.oid, 'SELECT') and has_table_privilege('authenticated', relation.oid, 'INSERT')
        and not has_table_privilege('authenticated', relation.oid, 'UPDATE, DELETE, TRUNCATE')
        and not has_any_column_privilege('authenticated', relation.oid, 'UPDATE')
        and not exists (select 1 from (values ('anon'), ('service_role')) as role(name)
          where has_schema_privilege(role.name, relation.relnamespace, 'USAGE, CREATE')
            or has_table_privilege(role.name, relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
            or has_any_column_privilege(role.name, relation.oid, 'SELECT, INSERT, UPDATE'))
        and exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid
          and policy.polname = 'statement_receipts_reader' and policy.polcmd = 'r')
        and exists (select 1 from pg_catalog.pg_policy policy where policy.polrelid = relation.oid
          and policy.polname = 'statement_receipts_insert' and policy.polcmd = 'a')
    ) as statement_import_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225235000'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261226083000'
    ) and 3 = (
      select count(*) from (values
        ('public.save_reviewed_final_bill_charge(uuid,uuid,uuid,timestamptz,date,text,bigint,text,date,uuid)',
          array['p_household_id','p_request_id','p_subscription_id','p_plan_revision','p_cancellation_date',
            'p_name','p_amount_cents','p_currency','p_due_date','p_account_id'], 'v', 'uuid'::regtype, '${finalChargeDigest}'),
        ('public.read_reviewed_final_bill_charge(uuid,uuid,timestamptz,date)',
          array['p_household_id','p_subscription_id','p_plan_revision','p_cancellation_date'], 's', 'uuid'::regtype, '${finalChargeReadDigest}'),
        ('public.check_reviewed_final_bill_charge_request(uuid,uuid)',
          array['p_household_id','p_request_id'], 'v', 'text'::regtype, '${finalChargeRequestDigest}')
      ) as required(signature, argument_names, volatility, result_type, digest)
      join pg_catalog.pg_proc rpc on rpc.oid = to_regprocedure(required.signature)
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile::text = required.volatility
        and rpc.prosecdef and not rpc.proretset and not rpc.proisstrict
        and rpc.prorettype = required.result_type
        and rpc.proargnames = required.argument_names
        and rpc.proargmodes is null and rpc.pronargdefaults = 0 and rpc.provariadic = 0
        and rpc.proconfig = array['search_path=""']
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
          and other.proname = rpc.proname and other.oid <> rpc.oid)
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = required.digest
    ) and exists (
      select 1 from pg_catalog.pg_proc guard
      join pg_catalog.pg_language lang on lang.oid = guard.prolang
      where guard.oid = to_regprocedure('public.lock_ledger_bulk_scope()')
        and lang.lanname = 'plpgsql' and guard.prokind = 'f' and guard.provolatile = 'v'
        and not guard.prosecdef and guard.proretset and not guard.proisstrict
        and guard.prorettype = 'record'::regtype and guard.proconfig = array['search_path=""']
        and guard.proargnames = array['household_id','membership_token']
        and guard.proargmodes = '{t,t}'::"char"[]
        and guard.proallargtypes::regtype[] = array['uuid','uuid']::regtype[]
        and not has_function_privilege('authenticated', guard.oid, 'EXECUTE')
        and not has_function_privilege('anon', guard.oid, 'EXECUTE')
        and encode(sha256(convert_to(replace(guard.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') =
          '${migrationDigest('20261221014800_restore_ledger_undo_side_effects.sql', 'lock_ledger_bulk_scope')}'
    ) and exists (
      select 1 from pg_catalog.pg_proc member
      join pg_catalog.pg_language lang on lang.oid = member.prolang
      where member.oid = to_regprocedure('public.family_bill_member(uuid)')
        and lang.lanname = 'sql' and member.prokind = 'f' and member.provolatile = 's'
        and not member.prosecdef and member.proretset and not member.proisstrict
        and member.prorettype = 'record'::regtype and member.proconfig = array['search_path=""']
        and member.proargnames = array['p_household_id','user_id','membership_token','role','timezone']
        and member.proargmodes = '{i,t,t,t,t}'::"char"[]
        and member.proallargtypes::regtype[] = array['uuid','uuid','uuid','text','text']::regtype[]
        and member.pronargdefaults = 0 and member.provariadic = 0
        and not has_function_privilege('authenticated', member.oid, 'EXECUTE')
        and not has_function_privilege('anon', member.oid, 'EXECUTE')
        and not has_function_privilege('service_role', member.oid, 'EXECUTE')
        and encode(sha256(convert_to(replace(member.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${billMemberDigest}'
    ) and exists (
      select 1 from pg_catalog.pg_class receipt
      where receipt.oid = to_regclass('public.reviewed_final_bill_charge_requests')
        and receipt.relkind = 'r' and receipt.relrowsecurity
        and exists (
          select 1 from pg_catalog.pg_policy gate
          where gate.polrelid = receipt.oid and gate.polname = 'financial_mfa_gate'
            and gate.polcmd = '*' and not gate.polpermissive and gate.polroles = array['authenticated'::regrole::oid]
            and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
              ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
              in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
            and regexp_replace(replace(pg_get_expr(gate.polwithcheck, gate.polrelid),
              ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
              in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
        )
        and not exists (select 1 from pg_catalog.pg_policy policy
          where policy.polrelid = receipt.oid and policy.polname <> 'financial_mfa_gate')
        and not exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(role_name)
          where pg_has_role(api.role_name, receipt.relowner, 'USAGE')
            or has_table_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            or has_any_column_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        )
        and exists (
          select 1 from pg_catalog.pg_index idx
          where idx.indrelid = receipt.oid and idx.indisunique and idx.indisvalid and idx.indisready
            and idx.indnkeyatts = 2 and idx.indnatts = 2
            and pg_get_indexdef(idx.indexrelid, 1, true) = 'subscription_id'
            and pg_get_indexdef(idx.indexrelid, 2, true) = 'cancellation_date'
            and regexp_replace(pg_get_expr(idx.indpred, idx.indrelid), '[[:space:]()]', '', 'g') = 'bill_idISNOTNULL'
        )
    ) and exists (
      select 1 from pg_catalog.pg_attribute column_def
      where column_def.attrelid = to_regclass('public.recurring_bill_plans')
        and column_def.attname = 'final_charge_on_or_after' and not column_def.attisdropped
        and column_def.atttypid = 'date'::regtype and not column_def.attnotnull and not column_def.atthasdef
    ) and 3 = (
      -- The lookup can be correct while ordinary edits or calendar moves bypass the cutoff.
      select count(*) from (values
        ('public.recurring_bill_plans', 'recurring_bill_final_charge_guard',
          'public.guard_reviewed_final_bill_charge()', 23, true,
          array['final_charge_on_or_after','cadence','classification','anchor_date','card_account_id'],
          null, '${migrationDigest(finalChargeReadMigration, 'guard_reviewed_final_bill_charge')}'),
        ('public.reviewed_final_bill_charge_requests', 'reviewed_final_bill_charge_cutoff',
          'public.record_final_bill_charge_cutoff()', 5, false, array[]::text[],
          'BILL_ID', '${migrationDigest(finalChargeReadMigration, 'record_final_bill_charge_cutoff')}'),
        ('public.recurring_bill_occurrences', 'recurring_bill_final_charge_move_guard',
          'public.guard_reviewed_final_bill_move()', 23, false, array['bill_id','moved_date'],
          'MOVED_DATE', '${migrationDigest(finalChargeReadMigration, 'guard_reviewed_final_bill_move')}')
      ) as expected(relation, name, handler, kind, definer, watched, required_column, digest)
      join pg_catalog.pg_trigger tr on tr.tgrelid = to_regclass(expected.relation) and tr.tgname = expected.name
        and tr.tgfoid = to_regprocedure(expected.handler)
      join pg_catalog.pg_proc fn on fn.oid = tr.tgfoid
      join pg_catalog.pg_language lang on lang.oid = fn.prolang
      where tr.tgenabled in ('O', 'A') and tr.tgtype = expected.kind and not tr.tgisinternal and tr.tgnargs = 0
        and array(
          select att.attname::text from unnest(tr.tgattr) with ordinality cols(num, ordinal)
          join pg_catalog.pg_attribute att on att.attrelid = tr.tgrelid and att.attnum = cols.num and not att.attisdropped
          order by cols.ordinal
        ) = expected.watched
        and case when expected.required_column is null then tr.tgqual is null
          else tr.tgqual is not null and position(
            'WHENNEW.' || expected.required_column || 'ISNOTNULLEXECUTEFUNCTION' in
            regexp_replace(upper(pg_get_triggerdef(tr.oid)), '[[:space:]()]', '', 'g')
          ) > 0 end
        and lang.lanname = 'plpgsql' and fn.prokind = 'f' and fn.provolatile = 'v'
        and fn.prosecdef = expected.definer and fn.prorettype = 'trigger'::regtype
        and not fn.proretset and not fn.proisstrict and fn.proconfig = array['search_path=""']
        and not has_function_privilege('authenticated', fn.oid, 'EXECUTE')
        and not has_function_privilege('anon', fn.oid, 'EXECUTE')
        and not has_function_privilege('service_role', fn.oid, 'EXECUTE')
        and encode(sha256(convert_to(replace(fn.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
    ) as final_bill_charge_guard,
    (${plaidExchangeGuard(migrationDigest)}) as plaid_exchange_guard,
    (${plaidPilotGuard(migrationDigest)} and ${connectPlaidRetirementGuard(migrationDigest)}) as plaid_pilot_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225081500'
    ) and exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure('public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean)')
        and lang.lanname = 'sql' and rpc.prokind = 'f' and rpc.provolatile = 's'
        and not rpc.prosecdef and not rpc.proretset and not rpc.proisstrict
        and rpc.prorettype = 'jsonb'::regtype
        and rpc.proargnames = array['p_reader_id','p_household_id','p_account_id','p_expected_updated_at','p_is_asset']
        and rpc.proargmodes is null and rpc.pronargdefaults = 0 and rpc.provariadic = 0
        and rpc.proconfig = array['search_path=""']
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
          and other.proname = rpc.proname and other.oid <> rpc.oid)
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${balanceHistoryExportDigest}'
    ) and not exists (
      select 1 from pg_catalog.pg_roles role where role.rolname = 'authenticated' and (role.rolsuper or role.rolbypassrls)
    ) and not exists (
      select 1 from (values
        ('public.profiles', 'profiles_read', 'r', '((id=(SELECTauth.uid()))OR(household_idIN(SELECTcurrent_household_ids())))'),
        ('public.accounts', 'accounts_read', 'r', '((household_idIN(SELECTcurrent_household_ids()))AND((visibility=''family''::text)OR(owner_user_id=(SELECTauth.uid()))))'),
        ('public.account_balances', 'account_balances_rw', '*', '(account_idIN(SELECTcurrent_visible_account_ids()))')
      ) as expected(table_name, policy_name, command, predicate)
      where not exists (
        select 1 from pg_catalog.pg_class relation where relation.oid = to_regclass(expected.table_name)
          and relation.relkind = 'r' and relation.relrowsecurity
          and not pg_has_role('authenticated', relation.relowner, 'USAGE')
          and exists (
            select 1 from pg_catalog.pg_policy policy
            where policy.polrelid = relation.oid and policy.polname = expected.policy_name and policy.polcmd::text = expected.command
              and policy.polpermissive and policy.polroles = array['authenticated'::regrole::oid]
              and regexp_replace(replace(regexp_replace(pg_get_expr(policy.polqual, policy.polrelid),
                ' AS (uid|current_household_ids|current_visible_account_ids)', '', 'g'), 'public.', ''),
                '[[:space:]]', '', 'g') = expected.predicate
          )
          and exists (
            select 1 from pg_catalog.pg_policy gate where gate.polrelid = relation.oid and gate.polname = 'financial_mfa_gate'
              and gate.polcmd = '*' and not gate.polpermissive and 'authenticated'::regrole::oid = any(gate.polroles)
              and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
                ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
                in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
          )
          and not exists (
            select 1 from pg_catalog.pg_policy other
            where other.polrelid = relation.oid and other.polname <> expected.policy_name
              and other.polpermissive and other.polcmd in ('r', '*')
              and exists (select 1 from unnest(other.polroles) recipient(role_id)
                where case when recipient.role_id = 0 then true else pg_has_role('authenticated', recipient.role_id, 'USAGE') end)
          )
      )
    ) and not exists (
      select 1 from (values
        ('public.profiles', 'id', 'uuid'::regtype, true, -1),
        ('public.profiles', 'household_id', 'uuid'::regtype, true, -1),
        ('public.accounts', 'id', 'uuid'::regtype, true, -1),
        ('public.accounts', 'household_id', 'uuid'::regtype, true, -1),
        ('public.accounts', 'updated_at', 'timestamptz'::regtype, true, -1),
        ('public.accounts', 'is_asset', 'boolean'::regtype, true, -1),
        ('public.accounts', 'deleted_at', 'timestamptz'::regtype, false, -1),
        ('public.accounts', 'merged_into_account_id', 'uuid'::regtype, false, -1),
        ('public.account_balances', 'account_id', 'uuid'::regtype, true, -1),
        ('public.account_balances', 'household_id', 'uuid'::regtype, true, -1),
        ('public.account_balances', 'date', 'date'::regtype, true, -1),
        ('public.account_balances', 'balance_cents', 'bigint'::regtype, true, -1),
        ('public.account_balances', 'balance_currency', 'bpchar'::regtype, false, 7)
      ) as expected(table_name, column_name, data_type, required, type_modifier)
      where not exists (
        select 1 from pg_catalog.pg_attribute attribute
        where attribute.attrelid = to_regclass(expected.table_name) and attribute.attname = expected.column_name
          and not attribute.attisdropped and attribute.atttypid = expected.data_type
          and attribute.attnotnull = expected.required and attribute.atttypmod = expected.type_modifier
          and has_column_privilege('authenticated', attribute.attrelid, attribute.attnum, 'SELECT')
      )
    ) and exists (
      select 1 from pg_catalog.pg_trigger stamp
      where stamp.tgrelid = to_regclass('public.account_balances') and stamp.tgname = 'account_balances_stamp_currency'
        and stamp.tgfoid = to_regprocedure('public.stamp_balance_currency()') and stamp.tgenabled in ('O', 'A')
    ) as balance_history_export_guard,
    (${balanceCoverageGuard(migrationDigest)}) as balance_coverage_guard,
    (${plaidBalanceCostGuard(migrationDigest)}) as plaid_balance_cost_guard,
    (${propertyEstimateGuard(migrationDigest)}) as property_estimate_guard,
    (${transactionMoveGuard(migrationDigest)}) as transaction_move_check_guard,
    exists (select 1 from supabase_migrations.schema_migrations where version = '20261226011000')
    and not exists (
      select 1 from (values
        ('public.automated_savings_review_queue()', 'sql', 'record'::regtype, true,
          array['occurrence_id','due_on','status','verified_provider_id','operator_review_required','next_check_at'],
          array['t','t','t','t','t','t']::"char"[],
          array['uuid','date','text','boolean','boolean','timestamptz']::regtype[], '${savingsReviewQueueDigest}'),
        ('public.automated_savings_review_queue_page(uuid,text)', 'plpgsql', 'jsonb'::regtype, false,
          array['p_after_id','p_snapshot'], null, null, '${savingsReviewPageDigest}')
      ) as expected(signature, language, result_type, returns_rows, names, modes, output_types, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
          and rpc.proargnames = expected.names and rpc.proargmodes is not distinct from expected.modes
          and rpc.proallargtypes[rpc.pronargs + 1:]::regtype[] is not distinct from expected.output_types
          and rpc.pronargdefaults = 0 and rpc.provariadic = 0
          and rpc.prorettype = expected.result_type and rpc.proretset = expected.returns_rows
          and rpc.prosecdef and not rpc.proisstrict and not rpc.proleakproof
          and rpc.provolatile = 's' and rpc.proparallel = 'u'
          and rpc.proconfig = array['search_path=""'] and lang.lanname = expected.language
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
          and not exists (
            select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
            where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
              and (acl.grantee <> 'service_role'::regrole::oid or acl.is_grantable)
          )
          and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
            and other.proname = rpc.proname and other.oid <> rpc.oid)
      )
    ) as savings_recovery_queue_guard,
    exists (select 1 from supabase_migrations.schema_migrations where version = '20261227004500')
    and exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure('public.record_automated_savings_observation(uuid,uuid,text,text,boolean,boolean)')
        and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile = 'v'
        and rpc.prosecdef and not rpc.proisstrict and not rpc.proretset and rpc.prorettype = 'boolean'::regtype
        and rpc.proargnames = array['p_id','p_lease','p_status','p_transfer_id','p_requires_review','p_linked_credit_seen']
        and rpc.pronargdefaults = 0 and rpc.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${savingsReturnCheckDigest}'
        and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
    ) and (split_part(public.mintea_release_version(), '@', 1) < '${legacySavingsReturnRelease}' or
      exists (select 1 from supabase_migrations.schema_migrations where version = '${legacySavingsReturnRelease}')
    ) as savings_return_check_guard,
    exists (select 1 from supabase_migrations.schema_migrations where version = '20261226101000')
    and not exists (
      select 1 from (values
        ('public.read_automated_savings(uuid,uuid,date,uuid)', true, '${savingsReadDigests[0]}'),
        ('public.read_automated_savings_v2(uuid,uuid,date,uuid)', false, '${savingsReadDigests[1]}'),
        ('public.read_automated_savings_v1(uuid,uuid,date,uuid)', false, '${savingsReadDigests[2]}')
      ) as expected(signature, owner_read, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc
        join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature)
          and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.provolatile = 's'
          and rpc.prosecdef and not rpc.proretset and not rpc.proisstrict
          and rpc.prorettype = 'jsonb'::regtype and rpc.proconfig = array['search_path=""']
          and rpc.proargnames = array['p_household_id','p_goal_id','p_before_on','p_before_id']
          and rpc.proargmodes is null and rpc.pronargdefaults = 2 and rpc.provariadic = 0
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.owner_read
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not exists (
            select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
            where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
              and (not expected.owner_read or acl.grantee <> 'authenticated'::regrole::oid or acl.is_grantable)
          )
          and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
            and other.proname = rpc.proname and other.oid <> rpc.oid)
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
      )
    ) and exists (
      select 1 from pg_catalog.pg_index idx
      where idx.indexrelid = to_regclass('public.automated_savings_occurrences_unresolved_idx')
        and idx.indrelid = to_regclass('public.automated_savings_occurrences') and idx.indisvalid and idx.indisready
    ) as savings_attention_guard,
    exists (select 1 from supabase_migrations.schema_migrations where version = '20261226013500')
    and not exists (
      select 1 from (values
        ('public.get_visible_bank_connections_with_environment()', 'sql',
          array[]::text[],
          array['id','household_id','owner_user_id','plaid_institution_id','institution_name','institution_logo','plaid_phone_number',
            'status','error_code','error_message','last_synced_at','last_balance_refreshed_at','consent_expires_at','plaid_environment'],
          array['uuid','uuid','uuid','text','text','text','text','public.plaid_item_status','text','text','timestamptz','timestamptz','timestamptz','text']::regtype[],
          '${connectionEnvironmentDigest}'),
        ('public.account_merge_preview(uuid,uuid)', 'plpgsql',
          array['p_source_account_id','p_destination_account_id'],
          array['source_transaction_count','overlapping_transaction_count','transaction_count_to_move',
            'source_balance_count','balance_dates_to_copy','source_item_will_be_empty'],
          array['bigint','bigint','bigint','bigint','bigint','boolean']::regtype[], '${accountMergePreviewDigest}')
      ) as expected(signature, language, inputs, outputs, output_types, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc rpc join pg_catalog.pg_language lang on lang.oid = rpc.prolang
        where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
          and rpc.proargnames = expected.inputs || expected.outputs
          and rpc.proargmodes = array_fill('i'::"char", array[cardinality(expected.inputs)])
            || array_fill('t'::"char", array[cardinality(expected.outputs)])
          and rpc.proallargtypes[rpc.pronargs + 1:]::regtype[] = expected.output_types
          and rpc.pronargdefaults = 0 and rpc.provariadic = 0
          and rpc.proretset and rpc.prorettype = 'record'::regtype
          and rpc.prosecdef and not rpc.proisstrict and not rpc.proleakproof
          and rpc.provolatile = 's' and rpc.proparallel = 'u'
          and rpc.proconfig = array['search_path=""'] and lang.lanname = expected.language
          and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
          and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
          and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
          and not exists (
            select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
            where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
              and (acl.grantee <> 'authenticated'::regrole::oid or acl.is_grantable)
          )
          and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
            and other.proname = rpc.proname and other.oid <> rpc.oid)
      )
    ) as plaid_merge_environment_guard,
    (${serviceConsentGuard(migrationDigest)}) as service_consent_guard,
    (${subscriptionRateReviewGuard(migrationDigest)}) as subscription_rate_review_guard,
    exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261221012610'
    ) and exists (
      select 1 from supabase_migrations.schema_migrations where version = '20261225165000'
    ) and exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure('public.reserve_transaction_receipt_upload_v2(uuid,uuid,uuid,text,integer,uuid,text)')
        and lang.lanname = 'plpgsql' and rpc.prokind = 'f' and rpc.prosecdef and rpc.proretset
        and rpc.prorettype = 'record'::regtype and rpc.provolatile = 'v' and rpc.proparallel = 'u'
        and not rpc.proisstrict and not rpc.proleakproof and rpc.pronargdefaults = 0 and rpc.provariadic = 0
        and rpc.proargnames = array['p_user_id','p_household_id','p_transaction_id','p_content_type',
          'p_size_bytes','p_upload_request_id','p_sha256','receipt_id','phase']
        and rpc.proallargtypes::regtype[] = array['uuid','uuid','uuid','text','integer','uuid','text','uuid','text']::regtype[]
        and rpc.proargmodes = array['i','i','i','i','i','i','i','t','t']::pg_catalog."char"[]
        and rpc.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${receiptUploadDigest}'
        and has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
          where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
            and (acl.grantee <> 'service_role'::regrole::oid or acl.is_grantable)
        )
        and not exists (select 1 from pg_catalog.pg_proc other where other.pronamespace = rpc.pronamespace
          and other.proname = rpc.proname and other.oid <> rpc.oid)
    ) and exists (
      select 1 from pg_catalog.pg_trigger retirement
      join pg_catalog.pg_proc fn on fn.oid = retirement.tgfoid
      join pg_catalog.pg_language lang on lang.oid = fn.prolang
      where retirement.tgrelid = to_regclass('public.transaction_receipts')
        and retirement.tgname = 'transaction_receipts_retire_upload_request'
        and retirement.tgenabled in ('O', 'A') and not retirement.tgisinternal
        and retirement.tgtype = 9 and retirement.tgnargs = 0
        and split_part(pg_get_triggerdef(retirement.oid, true), ' EXECUTE FUNCTION ', 1)
          ~ ' WHEN [(]old[.]upload_request_id IS NOT NULL[)]$'
        and fn.oid = to_regprocedure('public.retire_receipt_upload_request()')
        and fn.prokind = 'f' and fn.prosecdef and fn.prorettype = 'trigger'::regtype and not fn.proretset
        and lang.lanname = 'plpgsql' and fn.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(fn.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${receiptRetirementDigest}'
    ) as receipt_upload_guard
  from (select case when ${manualCaptureSkipApplied} then '${skipRulesCaptureRpc}' else '${previousCaptureRpc}' end) as capture(rpc)
`;

// Also used by the manual preflight. Keep all writes and worker changes in
// deployBackend, after the linked project has passed these checks.
export function checkBackendTarget(run, log) {
  run(['link', '--project-ref', project.projectRef, '--yes']);
  const plan = checkMigrationHistory(run, log);
  pushMigrations(run, plan, true);
  const state = readUpgradeState(run);
  if (state.populated !== (plan.count > 0)) throw new DeploymentError('Unexpected migration history for the linked account schema.');
  // The deployment marker predates the migration which removes the legacy
  // write hold. A restored marker alone cannot establish a safe cutover.
  if (state.upgraded !== (plan.latest >= '20261221046000')) {
    throw new DeploymentError('Unexpected migration history for the deployment marker.');
  }
  const needsHold = state.populated && plan.latest < '20261221047000';
  const published = state.upgraded && hasPublishedRevision(run);
  if (needsHold && published) throw new DeploymentError('Unexpected migration history for the published account schema.');
  return { ...state, plan, needsHold, published };
}

export async function deployBackend({ run = cli, check = checkRegions, wait = delay, checkMain = checkCurrentMain, request = fetch, env = process.env } = {}) {
  const revision = releaseRevision(env);
  // GitHub carries workflow inputs forward when rerunning the same dispatch.
  const recoveryRevision = (env.GITHUB_RUN_ATTEMPT ?? '1') === '1' ? env.MINTEA_RECOVERY_REVISION : undefined;
  const deferredRevision = env.MINTEA_BACKUP_DEFERRED_REVISION;
  if (deferredRevision) {
    if (env.MINTEA_RECOVERY_REVISION) {
      throw new DeploymentError('Select only one recovery decision for this upgrade.');
    }
    if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_RUN_ATTEMPT !== '1' ||
        env.GITHUB_REF_PROTECTED !== 'true' || env.GITHUB_REF_TYPE !== 'branch' || env.GITHUB_REF !== 'refs/heads/main' ||
        !env.GITHUB_REPOSITORY_OWNER || env.GITHUB_ACTOR !== env.GITHUB_REPOSITORY_OWNER ||
        env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_REPOSITORY_OWNER ||
        !/^[0-9a-f]{40}$/.test(revision) || env.GITHUB_SHA !== revision || deferredRevision !== revision) {
      throw new DeploymentError('Deferring a backup requires a fresh owner dispatch for the exact protected main revision.');
    }
  }
  if (recoveryRevision && recoveryRevision !== revision) {
    throw new DeploymentError('The recovery check must refer to this exact main revision.');
  }
  const expected = release + '@' + revision;
  const deploy = ['functions', 'deploy', '--project-ref', project.projectRef, '--use-api'];
  const state = checkBackendTarget(run);
  // A migration creates the deployment table before worker verification.
  // Only a recorded publication permits an unattended rollout on populated data.
  const drainLegacy = state.populated && !state.published;
  if (deferredRevision && !drainLegacy) {
    throw new DeploymentError('Backup deferral is limited to an unpublished populated database.');
  }
  if (drainLegacy && recoveryRevision !== revision && !deferredRevision) {
    const title = state.needsHold ? 'Initial upgrade deferred' : 'Unpublished deployment deferred';
    console.log(`::notice title=${title}::Preflight passed. Review recovery and start a new owner dispatch for the current main revision. This run completed read-only checks.`);
    return false;
  }
  if (deferredRevision) {
    console.log('::warning title=Backup deferred by owner::No verified recovery point was asserted. Data loss may be irreversible.');
  }
  // Never send the deployment token to Auth. Validate the public client
  // target before reading any settings, including on an initial upgrade.
  const requireSignupHold = async (checkHold) => {
    try {
      checkProductionClientTarget(env);
      if (await checkHold(request, env.EXPO_PUBLIC_SUPABASE_ANON_KEY)) return;
    } catch {
      // A failed request is inconclusive. Do not surface raw errors.
    }
    throw new DeploymentError('Could not verify the signup pause and existing email access. Check the public client settings and Auth configuration.');
  };
  await requireSignupHold(upstreamSignupHeld);
  // Invalidate the public deployment before maintenance. Retrying an
  // interrupted drain pauses the same workers for a full lifetime again.
  if (state.upgraded) {
    await checkMain();
    invalidateRevision(run);
  }
  const exchange = state.upgraded && !state.exchange_fenced;
  // Finish any unscoped reads before holding legacy production connections.
  // Pre-reconciliation webhooks could acknowledge a withdrawal without recording it.
  // Drain bank readers and the authorization flow together. A pre-consent
  // property worker may still have a reservation under a legacy timestamp.
  const bankPermissions = state.populated && state.plan.latest < plaidCutoverRelease;
  const currentBalances = (drainLegacy || bankPermissions) && state.plan.latest >= connectBalanceRelease;
  const propertyEstimates = state.populated && state.plan.latest < monthlyConsentRelease;
  // Let already authorized requests finish before the shared usage snapshot.
  // Both optional and essential Family notices use this same worker.
  const mailCapacity = state.populated && state.plan.latest < capacityRelease;
  // Complete old prepare calls before copying pending receipt bindings.
  // A call waiting inside the previous function can otherwise write to
  // the old digest array after the new registry has taken its snapshot.
  const pendingReceipts = state.populated && state.plan.latest < bindingRelease;
  const pausedWorkers = [...new Set([
    ...(drainLegacy ? legacyFunctions : exchange ? bankCutoverFunctions : []),
    ...(bankPermissions ? ['plaid-link-token', 'plaid-exchange', 'plaid-sync', 'plaid-webhook'] : []),
    ...(currentBalances ? ['connect-balance'] : []),
    ...(propertyEstimates ? ['property-value'] : []),
    ...(mailCapacity ? ['notification-dispatch'] : []),
    ...(pendingReceipts ? ['delete-account'] : []),
    ...launchCutoverWorkers(state),
    ...statementCutoverWorkers(state),
  ])];
  if (pausedWorkers.length > 0) {
    await checkMain();
    console.log(drainLegacy ? 'Pausing all legacy Edge handlers before an unpublished account rollout.'
      : `Pausing ${pausedWorkers.join(', ')} before applying the cutover migrations.`);
    deployWorkers(run, deploy, null, pausedWorkers);
    const paused = () => check(pausedWorkers, maintenanceRelease);
    await waitForRelease(paused, 9, wait);
    console.log('Waiting for old Edge requests to finish.');
    await wait(drainMs);
    if (!await paused()) throw new DeploymentError('A legacy Edge handler changed during the drain. This attempt did not apply any migrations.');
    await requireSignupHold(upstreamSignupHeld);
  }
  // Recheck the plan after the drain and before installing the write hold.
  const current = checkMigrationHistory(run);
  if (current.legacy !== state.plan.legacy || current.count !== state.plan.count) {
    throw new DeploymentError('The migration history changed after the dry run. Recheck the deployment.');
  }
  await checkMain();
  if (state.needsHold) {
    run(['db', 'query', '--linked', '--file', 'scripts/release/hold-writes.sql']);
    await checkMain();
  }
  pushMigrations(run, current, false);
  const applied = checkMigrationHistory(run);
  if (!applied.complete || applied.legacy !== current.legacy) {
    throw new DeploymentError('The migration history did not reach the expected release.');
  }
  const migrated = readUpgradeState(run);
  if (!migrated.upgraded || !migrated.exchange_fenced) throw new DeploymentError('The release migration did not finish.');
  const schema = linkedQueryRows(run, releasedSchemaSql);
  if (schema.length !== 1 || schema[0]?.contract !== release || schema[0]?.released !== true
      || schema[0]?.bill_guard !== true || schema[0]?.deletion_guard !== true || schema[0]?.capture_guard !== true) {
    throw new DeploymentError('The expected Mintea schema was not released. Keep the current workers in place.');
  }
  if (schema[0].statement_text_guard !== true) {
    throw new DeploymentError('Could not verify the statement text storage check. Keep the current workers in place.');
  }
  if (schema[0].ledger_label_guard !== true) {
    throw new DeploymentError('Could not verify the ledger label functions. Keep the current workers in place.');
  }
  if (schema[0].distribution_guard !== true) {
    throw new DeploymentError('Could not verify the distribution check. Keep the current workers in place.');
  }
  if (schema[0].registration_budget_guard !== true) {
    throw new DeploymentError('Could not verify the registration allowance and status permissions. Keep the current workers in place.');
  }
  if (schema[0].receipt_budget_guard !== true) {
    throw new DeploymentError('Could not verify the receipt storage allowance and reservation guards. Keep the current workers in place.');
  }
  if (schema[0].deletion_recovery_guard !== true) {
    throw new DeploymentError('Could not verify interrupted account deletion recovery. Keep the current workers in place.');
  }
  if (schema[0].savings_guard !== true) {
    throw new DeploymentError('Could not verify the savings contribution migrations and RPCs. Keep the current workers in place.');
  }
  if (schema[0].savings_plan_guard !== true) {
    throw new DeploymentError('Could not verify the savings contribution plan migration, RPC protections, and journal access. Keep the current workers in place.');
  }
  if (schema[0].savings_goal_scope_guard !== true) {
    throw new DeploymentError('Could not verify the scoped savings goal migration and RPC protections. Keep the current workers in place.');
  }
  if (schema[0].csv_guard !== true) {
    throw new DeploymentError('Could not verify the CSV import migration and RPCs. Keep the current workers in place.');
  }
  if (schema[0].transaction_edit_guard !== true) {
    throw new DeploymentError('Could not verify the transaction editing migration and RPCs. Keep the current workers in place.');
  }
  if (schema[0].private_goal_correction_guard !== true) {
    throw new DeploymentError('Could not verify the private savings correction migration and RPCs. Keep the current workers in place.');
  }
  if (schema[0].private_bill_payment_guard !== true) {
    throw new DeploymentError('Could not verify the private bill payment migration, storage and RPCs. Keep the current workers in place.');
  }
  if (schema[0].chronological_activity_guard !== true) {
    throw new DeploymentError('Could not verify the chronological Activity migration and RPCs. Keep the current workers in place.');
  }
  if (schema[0].activity_search_guard !== true) {
    throw new DeploymentError('Could not verify the Activity search migration and matcher. Keep the current workers in place.');
  }
  if (schema[0].private_bridge_guard !== true) {
    throw new DeploymentError('Could not verify the private SimpleFIN storage and RPC. Keep the current workers in place.');
  }
  if (schema[0].simplefin_posting_guard !== true) {
    throw new DeploymentError('Could not verify the SimpleFIN review and posting receipts. Keep the current workers in place.');
  }
  if (schema[0].credit_review_guard !== true) {
    throw new DeploymentError('Could not verify the private credit review dates and RPCs. Check credit consent and keep the current workers in place.');
  }
  if (schema[0].statement_import_guard !== true) {
    throw new DeploymentError('Could not verify the reviewed bank statement RPC and receipts. Keep the current workers in place.');
  }
  if (schema[0].manual_account_rule_guard !== true) {
    throw new DeploymentError('Could not verify private manual account rules, permissions and capture. Keep the current workers in place.');
  }
  if (schema[0].final_bill_charge_guard !== true) {
    throw new DeploymentError('Could not verify the final bill charge RPC and private receipts. Keep the current workers in place.');
  }
  if (schema[0].plaid_exchange_guard !== true) {
    throw new DeploymentError('Could not verify the bank authorization migration, worker access and cleanup controls. Keep maintenance in place.');
  }
  if (schema[0].plaid_pilot_guard !== true) {
    throw new DeploymentError('Could not verify the production Plaid connection limits and private receipts. Keep the current workers in place.');
  }
  if (schema[0].balance_history_export_guard !== true) {
    throw new DeploymentError('Could not verify the balance history export migration and its reader scope. Keep the current workers in place.');
  }
  if (schema[0].balance_coverage_guard !== true) {
    throw new DeploymentError('Could not verify the Plaid balance coverage migration and observation receipts. Keep the current workers in place.');
  }
  if (schema[0].deletion_receipt_guard !== true) {
    throw new DeploymentError('Could not verify account deletion receipts and status permissions. Keep the current workers in place.');
  }
  if (schema[0].family_visibility_guard !== true) {
    throw new DeploymentError('Could not verify Family account sharing previews and reader checks. Keep the current workers in place.');
  }
  if (schema[0].family_role_guard !== true) {
    throw new DeploymentError('Could not verify Family role changes and owner authority. Keep the current workers in place.');
  }
  if (schema[0].access_notice_guard !== true) {
    throw new DeploymentError('Could not verify Family access notifications and scheduler permissions. Keep the current workers in place.');
  }
  if (schema[0].notification_email_guard !== true) {
    throw new DeploymentError('Could not verify alert email limits and unsubscribe permissions. Keep dispatch paused.');
  }
  if (schema[0].connect_billing_guard !== true) {
    throw new DeploymentError('The Connect billing contract is not installed or has changed.');
  }
  if (schema[0].connect_balance_guard !== true) {
    throw new DeploymentError('The Connect current balance contract is not installed or has changed.');
  }
  if (schema[0].plaid_balance_cost_guard !== true) {
    throw new DeploymentError('Could not verify the production Plaid balance limits and private usage records. Keep the current workers in place.');
  }
  if (schema[0].property_estimate_guard !== true) {
    throw new DeploymentError('Could not verify the property estimate limits and private usage records. Keep the current workers in place.');
  }
  if (schema[0].transaction_move_check_guard !== true) {
    throw new DeploymentError('Could not verify the transaction move recovery migrations and RPCs. Keep the current workers in place.');
  }
  if (schema[0].savings_recovery_queue_guard !== true) {
    throw new DeploymentError('Could not verify the service-only Sandbox savings recovery queue. Keep the current workers in place.');
  }
  if (schema[0].savings_return_check_guard !== true) {
    throw new DeploymentError('Could not verify the final Sandbox savings return check. Keep the current workers in place.');
  }
  if (schema[0].savings_attention_guard !== true) {
    throw new DeploymentError('Could not verify the owner-only savings transfer status read. Keep the current workers in place.');
  }
  if (schema[0].plaid_merge_environment_guard !== true) {
    throw new DeploymentError('Could not verify the Plaid duplicate account environment guard. Keep the current workers in place.');
  }
  if (schema[0].service_consent_guard !== true) {
    throw new DeploymentError('Could not verify concierge and savings authorization checks. Keep the current workers in place.');
  }
  if (schema[0].subscription_rate_review_guard !== true) {
    throw new DeploymentError('Could not verify private subscription rate reviews and payment checks. Keep the current workers in place.');
  }
  if (schema[0].receipt_upload_guard !== true) {
    throw new DeploymentError('Could not verify the receipt upload reservation and retirement. Keep the current workers in place.');
  }
  // Check after the structural guards and again in the publication write
  // in case settings change while regions converge.
  const launch = linkedQueryRows(run, launchHoldSql);
  if (launch.length !== 1 || launch[0].held !== true) {
    throw new DeploymentError('Could not confirm the launch holds. Keep the current workers in place.');
  }
  await requireSignupHold(publicSignupHeld);
  await checkMain();
  deployWorkers(run, deploy, expected);
  await waitForRelease(() => check(clientFunctions, expected), 9, wait);
  await requireSignupHold(publicSignupHeld);
  await checkMain();
  confirmRevision(run, env);
  console.log('Verified the deployed Mintea client endpoints.');
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.SUPABASE_ACCESS_TOKEN) {
    console.error('Configure the deployment job’s Supabase access token.');
    process.exitCode = 1;
  } else {
    try {
      const deployed = await deployBackend();
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deployed=${deployed}\n`);
    } catch (error) {
      console.error(deploymentErrorMessage(error));
      console.error('See docs/RELEASE.md before retrying. A partial upgrade may still be in maintenance.');
      process.exitCode = 1;
    }
  }
}
