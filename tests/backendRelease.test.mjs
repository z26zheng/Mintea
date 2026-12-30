import { fictionalSignup } from '../scripts/local-ledger-enrollment.mjs';
import { launchHoldSql } from '../scripts/release/launch-scope.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalVersions, historyCatalogSql } from '../scripts/release/migration-history.mjs';
import { completed, initial, standard } from './support/hostedHistory.mjs';
import { FunctionRegion } from '@supabase/supabase-js';
import { ignoreLegacyProduction } from '../scripts/ignore-legacy-production.mjs';
import { ledgerReadySql } from '../scripts/local-ledger-fixture.mjs';
import { bankCutoverFunctions, checkRegions, confirmRevision, deployBackend, edgeRegions, readUpgradeState, releasedSchemaSql } from '../scripts/deploy-backend.mjs';
import { checkWorkers, clientFunctions, connectFunctions, legacyFunctions, origin, ready, release, releaseRevision, waitForRelease } from '../scripts/verify-production-readiness.mjs';
import { scenario as householdScenario, asUser, owner, home, cash, rows } from './support/household.mjs';

const previousBillRelease = '20261224070000';
const firstActivityRelease = '20261224080000';
const splitActivityRelease = '20261224090000';
const bridgeRelease = '20261224100000';
const creditRelease = '20261224110000';
const statementRelease = '20261224120000';
const searchRelease = '20261225060000';
const camtRelease = '20261225080000';
const exchangeRelease = '20261225081000';
const exchangeMigration = 'supabase/migrations/20261225081000_fence_plaid_exchange_cleanup.sql';
const balanceExportRelease = '20261225081500';
const savingsPlanRelease = '20261225082000';
const scopedGoalRelease = '20261225083000';
const balanceCoverageRelease = '20261225084000';
const coverageLossRelease = '20261225134000';
const moveRelease = '20261225141500';
const moveMigration = 'supabase/migrations/20261225141500_check_manual_transaction_move.sql';
const occurrenceRelease = '20261225152000';
const assignmentRelease = '20261225161000';
const renewalRelease = '20261225164000';
const receiptUploadRelease = '20261225165000';
const deskRelease = '20261225170000';
const activationRelease = '20261225171000';
const literalSearchRelease = '20261225180000';
const confirmationRelease = '20261225213500';
const appleCardRelease = '20261225231000';
const finalChargeRelease = '20261225235000';
const finalChargeMigration = 'supabase/migrations/20261225235000_review_final_bill_charge.sql';
const finalChargeRpc = 'public.save_reviewed_final_bill_charge(uuid,uuid,uuid,timestamptz,date,text,bigint,text,date,uuid)';
const finalChargeReceipt = 'public.reviewed_final_bill_charge_requests';
const lateCardRelease = '20261226000500';
const lateCardMigration = 'supabase/migrations/20261226000500_review_late_card_credits.sql';
const savingsQueueRelease = '20261226011000';
const savingsQueueMigration = 'supabase/migrations/20261226011000_page_sandbox_savings_recovery_queue.sql';
const savingsQueueRpc = 'public.automated_savings_review_queue_page(uuid,text)';
const chargeReadRelease = '20261226083000';
const publicationRelease = '20261226102500';
const publicationMigration = 'supabase/migrations/20261226102500_check_assisted_bill_publication.sql';
const publicationRead = 'public.assisted_bill_staff_published(uuid,integer,uuid,text,jsonb)';
const savingsAttentionRelease = '20261226101000';
const savingsAttentionMigration = 'supabase/migrations/20261226101000_automated_savings_attention.sql';
const savingsReadRpc = 'public.read_automated_savings(uuid,uuid,date,uuid)';
const chargeReadMigration = 'supabase/migrations/20261226083000_read_final_bill_charge.sql';
const chargeReadRpc = 'public.read_reviewed_final_bill_charge(uuid,uuid,timestamptz,date)';
const chargeRequestRpc = 'public.check_reviewed_final_bill_charge_request(uuid,uuid)';
const plannedUndoRelease = '20261226075000';
const simplefinPostingRelease = '20261226113000';
const simplefinPostingMigration = 'supabase/migrations/20261226113000_review_simplefin_posting_receipts.sql';
const simplefinReceiptRelease = '20261226130500';
const simplefinRecheckRelease = '20261226145500';
const simplefinRecheckMigration = 'supabase/migrations/20261226145500_reverify_simplefin_after_lock.sql';
const simplefinLedgerLockRelease = '20261226160000';
const simplefinLedgerLockMigration = 'supabase/migrations/20261226160000_serialize_simplefin_ledger_review.sql';
const versionedUndoRelease = '20261226170000';
const versionedUndoMigration = 'supabase/migrations/20261226170000_version_planned_contribution_undo.sql';
const scheduleReviewRelease = '20261226172100';
const scheduleReviewMigration = 'supabase/migrations/20261226172100_bind_assisted_bill_schedule_review.sql';
const plannedOutcomeRelease = '20261226173000';
const plannedOutcomeMigration = 'supabase/migrations/20261226173000_check_planned_contribution_outcome.sql';
const rateRelease = '20261226182000';
const rateMigration = 'supabase/migrations/20261226182000_review_self_service_subscription_rate.sql';
const suggestionRelease = '20261226193000';
const suggestionMigration = 'supabase/migrations/20261226193000_review_private_purchase_suggestions.sql';
const depositoryOverlapRelease = '20261226212000';
const depositoryOverlapMigration = 'supabase/migrations/20261226212000_review_late_depository_credits.sql';
const depositoryCreditEvidenceRelease = '20261226225000';
const depositoryCreditEvidenceMigration = 'supabase/migrations/20261226225000_review_depository_transfer_evidence.sql';
const deletionRecoveryRelease = '20261226231500';
const deletionRecoveryMigration = 'supabase/migrations/20261226231500_fence_interrupted_native_account_deletion.sql';
const subscriptionTransferEvidenceRelease = '20261226233000';
const subscriptionTransferEvidenceMigration = 'supabase/migrations/20261226233000_exclude_transfers_from_subscription_evidence.sql';
const simplefinOverlapRelease = '20261227003000';
const simplefinOverlapMigration = 'supabase/migrations/20261227003000_review_simplefin_linked_account_holds.sql';
const finalReturnCheckRelease = '20261227004500';
const finalReturnCheckMigration = 'supabase/migrations/20261227004500_confirm_final_savings_return_check.sql';
const pendingFactsRelease = '20261227010000';
const pendingFactsMigration = 'supabase/migrations/20261227010000_preserve_simplefin_pending_bank_facts.sql';
const legacySavingsReturnRelease = '20261227020000';
const legacySavingsReturnMigration = 'supabase/migrations/20261227020000_recheck_legacy_dwolla_returns.sql';
const simplefinReviewBindingRelease = '20261227021000';
const simplefinReviewBindingMigration = 'supabase/migrations/20261227021000_bind_simplefin_changed_preview_evidence.sql';
const creditSandboxRelease = '20261227030500';
const creditSandboxMigration = 'supabase/migrations/20261227030500_inspect_credit_sandbox.sql';
const simplefinStopRelease = '20261227054000';
const simplefinStopMigration = 'supabase/migrations/20261227054000_stop_simplefin_activity.sql';
const balanceCostRelease = '20261227070000';
const balanceCostMigration = 'supabase/migrations/20261227070000_limit_paid_plaid_balances.sql';
const plaidPilotRelease = '20261227080000';
const plaidPilotMigration = 'supabase/migrations/20261227080000_limit_live_plaid_connections.sql';
const manualRuleRelease = '20261227090000';
const manualRuleMigration = 'supabase/migrations/20261227090000_manual_account_rules.sql';
const propertyEstimateRelease = '20261227100000';
const propertyEstimateMigration = 'supabase/migrations/20261227100000_limit_property_estimates.sql';
const cachedCoverageRelease = '20261227110000';
const cachedCoverageMigration = 'supabase/migrations/20261227110000_record_cached_plaid_balance_coverage.sql';
const pilotAdmissionRelease = '20261227120000';
const pilotAdmissionMigration = 'supabase/migrations/20261227120000_require_plaid_link_headroom.sql';
const skipCaptureRelease = '20261227130000';
const skipCaptureMigration = 'supabase/migrations/20261227130000_skip_manual_rules_for_capture.sql';
const registrationRelease = '20261227140000';
const registrationMigration = 'supabase/migrations/20261227140000_limit_new_registrations.sql';
const receiptBudgetRelease = '20261227150000';
const receiptBudgetMigration = 'supabase/migrations/20261227150000_limit_receipt_storage.sql';
const adjacentCsvRelease = '20261227160000';
const adjacentCsvMigration = 'supabase/migrations/20261227160000_review_adjacent_csv_postings.sql';
const connectSeatsRelease = '20261227170000';
const connectSeatsMigration = 'supabase/migrations/20261227170000_guard_connect_pilot_seats.sql';
const csvOverrideRelease = '20261227180000';
const csvOverrideMigration = 'supabase/migrations/20261227180000_bind_csv_override_evidence.sql';
const linkPreviewRelease = '20261227190000';
const linkPreviewMigration = 'supabase/migrations/20261227190000_preview_plaid_pilot_availability.sql';
const incompleteCoverageRelease = '20261227200000';
const incompleteCoverageMigration = 'supabase/migrations/20261227200000_warn_incomplete_cached_plaid_balances.sql';
const csvPostingLockRelease = '20261227210000';
const csvPostingLockMigration = 'supabase/migrations/20261227210000_stabilize_csv_override_postings.sql';
const privatePlaidItemsRelease = '20261227220000';
const privatePlaidItemsMigration = 'supabase/migrations/20261227220000_revoke_anonymous_plaid_item_reads.sql';
const manualRefreshRelease = '20261227230000';
const manualRefreshMigration = 'supabase/migrations/20261227230000_limit_manual_plaid_refreshes.sql';
const connectBillingRelease = '20261228010000';
const connectBillingMigration = 'supabase/migrations/20261228010000_connect_billing_boundary.sql';
const paidConnectRelease = '20261228020000';
const paidConnectMigration = 'supabase/migrations/20261228020000_guard_paid_plaid_connect.sql';
const connectBalanceRelease = '20261228030000';
const connectBalanceMigration = 'supabase/migrations/20261228030000_connect_current_balance.sql';
const automationRelease = '20261228060000';
const automationMigration = 'supabase/migrations/20261228060000_fence_paid_plaid_automation.sql';
const creditConsentRelease = '20261228061000';
const creditConsentMigration = 'supabase/migrations/20261228061000_bind_credit_consent_to_login.sql';
const storeRetirementsRelease = '20261228062000';
const storeRetirementsMigration = 'supabase/migrations/20261228062000_confirm_connect_store_retirements.sql';
const storeRetirementsRpc = 'public.connect_store_retirements_confirmed(uuid,text,text,text,text[])';
const accessNoticeRelease = '20261228067000';
const accessNoticeMigration = 'supabase/migrations/20261228067000_confirm_family_access_changes.sql';
const accessGroupingRelease = '20261228068000';
const accessGroupingMigration = 'supabase/migrations/20261228068000_coalesce_unsent_family_notices.sql';
const coordinationRelease = '20261228071000';
const coordinationMigration = 'supabase/migrations/20261228071000_coordinate_alert_delivery.sql';
const permissionRelease = '20261228072000';
const permissionMigration = 'supabase/migrations/20261228072000_reconcile_plaid_permissions.sql';
const inviteRetentionRelease = '20261228073000';
const inviteRetentionMigration = 'supabase/migrations/20261228073000_minimize_stale_family_invitations.sql';
const monthlyConsentRelease = '20261228074000';
const monthlyConsentMigration = 'supabase/migrations/20261228074000_version_rentcast_monthly_consent.sql';
const reviewReadRelease = '20261228075000';
const reviewReadMigration = 'supabase/migrations/20261228075000_acknowledge_weekly_review.sql';
const accessAddressRelease = '20261228076000';
const accessAddressMigration = 'supabase/migrations/20261228076000_recheck_family_notice_address.sql';
const alertPriorityRelease = '20261228077000';
const alertPriorityMigration = 'supabase/migrations/20261228077000_recheck_alert_priority.sql';
const legacyHoldRelease = '20261228078000';
const legacyHoldMigration = 'supabase/migrations/20261228078000_hold_legacy_plaid_permissions.sql';
const priorityRecheckRelease = '20261228079000';
const priorityRecheckMigration = 'supabase/migrations/20261228079000_recheck_optional_notification_priority.sql';
const outcomeRelease = '20261228080000';
const outcomeMigration = 'supabase/migrations/20261228080000_track_notification_delivery_outcomes.sql';
const mailCapacityRelease = '20261228081000';
const mailCapacityMigration = 'supabase/migrations/20261228081000_protect_product_email_capacity.sql';
const mailChoiceRelease = '20261228082000';
const mailChoiceMigration = 'supabase/migrations/20261228082000_guard_alert_email_choices.sql';
const mailHandoffRelease = '20261228083000';
const mailHandoffMigration = 'supabase/migrations/20261228083000_recheck_alert_handoff.sql';
const waitingAlertRelease = '20261228084000';
const waitingAlertMigration = 'supabase/migrations/20261228084000_recheck_waiting_alert_priority.sql';
const higherPriorityConnection = 'mintea_mail.higher_priority_connection_at(uuid,uuid,text,text,timestamptz)';
const eligibilityRelease = '20261228085500';
const eligibilityMigration = 'supabase/migrations/20261228085500_review_new_account_eligibility.sql';
const expiryRelease = '20261228085550';
const expiryMigration = 'supabase/migrations/20261228085550_review_account_declaration_and_expired_records.sql';
const familyLaunchRelease = '20261228085600';
const familyLaunchMigration = 'supabase/migrations/20261228085600_hold_new_family_access.sql';
const receiptPrivacyRelease = '20261228085700';
const receiptPrivacyMigration = 'supabase/migrations/20261228085700_hold_new_receipt_attachments.sql';
const ledgerLabelRelease = '20261230030000';
const ledgerLabelMigration = 'supabase/migrations/20261230030000_review_ledger_labels.sql';
const statementTextRelease = '20261230020000';
const statementTextMigration = 'supabase/migrations/20261230020000_minimize_statement_card_numbers.sql';
const mailChangesRelease = '20261229012000';
const mailChangesMigration = 'supabase/migrations/20261229012000_coordinate_optional_email_changes.sql';
const distributionRelease = '20261229002000';
const distributionMigration = 'supabase/migrations/20261229002000_require_current_launch_holds.sql';
const recipientRelease = '20261229000500';
const recipientMigration = 'supabase/migrations/20261229000500_recheck_optional_email_recipient.sql';
const optionalEmailRelease = '20261228090000';
const optionalEmailMigration = 'supabase/migrations/20261228090000_control_optional_email_withdrawal.sql';
const boundReceiptRelease = '20261228085000';
const boundReceiptMigration = 'supabase/migrations/20261228085000_bind_deletion_receipt_to_request.sql';
const budgetConditions = 'mintea_mail.budget_notification_conditions(uuid,uuid,date)';
const mailChoiceRpc = 'public.set_alert_email_preference(uuid,uuid,text,boolean,uuid)';
const outcomeRpc = 'public.record_notification_email_outcome(uuid,text,text,timestamptz,text)';
const reviewReadRpc = 'public.acknowledge_weekly_review(uuid,uuid,date,text)';
const pushTapRpc = 'public.open_native_push_delivery(uuid,uuid)';
const quietRelease = '20261228070000';
const quietMigration = 'supabase/migrations/20261228070000_set_alert_quiet_hours.sql';
const quietRpc = 'public.set_alert_quiet_hours(uuid,uuid,text,text,text,jsonb)';
const familyRoleRelease = '20261228066000';
const familyRoleMigration = 'supabase/migrations/20261228066000_review_family_member_role_changes.sql';
const familyVisibilityRelease = '20261228065000';
const familyVisibilityMigration = 'supabase/migrations/20261228065000_bind_family_visibility_to_memberships.sql';
const deletionReceiptRelease = '20261228064000';
const deletionReceiptMigration = 'supabase/migrations/20261228064000_private_account_deletion_receipts.sql';
const mailRelease = '20261228063000';
const mailMigration = 'supabase/migrations/20261228063000_limit_optional_notification_email.sql';
const retirementRelease = '20261228050000';
const retirementMigration = 'supabase/migrations/20261228050000_reconcile_lapsed_connect_plaid.sql';
const closureRelease = '20261228040000';
const closureMigration = 'supabase/migrations/20261228040000_reconcile_connect_departures.sql';
const initialHistoryRelease = '20261228033000';
const initialHistoryMigration = 'supabase/migrations/20261228033000_record_plaid_initial_history.sql';
const csvMatcherRpc = 'mintea_statement_import.review_csv_rows(uuid,text,jsonb,boolean,integer[],integer[],integer[],integer[])';
const csvOverrideEvidenceRpc = 'mintea_statement_import.csv_override_evidence(uuid,text,jsonb,integer[])';
const csvOverrideImportRpc = 'public.import_reviewed_csv_transactions_v5(uuid,text,jsonb,integer[],integer[],integer[],integer[],jsonb,jsonb)';
const cachedBalanceObservationRpc = 'public.apply_plaid_cached_balance_observation(uuid,uuid,timestamptz,jsonb)';
const propertyEstimateRpc = 'public.claim_rentcast_estimate(uuid,uuid,uuid,text,text,uuid,timestamptz)';
const manualRuleRpc = 'public.create_manual_account_rule(uuid,timestamptz,uuid,text,uuid,uuid,uuid,boolean)';
const beginPlaidExchangeRpc = 'public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text)';
const claimPlaidPilotLinkRpc = 'public.claim_plaid_pilot_link(uuid,uuid,uuid,text)';
const claimPlaidPilotExchangeRpc = 'public.claim_plaid_pilot_exchange(uuid,uuid,text,text,uuid,text)';
const registerPlaidPilotLinkRpc = 'public.register_plaid_pilot_link(uuid,text,timestamptz,uuid,uuid,uuid,text)';
const reservePlaidPilot = 'mintea_plaid_pilot.reserve(uuid,uuid,text)';
const beginPlaidPilotExchange = 'mintea_plaid_pilot.begin_exchange(uuid,uuid,text,text,uuid,text,boolean)';
const finalReturnCheckRpc = 'public.record_automated_savings_observation(uuid,uuid,text,text,boolean,boolean)';
const suggestionLockRelease = '20261227001000';
const suggestionLockMigration = 'supabase/migrations/20261227001000_reject_busy_category_suggestions.sql';
const deletionRecoveryRpc = 'public.recover_native_account_deletion(uuid)';
const depositoryOverlapRpc = 'mintea_statement_import.depository_credit_overlap_candidates(uuid,uuid,text,date,date)';
const simplefinReceiptMigration = 'supabase/migrations/20261226130500_check_simplefin_import_receipt.sql';
const simplefinReviewRpc = 'public.stage_simplefin_posting_reviews(uuid,uuid,uuid,text,uuid,text,jsonb)';
const simplefinImportRpc = 'public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)';
const simplefinReceiptRpc = 'public.check_simplefin_import_receipt(uuid,uuid)';
const plannedUndoMigration = 'supabase/migrations/20261226075000_reverse_planned_savings_contribution.sql';
const planEntries = 'public.savings_contribution_plan_entries';
const planEntriesOwnerPolicy = 'savings_contribution_plan_entries_read_owner';
const recentMatchRelease = '20261226064500';
const recentMatchMigration = 'supabase/migrations/20261226064500_find_recent_savings_contribution.sql';
const recentMatchRpc = 'public.find_recent_savings_contribution(uuid,uuid,uuid,integer,bigint,timestamptz)';
const returnChecksRelease = '20261226062000';
const returnChecksMigration = 'supabase/migrations/20261226062000_preserve_savings_return_checks.sql';
const playbookRelease = '20261226061000';
const playbookMigration = 'supabase/migrations/20261226061000_enforce_assisted_bill_playbooks.sql';
const environmentMergeRelease = '20261226013500';
const environmentMergeMigration = 'supabase/migrations/20261226013500_guard_cross_environment_account_merges.sql';
const environmentReader = 'public.get_visible_bank_connections_with_environment()';
const mergeEnvironmentPreview = 'public.account_merge_preview(uuid,uuid)';
const legacySavingsQueueRpc = 'public.automated_savings_review_queue()';
const walletPaymentRelease = '20261226002000';
const walletPaymentMigration = 'supabase/migrations/20261226002000_classify_wallet_card_payments.sql';
const appleCardMigration = 'supabase/migrations/20261225231000_review_apple_card_statements.sql';
const confirmationMigration = 'supabase/migrations/20261225213500_assisted_bill_confirmation_days.sql';
const literalSearchMigration = 'supabase/migrations/20261225180000_normalize_activity_search.sql';
const deskMigration = 'supabase/migrations/20261225170000_guard_assisted_bill_desk_actions.sql';
const activationMigration = 'supabase/migrations/20261225171000_check_savings_activation_time.sql';
const renewalMigration = 'supabase/migrations/20261225164000_review_detected_subscription_payments.sql';
const receiptUploadMigration = 'supabase/migrations/20261225165000_signal_retired_receipt_upload.sql';
const receiptUploadRpc = 'public.reserve_transaction_receipt_upload_v2(uuid,uuid,uuid,text,integer,uuid,text)';
const assignmentMigration = 'supabase/migrations/20261225161000_reassign_manual_statement_matches.sql';
const occurrenceMigration = 'supabase/migrations/20261225152000_match_manual_statement_occurrences.sql';
const boundedMovePatch = '20261225143000';
const moveGenerationPatch = '20261225143500';
const versionedMovePatch = '20261225144000';
const previewMoveRpc = 'public.preview_manual_transaction_move(uuid,timestamptz)';
const moveReviewArgs = 'uuid,timestamptz,uuid,timestamptz,uuid,timestamptz';
const moveArgs = `${moveReviewArgs},uuid`;
const prepareMoveRpc = `public.prepare_manual_transaction_move(${moveReviewArgs},integer)`;
const checkMoveRpc = `public.check_manual_transaction_move(${moveArgs})`;
const legacyMoveRpc = `public.move_manual_transaction(${moveArgs})`;
const writeMoveRpc = `public.move_manual_transaction_v2(${moveArgs})`;
const processMoveRpc = `public.process_manual_transaction_move(${moveArgs},text)`;
const maintenanceVersion = 'updating-' + exchangeRelease;
const balanceCoverageMigration = 'supabase/migrations/20261225084000_record_plaid_balance_refresh_coverage.sql';
const balanceCoverageLossMigration = 'supabase/migrations/20261225134000_retain_plaid_balance_coverage_loss.sql';
const beginBalanceObservationRpc = 'public.begin_plaid_balance_observation(uuid,uuid,boolean)';
const privateBalanceObservation = 'mintea_plaid_balance.begin_plaid_balance_observation(uuid,uuid,boolean)';
const claimPaidBalanceRpc = 'public.claim_plaid_production_balance(uuid,uuid)';
const balanceObservationRpc = 'public.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb)';
const realtimeBalanceObservationRpc = 'public.apply_plaid_realtime_balance_observation(uuid,uuid,timestamptz,jsonb)';
const finishPlaidSetupRpc = 'public.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text,timestamptz)';
// The final public writers verify paid automation around the original private implementations.
const innerBalanceObservation = balanceObservationRpc.replace('public.', 'mintea_connect.');
const innerPlaidSetup = finishPlaidSetupRpc.replace('public.', 'mintea_connect.');
const visibleBankConnectionsRpc = 'public.get_visible_bank_connections()';
const camtMigration = 'supabase/migrations/20261225080000_review_camt_bank_statement_imports.sql';
const balanceHistoryExportMigration = 'supabase/migrations/20261225081500_verify_balance_history_export.sql';
const balanceHistoryExportRpc = 'public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean)';
const savingsPlanMigration = 'supabase/migrations/20261225082000_preserve_due_savings_contributions.sql';
const savingsPlanRpc = 'public.save_savings_contribution_plan(uuid,uuid,integer,text,bigint,date)';
const savingsPlanLock = 'public.lock_savings_contribution_plan_goal(uuid,uuid)';
const scopedSavingsGoalMigration = 'supabase/migrations/20261225083000_scope_private_savings_goal_edits.sql';
const scopedSavingsGoalRpcs = [
  'public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date)',
  'public.delete_scoped_savings_goal(uuid,uuid,uuid,integer)',
  'public.lock_savings_goal_edit_scope(uuid,uuid)',
];
const activitySearch = 'public.ledger_matches_literal(public.transactions,text)';
const statementRpc = 'public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)';
const walletRpc = statementRpc.replace('bank_statement', 'apple_card');
const reviewDateRpc = 'public.set_credit_review_date(uuid,text,date,integer)';
const bridgeRpc = 'public.simplefin_connection_action(text,uuid,uuid,uuid,text,uuid,text,text)';
const revision = '01234567'.repeat(5);
const version = release + '@' + revision;
const env = { GITHUB_SHA: revision, EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture' };
const clientHeaders = { 'X-Mintea-Release': version };

const scenario = (run, options) => householdScenario(async (db, upgrade) => {
  // The shared fixture seeds its fictional users with the bootstrap disabled.
  await db.exec('alter table auth.users enable trigger on_auth_user_created');
  await run(db, upgrade);
}, { ...options, launchHold: true, storage: true });

test('release instructions match the current backend contract and both supported migration histories', () => {
  const summary = readFileSync(new URL('../docs/RELEASE.md', import.meta.url), 'utf8').split(/^## /m)[0];
  assert.equal(summary.match(/contract `(\d{14})`/)?.[1], release);
  assert.equal(Number(summary.match(/clean database has (\d+) migration/)?.[1]), canonicalVersions.length);
  assert.equal(Number(summary.match(/\[Family preview\]\([^)]+\) has (\d+)/)?.[1]), completed.length);
});

test('Vercel defers only a main production Git build with a missing release RPC', async () => {
  assert.equal(JSON.parse(readFileSync('vercel.json')).ignoreCommand, 'node scripts/ignore-legacy-production.mjs');
  const production = { ...env, VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main' };
  let requests = 0;
  const missing = async (url, options) => {
    requests++;
    assert.equal(url, origin + '/rest/v1/rpc/mintea_release_version');
    assert.equal(options.headers.apikey, env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    return Response.json({ code: 'PGRST202' }, { status: 404 });
  };
  for (const overrides of [{ VERCEL_ENV: 'preview' }, { VERCEL_GIT_COMMIT_REF: 'feature' },
    { EXPO_PUBLIC_SUPABASE_URL: 'https://unrelated.test' }, { EXPO_PUBLIC_SUPABASE_ANON_KEY: '' }]) {
    assert.equal(await ignoreLegacyProduction({ ...production, ...overrides }, missing), false);
  }
  assert.equal(requests, 0);
  assert.equal(await ignoreLegacyProduction(production, missing), true);
  assert.equal(requests, 1);
  for (const response of [Response.json(version), Response.json(null), new Response('not JSON', { status: 404 }),
    Response.json({ code: 'PGRST202' }, { status: 500 }), Response.json({ code: 'other' }, { status: 404 })]) {
    assert.equal(await ignoreLegacyProduction(production, async () => response), false);
  }
  assert.equal(await ignoreLegacyProduction(production, async () => { throw new Error('offline'); }), false);
});
const savingsRpcs = [
  'public.record_reviewed_savings_contribution(uuid,uuid,integer,bigint,text)',
  'public.list_unread_savings_contributions(uuid)',
  'public.acknowledge_savings_contribution(uuid,uuid,uuid)',
  'public.check_savings_contribution(uuid,uuid,text,bigint)',
];
const importRpcs = [
  'public.import_reviewed_csv_transactions_v3(uuid,text,jsonb,integer[],integer[],integer[],integer[])',
  'public.import_reviewed_csv_transactions_v4(uuid,text,jsonb,integer[],integer[],integer[],integer[],jsonb)',
];
const audienceStamp = 'public.transaction_edit_audience_stamp(uuid)';
const reviewedRead = 'public.read_reviewed_transaction_edit_snapshot(uuid)';
const reviewedEditWrite = 'public.save_reviewed_transaction_edit(uuid,timestamptz,text,uuid[],jsonb,timestamptz,boolean,boolean)';
const suggestionRead = 'public.read_reviewed_category_suggestion(uuid,timestamptz)';
const suggestionInternal = 'public.private_purchase_category_suggestion(uuid,timestamptz)';
const editRpcs = [audienceStamp, reviewedRead, reviewedEditWrite, suggestionRead];
const activityRpc = 'public.list_savings_contribution_activity(uuid,uuid,integer,uuid)';
const activityV2Rpc = 'public.list_savings_contribution_activity_v2(uuid,uuid,integer,uuid)';
const activeContributionsRpc = 'public.list_savings_contributions(uuid,uuid,integer,uuid)';
const reverseRpc = 'public.reverse_reviewed_savings_contribution(uuid,uuid,integer,uuid,bigint)';
const reverseV2Rpc = 'public.reverse_reviewed_savings_contribution_v2(uuid,uuid,integer,uuid,bigint,date)';
const planReaderRpc = 'public.read_savings_contribution_plan(uuid,uuid,integer)';
const planOutcomeRpc = 'public.check_savings_contribution_plan_occurrence(uuid,uuid,uuid,integer,uuid,date,bigint)';
const planRecordRpc = 'public.resolve_savings_contribution_plan_occurrence(uuid,uuid,integer,uuid,date,bigint,boolean)';
const canReverseRpc = 'public.savings_contribution_can_reverse(public.savings_goals,public.savings_goal_contributions)';
const canReverseV2Rpc = 'public.savings_contribution_can_reverse_v2(public.savings_goals,public.savings_goal_contributions)';
const savingsMonthDate = 'public.savings_contribution_month_date(date,date)';
const correctionRpcs = [activityRpc, activityV2Rpc, activeContributionsRpc, reverseRpc, reverseV2Rpc, planReaderRpc, planRecordRpc, planOutcomeRpc];
const listBillPayments = 'public.list_reviewed_bill_payment_candidates(uuid,uuid,date,integer)';
const readBillPayments = 'public.read_reviewed_bill_payment_matches(uuid)';
const saveBillPayment = 'public.save_reviewed_bill_payment_match(uuid,uuid,date,timestamptz,timestamptz,uuid,timestamptz,text,boolean,uuid)';
const confirmBillReminders = 'public.confirm_bill_reminder_candidates(jsonb)';
const billPaymentRpcs = [listBillPayments, readBillPayments, saveBillPayment, confirmBillReminders];
const billPaymentRelations = ['public.reviewed_bill_payment_matches', 'public.reviewed_bill_payment_requests'];
const ledgerActivityPage = 'public.read_ledger_transaction_page_v3(integer,text,integer,date,timestamptz,uuid,uuid,text,uuid[],uuid[],uuid[],uuid[],uuid,boolean,date,date,bigint,bigint,boolean,text,text)';
const savedActivityPage = 'public.read_saved_activity_transaction_page_v2(uuid,uuid,uuid,integer,date,timestamptz,uuid,uuid)';
const activityPageRpcs = [ledgerActivityPage, savedActivityPage];
const activityTimestamp = 'public.activity_recorded_at(public.transactions)';
const activityPurchase = 'public.activity_purchase_id(public.transactions)';

test('the release check recognizes the SimpleFIN stop and rejects review and activity guard drift', () =>
  scenario(async (db) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [canonicalVersions]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const clean = await read();
    assert.equal(clean.contract, release);
    assert.equal(clean.simplefin_posting_guard, true);
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${simplefinReviewBindingRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${simplefinStopRelease}'`,
      'alter table mintea_bridge.activity_control alter column enabled set default true',
      'grant execute on function mintea_bridge.set_activity_enabled(boolean) to service_role',
      `do $drift$ begin
        execute replace(pg_get_functiondef('mintea_bridge.require_activity()'::regprocedure), 'for share', '');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'review.activity_revision is distinct from mintea_bridge.require_activity()', 'false');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinReviewRpc}'::regprocedure),
          'source.read_activity_revision = activity_revision', 'true');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'and (not tx.is_pending or account.type = destination.type)', '');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'case when tx.is_pending or not tx.amount_overridden then tx.amount_cents end', 'tx.amount_cents');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'if linked_evidence =', 'if p_approved_lines is not null or linked_evidence =');
      end; $drift$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read()).simplefin_posting_guard, false, drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

test('the release check verifies the production Plaid balance limits without reading live policy', () =>
  scenario(async (db) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [canonicalVersions]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const clean = await read();
    assert.equal(clean.contract, release);
    assert.equal(clean.balance_coverage_guard, true);
    assert.equal(clean.plaid_balance_cost_guard, true);

    await db.exec('update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 1, service_monthly_limit = 2');
    assert.deepEqual(await read(), clean);

    for (const [drift, coverageChanged = false] of [
      [`delete from supabase_migrations.schema_migrations where version = '${balanceCostRelease}'`, true],
      [`update mintea_deploy.backend set contract = '${simplefinStopRelease}'`],
      [`grant execute on function ${claimPaidBalanceRpc} to anon`],
      [`revoke execute on function ${claimPaidBalanceRpc} from service_role`],
      [`grant execute on function ${claimPaidBalanceRpc} to service_role with grant option`],
      [`grant execute on function ${privateBalanceObservation} to service_role`],
      [`alter function ${privateBalanceObservation} set search_path to public`],
      [`create function public.claim_plaid_production_balance(uuid) returns boolean language sql as $$ select true $$`],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('${claimPaidBalanceRpc}'::regprocedure),
          'requests >= limits.service_monthly_limit', 'requests > limits.service_monthly_limit');
      end; $drift$`],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('${privateBalanceObservation}'::regprocedure),
          'balance_health_started_at = began,', 'balance_health_started_at = null,');
      end; $drift$`],
      ['grant usage on schema mintea_plaid_balance to authenticated'],
      ['grant select on table mintea_plaid_balance.service_usage to service_role'],
      ['grant update (enabled) on table mintea_plaid_balance.policy to authenticated'],
      ['alter table mintea_plaid_balance.policy alter column enabled set default true'],
      ['alter table mintea_plaid_balance.policy drop constraint policy_household_monthly_limit_check'],
      ['alter table mintea_plaid_balance.service_usage alter column requests type bigint'],
      ['alter table mintea_plaid_balance.household_usage disable row level security'],
      ['alter table mintea_plaid_balance.household_usage drop constraint household_usage_pkey'],
      ['create policy extra on mintea_plaid_balance.service_usage for select using (true)'],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        const verified = await read();
        assert.equal(verified.balance_coverage_guard, !coverageChanged, drift);
        assert.equal(verified.plaid_balance_cost_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

test('the balance coverage release revokes platform-default anonymous Plaid Item reads', () =>
  scenario(async (db, applyRemaining) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])',
      [canonicalVersions.filter((version) => version < privatePlaidItemsRelease)]);
    await db.query('update mintea_deploy.backend set revision = $1', [revision]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    assert.equal((await read()).contract, csvPostingLockRelease + '@' + revision);
    assert.equal((await read()).balance_coverage_guard, true);

    // Production-style default privileges reach new columns even where
    // application migrations already removed table writes from anon.
    await db.exec('grant select on public.plaid_items to anon, public');
    assert.equal((await read()).balance_coverage_guard, false);
    await applyRemaining((migration) =>
      db.query('insert into supabase_migrations.schema_migrations values ($1)', [migration.slice(0, 14)]));
    assert.equal((await read()).contract, release);
    assert.equal((await read()).balance_coverage_guard, true);
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);

    await db.query(`insert into public.plaid_items
      (household_id, owner_user_id, plaid_item_id, cached_balance_incomplete)
      values ($1, $2, 'fixture-advisory', true)`, [home, owner]);
    await db.exec('set role anon');
    try {
      await assert.rejects(rows(db, 'select cached_balance_incomplete from public.plaid_items'), { code: '42501' });
    } finally {
      await db.exec('reset role');
    }
    await asUser(db, owner, async () => {
      assert.deepEqual(await rows(db, 'select cached_balance_incomplete from public.plaid_items'),
        [{ cached_balance_incomplete: true }]);
    });

    for (const drift of [
      'grant select on public.plaid_items to anon',
      'grant select (institution_name) on public.plaid_items to public',
      `delete from supabase_migrations.schema_migrations where version = '${privatePlaidItemsRelease}'`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read()).balance_coverage_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }, { deferFrom: privatePlaidItemsMigration.split('/').at(-1) }));

test('the manual Plaid refresh release requires a private lease and exact worker permissions', () =>
  scenario(async (db, applyRemaining) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])',
      [canonicalVersions.filter((version) => version < manualRefreshRelease)]);
    await db.query('update mintea_deploy.backend set revision = $1', [revision]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    assert.equal((await read()).contract, privatePlaidItemsRelease + '@' + revision);
    assert.equal((await read()).balance_coverage_guard, true);

    await applyRemaining((migration) =>
      db.query('insert into supabase_migrations.schema_migrations values ($1)', [migration.slice(0, 14)]));
    assert.equal((await read()).contract, release);
    assert.equal((await read()).balance_coverage_guard, true);
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);

    const claim = 'public.claim_manual_plaid_refresh(uuid,uuid,uuid,uuid,boolean)';
    const finish = 'public.finish_manual_plaid_refresh(uuid,uuid,boolean)';
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${manualRefreshRelease}'`,
      'grant usage on schema mintea_plaid_refresh to service_role',
      'grant select on mintea_plaid_refresh.requests to authenticated',
      `grant execute on function ${claim} to authenticated`,
      `revoke execute on function ${finish} from service_role`,
      `delete from supabase_migrations.schema_migrations where version = '${initialHistoryRelease}'`,
      'grant update (initial_history_complete) on public.plaid_items to authenticated',
      'grant execute on function public.get_visible_bank_connections_with_history() to anon',
      'alter table public.plaid_items alter column initial_history_complete set default true',
      `do $drift$ begin
        execute replace(pg_get_functiondef('${finish}'::regprocedure), 'request.lease_id = p_lease_id', 'true');
      end; $drift$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read()).balance_coverage_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }, { deferFrom: manualRefreshMigration.split('/').at(-1) }));

test('the release check verifies the production Plaid connection pilot without reading live policy', () =>
  scenario(async (db, applyRemaining) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [
      canonicalVersions.filter((version) => version < connectSeatsRelease),
    ]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const beforeUpgrade = await read();
    assert.equal(beforeUpgrade.contract, adjacentCsvRelease);
    assert.equal(beforeUpgrade.plaid_exchange_guard, true);
    assert.equal(beforeUpgrade.plaid_pilot_guard, true);

    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 3, household_lifetime_limit = 2, spent = 1`, [owner, home]);
    await db.query("insert into mintea_plaid_pilot.receipts (household_id, action) values ($1, 'link')", [home]);
    await applyRemaining((path) => db.query('insert into supabase_migrations.schema_migrations values ($1)', [path.split('_')[0]]));

    const clean = await read();
    assert.equal(clean.contract, release);
    assert.equal(clean.plaid_exchange_guard, true);
    assert.equal(clean.plaid_pilot_guard, true);
    assert.deepEqual(await rows(db, ledgerReadySql), [], 'an inherited active bank pilot blocks publication');
    assert.deepEqual(await rows(db, 'select * from mintea_connect.policy'), []);
    assert.deepEqual(await rows(db, 'select enabled, spent from mintea_plaid_pilot.policy'), [{ enabled: true, spent: 1 }]);
    assert.deepEqual(await rows(db, 'select household_id, action from mintea_plaid_pilot.receipts'), [{ household_id: home, action: 'link' }]);
    await db.exec('update mintea_plaid_pilot.policy set enabled = false');
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);
    assert.deepEqual(await read(), clean);

    const oldReserve = readFileSync(plaidPilotMigration, 'utf8')
      .match(/create function mintea_plaid_pilot\.reserve\([\s\S]*?\$\$;/)[0]
      .replace('create function', 'create or replace function');
    const oldBegin = readFileSync(plaidPilotMigration, 'utf8')
      .match(/create function mintea_plaid_pilot\.begin_exchange\([\s\S]*?\$\$;/)[0]
      .replace('create function', 'create or replace function');
    const escrow = readFileSync(exchangeMigration, 'utf8');
    const oldStatus = escrow.match(/create function public\.read_plaid_exchange_status\([\s\S]*?\$\$;/)[0]
      .replace('create function', 'create or replace function');
    const oldOpenExchange = escrow.match(/create function mintea_plaid_escrow\.has_open_exchange\([\s\S]*?\$\$;/)[0]
      .replace('create function', 'create or replace function');
    // Change the RPC header only. Preserve the body, input types and privileges
    // so a body or grant check alone cannot reject the invalid response shape.
    function changeRpcHeader(signature, before, after, migration = connectSeatsMigration) {
      const name = signature.split('(')[0];
      const sql = readFileSync(migration, 'utf8').split('function ' + name + '(')[1].split('$$;')[0];
      const header = sql.slice(0, sql.indexOf('$$'));
      assert.ok(header.includes(before), name);
      return `drop function ${signature};
        create function ${name}(${header.replace(before, after)}${sql.slice(header.length)}$$;
        revoke all on function ${signature} from public, anon, authenticated, service_role;
        grant execute on function ${signature} to service_role;`;
    }
    await db.exec('begin');
    try {
      await db.exec(readFileSync(pilotAdmissionMigration, 'utf8').split('do $release$')[0]);
      await db.exec(oldBegin);
      await db.query('delete from supabase_migrations.schema_migrations where version = any($1)',
        [[connectSeatsRelease, linkPreviewRelease, connectBillingRelease, paidConnectRelease]]);
      await db.query('update mintea_deploy.backend set contract = $1', [adjacentCsvRelease]);
      assert.equal((await read()).plaid_exchange_guard, false, 'the earlier release cannot have the Connect lifecycle routines');
      await db.exec(oldStatus);
      await db.exec(oldOpenExchange);
      const previous = await read();
      assert.equal(previous.plaid_exchange_guard, true);
      assert.equal(previous.plaid_pilot_guard, true);
    } finally {
      await db.exec('rollback');
    }
    await db.exec('begin');
    try {
      await db.exec(oldReserve);
      await db.exec(oldBegin);
      await db.exec(oldStatus);
      await db.exec(oldOpenExchange);
      await db.query('delete from supabase_migrations.schema_migrations where version = any($1)',
        [[connectSeatsRelease, linkPreviewRelease, connectBillingRelease, paidConnectRelease]]);
      await db.query('delete from supabase_migrations.schema_migrations where version = $1', [pilotAdmissionRelease]);
      await db.query('update mintea_deploy.backend set contract = $1', [cachedCoverageRelease]);
      const previous = await read();
      assert.equal(previous.plaid_exchange_guard, true);
      assert.equal(previous.plaid_pilot_guard, true);
      assert.deepEqual(await rows(db, ledgerReadySql), []);
    } finally {
      await db.exec('rollback');
    }

    for (const [drift, exchangeChanged = false, pilotChanged = true] of [
      [`delete from supabase_migrations.schema_migrations where version = '${plaidPilotRelease}'`, true],
      [`delete from supabase_migrations.schema_migrations where version = '${pilotAdmissionRelease}'`],
      [`delete from supabase_migrations.schema_migrations where version = '${connectSeatsRelease}'`, true],
      [`delete from supabase_migrations.schema_migrations where version = '${linkPreviewRelease}'`],
      [`delete from supabase_migrations.schema_migrations where version = '${paidConnectRelease}'`],
      ['grant execute on function public.claim_plaid_live_link_v3(uuid,uuid,uuid,text,boolean) to authenticated'],
      ['revoke execute on function public.read_plaid_automation_budget_v1(uuid,uuid) from service_role'],
      ['alter table mintea_connect.link_starts alter column paid set default true'],
      [changeRpcHeader('public.claim_plaid_live_exchange_v3(uuid,uuid,text,text,uuid,text,boolean)', 'p_allow_pilot boolean',
        'p_allow_paid boolean', paidConnectMigration)],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('mintea_connect.paid_window_is_funded(mintea_connect.provider_windows,timestamptz)'::regprocedure),
          '>= mintea_connect.paid_reserved_units(p_checked_at)', '>= 0');
      end; $drift$`],
      ['grant execute on function public.read_plaid_pilot_availability_v1(uuid,uuid,uuid,text) to authenticated'],
      ['alter function public.read_plaid_pilot_availability_v1(uuid,uuid,uuid,text) volatile'],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('mintea_connect.link_dispatch_budget_ms(mintea_connect.provider_windows,bigint,timestamptz)'::regprocedure),
          '4 hours 31 minutes', '4 hours');
      end; $drift$`],
      [`update mintea_deploy.backend set contract = '${adjacentCsvRelease}'`],
      [`update mintea_deploy.backend set contract = '${cachedCoverageRelease}'`],
      [`update mintea_deploy.backend set contract = '${balanceCostRelease}'`],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('${beginPlaidExchangeRpc}'::regprocedure), '$6, false', '$6, true');
      end; $drift$`, true],
      [oldReserve],
      [oldStatus, true, false],
      [oldOpenExchange, true, false],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('mintea_plaid_pilot.reserve_with_deadline(uuid,uuid,text,boolean,uuid,text)'::regprocedure),
          'then 2 else 1', 'then 1 else 1');
      end; $drift$`],
      [`alter function ${beginPlaidPilotExchange} security definer`],
      [`alter function ${claimPlaidPilotLinkRpc} reset search_path`],
      [`alter function ${claimPlaidPilotExchangeRpc} parallel safe`],
      [`grant execute on function ${claimPlaidPilotLinkRpc} to anon`],
      [`grant execute on function ${claimPlaidPilotExchangeRpc} to authenticated`],
      [`revoke execute on function ${claimPlaidPilotExchangeRpc} from service_role`],
      [`grant execute on function ${claimPlaidPilotExchangeRpc} to service_role with grant option`],
      [`grant execute on function ${reservePlaidPilot} to public`],
      ['grant usage on schema mintea_plaid_pilot to service_role'],
      ['grant select on mintea_plaid_pilot.receipts to service_role'],
      ['grant update (enabled) on mintea_plaid_pilot.policy to authenticated'],
      ['grant usage on sequence mintea_plaid_pilot.receipts_id_seq to service_role'],
      ['alter table mintea_plaid_pilot.receipts alter column id set generated by default'],
      ['alter table mintea_plaid_pilot.policy alter column enabled set default true'],
      ['alter table mintea_plaid_pilot.policy drop constraint policy_lifetime_limit_check'],
      ['alter table mintea_plaid_pilot.policy drop constraint policy_pkey'],
      ['alter table mintea_plaid_pilot.receipts disable row level security'],
      ['create policy extra on mintea_plaid_pilot.receipts for select using (true)'],
      ['drop index mintea_plaid_pilot.plaid_pilot_receipts_household'],
      ['grant usage on schema mintea_connect to service_role'],
      ['grant execute on function mintea_connect.allow_reservation(uuid,text,boolean,bigint,uuid,uuid,text) to service_role'],
      ['alter table mintea_connect.provider_windows disable trigger connect_keep_provider_window'],
      ['alter table mintea_connect.policy disable row level security'],
      ['alter table mintea_connect.policy alter column enabled set default true'],
      ['grant execute on function public.confirm_plaid_pilot_link(text,text) to authenticated'],
      [`grant execute on function ${registerPlaidPilotLinkRpc} to anon`],
      [`create function public.register_plaid_pilot_link(uuid,text,timestamptz) returns boolean
        language sql as $$ select true $$`],
      [changeRpcHeader(registerPlaidPilotLinkRpc, 'p_reservation_id uuid', 'p_registration_id uuid', paidConnectMigration)],
      [changeRpcHeader('public.confirm_plaid_pilot_link(text,text)', 'p_public_fingerprint text', 'p_token_fingerprint text')],
      [changeRpcHeader('public.claim_plaid_pilot_link_v2(uuid,uuid,uuid,text)', 'dispatch_budget_ms bigint', 'budget_ms bigint')],
      [changeRpcHeader('public.claim_plaid_pilot_exchange_v2(uuid,uuid,text,text,uuid,text)', 'claim_id uuid', 'claim_id text')],
      [changeRpcHeader('public.read_plaid_pilot_availability_v1(uuid,uuid,uuid,text)', 'period_ends_at timestamptz',
        'period_ends_at timestamp', paidConnectMigration)],
      ['alter function public.claim_plaid_pilot_link_v2(uuid,uuid,uuid,text) strict'],
      ['grant execute on function mintea_connect.open_link_status(uuid,uuid,boolean,timestamptz) to service_role'],
      ['grant execute on function mintea_connect.settle_incomplete_link(uuid,text,text) to authenticated'],
      ['alter function mintea_connect.open_link_status(uuid,uuid,boolean,timestamptz) volatile'],
      ['alter function mintea_connect.settle_incomplete_link(uuid,text,text) stable'],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('mintea_connect.open_link_status(uuid,uuid,boolean,timestamptz)'::regprocedure),
          'l.settlement_digest is null', 'l.settlement_digest is not null');
      end; $drift$`],
      [`do $drift$ begin
        execute replace(pg_get_functiondef('mintea_connect.settle_incomplete_link(uuid,text,text)'::regprocedure),
          '31 minutes', '1 minute');
      end; $drift$`],
      ['revoke execute on function public.confirm_plaid_pilot_link(text,text) from service_role'],
      ['alter table mintea_connect.link_starts disable trigger connect_keep_start'],
      ['grant select (link_digest) on mintea_connect.link_starts to authenticated'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_link_digest_key'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_public_digest_key'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_household_id_starts_at_fkey'],
      ['alter table mintea_connect.link_starts alter column claimed drop default'],
      ['alter table mintea_connect.link_starts alter column owner_digest drop not null'],
      ['alter table mintea_connect.link_starts alter column expires_at set default now()'],
      ['alter table mintea_connect.link_starts alter column expires_at set not null'],
      ['alter table mintea_connect.link_starts alter column settlement_digest set not null'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_owner_digest_check'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_expires_at_check'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_settlement_digest_check'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_check'],
      ['alter table mintea_connect.link_starts drop constraint link_starts_check1'],
      ['alter table mintea_connect.provider_windows disable trigger connect_retire_starts'],
      ['alter table mintea_connect.provider_windows alter column reviewed_carry set default 0'],
      ['alter table mintea_connect.provider_windows alter column starts drop default'],
      ['alter table mintea_connect.provider_windows drop constraint provider_windows_starts_check'],
      ['alter table mintea_connect.provider_windows alter column exchanges drop default'],
      ['alter table mintea_connect.provider_windows alter column exchanges drop not null'],
      ['alter table mintea_connect.provider_windows alter column carried_slots type bigint'],
      ['alter table mintea_connect.provider_windows drop constraint provider_windows_exchanges_check'],
      [`alter table mintea_connect.provider_windows drop constraint provider_windows_exchanges_check,
        add constraint provider_windows_exchanges_check check (exchanges between 0 and 2) not valid`],
      ['alter table mintea_connect.provider_windows drop constraint provider_windows_household_id_fkey'],
      [`alter table mintea_connect.provider_windows drop constraint provider_windows_household_id_fkey,
        add foreign key (household_id) references mintea_connect.policy(household_id) not valid`],
      ['alter table mintea_plaid_escrow.removed_items disable trigger connect_record_retired_item'],
      ['alter table public.plaid_exchange_requests disable trigger connect_record_retired_exchange'],
      ['grant execute on function public.claim_plaid_pilot_link_v2(uuid,uuid,uuid,text) to anon'],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        const verified = await read();
        assert.equal(verified.plaid_exchange_guard, !exchangeChanged, drift);
        assert.equal(verified.plaid_pilot_guard, !pilotChanged, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }, { deferFrom: connectSeatsMigration.split('/').at(-1) }));

test('the release check verifies private rule scope, authoring, capture and all four reviewed file writers', () =>
  scenario(async (db) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [canonicalVersions]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const clean = await read();
    assert.equal(clean.contract, release);
    assert.equal(clean.capture_guard, true);
    assert.equal(clean.manual_account_rule_guard, true);
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);

    const change = (fn, from, to) => `do $drift$ begin
      execute replace(pg_get_functiondef('${fn}'::regprocedure), '${from}', '${to}');
    end; $drift$`;
    const ruleLookup = 'public.read_manual_account_rule(uuid,timestamptz)';
    const changes = [
      `delete from supabase_migrations.schema_migrations where version = '${manualRuleRelease}'`,
      `update mintea_deploy.backend set contract = '${plaidPilotRelease}'`,
      `revoke execute on function ${manualRuleRpc} from authenticated`,
      `grant execute on function ${manualRuleRpc} to authenticated with grant option`,
      `grant execute on function ${manualRuleRpc} to anon`,
      `grant execute on function ${manualRuleRpc} to service_role`,
      `alter function ${manualRuleRpc} reset search_path`,
      `alter function ${manualRuleRpc} security invoker`,
      `alter function ${manualRuleRpc} parallel safe`,
      change(manualRuleRpc, 'source.updated_at is distinct from p_source_revision', 'false'),
      change(manualRuleRpc, 'and not t.source_transfer', ''),
      `grant execute on function ${ruleLookup} to anon`,
      `alter function ${ruleLookup} security definer`,
      change(ruleLookup, 'entry.updated_at = p_source_revision', 'true'),
      change(ruleLookup, 'and not entry.source_transfer', ''),
      change('public.save_transaction_rule(uuid,uuid,uuid,boolean)', 'not candidate.is_manual', 'true'),
      change('public.transaction_rule_history_preview(uuid)', 'not rule.manual_account_only', 'true'),
      'grant execute on function public.update_transaction_rule_tag(uuid,timestamptz,uuid) to anon',
      'grant create on schema mintea_manual_rules to authenticated',
      'grant usage on schema mintea_manual_rules to service_role',
      'grant execute on function mintea_manual_rules.apply_capture() to authenticated',
      'alter function mintea_manual_rules.actions(uuid,uuid,text,bigint,text,uuid) security definer',
      'create function public.create_manual_account_rule(uuid) returns boolean language sql as $$ select true $$',
      'grant update (manual_account_only) on public.transaction_rules to authenticated',
      'alter table public.transaction_rules alter column manual_account_only set default true',
      'alter table public.transactions alter column source_transfer set default true',
      'alter table public.transaction_rules disable row level security',
      'drop policy transaction_rules_manual_owner on public.transaction_rules',
      `alter policy transaction_rules_manual_owner on public.transaction_rules
        using (not manual_account_only or exists (select 1 from public.accounts a where a.owner_user_id = (select auth.uid())))
        with check (not manual_account_only or exists (select 1 from public.accounts a where a.owner_user_id = (select auth.uid())))`,
      'alter table public.transaction_rules disable trigger transaction_rules_guard_manual_scope',
      `create or replace trigger transaction_rules_guard_manual_assignment before update of category_id on public.transaction_rules
        for each row execute function mintea_manual_rules.guard_assignment()`,
      `create or replace trigger manual_capture_apply_opted_in_rules after update of transaction_id on public.manual_transaction_requests
        for each row when (old.transaction_id is null and new.transaction_id is not null or new.counterpart_id is null)
        execute function mintea_manual_rules.apply_capture()`,
      `create or replace trigger manual_capture_apply_opted_in_rules after update of transaction_id on public.manual_transaction_requests
        for each row when (old.transaction_id is null and new.transaction_id is not null and new.counterpart_id is null)
        execute function mintea_manual_rules.apply_capture()`,
    ];
    const skipCaptureRpc = 'public.capture_manual_transaction(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid[],uuid,text,text,boolean)';
    const captureChanges = [
      `delete from supabase_migrations.schema_migrations where version = '${skipCaptureRelease}'`,
      `grant execute on function ${skipCaptureRpc} to authenticated with grant option`,
      `alter function ${skipCaptureRpc} strict`,
      `alter function ${skipCaptureRpc} security invoker`,
      'alter table public.manual_transaction_requests alter column skip_saved_rules set default true',
      'grant update (skip_saved_rules) on public.manual_transaction_requests to authenticated',
      'create function public.capture_manual_transaction(uuid) returns boolean language sql as $$ select true $$',
      change(skipCaptureRpc, 'or receipt.skip_saved_rules is distinct from p_skip_saved_rules', ''),
      change(skipCaptureRpc, 'or mintea_manual_rules.eligible_account(source_account, caller_id) is not true', ''),
    ];
    const projected = (fn) => change(fn, 'and not proposed.source_transfer', '');
    for (const [drift, guard] of [
      ...changes.map((sql) => [sql, 'manual_account_rule_guard']),
      ...captureChanges.map((sql) => [sql, 'capture_guard']),
      ...[csvMatcherRpc, importRpcs[1]].map((fn) => [projected(fn), 'csv_guard']),
      [change(importRpcs[0], 'p_rows, true', 'p_rows, false'), 'csv_guard'],
      [change(csvMatcherRpc, "signal.label ~ ''[[:alpha:]]''", 'true'), 'csv_guard'],
      [`grant execute on function ${csvMatcherRpc} to service_role`, 'csv_guard'],
      [`delete from supabase_migrations.schema_migrations where version = '${csvOverrideRelease}'`, 'csv_guard'],
      [change(csvOverrideImportRpc, 'p_override_evidence is distinct from evidence', 'false'), 'csv_guard'],
      [change(csvOverrideImportRpc, 'for share of posting', 'for key share of posting'), 'csv_guard'],
      [`delete from supabase_migrations.schema_migrations where version = '${csvPostingLockRelease}'`, 'csv_guard'],
      [change(csvOverrideEvidenceRpc, 'for share of tx', 'for key share of tx'), 'csv_guard'],
      [`revoke execute on function ${csvOverrideImportRpc} from authenticated`, 'csv_guard'],
      [`grant execute on function ${csvOverrideImportRpc} to authenticated with grant option`, 'csv_guard'],
      [`grant execute on function ${csvOverrideEvidenceRpc} to service_role`, 'csv_guard'],
      [change(statementRpc, 'p_rows, false', 'p_rows, true'), 'statement_import_guard'],
      ...[statementRpc, walletRpc].map((fn) => [projected(fn), 'statement_import_guard']),
      [change(walletRpc, ' or r.card_payment is true', ''), 'statement_import_guard'],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read())[guard], false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

test('the release check verifies the private property estimate budget without reading its settings or usage', () =>
  scenario(async (db) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [canonicalVersions]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const clean = await read();
    assert.equal(clean.contract, release);
    assert.equal(clean.property_estimate_guard, true);
    await db.exec(`update mintea_property_estimates.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 3;
      insert into mintea_property_estimates.service_usage values ('2026-12-01', 1)`);
    assert.deepEqual(await read(), clean);
    assert.deepEqual(await rows(db, launchHoldSql), [{ held: false }]);
    await db.exec('update mintea_property_estimates.policy set enabled = false');
    assert.deepEqual(await rows(db, launchHoldSql), [{ held: true }]);
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${propertyEstimateRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${monthlyConsentRelease}'`,
      'alter table mintea_property_estimates.monthly_consents disable row level security',
      'alter table mintea_property_estimates.monthly_consents drop constraint monthly_consents_owner_id_fkey',
      'alter table mintea_property_estimates.monthly_consents drop constraint monthly_consents_account_id_fkey',
      'alter table mintea_property_estimates.monthly_consents drop constraint monthly_consents_check',
      'alter table mintea_property_estimates.monthly_consents alter column membership_token drop not null',
      'alter table mintea_property_estimates.monthly_consents add column provider_payload text',
      'grant select (owner_id) on mintea_property_estimates.monthly_consents to authenticated',
      'drop index mintea_property_estimates.monthly_estimate_one_open_consent',
      'alter table public.property_details disable trigger rentcast_project_monthly_consent',
      'grant execute on function mintea_property_estimates.active_monthly_consent(uuid) to service_role',
      'alter function public.read_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid) security invoker',
      'revoke execute on function public.change_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid,text,text,timestamptz,uuid) from service_role',
      'grant execute on function public.save_rentcast_property_value(uuid,uuid,uuid,timestamptz,bigint,bigint,bigint,boolean,boolean) to authenticated',
      `do $drift$ begin
        execute replace(pg_get_functiondef('mintea_property_estimates.monthly_disclosure()'::regprocedure),
          'monthly-property-estimates', 'other-purpose');
      end; $drift$`,
      `update mintea_deploy.backend set contract = '${manualRuleRelease}'`,
      `alter function ${propertyEstimateRpc} security invoker`,
      `alter function ${propertyEstimateRpc} reset search_path`,
      `grant execute on function ${propertyEstimateRpc} to anon`,
      `grant execute on function ${propertyEstimateRpc} to authenticated`,
      `revoke execute on function ${propertyEstimateRpc} from service_role`,
      `grant execute on function ${propertyEstimateRpc} to service_role with grant option`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${propertyEstimateRpc}'::regprocedure),
          'requests >= limits.household_monthly_limit', 'requests > limits.household_monthly_limit');
      end; $drift$`,
      'grant usage on schema mintea_property_estimates to service_role',
      'grant select on mintea_property_estimates.household_usage to authenticated',
      'grant update (enabled) on mintea_property_estimates.policy to authenticated',
      'alter table mintea_property_estimates.policy alter column enabled set default true',
      'alter table mintea_property_estimates.service_usage disable row level security',
      'alter table mintea_property_estimates.service_usage drop constraint service_usage_requests_check',
      'alter table mintea_property_estimates.household_usage drop constraint household_usage_pkey',
      'create policy extra on mintea_property_estimates.policy for select using (true)',
      'alter table mintea_property_estimates.active_property_requests disable row level security',
      'alter table mintea_property_estimates.active_property_requests drop constraint active_property_requests_account_id_fkey',
      'alter table mintea_property_estimates.active_property_requests alter column expires_at drop not null',
      'grant update (expires_at) on mintea_property_estimates.active_property_requests to service_role',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read()).property_estimate_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

test('registration release verifies the Auth trigger and status permissions without reading the allowance', () =>
  scenario(async (db) => {
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [canonicalVersions]);
    const read = async () => (await rows(db, releasedSchemaSql))[0];
    const status = async () => (await rows(db, 'select public.mintea_signup_open() as available'))[0].available;
    const baseline = await read();
    assert.equal(baseline.registration_budget_guard, true);
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);
    assert.equal(await status(), false);
    assert.deepEqual(await rows(db, launchHoldSql), [{ held: true }]);
    await db.exec(fictionalSignup);
    assert.deepEqual(await rows(db, ledgerReadySql), []);
    assert.equal(await status(), true);

    await db.exec("update mintea_registration.policy set activated = true, lifetime_limit = 2");
    const reader = 'd1148000-0000-4000-8000-000000000001';
    await db.query("insert into auth.users (id, email) values ($1, 'funded-signup@example.test')", [reader]);
    assert.deepEqual(await rows(db, 'select used from mintea_registration.policy'), [{ used: 1 }]);
    assert.equal(await status(), true);
    await db.exec('update mintea_registration.policy set lifetime_limit = 0');
    assert.equal(await status(), false);
    await assert.rejects(db.exec('update mintea_registration.policy set used = 0'), /allowance cannot be reset/);
    await assert.rejects(db.exec('update mintea_registration.policy set activated = false, lifetime_limit = null, used = 0'),
      /allowance cannot be reset/);
    for (const remove of ['delete from', 'truncate']) {
      await assert.rejects(db.exec(`${remove} mintea_registration.policy; insert into mintea_registration.policy default values`),
        /allowance policy cannot be removed/);
    }
    await assert.rejects(db.exec('insert into mintea_registration.policy default values'), /duplicate key value/);
    assert.equal(await status(), false);
    assert.deepEqual(await rows(db, 'select used from mintea_registration.policy'), [{ used: 1 }]);
    assert.deepEqual(await read(), baseline);
    await db.exec('update mintea_registration.launch set us_email=false');
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);

    for (const brokenPolicy of [
      `alter table mintea_registration.policy disable trigger registration_keep_lifetime_usage;
        delete from mintea_registration.policy`,
      `alter table mintea_registration.policy drop constraint policy_check;
        update mintea_registration.policy set lifetime_limit = null`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(brokenPolicy);
        assert.equal(await status(), false);
        await assert.rejects(db.exec("insert into auth.users (id, email) values (gen_random_uuid(), 'denied@example.test')"),
          /New accounts are unavailable/);
      } finally {
        await db.exec('rollback');
      }
    }

    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${registrationRelease}'`,
      `update mintea_deploy.backend set contract = '${skipCaptureRelease}'`,
      'alter table auth.users disable trigger on_auth_user_created',
      'alter table mintea_registration.policy disable trigger registration_keep_lifetime_usage',
      'alter table mintea_registration.policy disable trigger registration_keep_policy_on_truncate',
      'alter table mintea_registration.policy disable row level security',
      'alter table mintea_registration.policy alter column activated set default true',
      'alter table mintea_registration.policy drop constraint policy_pkey',
      'grant select (used) on mintea_registration.policy to service_role',
      'grant usage on schema mintea_registration to anon',
      'grant execute on function mintea_registration.claim() to service_role',
      `delete from supabase_migrations.schema_migrations where version='${eligibilityRelease}'`,
      'grant execute on function public.begin_mintea_signup(text,boolean,text) to service_role',
      'grant execute on function public.withdraw_mintea_declaration() to anon',
      `delete from supabase_migrations.schema_migrations where version = '${expiryRelease}'`,
      'grant execute on function public.read_mintea_declaration() to service_role',
      'grant usage on schema mintea_ephemeral_retention to authenticated',
      'grant execute on function mintea_ephemeral_retention.prune(text,timestamptz,integer,text) to service_role',
      'drop index mintea_registration.signup_expiry',
      'revoke execute on function public.mintea_signup_open() from anon',
      'alter function mintea_registration.record_signup(auth.users) security definer',
      'alter table mintea_registration.launch alter column us_email set default true',
      'alter table mintea_registration.launch disable trigger invalidate_signup_forms',
      'alter table mintea_registration.declarations drop constraint declarations_user_id_fkey',
      'alter table mintea_registration.pending_signup disable row level security',
      'grant select (market) on mintea_registration.declarations to authenticated',
      'grant execute on function public.handle_new_user() to authenticated',
      'grant execute on function public.mintea_registration_available() to service_role',
      'revoke execute on function public.mintea_registration_available() from anon',
      'alter function public.mintea_registration_available() volatile',
      'create function public.mintea_registration_available(integer) returns boolean language sql as $$ select true $$',
      `do $$ begin
        execute replace(pg_get_functiondef('public.handle_new_user()'::regprocedure),
          'if not mintea_registration.claim() then', 'if false then');
      end $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await read()).registration_budget_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

function assertConnectGatewayAuth(config) {
  for (const [name, verifyJwt] of [
    ['connect-billing', true],
    ['connect-balance', true],
    ['connect-billing-webhook', false],
  ]) {
    const sections = config.split(`\n[functions.${name}]\n`);
    assert.equal(sections.length, 2, name);
    const settings = sections[1].split('\n[', 1)[0];
    assert.equal(settings.match(/^verify_jwt[ \t]*=[ \t]*(true|false)$/m)?.[1], String(verifyJwt), name);
  }
}

test('each deployed Edge entry point is in the release inventory with its expected Connect gateway policy', () => {
  const directory = 'supabase/functions';
  const functions = readdirSync(directory).filter((name) => existsSync(join(directory, name, 'index.ts')));
  assert.deepEqual([...clientFunctions].sort(), functions.sort());
  for (const name of ['notification-email-feedback', 'native-push-dispatch']) {
    assert.match(readFileSync(join(directory, name, 'index.ts'), 'utf8'), /Deno\.serve\(withServicePreflight\(/);
  }
  for (const name of connectFunctions) {
    assert.ok(!legacyFunctions.includes(name));
    const source = readFileSync(join(directory, name, 'index.ts'), 'utf8');
    if (name === 'connect-billing') {
      // The loopback billing fixture explicitly opens sales. The deployed
      // entry must use the closed default and retain the common handler.
      assert.match(source, /function connectBillingHandler\(salesOpen = false\)\s*\{\s*return handler\(/);
      assert.match(source, /^Deno\.serve\(connectBillingHandler\(\)\);\s*$/m);
    } else {
      assert.match(source, /Deno\.serve\(handler\(/);
    }
  }
  assertConnectGatewayAuth(readFileSync('supabase/config.toml', 'utf8'));
});

test('web promotion verifies the exact schema and all client endpoints without sending a user session', async () => {
  assert.ok(release >= connectBillingRelease);
  const observed = [];
  const authProbes = [];
  const reads = [];
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(new URL(url).origin, origin);
    if (options.method === 'GET') {
      assert.deepEqual(options.headers, { apikey: 'sb_publishable_fixture' });
      assert.equal(options.credentials, 'omit');
      assert.equal(options.body, undefined);
      reads.push(url.split('/').at(-1));
      if (url.endsWith('/rest/v1/rpc/mintea_release_version') ||
          url.endsWith('/rest/v1/rpc/mintea_distribution_version')) return Response.json(version);
      if (url.endsWith('/auth/v1/settings')) {
        return Response.json({ disable_signup: true, external: { email: true, anonymous_users: false }, mailer_autoconfirm: false });
      }
      assert.match(url, /\/rest\/v1\/rpc\/mintea_(signup_open|registration_available)$/);
      return Response.json(false);
    }
    if (options.method === 'POST') {
      authProbes.push(url.split('/').at(-1));
      return new Response(null, { status: 401 });
    }
    assert.equal(options.method, 'OPTIONS');
    assert.equal(options.headers, undefined);
    observed.push(url.split('/').at(-1));
    return new Response(null, { headers: clientHeaders });
  };
  assert.equal(await ready(env, request), true);
  assert.deepEqual(observed, clientFunctions);
  assert.deepEqual(reads, ['mintea_release_version', 'settings', 'mintea_signup_open',
    'mintea_registration_available', 'mintea_release_version', 'mintea_distribution_version']);
  assert.deepEqual(authProbes.sort(), ['connect-balance', 'connect-billing', 'connect-billing-webhook', 'connect-billing-webhook']);
  let markerReads = 0;
  assert.equal(await ready(env, (url, options) => url.endsWith('/mintea_release_version') && ++markerReads === 2
    ? Response.json(release)
    : request(url, options)), false);
  assert.equal(markerReads, 2);
  for (const result of [
    Response.json(null), Response.json(false), Response.json({ version }), Response.json([version]),
    Response.json(release), Response.json(recipientRelease + '@' + revision), Response.json(release + '@' + 'b'.repeat(40)),
    Response.json(version, { status: 206 }), Response.json(version, { status: 404 }),
    new Response(JSON.stringify(version)), new Response('broken', { headers: { 'content-type': 'application/json' } }),
    new Response(' '.repeat(32768) + JSON.stringify(version), { headers: { 'content-type': 'application/json' } }),
  ]) {
    assert.equal(await ready(env, (url, options) => url.endsWith('/mintea_distribution_version')
      ? result : request(url, options)), false);
  }
  for (const stale of clientFunctions) {
    assert.equal(await ready(env, (url, options) => url.endsWith('/' + stale)
      ? new Response(null, { headers: { 'X-Mintea-Release': maintenanceVersion } })
      : request(url, options)), false);
  }
  for (const status of [404, 500, 503]) {
    assert.equal(await ready(env, async () => new Response(null, { status })), false);
  }
  for (const prior of ['old', '20261222130000@' + revision, '20261222132000@' + revision, '20261222133000@' + revision,
    '20261222140000@' + revision, '20261222142000@' + revision, '20261222144000@' + revision,
    '20261222146000@' + revision, '20261222150000@' + revision, '20261222151000@' + revision,
    '20261222152000@' + revision, '20261222153000@' + revision, '20261222154000@' + revision, '20261222155000@' + revision,
    '20261222160000@' + revision, '20261222161000@' + revision, '20261223013000@' + revision, '20261223022000@' + revision,
    '20261223033000@' + revision, '20261224020000@' + revision, '20261224030000@' + revision, '20261224040000@' + revision,
    '20261224050000@' + revision, '20261224060000@' + revision, previousBillRelease + '@' + revision,
    firstActivityRelease + '@' + revision, splitActivityRelease + '@' + revision, bridgeRelease + '@' + revision,
    creditRelease + '@' + revision, statementRelease + '@' + revision, searchRelease + '@' + revision, camtRelease + '@' + revision,
    exchangeRelease + '@' + revision, balanceExportRelease + '@' + revision, savingsPlanRelease + '@' + revision,
    scopedGoalRelease + '@' + revision, balanceCoverageRelease + '@' + revision, coverageLossRelease + '@' + revision,
    moveRelease + '@' + revision, occurrenceRelease + '@' + revision, assignmentRelease + '@' + revision,
    renewalRelease + '@' + revision, receiptUploadRelease + '@' + revision, deskRelease + '@' + revision, activationRelease + '@' + revision,
    literalSearchRelease + '@' + revision, confirmationRelease + '@' + revision, appleCardRelease + '@' + revision,
    finalChargeRelease + '@' + revision, lateCardRelease + '@' + revision, walletPaymentRelease + '@' + revision, savingsQueueRelease + '@' + revision,
    suggestionRelease + '@' + revision, deletionRecoveryRelease + '@' + revision, subscriptionTransferEvidenceRelease + '@' + revision,
    environmentMergeRelease + '@' + revision, playbookRelease + '@' + revision, returnChecksRelease + '@' + revision,
    recentMatchRelease + '@' + revision, plannedUndoRelease + '@' + revision,
    chargeReadRelease + '@' + revision, savingsAttentionRelease + '@' + revision, publicationRelease + '@' + revision,
    simplefinPostingRelease + '@' + revision, simplefinReceiptRelease + '@' + revision,
    simplefinRecheckRelease + '@' + revision, simplefinOverlapRelease + '@' + revision, simplefinStopRelease + '@' + revision,
    balanceCostRelease + '@' + revision, plaidPilotRelease + '@' + revision, manualRuleRelease + '@' + revision,
    propertyEstimateRelease + '@' + revision, cachedCoverageRelease + '@' + revision, pilotAdmissionRelease + '@' + revision,
    skipCaptureRelease + '@' + revision, adjacentCsvRelease + '@' + revision, connectSeatsRelease + '@' + revision,
    linkPreviewRelease + '@' + revision, incompleteCoverageRelease + '@' + revision, csvPostingLockRelease + '@' + revision,
    privatePlaidItemsRelease + '@' + revision, recipientRelease + '@' + revision, release, release + '@' + 'a'.repeat(40)]) {
    // A migration marker with no verified worker revision must not promote.
    assert.equal(await ready(env, async () => Response.json(prior)), false);
  }
  assert.equal(await ready(env, async (url, init) => url.endsWith('plaid-sync')
    ? new Response(null, { headers: { 'X-Mintea-Release': release + '@' + 'a'.repeat(40) } })
    : request(url, init)), false);
  assert.equal(await ready(env, async (url, init) => url.endsWith('plaid-sync')
    ? new Response(null, { headers: { 'X-Mintea-Release': simplefinStopRelease + '@' + revision } })
    : request(url, init)), false);
  assert.equal(await ready(env, async (url, init) => url.endsWith('savings-transfer-worker')
    ? new Response(null, { headers: { 'X-Mintea-Release': '20261224050000@' + revision } })
    : request(url, init)), false);
  assert.equal(await ready(env, async (url, init) => url.endsWith('notification-evaluate')
    ? new Response(null, { headers: { 'X-Mintea-Release': '20261224060000@' + revision } })
    : request(url, init)), false);
  assert.equal(await ready(env, async (url, init) => url.endsWith('notification-evaluate')
    ? new Response(null, { headers: { 'X-Mintea-Release': firstActivityRelease + '@' + revision } })
    : request(url, init)), false);
  assert.equal(await ready(env, async (url, init) => url.endsWith('plaid-sync')
    ? new Response(null, { headers: { 'X-Mintea-Release': appleCardRelease + '@' + revision } })
    : request(url, init)), false);
  assert.equal(await ready(env, async () => new Response('interrupted')), false);
  assert.equal(await ready(env, async () => { throw new TypeError('offline'); }), false);
  assert.equal(await checkWorkers(['plaid-sync'], release, async () => { throw new DOMException('timeout', 'TimeoutError'); }), false);
  await assert.rejects(ready(env, async () => new Response(null, { status: 401 })), /rejected/);
  await assert.rejects(ready({ ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://elsewhere.test' }, request), /HTTPS root/);
  assert.equal(await checkWorkers(legacyFunctions, version, async () =>
    new Response(null, { status: 503, headers: clientHeaders })), false);
  let waited = 0;
  await assert.rejects(waitForRelease(async () => false, 3, async (ms) => { waited += ms; }), /unavailable/);
  assert.equal(waited, 30000);
  let attempts = 0;
  const timeout = 35 * 60 * 1000;
  let elapsed = 0;
  await assert.rejects(waitForRelease(async () => {
    attempts++;
    elapsed += 24000;
    return false;
  }, 141, async (ms) => { elapsed += ms; }, () => elapsed), /unavailable/);
  assert.equal(attempts, Math.ceil(timeout / 39000));
  assert.equal(elapsed, timeout);
});

test('Connect release checks require 401 on empty and untrusted requests without sending a client secret', async () => {
  const region = 'eu-west-1';
  for (const [failedWorker, failedAuth] of [
    [null, null], ['connect-balance', null], ['connect-billing', null],
    ['connect-billing-webhook', null], ['connect-billing-webhook', 'invalid'],
  ]) {
    const calls = [];
    const result = await checkWorkers(connectFunctions, version, async (url, options) => {
      const target = new URL(url);
      const name = target.pathname.split('/').at(-1);
      assert.equal(target.origin, origin);
      assert.equal(target.searchParams.get('forceFunctionRegion'), region);
      assert.equal(options.headers['x-region'], region);
      if (options.method === 'OPTIONS') {
        return new Response(null, { headers: { ...clientHeaders, 'x-sb-edge-region': region } });
      }
      assert.equal(options.method, 'POST');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.body, '{}');
      const authorization = options.headers.authorization;
      assert.deepEqual(options.headers, authorization === undefined
        ? { 'x-region': region, 'content-type': 'application/json' }
        : { 'x-region': region, 'content-type': 'application/json', authorization: 'Bearer mintea-release-probe-invalid' });
      calls.push([name, authorization ?? null]);
      const unexpected = failedWorker === name && (authorization === undefined ? null : 'invalid') === failedAuth;
      return new Response(null, { status: unexpected ? 200 : 401 });
    }, region);
    assert.equal(result, failedWorker === null);
    assert.deepEqual(calls.sort(), [
      ['connect-balance', null], ['connect-billing', null], ['connect-billing-webhook', null],
      ['connect-billing-webhook', 'Bearer mintea-release-probe-invalid'],
    ]);
  }
});

test('the drain requires each SDK region to serve its new handlers locally', async () => {
  assert.deepEqual(edgeRegions, Object.values(FunctionRegion).filter((region) => region !== 'any').sort());
  const seen = new Set();
  const check = (wrongRegion) => checkRegions(['plaid-sync', 'plaid-webhook'], version, async (url, init) => {
    const region = init.headers['x-region'];
    const endpoint = new URL(url);
    assert.equal(endpoint.searchParams.get('forceFunctionRegion'), region);
    seen.add(region);
    const actual = region === wrongRegion && endpoint.pathname.endsWith('/plaid-webhook') ? 'us-east-1' : region;
    return new Response(null, { headers: { ...clientHeaders, 'x-sb-edge-region': actual } });
  });
  assert.equal(await check(null), true);
  assert.deepEqual([...seen], edgeRegions);
  assert.equal(await check('eu-west-1'), false);
});

test('maintenance handles CORS without acknowledging an unprocessed webhook', async () => {
  let handle;
  runInNewContext(readFileSync('scripts/release/maintenance.ts', 'utf8'), {
    Deno: { serve: (fn) => { handle = fn; } }, Response,
  });
  const options = await handle({ method: 'OPTIONS' });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('x-mintea-release'), maintenanceVersion);
  for (const method of ['POST', 'GET', 'DELETE']) {
    const result = await handle({ method });
    assert.equal(result.status, 503);
    assert.equal(result.headers.get('retry-after'), '60');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.match((await result.json()).error, /try again/i);
  }
});

const earlyLaunchWorkers = ['transaction-receipt', 'native-push-dispatch'];
const addedLaunchWorkers = [...earlyLaunchWorkers, 'savings-transfer-worker', 'credit-report', 'simplefin-connect', 'connect-billing'];
const allLaunchWorkers = [
  'address-search', 'email-welcome', 'notification-dispatch', 'plaid-exchange',
  'plaid-link-token', 'plaid-sync', 'property-value', ...addedLaunchWorkers,
];

const closedAuth = { disable_signup: true, mailer_autoconfirm: false, external: { email: true, anonymous_users: false } };
function harness({ populated = true, upgraded = false, fenced = upgraded, published = upgraded, fail, compatible = true,
  signupReply, publicClient = env,
  hook = true, postgres17 = true, activityCollation = true, agentEnvelope = false, recoveryRevision = revision,
  mainMovesAfter, through, runAttempt = '1', workflow, pauseNames = published ? bankCutoverFunctions : legacyFunctions } = {}) {
  const order = [];
  const temps = [];
  const queryFiles = [];
  const stdout = (rows) => JSON.stringify(agentEnvelope ? { rows } : rows);
  const run = (args, capture) => {
    assert.ok(args.every(arg => Buffer.byteLength(arg) < 128 * 1024), 'CLI argument exceeds the Linux runner limit');
    if (capture && args.at(-2) === '--file') {
      const file = args.at(-1);
      queryFiles.push(file);
      assert.equal(statSync(dirname(file)).mode & 0o077, 0);
      assert.equal(statSync(file).mode & 0o077, 0);
      const sql = readFileSync(file, 'utf8');
      assert.equal(sql, releasedSchemaSql);
      if (fail === 'read-query-file') throw new Error('synthetic file query failure');
      if (fail === 'invalid-query-response') return 'unparseable';
      args = [...args.slice(0, -2), sql];
    }
    if (capture) assert.deepEqual(args.slice(0, -1), ['db', 'query', '--linked', '--output', 'json', '--agent', 'no']);
    if (capture && args.at(-1) === launchHoldSql) return stdout(fail === 'missing-launch-hold' ? [] : [{ held: fail !== 'open-registration' }]);
    if (capture && args.at(-1) === historyCatalogSql) return stdout([{ ...standard, ledger: populated || upgraded }]);
    if (capture && args.at(-1).includes('json_agg(version')) {
      const versions = upgraded ? canonicalVersions : initial;
      return stdout([{ versions: through && !order.includes('db push') ? versions.filter(v => v <= through) : versions }]);
    }
    if (capture && args.at(-1).includes('revision is not null')) {
      order.push('check-publication');
      return stdout([{ published }]);
    }
    if (capture && args.at(-1).includes('set revision = null')) {
      order.push('invalidate-revision');
      return stdout([{ revision: fail === 'invalidate-revision' ? revision : null }]);
    }
    if (capture && args.at(-1).includes('update mintea_deploy.backend')) {
      assert.ok(args.at(-1).includes(launchHoldSql));
      if (fail === 'hold-changed') return stdout([]);
      order.push('confirm-revision');
      assert.match(args.at(-1), new RegExp(revision));
      return stdout([{ revision }]);
    }
    if (capture && args.at(-1).includes('mintea_release_version() as contract')) {
      order.push('verify-schema');
      assert.equal(args.at(-1), releasedSchemaSql);
      assert.match(args.at(-1), /recurring_bill_account_guard/);
      assert.match(args.at(-1), /supabase_migrations\.schema_migrations where version = '20261222154500'/);
      assert.match(args.at(-1), /finish_account_deletion\(uuid\)/);
      assert.match(args.at(-1), /supabase_migrations\.schema_migrations where version = '20261223014000'/);
      assert.match(args.at(-1), /supabase_migrations\.schema_migrations where version = '20261223015000'/);
      assert.match(args.at(-1), /capture_manual_transaction\(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid\[\],uuid,text,text\)/);
      for (const signature of [...correctionRpcs, ...billPaymentRpcs, ...activityPageRpcs, bridgeRpc, reviewDateRpc, statementRpc, walletRpc, savingsPlanRpc, savingsPlanLock, balanceHistoryExportRpc]) assert.ok(args.at(-1).includes(signature));
      for (const signature of scopedSavingsGoalRpcs) assert.ok(args.at(-1).includes(signature));
      for (const signature of [beginBalanceObservationRpc, balanceObservationRpc, realtimeBalanceObservationRpc,
        finishPlaidSetupRpc, visibleBankConnectionsRpc, privateBalanceObservation, claimPaidBalanceRpc,
        claimPlaidPilotLinkRpc, claimPlaidPilotExchangeRpc, reservePlaidPilot, beginPlaidPilotExchange]) {
        assert.ok(args.at(-1).includes(signature));
      }
      assert.ok(args.at(-1).includes("supabase_migrations.schema_migrations where version = '20261225134000'"));
      assert.ok(args.at(-1).includes("supabase_migrations.schema_migrations where version = '20261225141500'"));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${boundedMovePatch}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${moveGenerationPatch}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${versionedMovePatch}'`));
      for (const signature of [previewMoveRpc, prepareMoveRpc, checkMoveRpc, legacyMoveRpc, writeMoveRpc, processMoveRpc]) {
        assert.ok(args.at(-1).includes(signature));
      }
      assert.match(args.at(-1), /manual_transaction_requests_move_authorization_pair/);
      assert.ok(args.at(-1).includes("supabase_migrations.schema_migrations where version = '20261225152000'"));
      assert.ok(args.at(-1).includes("supabase_migrations.schema_migrations where version = '20261225161000'"));
      assert.ok(args.at(-1).includes("supabase_migrations.schema_migrations where version = '20261225164000'"));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${receiptUploadRelease}'`));
      assert.ok(args.at(-1).includes(receiptUploadRpc));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${appleCardRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${finalChargeRelease}'`));
      assert.ok(args.at(-1).includes(finalChargeRpc));
      assert.ok(args.at(-1).includes(chargeReadRpc));
      assert.ok(args.at(-1).includes(chargeRequestRpc));
      assert.ok(args.at(-1).includes(savingsReadRpc));
      assert.ok(args.at(-1).includes(publicationRead));
      assert.ok(args.at(-1).includes(simplefinReceiptRpc));
      assert.ok(args.at(-1).includes(finalChargeReceipt));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${lateCardRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${depositoryOverlapRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${depositoryCreditEvidenceRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${deletionRecoveryRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${subscriptionTransferEvidenceRelease}'`));
      assert.ok(args.at(-1).includes(deletionRecoveryRpc));
      assert.ok(args.at(-1).includes(depositoryOverlapRpc));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${walletPaymentRelease}'`));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${savingsQueueRelease}'`));
      assert.ok(args.at(-1).includes(savingsQueueRpc));
      assert.ok(args.at(-1).includes(legacySavingsQueueRpc));
      assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${environmentMergeRelease}'`));
      assert.ok(args.at(-1).includes(environmentReader));
      assert.ok(args.at(-1).includes(mergeEnvironmentPreview));
      for (const marker of [playbookRelease, returnChecksRelease, recentMatchRelease, plannedUndoRelease, chargeReadRelease,
        savingsAttentionRelease, publicationRelease, simplefinPostingRelease, simplefinReceiptRelease, simplefinRecheckRelease,
        simplefinLedgerLockRelease, versionedUndoRelease, scheduleReviewRelease, plannedOutcomeRelease, rateRelease, suggestionRelease,
        suggestionLockRelease, simplefinOverlapRelease, finalReturnCheckRelease, pendingFactsRelease, legacySavingsReturnRelease,
        simplefinReviewBindingRelease, creditSandboxRelease, simplefinStopRelease, balanceCostRelease, plaidPilotRelease, manualRuleRelease,
        propertyEstimateRelease, cachedCoverageRelease, pilotAdmissionRelease, skipCaptureRelease, registrationRelease,
        receiptBudgetRelease, adjacentCsvRelease, connectSeatsRelease, csvOverrideRelease, linkPreviewRelease, incompleteCoverageRelease,
        csvPostingLockRelease, privatePlaidItemsRelease, manualRefreshRelease, connectBillingRelease, connectBalanceRelease,
        initialHistoryRelease, closureRelease, retirementRelease, automationRelease, creditConsentRelease, storeRetirementsRelease,
        mailRelease, deletionReceiptRelease, familyVisibilityRelease, familyRoleRelease, accessNoticeRelease, accessGroupingRelease,
        quietRelease, coordinationRelease, permissionRelease, inviteRetentionRelease, monthlyConsentRelease,
        reviewReadRelease, accessAddressRelease, alertPriorityRelease, legacyHoldRelease, priorityRecheckRelease, outcomeRelease,
        mailCapacityRelease, mailChoiceRelease, mailHandoffRelease, waitingAlertRelease, boundReceiptRelease, eligibilityRelease, expiryRelease, familyLaunchRelease, receiptPrivacyRelease, optionalEmailRelease, recipientRelease, distributionRelease,
        mailChangesRelease, statementTextRelease, ledgerLabelRelease]) {
        assert.ok(args.at(-1).includes(`supabase_migrations.schema_migrations where version = '${marker}'`));
      }
      assert.ok(args.at(-1).includes('bill_concierge.revise_provider_scope()'));
      return stdout([{ contract: fail === 'incomplete' ? '20261221047000' : fail === 'previous-contract' ? adjacentCsvRelease : release,
        released: fail !== 'held', bill_guard: fail !== 'missing-bill-guard', deletion_guard: fail !== 'missing-deletion-guard',
        ledger_label_guard: fail === 'missing-ledger-label-result' ? undefined : fail !== 'missing-ledger-label-guard',
        statement_text_guard: fail === 'missing-statement-text-result' ? undefined : fail !== 'missing-statement-text-guard',
        distribution_guard: fail === 'missing-distribution-result' ? undefined : fail !== 'missing-distribution-guard',
        registration_budget_guard: fail === 'missing-registration-result' ? undefined : fail !== 'missing-registration-guard',
        receipt_budget_guard: fail === 'missing-receipt-budget-result' ? undefined : fail !== 'missing-receipt-budget-guard',
        connect_balance_guard: fail === 'missing-connect-balance-result' ? undefined : fail !== 'missing-connect-balance-guard',
        deletion_receipt_guard: fail === 'missing-deletion-receipt-result' ? undefined : fail !== 'missing-deletion-receipt-guard',
        family_visibility_guard: fail === 'missing-family-visibility-result' ? undefined : fail !== 'missing-family-visibility-guard',
        family_role_guard: fail === 'missing-family-role-result' ? undefined : fail !== 'missing-family-role-guard',
        access_notice_guard: fail === 'missing-access-notice-result' ? undefined : fail !== 'missing-access-notice-guard',
        notification_email_guard: fail === 'missing-email-result' ? undefined : fail !== 'missing-email-guard',
        connect_billing_guard: fail === 'missing-connect-billing-result' ? undefined : fail !== 'missing-connect-billing-guard',
        deletion_recovery_guard: fail !== 'missing-deletion-recovery-guard',
        capture_guard: fail !== 'missing-capture-guard',
        property_estimate_guard: fail === 'missing-property-estimate-result' ? undefined : fail !== 'missing-property-estimate-guard',
        manual_account_rule_guard: fail === 'missing-manual-rule-result' ? undefined : fail !== 'missing-manual-rule-guard',
        csv_guard: fail === 'missing-csv-result' ? undefined : fail !== 'missing-csv-guard',
        savings_guard: fail === 'missing-savings-result' ? undefined : fail !== 'missing-savings-guard',
        savings_plan_guard: fail === 'missing-savings-plan-result' ? undefined : fail !== 'missing-savings-plan-guard',
        savings_goal_scope_guard: fail === 'missing-goal-scope-result' ? undefined : fail !== 'missing-goal-scope-guard',
        transaction_edit_guard: fail === 'missing-edit-result' ? undefined : fail !== 'missing-edit-guard',
        private_goal_correction_guard: fail === 'missing-correction-result' ? undefined : fail !== 'missing-correction-guard',
        private_bill_payment_guard: fail === 'missing-payment-result' ? undefined : fail !== 'missing-payment-guard',
        chronological_activity_guard: fail === 'missing-activity-result' ? undefined : fail !== 'missing-activity-guard',
        activity_search_guard: fail === 'missing-search-result' ? undefined : fail !== 'missing-search-guard',
        simplefin_posting_guard: fail === 'missing-simplefin-posting-result' ? undefined : fail !== 'missing-simplefin-posting-guard',
        private_bridge_guard: fail === 'missing-bridge-result' ? undefined : fail !== 'missing-bridge-guard',
        credit_review_guard: fail === 'missing-review-result' ? undefined : fail !== 'missing-review-guard',
        plaid_exchange_guard: fail === 'missing-exchange-result' ? undefined : fail !== 'missing-exchange-guard',
        plaid_pilot_guard: fail === 'missing-plaid-pilot-result' ? undefined : fail !== 'missing-plaid-pilot-guard',
        savings_attention_guard: fail === 'missing-savings-attention-result' ? undefined : fail !== 'missing-savings-attention-guard',
        savings_recovery_queue_guard: fail === 'missing-savings-queue-result' ? undefined : fail !== 'missing-savings-queue-guard',
        savings_return_check_guard: fail === 'missing-return-check-result' ? undefined : fail !== 'missing-return-check-guard',
        plaid_merge_environment_guard: fail === 'missing-merge-environment-result' ? undefined : fail !== 'missing-merge-environment-guard',
        service_consent_guard: fail === 'missing-service-result' ? undefined : fail !== 'missing-service-guard',
        subscription_rate_review_guard: fail === 'missing-rate-result' ? undefined : fail !== 'missing-rate-guard',
        transaction_move_check_guard: fail === 'missing-move-check-result' ? undefined : fail !== 'missing-move-check-guard',
        receipt_upload_guard: fail === 'missing-receipt-upload-result' ? undefined : fail !== 'missing-receipt-upload-guard',
        balance_coverage_guard: fail === 'missing-balance-coverage-result' ? undefined : fail !== 'missing-balance-coverage-guard',
        plaid_balance_cost_guard: fail === 'missing-plaid-balance-cost-result' ? undefined : fail !== 'missing-plaid-balance-cost-guard',
        balance_history_export_guard: fail === 'missing-balance-history-result' ? undefined : fail !== 'missing-balance-history-guard',
        statement_import_guard: fail === 'missing-statement-result' ? undefined : fail !== 'missing-statement-guard',
        final_bill_charge_guard: fail === 'missing-final-charge-result' ? undefined : fail !== 'missing-final-charge-guard' }]);
    }
    if (capture) {
      assert.match(args.at(-1), /mintea_plaid_escrow\.removed_items/);
      assert.match(args.at(-1), /close_plaid_exchange\(uuid,text,uuid,boolean\)/);
      assert.ok(args.at(-1).includes("current_setting('server_version_num')::integer >= 170000"));
      assert.ok(args.at(-1).includes("to_regcollation('pg_catalog.pg_c_utf8')"));
      return stdout([{ populated, upgraded, compatible, protected: upgraded && hook, exchange_fenced: fenced,
        postgres_17_or_later: postgres17, activity_search_collation: activityCollation }]);
    }
    let command = args.slice(0, 2).join(' ');
    if (args[0] === 'link') command = 'link';
    if (args.includes('--dry-run')) command = 'dry-run';
    if (args.includes('--workdir')) {
      const temp = args[args.indexOf('--workdir') + 1];
      temps.push(temp);
      const base = join(temp, 'supabase');
      assert.deepEqual(readFileSync(join(base, 'config.toml')), readFileSync('supabase/config.toml'));
      assert.equal(existsSync(join(base, '.env.local')), false);
      if (args.at(-1) !== temp) {
        command = published ? 'pause-cutover' : 'pause';
        assert.deepEqual(readdirSync(join(base, 'functions')).sort(), [...pauseNames].sort());
        assert.deepEqual(args.slice(-pauseNames.length), pauseNames);
        for (const worker of pauseNames) {
          const content = readFileSync(join(base, 'functions', worker, 'index.ts'), 'utf8');
          assert.ok(content.includes(maintenanceVersion));
          assert.match(content, /status: 503/);
        }
      } else {
        const shared = join(base, 'functions', '_shared');
        assertConnectGatewayAuth(readFileSync(join(base, 'config.toml'), 'utf8'));
        assert.ok(readFileSync(join(shared, 'release.ts'), 'utf8').includes(version));
        assert.ok(readFileSync(join(shared, 'http.ts'), 'utf8').includes("'X-Mintea-Release': workerRelease"));
        for (const name of clientFunctions) {
          const path = join('functions', name, 'index.ts');
          assert.deepEqual(readFileSync(join(base, path)), readFileSync(join('supabase', path)));
        }
        const dwollaAccess = join('functions', 'savings-transfer-worker', 'dwollaAccess.mjs');
        assert.deepEqual(readFileSync(join(base, dwollaAccess)), readFileSync(join('supabase', dwollaAccess)));
        for (const entry of readdirSync(join(base, 'functions'), { recursive: true, withFileTypes: true })) {
          if (entry.isDirectory()) {
            assert.doesNotMatch(entry.name, /^\.|node_modules$/);
          } else {
            assert.ok(entry.isFile(), 'The release staging tree must omit symlinks');
            assert.match(entry.name, /\.(?:ts|mjs)$|^deno\.(?:jsonc?|lock)$/);
          }
        }
      }
    }
    if (args.includes('--file')) {
      assert.equal(args.at(-1), 'scripts/release/hold-writes.sql');
      command = 'hold';
    }
    order.push(command);
    if (command === fail) throw new Error('synthetic failure');
    if (command === 'db push') {
      upgraded = true;
      fenced = fail !== 'missing-fence';
    }
  };
  const check = async (names, expected) => {
    const paused = expected === maintenanceVersion;
    if (!paused) assert.equal(expected, version);
    assert.deepEqual(names, paused ? pauseNames : clientFunctions);
    order.push(paused ? 'verify-pause' : 'verify-release');
    return !(fail === 'drain' && order.includes(420000)) && (paused || fail !== 'verify-release');
  };
  const checkMain = () => {
    if (order.includes(mainMovesAfter)) throw new Error('The deployment checkout is no longer the current main revision.');
  };
  const deployment = { ...env, ...publicClient, MINTEA_RECOVERY_REVISION: recoveryRevision, GITHUB_RUN_ATTEMPT: runAttempt, ...workflow };
  const reads = [];
  const request = async (url, options) => {
    const path = url.slice(origin.length);
    reads.push({ url, options, after: order.at(-1) });
    const normal = path === '/auth/v1/settings' ? closedAuth : false;
    return signupReply ? signupReply(path, normal, order.at(-1)) : Response.json(normal);
  };
  return { order, reads, run: () => deployBackend({ env: deployment, run, check, checkMain, request, wait: async (ms) => { order.push(ms); } }),
    queryFiles, clean: () => temps.every((dir) => !existsSync(dir)) && queryFiles.every(file => !existsSync(dirname(file))) };
}

test('a backend rollout verifies the upstream signup pause before making changes and rechecks during cutover', async () => {
  const auth = '/auth/v1/settings';
  const now = '/rest/v1/rpc/mintea_signup_open';
  const old = '/rest/v1/rpc/mintea_registration_available';
  const stop = /Could not verify the signup pause/;
  const deferred = harness({ recoveryRevision: '' });
  assert.equal(await deferred.run(), false);
  assert.deepEqual(deferred.reads, []);
  for (const publicClient of [
    { EXPO_PUBLIC_SUPABASE_URL: 'https://wrong.example.test' }, { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'not-public' },
  ]) {
    const run = harness({ upgraded: true, publicClient });
    await assert.rejects(run.run(), stop);
    assert.deepEqual(run.reads, []);
    assert.deepEqual(run.order, ['link', 'dry-run', 'check-publication']);
  }
  for (const signupReply of [
    () => Response.json({ ...closedAuth, disable_signup: false }),
    () => Response.json({ ...closedAuth, external: { email: false, anonymous_users: false } }),
    () => Response.json({ ...closedAuth, external: { email: true, anonymous_users: true } }),
    () => Response.json({ ...closedAuth, mailer_autoconfirm: true }),
    () => Response.json({ ...closedAuth, disable_signup: 'true' }),
    () => new Response('unavailable', { status: 503 }),
    () => { throw new Error('untrusted provider details'); },
  ]) {
    const run = harness({ upgraded: true, signupReply });
    await assert.rejects(run.run(), stop);
    assert.deepEqual(run.order, ['link', 'dry-run', 'check-publication']);
    assert.deepEqual(run.reads.map(read => read.url), [origin + auth]);
  }
  const initial = harness({ signupReply: () => Response.json({}) });
  await assert.rejects(initial.run(), stop);
  assert.deepEqual(initial.order, ['link', 'dry-run']);
  const full = harness();
  assert.equal(await full.run(), true);
  assert.deepEqual(full.reads.map(({ url, after }) => [url, after]), [
    [origin + auth, 'dry-run'], [origin + auth, 'verify-pause'],
    ...[auth, now, old].map(path => [origin + path, 'verify-schema']),
    ...[auth, now, old].map(path => [origin + path, 'verify-release']),
  ]);
  for (const { options } of full.reads) {
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { apikey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY });
    assert.equal(options.body, undefined);
  }
  for (const [stage, changed] of [
    ['verify-pause', auth], ['verify-schema', now], ['verify-release', old], ['verify-release', auth],
  ]) {
    const run = harness({ signupReply: (path, normal, after) =>
      Response.json(path === changed && after === stage ? true : normal) });
    await assert.rejects(run.run(), stop);
    assert.equal(run.order.at(-1), stage);
    assert.equal(run.clean(), true);
    assert.equal(run.order.includes('confirm-revision'), false);
  }
});

test('the full release query fits the Linux CLI and its private files are removed on every outcome', async () => {
  for (const fail of [undefined, 'read-query-file', 'invalid-query-response']) {
    const probe = harness({ upgraded: true, fail });
    if (fail) await assert.rejects(probe.run(), fail === 'read-query-file' ? /synthetic file query failure/ : SyntaxError);
    else assert.equal(await probe.run(), true);
    assert.equal(probe.queryFiles.length, 1);
    assert.equal(probe.clean(), true);
    if (fail) assert.equal(probe.order.includes('confirm-revision'), false);
  }
});

test('a merge preflights an original installation without maintenance until the owner decides for this revision', async () => {
  const merged = harness({ recoveryRevision: '' });
  assert.equal(await merged.run(), false);
  assert.deepEqual(merged.order, ['link', 'dry-run']);
  for (const recoveryRevision of ['true', revision.slice(0, 8), 'd'.repeat(40)]) {
    const stale = harness({ recoveryRevision });
    await assert.rejects(stale.run(), /exact main revision/);
    assert.deepEqual(stale.order, []);
  }
  for (const options of [{ populated: false }, { upgraded: true }]) {
    const ordinary = harness({ ...options, recoveryRevision: '' });
    assert.equal(await ordinary.run(), true);
    assert.equal(ordinary.order.at(-1), 'confirm-revision');
  }
});

test('only a fresh owner dispatch for the exact protected main revision can defer a backup', async () => {
  const workflow = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_PROTECTED: 'true', GITHUB_REF_TYPE: 'branch',
    GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY_OWNER: 'operator', GITHUB_ACTOR: 'operator',
    GITHUB_TRIGGERING_ACTOR: 'operator', MINTEA_BACKUP_DEFERRED_REVISION: revision,
  };
  for (const change of [
    { GITHUB_EVENT_NAME: 'push' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REF_PROTECTED: 'false' },
    { GITHUB_REF: 'refs/heads/preview' }, { GITHUB_REF_TYPE: 'tag' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_RUN_ATTEMPT: undefined }, { GITHUB_ACTOR: 'reviewer' }, { GITHUB_TRIGGERING_ACTOR: 'reviewer' },
    { GITHUB_REPOSITORY_OWNER: undefined }, { MINTEA_BACKUP_DEFERRED_REVISION: '1' },
    { MINTEA_BACKUP_DEFERRED_REVISION: revision.slice(0, 8) }, { MINTEA_BACKUP_DEFERRED_REVISION: 'a'.repeat(40) },
    { MINTEA_RECOVERY_REVISION: revision },
  ]) {
    const denied = harness({ recoveryRevision: '', workflow: { ...workflow, ...change } });
    await assert.rejects(denied.run(), /fresh owner dispatch|only one recovery decision/);
    assert.deepEqual(denied.order, []);
    assert.deepEqual(denied.reads, []);
  }
  for (const options of [{ populated: false }, { upgraded: true }]) {
    const denied = harness({ ...options, recoveryRevision: '', workflow });
    await assert.rejects(denied.run(), /unpublished populated database/);
    assert.deepEqual(denied.order, ['link', 'dry-run', ...(options.upgraded ? ['check-publication'] : [])]);
  }
  const unsafe = harness({ workflow, recoveryRevision: '', signupReply: () => Response.json({ ...closedAuth, disable_signup: false }) });
  await assert.rejects(unsafe.run(), /verify the signup pause/);
  assert.deepEqual(unsafe.order, ['link', 'dry-run']);
  for (const options of [{}, { upgraded: true, published: false, pauseNames: [...legacyFunctions, 'connect-balance', ...addedLaunchWorkers] }]) {
    const original = harness(options);
    const deferred = harness({ ...options, workflow, recoveryRevision: '' });
    assert.equal(await original.run(), true);
    assert.equal(await deferred.run(), true);
    assert.deepEqual(deferred.order, original.order);
    assert.deepEqual(deferred.reads.map(item => item.url), original.reads.map(item => item.url));
    assert.equal(deferred.order.at(-1), 'confirm-revision');
    assert.equal(deferred.clean(), true);
  }
});

test('a populated unpublished deployment needs approval even after its deployment marker or bank fence exists', async () => {
  for (const fenced of [false, true]) {
    const options = { upgraded: true, fenced, published: false, pauseNames: [...legacyFunctions, 'connect-balance', ...addedLaunchWorkers] };
    const merged = harness({ ...options, recoveryRevision: '' });
    assert.equal(await merged.run(), false);
    assert.deepEqual(merged.order, ['link', 'dry-run', 'check-publication']);

    const approved = harness(options);
    assert.equal(await approved.run(), true);
    assert.deepEqual(approved.order, [
      'link', 'dry-run', 'check-publication', 'invalidate-revision', 'pause', 'verify-pause', 420000,
      'verify-pause', 'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision',
    ]);
    assert.equal(approved.order.at(-1), 'confirm-revision');
  }
  const unclear = harness({ upgraded: true, published: null });
  await assert.rejects(unclear.run(), /Could not verify whether the populated backend has a published revision/);
  assert.deepEqual(unclear.order, ['link', 'dry-run', 'check-publication']);
});

test('a stopped compatibility upgrade drains every legacy handler and restores the hold only before its removal', async () => {
  for (const through of ['20261221046000', '20261221046400', '20261221047000']) {
    const options = { upgraded: true, published: false, fenced: false, through, pauseNames: [...legacyFunctions, ...earlyLaunchWorkers] };
    const pending = harness({ ...options, recoveryRevision: '' });
    assert.equal(await pending.run(), false);
    assert.deepEqual(pending.order, ['link', 'dry-run', 'check-publication']);
    const approved = harness(options);
    assert.equal(await approved.run(), true);
    assert.deepEqual(approved.order, [
      'link', 'dry-run', 'check-publication', 'invalidate-revision',
      'pause', 'verify-pause', 420000, 'verify-pause', ...(through === '20261221047000' ? [] : ['hold']),
      'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision',
    ]);
    const interrupted = harness({ ...options, fail: 'drain' });
    await assert.rejects(interrupted.run(), /changed during the drain/);
    assert.equal(interrupted.order.at(-1), 'verify-pause');
    assert.ok(!interrupted.order.includes('hold') && !interrupted.order.includes('db push'));
    assert.equal(interrupted.clean(), true);
  }

  for (const through of ['20261221045000', '20261221046000']) {
    const inconsistent = harness({ upgraded: true, published: true, through });
    await assert.rejects(inconsistent.run(), /Unexpected migration history/);
    assert.ok(!inconsistent.order.includes('invalidate-revision'));
  }
});

test('a rerun cannot reuse recovery approval for an original or partially upgraded installation', async () => {
  for (const options of [{}, { upgraded: true, fenced: false, published: false }, { upgraded: true, published: false }]) {
    const rerun = harness({ ...options, runAttempt: '2' });
    assert.equal(await rerun.run(), false);
    assert.deepEqual(rerun.order, ['link', 'dry-run', ...(options.upgraded ? ['check-publication'] : [])]);
  }
  for (const options of [{ populated: false }, { upgraded: true }]) {
    const ordinary = harness({ ...options, runAttempt: '2' });
    assert.equal(await ordinary.run(), true);
    assert.equal(ordinary.order.at(-1), 'confirm-revision');
  }
});

test('initial populated rollout verifies maintenance before and after the drain, then releases the schema and handlers', async () => {
  const rehearsal = harness();
  assert.equal(await rehearsal.run(), true);
  assert.deepEqual(rehearsal.order, ['link', 'dry-run', 'pause', 'verify-pause', 420000,
    'verify-pause', 'hold', 'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision']);
  assert.equal(rehearsal.clean(), true);
  const fresh = harness({ populated: false });
  await fresh.run();
  assert.deepEqual(fresh.order, ['link', 'dry-run', 'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision']);
  for (const agentEnvelope of [false, true]) {
    const routine = harness({ upgraded: true, agentEnvelope });
    await routine.run();
    assert.deepEqual(routine.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision']);
  }
});

test('a stale main checkout stops before maintenance, after the drain or before publication', async () => {
  const preflight = ['link', 'dry-run'];
  const drain = ['pause', 'verify-pause', 420000, 'verify-pause'];
  const cases = [
    ['dry-run', preflight],
    [420000, [...preflight, ...drain]],
    ['verify-schema', [...preflight, ...drain, 'hold', 'db push', 'verify-schema']],
    ['verify-release', [...preflight, ...drain, 'hold', 'db push', 'verify-schema', 'functions deploy', 'verify-release']],
  ];
  for (const [mainMovesAfter, order] of cases) {
    const attempt = harness({ mainMovesAfter });
    await assert.rejects(attempt.run(), /no longer the current main revision/);
    assert.deepEqual(attempt.order, order);
    assert.equal(attempt.clean(), true);
  }
  const exchange = harness({ upgraded: true, fenced: false, mainMovesAfter: 420000 });
  await assert.rejects(exchange.run(), /no longer the current main revision/);
  assert.deepEqual(exchange.order, [...preflight, 'check-publication', 'invalidate-revision', 'pause-cutover', ...drain.slice(1)]);
  assert.equal(exchange.clean(), true);
});

test('a populated upgrade from the old exchange protocol drains bank writers once and resumes safely', async () => {
  assert.deepEqual(bankCutoverFunctions, ['plaid-link-token', 'plaid-exchange', 'plaid-remove', 'delete-account']);
  const cutover = ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'pause-cutover', 'verify-pause', 420000, 'verify-pause'];
  const publish = ['db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision'];
  for (const agentEnvelope of [false, true]) {
    const first = harness({ upgraded: true, fenced: false, agentEnvelope });
    await first.run();
    assert.deepEqual(first.order, [...cutover, ...publish]);
    assert.equal(first.clean(), true);
  }
  for (const fail of ['invalidate-revision', 'pause-cutover', 'drain', 'db push', 'missing-fence']) {
    const attempt = harness({ upgraded: true, fenced: false, fail });
    await assert.rejects(attempt.run());
    assert.equal(attempt.order.includes('functions deploy'), false);
    assert.equal(attempt.order.includes('verify-schema'), false);
    if (fail === 'drain') assert.deepEqual(attempt.order, cutover);
    assert.equal(attempt.clean(), true);
  }
  for (const fail of ['missing-exchange-result', 'missing-exchange-guard']) {
    const interrupted = harness({ upgraded: true, fenced: false, fail });
    await assert.rejects(interrupted.run(), /bank authorization migration/);
    assert.deepEqual(interrupted.order, [...cutover, 'db push', 'verify-schema']);
  }
  const retry = harness({ upgraded: true, fenced: true });
  await retry.run();
  assert.deepEqual(retry.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', ...publish]);
});

test('permission, property, email, deletion and statement upgrades drain old workers once and recheck every paused handler', async () => {
  const bankReads = ['plaid-link-token', 'plaid-exchange', 'plaid-sync', 'plaid-webhook'];
  for (const config of [
    { through: manualRuleRelease, pauseNames: [...bankReads, 'property-value'] },
    { through: camtRelease, fenced: false, pauseNames: [...bankCutoverFunctions, 'plaid-sync', 'plaid-webhook', 'property-value'] },
    { through: coordinationRelease, pauseNames: [...bankReads, 'connect-balance', 'property-value'] },
    { through: permissionRelease, pauseNames: [...bankReads, 'connect-balance', 'property-value'] },
    { through: inviteRetentionRelease, pauseNames: [...bankReads, 'connect-balance', 'property-value'] },
    { through: monthlyConsentRelease, pauseNames: [...bankReads, 'connect-balance'] },
    { through: alertPriorityRelease, pauseNames: [...bankReads, 'connect-balance'] },
    { through: legacyHoldRelease, pauseNames: [] },
    { through: outcomeRelease, pauseNames: [] },
    { through: mailCapacityRelease, pauseNames: [] },
    { through: mailHandoffRelease, pauseNames: [] },
    { through: waitingAlertRelease, pauseNames: [] },
    ...[boundReceiptRelease, eligibilityRelease, expiryRelease, familyLaunchRelease, receiptPrivacyRelease,
      optionalEmailRelease, recipientRelease, distributionRelease, mailChangesRelease]
      .map(through => ({ through, pauseNames: [] })),
  ]) {
    const mail = config.through < mailCapacityRelease ? ['notification-dispatch'] : [];
    const deletion = config.through < boundReceiptRelease ? ['delete-account'] : [];
    const launch = config.through < optionalEmailRelease
      ? allLaunchWorkers.filter(name => name !== 'connect-billing' || config.through >= connectBillingRelease) : [];
    const statement = ['plaid-exchange', 'plaid-sync', 'plaid-webhook', 'simplefin-connect'];
    const options = { upgraded: true, ...config,
      pauseNames: [...new Set([...config.pauseNames, ...mail, ...deletion, ...launch, ...statement])] };
    if (config.through >= optionalEmailRelease) assert.deepEqual(options.pauseNames, statement);
    for (const open of ['notification-email-feedback', 'connect-billing-webhook']) assert.ok(!options.pauseNames.includes(open));
    const cutover = ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'pause-cutover',
      'verify-pause', 420000, 'verify-pause'];
    const attempt = harness(options);
    assert.equal(await attempt.run(), true);
    assert.deepEqual(attempt.order, [...cutover, 'db push', 'verify-schema', 'functions deploy', 'verify-release', 'confirm-revision']);

    const changedWorker = harness({ ...options, fail: 'drain' });
    await assert.rejects(changedWorker.run(), /changed during the drain/);
    assert.deepEqual(changedWorker.order, cutover);
    assert.equal(changedWorker.clean(), true);
  }
  const resumed = harness({ upgraded: true, published: false, through: coordinationRelease,
    pauseNames: [...legacyFunctions, 'connect-balance', ...addedLaunchWorkers] });
  assert.equal(await resumed.run(), true);
  assert.equal(resumed.order.filter(step => step === 420000).length, 1);
  const current = harness({ upgraded: true, through: statementTextRelease });
  assert.equal(await current.run(), true);
  assert.equal(current.order.includes(420000), false);
});

test('database version and collation are required before any deployment writes', async () => {
  for (const config of [
    { postgres17: false },
    { populated: false, activityCollation: false },
    { activityCollation: false },
    { upgraded: true, fenced: false, activityCollation: false },
    { upgraded: true, activityCollation: false },
  ]) {
    const attempt = harness(config);
    await assert.rejects(attempt.run(), /requires PostgreSQL 17 or later with the pg_catalog\.pg_c_utf8 collation/);
    assert.deepEqual(attempt.order, ['link', 'dry-run']);
    assert.equal(attempt.clean(), true);
  }
});

test('failures and unclear remote state stop before the next deployment step', async () => {
  for (const fail of ['dry-run', 'pause', 'drain', 'hold', 'db push']) {
    const rehearsal = harness({ fail });
    await assert.rejects(rehearsal.run());
    assert.equal(rehearsal.order.at(-1), fail === 'drain' ? 'verify-pause' : fail);
    assert.equal(rehearsal.clean(), true);
    assert.equal(rehearsal.order.includes('functions deploy'), false);
  }
  for (const fail of ['functions deploy', 'verify-release']) {
    const rehearsal = harness({ upgraded: true, fail });
    await assert.rejects(rehearsal.run());
    assert.deepEqual(rehearsal.order.slice(0, 5), ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push']);
    assert.equal(rehearsal.order.includes('confirm-revision'), false);
    assert.equal(rehearsal.clean(), true);
  }
  for (const fail of ['incomplete', 'previous-contract', 'held', 'missing-bill-guard', 'missing-deletion-guard', 'missing-capture-guard']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /expected Mintea schema/);
    assert.equal(interrupted.order.at(-1), 'verify-schema');
  }
  const missingDeletionRecovery = harness({ upgraded: true, fail: 'missing-deletion-recovery-guard' });
  await assert.rejects(missingDeletionRecovery.run(), /Could not verify interrupted account deletion recovery/);
  assert.equal(missingDeletionRecovery.order.at(-1), 'verify-schema');
  for (const fail of ['missing-rate-guard', 'missing-rate-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify private subscription rate reviews and payment checks/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-service-guard', 'missing-service-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify concierge and savings authorization checks/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-move-check-guard', 'missing-move-check-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the transaction move recovery migrations and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-savings-guard', 'missing-savings-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the savings contribution migrations and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-savings-plan-guard', 'missing-savings-plan-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the savings contribution plan migration, RPC protections, and journal access/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-goal-scope-guard', 'missing-goal-scope-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the scoped savings goal migration and RPC protections/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-csv-guard', 'missing-csv-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the CSV import migration and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-edit-guard', 'missing-edit-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the transaction editing migration and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-correction-guard', 'missing-correction-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the private savings correction migration and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-payment-guard', 'missing-payment-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the private bill payment migration, storage and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-activity-guard', 'missing-activity-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the chronological Activity migration and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-search-guard', 'missing-search-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the Activity search migration and matcher/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-simplefin-posting-guard', 'missing-simplefin-posting-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the SimpleFIN review and posting receipts/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-bridge-guard', 'missing-bridge-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the private SimpleFIN storage and RPC/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-statement-guard', 'missing-statement-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the reviewed bank statement RPC and receipts/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-final-charge-guard', 'missing-final-charge-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the final bill charge RPC and private receipts/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-savings-attention-guard', 'missing-savings-attention-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the owner-only savings transfer status read/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-savings-queue-guard', 'missing-savings-queue-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the service-only Sandbox savings recovery queue/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-return-check-guard', 'missing-return-check-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the final Sandbox savings return check/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-review-guard', 'missing-review-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the private credit review dates and RPCs/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-balance-history-guard', 'missing-balance-history-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the balance history export migration and its reader scope/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-balance-coverage-guard', 'missing-balance-coverage-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the Plaid balance coverage migration and observation receipts/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-property-estimate-guard', 'missing-property-estimate-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the property estimate limits and private usage records/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-manual-rule-guard', 'missing-manual-rule-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify private manual account rules, permissions and capture/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-plaid-pilot-guard', 'missing-plaid-pilot-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the production Plaid connection limits and private receipts/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  const changedDuringDeploy = harness({ upgraded: true, fail: 'hold-changed' });
  await assert.rejects(changedDuringDeploy.run(), /verified revision could not be recorded/);
  assert.equal(changedDuringDeploy.order.at(-1), 'verify-release');
  for (const fail of ['missing-launch-hold', 'open-registration']) {
    const interrupted = harness({ fail });
    await assert.rejects(interrupted.run(), /Could not confirm the launch holds/);
    assert.ok(!interrupted.order.includes('confirm-revision'));
  }
  for (const fail of ['missing-ledger-label-guard', 'missing-ledger-label-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the ledger label functions/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-statement-text-guard', 'missing-statement-text-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the statement text storage check/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-distribution-guard', 'missing-distribution-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the distribution check/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-registration-guard', 'missing-registration-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the registration allowance and status permissions/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-receipt-budget-guard', 'missing-receipt-budget-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the receipt storage allowance and reservation guards/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-deletion-receipt-guard', 'missing-deletion-receipt-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify account deletion receipts and status permissions/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-family-visibility-guard', 'missing-family-visibility-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify Family account sharing previews and reader checks/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-family-role-guard', 'missing-family-role-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify Family role changes and owner authority/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-access-notice-guard', 'missing-access-notice-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify Family access notifications and scheduler permissions/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-email-guard', 'missing-email-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify alert email limits and unsubscribe permissions/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-connect-billing-guard', 'missing-connect-billing-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /The Connect billing contract is not installed or has changed/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-connect-balance-guard', 'missing-connect-balance-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /The Connect current balance contract is not installed or has changed/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-plaid-balance-cost-guard', 'missing-plaid-balance-cost-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the production Plaid balance limits and private usage records/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-merge-environment-guard', 'missing-merge-environment-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the Plaid duplicate account environment guard/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  for (const fail of ['missing-receipt-upload-guard', 'missing-receipt-upload-result']) {
    const interrupted = harness({ upgraded: true, fail });
    await assert.rejects(interrupted.run(), /Could not verify the receipt upload reservation and retirement/);
    assert.deepEqual(interrupted.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision', 'db push', 'verify-schema']);
  }
  const unclearedRevision = harness({ upgraded: true, fail: 'invalidate-revision' });
  await assert.rejects(unclearedRevision.run(), /prior backend revision/);
  assert.deepEqual(unclearedRevision.order, ['link', 'dry-run', 'check-publication', 'invalidate-revision']);
  const existingHook = harness({ compatible: false });
  await assert.rejects(existingHook.run(), /effective PostgREST/);
  assert.deepEqual(existingHook.order, ['link', 'dry-run']);
  for (const config of [{ upgraded: true, compatible: false }, { upgraded: true, hook: false }, { hook: false }]) {
    const broken = harness(config);
    await assert.rejects(broken.run(), /effective PostgREST/);
    assert.ok(!broken.order.includes('functions deploy'));
  }
  for (const rows of [[], [null], [{}], [{ populated: true, upgraded: 'false', compatible: true }]]) {
    assert.throws(() => readUpgradeState(() => JSON.stringify({ rows })), /database state/);
  }
});

test('a populated upgrade pauses direct, service and security-definer writes until the last migration', () =>
  scenario(async (db, applyRemaining) => {
    const hold = readFileSync('scripts/release/hold-writes.sql', 'utf8');
    await db.exec(`
      grant select, update on public.accounts to authenticated, service_role;
      create function public.test_legacy_worker() returns void language sql security definer
        set search_path = '' as $$ update public.accounts set name = name where false $$;
    `);
    await db.exec(hold);
    await db.exec(hold); // A retry after an interrupted upgrade.
    const directWrite = () => db.exec('update public.accounts set name = name where false');
    const reviewedWrite = () => db.exec('select public.test_legacy_worker()');
    const held = (error) => error.code === 'PT503';
    await asUser(db, owner, async () => {
      await assert.rejects(directWrite(), held);
      await assert.rejects(reviewedWrite(), held);
      assert.equal((await rows(db, 'select count(*)::int as n from accounts'))[0].n, 4);
    });
    await db.exec('set role service_role');
    try { await assert.rejects(directWrite(), held); }
    finally { await db.exec('reset role'); }
    await directWrite(); // Migration role remains usable.
    const milestones = [];
    let legacyReviewDate;
    await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
    await applyRemaining(async (path) => {
      const step = path.slice(0, 14);
      await db.query('insert into supabase_migrations.schema_migrations (version) values ($1)', [step]);
      if (step === '20261223013000') {
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step }]);
        await db.query('update mintea_deploy.backend set revision = $1', [revision]);
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        return;
      }
      if (step === '20261223014000' || step === '20261223015000') {
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: '20261223013000' }]);
        const previous = 'public.capture_manual_transaction(uuid,text,text,uuid,text,date,bigint,text,text,uuid,uuid[],uuid)';
        const checked = previous.slice(0, -1) + ',text,text)';
        assert.deepEqual(await rows(db, `select to_regprocedure($1) as legacy,
          has_function_privilege('authenticated', $2, 'execute') as reader,
          has_function_privilege('anon', $2, 'execute') as anon,
          has_function_privilege('service_role', $2, 'execute') as worker`, [previous, checked]),
        [{ legacy: null, reader: true, anon: false, worker: false }]);
        return;
      }
      if (step === '20261222154000') {
        // Verify that a new lock-only migration retires a previously confirmed build.
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step }]);
        await db.query('update mintea_deploy.backend set revision = $1', [revision]);
        return;
      }
      if (step === '20261222154500') {
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: '20261222154000' }]);
        const marker = readFileSync('supabase/migrations/20261222154500_lock_deletion_rows_before_cleanup.sql', 'utf8');
        for (const change of [
          'grant execute on function public.finish_account_deletion(uuid) to authenticated',
          'grant execute on function public.finish_account_deletion(uuid) to anon',
          'revoke execute on function public.finish_account_deletion(uuid) from service_role',
        ]) {
          await db.exec('begin');
          try {
            await db.exec(change);
            await assert.rejects(db.exec(marker), /account deletion completion permissions/);
          } finally {
            await db.exec('rollback');
          }
        }
        return;
      }
      if (step < '20261221045000' || step === release) return;
      if ([boundedMovePatch, moveGenerationPatch, versionedMovePatch].includes(step)) {
        const [schema] = await rows(db, releasedSchemaSql);
        assert.equal(schema.contract, moveRelease);
        assert.equal(schema.transaction_move_check_guard, step === versionedMovePatch);
        return;
      }
      if (step === '20261222142500') {
        // This lock-only patch preserves the API and invalidates prior builds.
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'),
          [{ version: '20261222142000' }]);
        assert.deepEqual(await rows(db, `select tgname from pg_catalog.pg_trigger
          where tgrelid = 'public.recurring_bill_plans'::regclass and tgenabled in ('O', 'A')
            and tgfoid = to_regprocedure('public.lock_recurring_bill_evidence_account()')`),
        [{ tgname: 'recurring_bill_account_guard' }]);
        return;
      }
      assert.ok(step < release, 'update the release contract for new migrations');
      if (step === '20261222145000') {
        const confirm = 'public.confirm_manual_account_balance(uuid,timestamptz,bigint,text,date,bigint,text)';
        assert.deepEqual(await rows(db, `select has_function_privilege('authenticated', $1, 'execute') as reader,
          has_function_privilege('anon', $1, 'execute') as anon,
          has_function_privilege('service_role', $1, 'execute') as worker`, [confirm]),
        [{ reader: true, anon: false, worker: false }]);
      }
      if (step >= '20261221047000') {
        // Legacy writes can resume at the compatibility cutover. Later
        // contracts still require the exact deployment revision to publish.
        assert.deepEqual(await rows(db, "select to_regprocedure('public.mintea_hold_upgrade_writes()') as guard"), [{ guard: null }]);
        // New RPCs keep the prior contract until their release step confirms
        // the complete set and required permissions.
        const expected = step >= ledgerLabelRelease ? ledgerLabelRelease
          : step >= statementTextRelease ? statementTextRelease
          : step >= mailChangesRelease ? mailChangesRelease
          : step >= distributionRelease ? distributionRelease
          : step >= recipientRelease ? recipientRelease
          : step >= optionalEmailRelease ? optionalEmailRelease
          : step >= receiptPrivacyRelease ? receiptPrivacyRelease
          : step >= familyLaunchRelease ? familyLaunchRelease
          : step >= expiryRelease ? expiryRelease
          : step >= eligibilityRelease ? eligibilityRelease
          : step >= boundReceiptRelease ? boundReceiptRelease
          : step >= waitingAlertRelease ? waitingAlertRelease
          : step >= mailHandoffRelease ? mailHandoffRelease
          : step >= mailChoiceRelease ? mailChoiceRelease
          : step >= mailCapacityRelease ? mailCapacityRelease
          : step >= outcomeRelease ? outcomeRelease
          : step >= priorityRecheckRelease ? priorityRecheckRelease
          : step >= legacyHoldRelease ? legacyHoldRelease
          : step >= alertPriorityRelease ? alertPriorityRelease
          : step >= accessAddressRelease ? accessAddressRelease
          : step >= reviewReadRelease ? reviewReadRelease
          : step >= monthlyConsentRelease ? monthlyConsentRelease
          : step >= inviteRetentionRelease ? inviteRetentionRelease
          : step >= permissionRelease ? permissionRelease
          : step >= coordinationRelease ? coordinationRelease
          : step >= quietRelease ? quietRelease
          : step >= accessGroupingRelease ? accessGroupingRelease
          : step >= accessNoticeRelease ? accessNoticeRelease
          : step >= familyRoleRelease ? familyRoleRelease
          : step >= familyVisibilityRelease ? familyVisibilityRelease
          : step >= deletionReceiptRelease ? deletionReceiptRelease
          : step >= mailRelease ? mailRelease
          : step >= storeRetirementsRelease ? storeRetirementsRelease
          : step >= creditConsentRelease ? creditConsentRelease
          : step >= automationRelease ? automationRelease
          : step >= retirementRelease ? retirementRelease
          : step >= closureRelease ? closureRelease
          : step >= initialHistoryRelease ? initialHistoryRelease
          : step >= connectBalanceRelease ? connectBalanceRelease
          : step >= paidConnectRelease ? paidConnectRelease
          : step >= connectBillingRelease ? connectBillingRelease
          : step >= manualRefreshRelease ? manualRefreshRelease
          : step >= privatePlaidItemsRelease ? privatePlaidItemsRelease
          : step >= csvPostingLockRelease ? csvPostingLockRelease
          : step >= incompleteCoverageRelease ? incompleteCoverageRelease
          : step >= linkPreviewRelease ? linkPreviewRelease
          : step >= csvOverrideRelease ? csvOverrideRelease
          : step >= connectSeatsRelease ? connectSeatsRelease
          : step >= adjacentCsvRelease ? adjacentCsvRelease
          : step >= receiptBudgetRelease ? receiptBudgetRelease
          : step >= registrationRelease ? registrationRelease
          : step >= skipCaptureRelease ? skipCaptureRelease
          : step >= pilotAdmissionRelease ? pilotAdmissionRelease
          : step >= cachedCoverageRelease ? cachedCoverageRelease
          : step >= propertyEstimateRelease ? propertyEstimateRelease
          : step >= manualRuleRelease ? manualRuleRelease
          : step >= plaidPilotRelease ? plaidPilotRelease
          : step >= balanceCostRelease ? balanceCostRelease
          : step >= simplefinStopRelease ? simplefinStopRelease
          : step >= creditSandboxRelease ? creditSandboxRelease
          : step >= simplefinReviewBindingRelease ? simplefinReviewBindingRelease
          : step >= legacySavingsReturnRelease ? legacySavingsReturnRelease
          : step >= pendingFactsRelease ? pendingFactsRelease
          : step >= finalReturnCheckRelease ? finalReturnCheckRelease
          : step >= simplefinOverlapRelease ? simplefinOverlapRelease
          : step >= suggestionLockRelease ? suggestionLockRelease
          : step >= subscriptionTransferEvidenceRelease ? subscriptionTransferEvidenceRelease
          : step >= deletionRecoveryRelease ? deletionRecoveryRelease
          : step >= depositoryCreditEvidenceRelease ? depositoryCreditEvidenceRelease
          : step >= depositoryOverlapRelease ? depositoryOverlapRelease
          : step >= suggestionRelease ? suggestionRelease
          : step >= rateRelease ? rateRelease
          : step >= plannedOutcomeRelease ? plannedOutcomeRelease
          : step >= scheduleReviewRelease ? scheduleReviewRelease
          : step >= versionedUndoRelease ? versionedUndoRelease
          : step >= simplefinLedgerLockRelease ? simplefinLedgerLockRelease
          : step >= simplefinRecheckRelease ? simplefinRecheckRelease
          : step >= simplefinReceiptRelease ? simplefinReceiptRelease
          : step >= simplefinPostingRelease ? simplefinPostingRelease
          : step >= publicationRelease ? publicationRelease
          : step >= savingsAttentionRelease ? savingsAttentionRelease
          : step >= chargeReadRelease ? chargeReadRelease
          : step >= plannedUndoRelease ? plannedUndoRelease
          : step >= recentMatchRelease ? recentMatchRelease
          : step >= returnChecksRelease ? returnChecksRelease
          : step >= playbookRelease ? playbookRelease
          : step >= environmentMergeRelease ? environmentMergeRelease
          : step >= savingsQueueRelease ? savingsQueueRelease
          : step >= walletPaymentRelease ? walletPaymentRelease
          : step >= lateCardRelease ? lateCardRelease
          : step >= finalChargeRelease ? finalChargeRelease
          : step >= appleCardRelease ? appleCardRelease
          : step >= confirmationRelease ? confirmationRelease
          : step >= literalSearchRelease ? literalSearchRelease
          : step >= activationRelease ? activationRelease
          : step >= deskRelease ? deskRelease
          : step >= receiptUploadRelease ? receiptUploadRelease
          : step >= renewalRelease ? renewalRelease
          : step >= assignmentRelease ? assignmentRelease
          : step >= occurrenceRelease ? occurrenceRelease
          : step >= moveRelease ? moveRelease
          : step >= coverageLossRelease ? coverageLossRelease
          : step >= balanceCoverageRelease ? balanceCoverageRelease
          : step >= scopedGoalRelease ? scopedGoalRelease
          : step >= savingsPlanRelease ? savingsPlanRelease
          : step >= balanceExportRelease ? balanceExportRelease
          : step >= exchangeRelease ? exchangeRelease
          : step >= camtRelease ? camtRelease
          : step >= searchRelease ? searchRelease
          : step >= statementRelease ? statementRelease
          : step >= creditRelease ? creditRelease
          : step >= bridgeRelease ? bridgeRelease
          : step >= splitActivityRelease ? splitActivityRelease
          : step >= firstActivityRelease ? firstActivityRelease
          : step >= previousBillRelease ? previousBillRelease
          : step >= '20261224060000' ? '20261224060000'
          : step >= '20261224050000' ? '20261224050000'
          : step >= '20261224040000' ? '20261224040000'
          : step >= '20261224030000' ? '20261224030000'
          : step >= '20261224020000' ? '20261224020000'
          : step >= '20261223033000' ? '20261223033000'
          : step >= '20261223022000' ? '20261223022000'
          : step >= '20261223013000' ? '20261223013000'
          : step >= '20261222161000' ? '20261222161000'
          : step >= '20261222160000' ? '20261222160000'
          : step >= '20261222155000' ? '20261222155000'
          : step >= '20261222154000' ? '20261222154000'
          : step >= '20261222153000' ? '20261222153000'
          : step >= '20261222152000' ? '20261222152000'
          : step >= '20261222151000' ? '20261222151000'
          : step >= '20261222150000' ? '20261222150000'
          : step >= '20261222146000' ? '20261222146000'
          : step >= '20261222144000' ? '20261222144000'
          : step >= '20261222142000' ? '20261222142000'
          : step >= '20261222140000' ? '20261222140000'
          : step >= '20261222133000' ? '20261222133000'
          : step >= '20261222132000' ? '20261222132000'
          : step >= '20261222130000' ? '20261222130000'
          : step > '20261221057000' ? '20261221057000' : step;
        assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: expected }]);
        if (step === '20261222161000' || step === '20261223033000' || step === '20261224020000' || step === '20261224040000') {
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${expected}@${revision}` }]);
        }
        if (step === '20261224040000') {
          assert.deepEqual(await rows(db, releasedSchemaSql), [{
            contract: `${step}@${revision}`, released: true, bill_guard: true, deletion_guard: true, deletion_recovery_guard: false, capture_guard: true,
            ledger_label_guard: false, statement_text_guard: false, distribution_guard: false, registration_budget_guard: false, receipt_budget_guard: false, connect_balance_guard: true, notification_email_guard: true, access_notice_guard: true, family_role_guard: true, family_visibility_guard: true, deletion_receipt_guard: true, connect_billing_guard: true, savings_guard: true, savings_plan_guard: false, savings_goal_scope_guard: false,
            csv_guard: false, manual_account_rule_guard: false, property_estimate_guard: false, transaction_edit_guard: false, private_goal_correction_guard: false,
            private_bill_payment_guard: false, chronological_activity_guard: false, activity_search_guard: false, private_bridge_guard: false, simplefin_posting_guard: false, credit_review_guard: false, statement_import_guard: false, final_bill_charge_guard: false, plaid_exchange_guard: false, plaid_pilot_guard: false,
            balance_history_export_guard: false, balance_coverage_guard: false, plaid_balance_cost_guard: false, transaction_move_check_guard: false, service_consent_guard: false, subscription_rate_review_guard: false, receipt_upload_guard: false, savings_recovery_queue_guard: false, savings_return_check_guard: false, savings_attention_guard: false, plaid_merge_environment_guard: false,
          }]);
          const marker = readFileSync('supabase/migrations/20261224050000_bind_reviewed_transaction_edit_audience.sql', 'utf8');
          await db.exec('begin');
          try {
            await db.exec("update mintea_deploy.backend set contract = '20261224030000'");
            await assert.rejects(db.exec(marker), /Could not verify the previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === '20261224050000') {
          const marker = readFileSync('supabase/migrations/20261224060000_reverse_private_goal_contribution.sql', 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          assert.deepEqual(await rows(db, releasedSchemaSql), [{
            contract: `${step}@${revision}`, released: true, bill_guard: true, deletion_guard: true, deletion_recovery_guard: false, capture_guard: true,
            ledger_label_guard: false, statement_text_guard: false, distribution_guard: false, registration_budget_guard: false, receipt_budget_guard: false, connect_balance_guard: true, notification_email_guard: true, access_notice_guard: true, family_role_guard: true, family_visibility_guard: true, deletion_receipt_guard: true, connect_billing_guard: true, savings_guard: true, savings_plan_guard: false, savings_goal_scope_guard: false,
            csv_guard: false, manual_account_rule_guard: false, property_estimate_guard: false, transaction_edit_guard: false, private_goal_correction_guard: false,
            private_bill_payment_guard: false, chronological_activity_guard: false, activity_search_guard: false, private_bridge_guard: false, simplefin_posting_guard: false, credit_review_guard: false, statement_import_guard: false, final_bill_charge_guard: false, plaid_exchange_guard: false, plaid_pilot_guard: false,
            balance_history_export_guard: false, balance_coverage_guard: false, plaid_balance_cost_guard: false, transaction_move_check_guard: false, service_consent_guard: false, subscription_rate_review_guard: false, receipt_upload_guard: false, savings_recovery_queue_guard: false, savings_return_check_guard: false, savings_attention_guard: false, plaid_merge_environment_guard: false,
          }]);
          await db.exec('begin');
          try {
            await db.exec("update mintea_deploy.backend set contract = '20261224040000'");
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === '20261224060000') {
          const marker = readFileSync('supabase/migrations/20261224070000_review_private_bill_payments.sql', 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          assert.deepEqual(await rows(db, releasedSchemaSql), [{
            contract: `${step}@${revision}`, released: true, bill_guard: true, deletion_guard: true, deletion_recovery_guard: false, capture_guard: true,
            ledger_label_guard: false, statement_text_guard: false, distribution_guard: false, registration_budget_guard: false, receipt_budget_guard: false, connect_balance_guard: true, notification_email_guard: true, access_notice_guard: true, family_role_guard: true, family_visibility_guard: true, deletion_receipt_guard: true, connect_billing_guard: true, savings_guard: true, savings_plan_guard: false, savings_goal_scope_guard: false,
            csv_guard: false, manual_account_rule_guard: false, property_estimate_guard: false, transaction_edit_guard: false, private_goal_correction_guard: false,
            private_bill_payment_guard: false, chronological_activity_guard: false, activity_search_guard: false, private_bridge_guard: false, simplefin_posting_guard: false, credit_review_guard: false, statement_import_guard: false, final_bill_charge_guard: false, plaid_exchange_guard: false, plaid_pilot_guard: false,
            balance_history_export_guard: false, balance_coverage_guard: false, plaid_balance_cost_guard: false, transaction_move_check_guard: false, service_consent_guard: false, subscription_rate_review_guard: false, receipt_upload_guard: false, savings_recovery_queue_guard: false, savings_return_check_guard: false, savings_attention_guard: false, plaid_merge_environment_guard: false,
          }]);
          await db.exec('begin');
          try {
            await db.exec("update mintea_deploy.backend set contract = '20261224050000'");
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        const upgrades = [
          [coverageLossRelease, moveMigration, balanceCoverageRelease],
          [moveRelease, occurrenceMigration, coverageLossRelease],
          [occurrenceRelease, assignmentMigration, moveRelease],
          [assignmentRelease, renewalMigration, occurrenceRelease],
          [renewalRelease, receiptUploadMigration, assignmentRelease],
          [receiptUploadRelease, deskMigration, renewalRelease],
          [deskRelease, activationMigration, receiptUploadRelease],
          [activationRelease, literalSearchMigration, deskRelease],
          [literalSearchRelease, confirmationMigration, activationRelease],
          [confirmationRelease, appleCardMigration, literalSearchRelease],
          [appleCardRelease, finalChargeMigration, confirmationRelease],
          [finalChargeRelease, lateCardMigration, appleCardRelease],
          [lateCardRelease, walletPaymentMigration, finalChargeRelease],
          [walletPaymentRelease, savingsQueueMigration, lateCardRelease],
          [savingsQueueRelease, environmentMergeMigration, walletPaymentRelease],
          [environmentMergeRelease, playbookMigration, savingsQueueRelease],
          [playbookRelease, returnChecksMigration, environmentMergeRelease],
          [returnChecksRelease, recentMatchMigration, playbookRelease],
          [recentMatchRelease, plannedUndoMigration, returnChecksRelease],
          [plannedUndoRelease, chargeReadMigration, recentMatchRelease],
          [chargeReadRelease, savingsAttentionMigration, plannedUndoRelease],
          [savingsAttentionRelease, publicationMigration, chargeReadRelease],
          [publicationRelease, simplefinPostingMigration, savingsAttentionRelease],
          [simplefinPostingRelease, simplefinReceiptMigration, publicationRelease],
          [simplefinReceiptRelease, simplefinRecheckMigration, simplefinPostingRelease],
          [simplefinRecheckRelease, simplefinLedgerLockMigration, simplefinReceiptRelease],
          [simplefinLedgerLockRelease, versionedUndoMigration, simplefinRecheckRelease],
          [versionedUndoRelease, scheduleReviewMigration, simplefinLedgerLockRelease],
          [scheduleReviewRelease, plannedOutcomeMigration, versionedUndoRelease],
          [plannedOutcomeRelease, rateMigration, scheduleReviewRelease],
          [rateRelease, suggestionMigration, plannedOutcomeRelease],
          [suggestionRelease, depositoryOverlapMigration, rateRelease],
          [depositoryOverlapRelease, depositoryCreditEvidenceMigration, suggestionRelease],
          [depositoryCreditEvidenceRelease, deletionRecoveryMigration, depositoryOverlapRelease],
          [deletionRecoveryRelease, subscriptionTransferEvidenceMigration, depositoryCreditEvidenceRelease],
          [subscriptionTransferEvidenceRelease, suggestionLockMigration, deletionRecoveryRelease],
          [suggestionLockRelease, simplefinOverlapMigration, subscriptionTransferEvidenceRelease],
          [simplefinOverlapRelease, finalReturnCheckMigration, suggestionLockRelease],
          [finalReturnCheckRelease, pendingFactsMigration, simplefinOverlapRelease],
          [pendingFactsRelease, legacySavingsReturnMigration, finalReturnCheckRelease],
          [legacySavingsReturnRelease, simplefinReviewBindingMigration, pendingFactsRelease],
          [simplefinReviewBindingRelease, creditSandboxMigration, legacySavingsReturnRelease],
          [creditSandboxRelease, simplefinStopMigration, simplefinReviewBindingRelease],

          [simplefinStopRelease, balanceCostMigration, creditSandboxRelease],
          [balanceCostRelease, plaidPilotMigration, simplefinStopRelease],
          [plaidPilotRelease, manualRuleMigration, balanceCostRelease],
          [manualRuleRelease, propertyEstimateMigration, plaidPilotRelease],

          [propertyEstimateRelease, cachedCoverageMigration, manualRuleRelease],
          [cachedCoverageRelease, pilotAdmissionMigration, propertyEstimateRelease],
          [pilotAdmissionRelease, skipCaptureMigration, cachedCoverageRelease],
          [skipCaptureRelease, registrationMigration, pilotAdmissionRelease],
          [registrationRelease, receiptBudgetMigration, skipCaptureRelease],
          [receiptBudgetRelease, adjacentCsvMigration, registrationRelease],
          [adjacentCsvRelease, connectSeatsMigration, receiptBudgetRelease],
          [connectSeatsRelease, csvOverrideMigration, adjacentCsvRelease],
          [csvOverrideRelease, linkPreviewMigration, connectSeatsRelease],
          [linkPreviewRelease, incompleteCoverageMigration, csvOverrideRelease],
          [incompleteCoverageRelease, csvPostingLockMigration, linkPreviewRelease],
          [csvPostingLockRelease, privatePlaidItemsMigration, incompleteCoverageRelease],
          [privatePlaidItemsRelease, manualRefreshMigration, csvPostingLockRelease],
          [manualRefreshRelease, connectBillingMigration, privatePlaidItemsRelease],
          [connectBillingRelease, paidConnectMigration, manualRefreshRelease],
          [paidConnectRelease, connectBalanceMigration, connectBillingRelease],
          [connectBalanceRelease, initialHistoryMigration, paidConnectRelease],
          [initialHistoryRelease, closureMigration, connectBalanceRelease],
          [closureRelease, retirementMigration, initialHistoryRelease],
          [retirementRelease, automationMigration, closureRelease],
          [automationRelease, creditConsentMigration, retirementRelease],
          [creditConsentRelease, storeRetirementsMigration, automationRelease],
          [storeRetirementsRelease, mailMigration, creditConsentRelease],
          [mailRelease, deletionReceiptMigration, storeRetirementsRelease],
          [deletionReceiptRelease, familyVisibilityMigration, mailRelease],
          [familyVisibilityRelease, familyRoleMigration, deletionReceiptRelease],
          [familyRoleRelease, accessNoticeMigration, familyVisibilityRelease],
          [accessNoticeRelease, accessGroupingMigration, familyRoleRelease],
          [accessGroupingRelease, quietMigration, accessNoticeRelease],
          [quietRelease, coordinationMigration, accessGroupingRelease],
          [coordinationRelease, permissionMigration, quietRelease],
          [permissionRelease, inviteRetentionMigration, coordinationRelease],
          [inviteRetentionRelease, monthlyConsentMigration, permissionRelease],
          [monthlyConsentRelease, reviewReadMigration, inviteRetentionRelease],
          [reviewReadRelease, accessAddressMigration, monthlyConsentRelease],
          [accessAddressRelease, alertPriorityMigration, reviewReadRelease],
          [alertPriorityRelease, legacyHoldMigration, accessAddressRelease],
          [legacyHoldRelease, priorityRecheckMigration, alertPriorityRelease],
          [priorityRecheckRelease, outcomeMigration, legacyHoldRelease],
          [outcomeRelease, mailCapacityMigration, priorityRecheckRelease],
          [mailCapacityRelease, mailChoiceMigration, outcomeRelease],
          [mailChoiceRelease, mailHandoffMigration, mailCapacityRelease],
          [mailHandoffRelease, waitingAlertMigration, mailChoiceRelease],
          [waitingAlertRelease, boundReceiptMigration, mailHandoffRelease],
          [boundReceiptRelease, eligibilityMigration, waitingAlertRelease],
          [eligibilityRelease, expiryMigration, boundReceiptRelease],
          [expiryRelease, familyLaunchMigration, eligibilityRelease],
          [familyLaunchRelease, receiptPrivacyMigration, expiryRelease],
          [receiptPrivacyRelease, optionalEmailMigration, familyLaunchRelease],
          [optionalEmailRelease, recipientMigration, receiptPrivacyRelease],
          [recipientRelease, distributionMigration, optionalEmailRelease],
          [distributionRelease, mailChangesMigration, recipientRelease],
          [mailChangesRelease, statementTextMigration, distributionRelease],
          [statementTextRelease, ledgerLabelMigration, mailChangesRelease],
        ];
        const upgrade = upgrades.find(([current]) => current === step);
        if (upgrade) {
          const [, next, earlier] = upgrade;
          const marker = readFileSync(next, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.contract, step + '@' + revision);
          assert.equal(previous.ledger_label_guard, step >= ledgerLabelRelease);
          assert.equal(previous.statement_text_guard, step >= statementTextRelease);
          assert.equal(previous.distribution_guard, step >= distributionRelease);
          assert.equal(previous.registration_budget_guard, step >= registrationRelease);
          assert.equal(previous.receipt_budget_guard, step >= receiptBudgetRelease);
          assert.equal(previous.balance_coverage_guard, true);
          assert.equal(previous.plaid_balance_cost_guard, step >= balanceCostRelease);
          assert.equal(previous.plaid_pilot_guard, step >= plaidPilotRelease);
          assert.equal(previous.manual_account_rule_guard, step >= manualRuleRelease);
          assert.equal(previous.capture_guard, true);
          assert.equal(previous.property_estimate_guard, step >= propertyEstimateRelease);
          if (step === balanceCostRelease) assert.equal(previous.plaid_exchange_guard, true);
          assert.equal(previous.transaction_move_check_guard, step >= versionedMovePatch);
          assert.equal(previous.statement_import_guard, step >= depositoryCreditEvidenceRelease);
          assert.equal(previous.final_bill_charge_guard, step >= chargeReadRelease);
          assert.equal(previous.savings_attention_guard, step >= savingsAttentionRelease);
          assert.equal(previous.private_bill_payment_guard, step >= subscriptionTransferEvidenceRelease);
          assert.equal(previous.service_consent_guard, step >= scheduleReviewRelease);
          assert.equal(previous.savings_goal_scope_guard, step >= recentMatchRelease);
          assert.equal(previous.private_goal_correction_guard, step >= plannedOutcomeRelease);
          assert.equal(previous.subscription_rate_review_guard, step >= subscriptionTransferEvidenceRelease);
          assert.equal(previous.transaction_edit_guard, step >= suggestionRelease);
          assert.equal(previous.simplefin_posting_guard, step >= simplefinOverlapRelease);
          assert.equal(previous.savings_recovery_queue_guard, step >= savingsQueueRelease);
          assert.equal(previous.plaid_merge_environment_guard, step >= environmentMergeRelease);
          assert.equal(previous.activity_search_guard, step >= literalSearchRelease);
          assert.equal(previous.receipt_upload_guard, step >= receiptUploadRelease);
          if (step >= automationRelease) assert.equal(previous.credit_review_guard, true);
          if (step >= creditConsentRelease) assert.equal(previous.connect_billing_guard, true);
          if (step >= storeRetirementsRelease) assert.equal(previous.notification_email_guard, true);
          if (step >= familyRoleRelease) assert.equal(previous.access_notice_guard, true);
          if (step >= familyVisibilityRelease) assert.equal(previous.family_role_guard, true);
          if (step >= deletionReceiptRelease) assert.equal(previous.family_visibility_guard, true);
          if (step >= mailRelease) assert.equal(previous.deletion_receipt_guard, true);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1',
              [earlier]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
          if (step === appleCardRelease) {
            assert.deepEqual(await rows(db, 'select to_regclass($1) as receipt, to_regprocedure($2) as save',
              [finalChargeReceipt, finalChargeRpc]), [{ receipt: null, save: null }]);
          }
        }
        if (step === balanceCoverageRelease) {
          const marker = readFileSync(balanceCoverageLossMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.contract, `${step}@${revision}`);
          assert.equal(previous.balance_coverage_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [scopedGoalRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === scopedGoalRelease) {
          const marker = readFileSync(balanceCoverageMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.savings_goal_scope_guard, false);
          assert.equal(previous.balance_coverage_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [savingsPlanRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
        }
        if (step === savingsPlanRelease) {
          const marker = readFileSync(scopedSavingsGoalMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.savings_plan_guard, true);
          assert.equal(previous.savings_goal_scope_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [balanceExportRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
        }
        if (step === exchangeRelease) {
          const marker = readFileSync(balanceHistoryExportMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.plaid_exchange_guard, true);
          assert.equal(previous.balance_history_export_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [camtRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
        }
        if (step === balanceExportRelease) {
          const marker = readFileSync(savingsPlanMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.balance_history_export_guard, true);
          assert.equal(previous.savings_plan_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [exchangeRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
        }
        if (step === camtRelease) {
          const marker = readFileSync('supabase/migrations/20261225081000_fence_plaid_exchange_cleanup.sql', 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.plaid_exchange_guard, false);
          assert.equal(previous.statement_import_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [searchRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: step + '@' + revision }]);
        }
        if (step === searchRelease) {
          const marker = readFileSync(camtMigration, 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.statement_import_guard, false);
          assert.equal(previous.activity_search_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [statementRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === statementRelease) {
          const marker = readFileSync('supabase/migrations/20261225060000_find_activity_by_words.sql', 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [previous] = await rows(db, releasedSchemaSql);
          assert.equal(previous.statement_import_guard, false);
          assert.equal(previous.activity_search_guard, false);
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [creditRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === bridgeRelease) {
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [before] = await rows(db, releasedSchemaSql);
          assert.equal(before.private_bridge_guard, true);
          assert.equal(before.credit_review_guard, false);
          const marker = readFileSync('supabase/migrations/20261224110000_credit_review_dates.sql', 'utf8');
          await db.exec('begin');
          try {
            await db.query('update mintea_deploy.backend set contract = $1', [splitActivityRelease]);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
          await asUser(db, owner, async () => {
            await db.query("select public.set_credit_review($1, 'Experian', null, true)", [owner]);
            [{ date: legacyReviewDate }] = await rows(db, "select read_credit_journal($1)->'reviewed'->>'Experian' as date", [owner]);
            assert.match(legacyReviewDate, /^\d{4}-\d{2}-\d{2}$/);
          });
        }
        if (step === splitActivityRelease) {
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          const [before] = await rows(db, releasedSchemaSql);
          assert.equal(before.chronological_activity_guard, true);
          assert.equal(before.private_bridge_guard, false);
          const marker = readFileSync('supabase/migrations/20261224100000_private_simplefin_bridge.sql', 'utf8');
          await db.exec('begin');
          try {
            await db.exec(`update mintea_deploy.backend set contract = '${firstActivityRelease}'`);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === previousBillRelease || step === firstActivityRelease) {
          const marker = readFileSync(step === previousBillRelease
            ? 'supabase/migrations/20261224080000_order_activity_by_recorded_time.sql'
            : 'supabase/migrations/20261224090000_preserve_purchase_time_for_splits.sql', 'utf8');
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          assert.deepEqual(await rows(db, releasedSchemaSql), [{
            contract: `${step}@${revision}`, released: true, bill_guard: true, deletion_guard: true, deletion_recovery_guard: false, capture_guard: true,
            ledger_label_guard: false, statement_text_guard: false, distribution_guard: false, registration_budget_guard: false, receipt_budget_guard: false, connect_balance_guard: true, notification_email_guard: true, access_notice_guard: true, family_role_guard: true, family_visibility_guard: true, deletion_receipt_guard: true, connect_billing_guard: true, savings_guard: true, savings_plan_guard: false, savings_goal_scope_guard: false,
            csv_guard: false, manual_account_rule_guard: false, property_estimate_guard: false, transaction_edit_guard: false, private_goal_correction_guard: false,
            private_bill_payment_guard: false, chronological_activity_guard: false, activity_search_guard: false, private_bridge_guard: false, simplefin_posting_guard: false, credit_review_guard: false, statement_import_guard: false, final_bill_charge_guard: false, plaid_exchange_guard: false, plaid_pilot_guard: false,
            balance_history_export_guard: false, balance_coverage_guard: false, plaid_balance_cost_guard: false, transaction_move_check_guard: false, service_consent_guard: false, subscription_rate_review_guard: false, receipt_upload_guard: false, savings_recovery_queue_guard: false, savings_return_check_guard: false, savings_attention_guard: false, plaid_merge_environment_guard: false,
          }]);
          await db.exec('begin');
          try {
            await db.exec(`update mintea_deploy.backend set contract = '${step === previousBillRelease ? '20261224060000' : previousBillRelease}'`);
            await assert.rejects(db.exec(marker), /previous Mintea backend contract/);
          } finally {
            await db.exec('rollback');
          }
          assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${step}@${revision}` }]);
        }
        if (step === '20261222153000') {
          const marker = readFileSync('supabase/migrations/20261222154000_avoid_deletion_lock_inversion.sql', 'utf8');
          const checks = [
            'grant execute on function public.prepare_account_deletion(uuid) to service_role',
            'grant execute on function public.preview_account_deletion(uuid) to service_role',
            'grant execute on function public.prepare_household_deletion(uuid) to service_role',
            'revoke execute on function public.review_account_deletion(uuid) from service_role',
            'grant execute on function public.prepare_reviewed_account_deletion(uuid,text) to authenticated',
            'grant execute on function public.review_account_deletion(uuid) to anon',
          ];
          for (const change of checks) {
            await db.exec('begin');
            try {
              await db.exec(change);
              await assert.rejects(db.exec(marker), /reviewed account deletion permissions/);
            } finally {
              await db.exec('rollback');
            }
            assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: expected }]);
          }
        }
        if (step === '20261222149000') {
          const marker = readFileSync('supabase/migrations/20261222150000_plaid_restore_release.sql', 'utf8');
          const restore = 'public.restore_plaid_amount(uuid,timestamptz,uuid)';
          const helper = 'mintea_bank.restore_transaction_value(uuid,timestamptz,uuid,text)';
          const writer = 'public.apply_plaid_transaction_delta_ledger(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])';
          const sync = 'public.apply_reviewed_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])';
          const table = 'mintea_bank.transaction_observations';
          const checks = [
            [`drop function ${restore}`, /authenticated bank restore RPC/],
            [`revoke execute on function ${restore} from authenticated`, /authenticated bank restore RPC/],
            [`grant execute on function ${restore} to anon`, /authenticated bank restore RPC/],
            [`grant execute on function ${restore} to service_role`, /authenticated bank restore RPC/],
            [`grant execute on function ${helper} to authenticated`, /private bank restore helper/],
            [`grant execute on function ${writer} to service_role`, /private bank restore helper/],
            [`revoke execute on function ${sync} from service_role`, /bank sync RPC/],
            ['grant usage on schema mintea_bank to anon', /private bank observation storage/],
            [`grant select on ${table} to service_role`, /private bank observation storage/],
            [`grant select (amount_cents) on ${table} to authenticated`, /private bank observation storage/],
            [`alter table ${table} disable row level security`, /private bank observation storage/],
            ["update mintea_deploy.backend set contract = '20261222144000'", /previous Mintea backend contract/],
          ];
          await db.query('update mintea_deploy.backend set revision = $1', [revision]);
          for (const [change, error] of checks) {
            await db.exec('begin');
            try {
              await db.exec(change);
              await assert.rejects(db.exec(marker), error);
            } finally {
              await db.exec('rollback');
            }
            assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: `${expected}@${revision}` }]);
          }
        }
        return;
      }
      if (step === '20261221046000' || step === '20261221046400') {
        // A manual schema push could leave the deployment table with no hold.
        await db.exec('drop trigger mintea_hold_legacy_writes on public.accounts');
        await asUser(db, owner, directWrite);
        await db.exec(hold);
      }
      milestones.push(step);
      await asUser(db, owner, async () => {
        await assert.rejects(directWrite(), held);
        await assert.rejects(reviewedWrite(), held);
      });
    });
    for (const step of ['20261221045000', '20261221046000', '20261221046200', '20261221046400']) {
      assert.ok(milestones.includes(step));
    }
    assert.deepEqual(await rows(db, "select to_regprocedure('public.mintea_hold_upgrade_writes()') as guard"), [{ guard: null }]);
    await asUser(db, owner, reviewedWrite);
    await db.exec('set role anon');
    try { assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version: release }]); }
    finally { await db.exec('reset role'); }
    const expectedSchema = {
      ledger_label_guard: true, statement_text_guard: true, distribution_guard: true,
      registration_budget_guard: true,
      receipt_budget_guard: true,
      connect_balance_guard: true,
      notification_email_guard: true, access_notice_guard: true, family_role_guard: true, family_visibility_guard: true, deletion_receipt_guard: true, connect_billing_guard: true,
      subscription_rate_review_guard: true,
      contract: release, released: true, bill_guard: true, deletion_guard: true, deletion_recovery_guard: true, capture_guard: true,
      savings_guard: true, savings_plan_guard: true, savings_goal_scope_guard: true,
      csv_guard: true, manual_account_rule_guard: true, property_estimate_guard: true, transaction_edit_guard: true, private_goal_correction_guard: true,
      private_bill_payment_guard: true, chronological_activity_guard: true, activity_search_guard: true, private_bridge_guard: true, simplefin_posting_guard: true, credit_review_guard: true, statement_import_guard: true, final_bill_charge_guard: true, plaid_exchange_guard: true, plaid_pilot_guard: true,
      balance_history_export_guard: true, balance_coverage_guard: true, plaid_balance_cost_guard: true, transaction_move_check_guard: true, service_consent_guard: true, receipt_upload_guard: true, savings_recovery_queue_guard: true, savings_return_check_guard: true, savings_attention_guard: true, plaid_merge_environment_guard: true,
    };
    assert.deepEqual(await rows(db, releasedSchemaSql), [expectedSchema]);
    assert.deepEqual(await rows(db, ledgerReadySql), [{ ready: 1 }]);
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${ledgerLabelRelease}'`,
      'revoke execute on function public.update_reviewed_tag(uuid,text,text,text,text) from authenticated',
      'grant execute on function public.delete_reviewed_tag(uuid,text,text) to anon',
      'grant execute on function public.update_reviewed_tag(uuid,text,text,text,text) to service_role',
      'alter function public.delete_reviewed_tag(uuid,text,text) security definer',
      'alter function public.update_reviewed_category_group(uuid,text,public.category_type,text,public.category_type) reset search_path',
      'alter table public.tags disable row level security',
      'alter table public.category_groups disable row level security',
      'create function public.update_reviewed_tag(uuid) returns integer language sql as $$ select 1 $$',
      `create or replace function public.delete_reviewed_tag(p_tag_id uuid,p_expected_name text,p_expected_color text)
        returns boolean language sql volatile security invoker set search_path = '' as $$ select false $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].ledger_label_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${statementTextRelease}'`,
      'alter table public.transactions disable trigger transactions_guard_statement_card_numbers',
      'grant usage on schema mintea_statement_guard to anon',
      'grant execute on function mintea_statement_guard.decimal_alphabet() to service_role',
      'grant execute on function mintea_statement_guard.contains_card(text) to authenticated',
      'grant execute on function mintea_statement_guard.check_transaction_text() to service_role',
      'alter function mintea_statement_guard.check_transaction_text() security invoker',
      'alter function mintea_statement_guard.check_ledger_label() security invoker',
      'grant execute on function mintea_statement_guard.check_ledger_label() to service_role',
      ...['accounts', 'plaid_items', 'merchants', 'category_groups', 'categories', 'tags', 'transaction_rules',
        'activity_saved_searches'].map(table => `alter table public.${table} disable trigger ${table}_guard_statement_card_numbers`),
      `drop trigger accounts_guard_statement_card_numbers on public.accounts;
       create trigger accounts_guard_statement_card_numbers before insert or update of name, mask, subtype
       on public.accounts for each row execute function mintea_statement_guard.check_ledger_label()`,
      `create or replace function mintea_statement_guard.check_ledger_label()
         returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$`,
      'alter function mintea_statement_guard.contains_card(text) set search_path = public',
      `create or replace function mintea_statement_guard.contains_card(p_text text)
         returns boolean language plpgsql immutable parallel safe set search_path = '' as $$ begin return false; end; $$`,
      `create or replace function mintea_statement_guard.check_transaction_text()
         returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$`,
      `drop trigger transactions_guard_statement_card_numbers on public.transactions;
       create trigger transactions_guard_statement_card_numbers before insert or update of description, notes
       on public.transactions for each row execute function mintea_statement_guard.check_transaction_text()`,
      `drop trigger transactions_guard_statement_card_numbers on public.transactions;
       create trigger transactions_guard_statement_card_numbers before insert or update of description, original_description, notes
       on public.transactions for each row when (false) execute function mintea_statement_guard.check_transaction_text()`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].statement_text_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${connectBalanceRelease}'`,
      'alter table mintea_connect_balance.attempts disable row level security',
      'drop index mintea_connect_balance.connect_balance_one_completed_month',
      `drop index mintea_connect_balance.connect_balance_one_completed_month;
       create unique index connect_balance_one_completed_month on mintea_connect_balance.attempts (month_start) where state = 'completed'`,
      `drop index mintea_connect_balance.connect_balance_one_completed_month;
       create unique index connect_balance_one_completed_month on mintea_connect_balance.attempts (month_start, household_id) where state = 'completed'`,
      `drop index mintea_connect_balance.connect_balance_one_completed_month;
       create unique index connect_balance_one_completed_month on mintea_connect_balance.attempts (household_id) include (month_start) where state = 'completed'`,
      `drop index mintea_connect_balance.connect_balance_one_completed_month;
       create unique index connect_balance_one_completed_month on mintea_connect_balance.attempts (household_id, month_start, request_id) where state = 'completed'`,
      'alter table mintea_connect_balance.attempts drop constraint attempts_attempt_number_check',
      'grant execute on function public.read_connect_balance_quota(uuid,uuid,uuid,text) to authenticated',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].connect_balance_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${automationRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${permissionRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${legacyHoldRelease}'`,
      'grant select (account_ids) on mintea_plaid_permissions.scopes to service_role',
      'alter table mintea_plaid_permissions.scopes disable row level security',
      'alter table mintea_plaid_permissions.scopes drop constraint scopes_item_id_fkey',
      'alter table mintea_plaid_permissions.scopes drop constraint scopes_review_check',
      'alter table public.plaid_items disable trigger plaid_full_withdrawal',
      'grant execute on function public.begin_plaid_permission_review(uuid,uuid,text,text,text,text,uuid,timestamptz,uuid) to authenticated',
      'revoke execute on function public.finish_plaid_permission_review(uuid,uuid,uuid,text,timestamptz,text[],boolean,boolean) from service_role',
      'alter function public.read_plaid_permission_dispatch(uuid,uuid,text,uuid,timestamptz,timestamptz) security invoker',
      'grant execute on function mintea_plaid_permissions.authorized(public.plaid_items,text,text) to service_role',
      'alter function public.apply_scoped_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean,uuid) stable',
      'alter table mintea_billing.policy disable trigger connect_automation_lock_billing_opt_in',
      'grant execute on function mintea_connect.apply_plaid_balance_observation(uuid,uuid,timestamptz,boolean,jsonb) to authenticated',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].balance_coverage_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${retirementRelease}'`,
      'alter table mintea_billing.subscriptions disable trigger connect_retirement_billing_changed',
      'alter table public.plaid_exchange_requests disable trigger connect_remember_paid_item',
      `create or replace trigger connect_remember_paid_item after update of local_item_id on public.plaid_exchange_requests
       for each row when (false) execute function mintea_connect_retirement.remember_paid_item()`,
      `create or replace trigger connect_remember_paid_item after update of household_id on public.plaid_exchange_requests
       for each row execute function mintea_connect_retirement.remember_paid_item()`,
      `create or replace trigger connect_remember_paid_exchange after insert on public.plaid_exchange_requests
       for each row execute function mintea_connect_retirement.remember_paid_exchange('unexpected')`,
      `create or replace trigger connect_retirement_billing_changed before insert or update of status on mintea_billing.subscriptions
       for each row execute function mintea_connect_retirement.billing_changed()`,
      'grant select on mintea_connect_retirement.jobs to authenticated',
      'grant execute on function public.claim_connect_plaid_retirement(uuid) to anon',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].plaid_pilot_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${deletionReceiptRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${boundReceiptRelease}'`,
      'grant usage on schema mintea_account_deletion to anon',
      'grant select (token_digest) on mintea_account_deletion.outcome_receipts to service_role',
      'alter table mintea_account_deletion.outcome_receipts disable row level security',
      'alter table mintea_account_deletion.outcome_receipts add column identity_alias uuid',
      'alter table mintea_account_deletion.outcome_receipts alter column expires_at set not null',
      'alter table mintea_account_deletion.outcome_receipts alter column is_confirmed set default true',
      'alter table mintea_account_deletion.outcome_receipts drop constraint outcome_receipts_state',
      'alter table mintea_account_deletion.outcome_receipts alter constraint outcome_receipts_pending_user_id_fkey not deferrable',
      'alter table mintea_account_deletion.outcome_receipts drop constraint outcome_receipts_pending_user_id_fkey',
      'drop index mintea_account_deletion.outcome_receipts_pending_user',
      'alter table mintea_account_deletion.outcome_receipts set unlogged',
      'alter table mintea_account_deletion.outcome_receipts drop constraint outcome_receipts_token_digest_check',
      'alter table public.account_deletion_requests drop constraint account_deletion_receipt_limit',
      'alter table public.account_deletion_requests disable trigger account_deletion_record_outcome_receipt',
      'grant execute on function mintea_account_deletion.record_outcome_receipt() to service_role',
      'revoke execute on function public.prepare_account_deletion_with_receipt(uuid,text,text) from service_role',
      'grant execute on function public.prepare_account_deletion_with_receipt(uuid,text,text) to authenticated',
      'revoke execute on function public.check_account_deletion_receipt(text) from anon',
      'grant execute on function public.check_account_deletion_receipt(text) to authenticated',
      'alter function public.check_account_deletion_receipt(text) stable',
      "create function public.check_account_deletion_receipt(uuid) returns boolean language sql as 'select true'",
      "create or replace function public.check_account_deletion_receipt(p_receipt_token text) returns boolean language plpgsql security definer set search_path = '' as $$ begin return true; end; $$",
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].deletion_receipt_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${familyVisibilityRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${familyLaunchRelease}'`,
      'grant execute on function public.accept_family_invitation(text) to authenticated',
      'grant execute on function public.accept_reviewed_family_invitation(text,text) to service_role',
      'grant execute on function public.create_family_invitation(text,text) to public',
      'revoke execute on function public.revoke_family_invitation(uuid) from authenticated',
      'alter table public.family_invitations disable trigger hold_family_invitation',
      'alter table public.accounts disable trigger hold_family_sharing',
      'alter table public.household_members disable trigger hold_family_join',
      'alter function mintea_family_launch.hold_new_access() security invoker',
      'grant execute on function public.family_visibility_audience(uuid,uuid) to anon',
      'grant execute on function public.family_visibility_audience(uuid,uuid) to service_role',
      'grant execute on function public.apply_family_account_visibility(uuid,text,jsonb) to anon',
      'revoke execute on function public.preview_family_account_visibility(uuid,uuid[]) from authenticated',
      'alter function public.family_visibility_audience(uuid,uuid) volatile',
      'alter function public.apply_family_account_visibility(uuid,text,jsonb) security invoker',
      "create function public.family_visibility_audience(uuid) returns text language sql as 'select null::text'",
      "create or replace function public.family_visibility_audience(p_household_id uuid, p_reader_id uuid) returns table(other_members integer,audience_key text) language sql stable set search_path = '' as $$ select 0,null::text $$",
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].family_visibility_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${familyRoleRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${inviteRetentionRelease}'`,
      'drop index public.family_invitations_retention_idx',
      'grant usage on schema mintea_family_invite_retention to service_role',
      'grant execute on function mintea_family_invite_retention.prune(uuid,timestamptz,integer,text) to authenticated',
      'grant execute on function mintea_family_invite_retention.prune(uuid,timestamptz,integer,text) to public',
      'alter function mintea_family_invite_retention.prune(uuid,timestamptz,integer,text) reset timezone',
      `do $drift$ begin
        execute replace(pg_get_functiondef('mintea_family_invite_retention.prune(uuid,timestamptz,integer,text)'::regprocedure),
          'p_limit not between 1 and 200', 'p_limit not between 1 and 201');
      end; $drift$`,
      'grant execute on function public.get_reviewable_family_members(uuid) to service_role',
      'grant execute on function public.update_reviewed_family_member_role(uuid,uuid,uuid,uuid,text,text) to anon',
      'revoke execute on function public.update_reviewed_family_member_role(uuid,uuid,uuid,uuid,text,text) from authenticated',
      'alter function public.update_family_member_role(uuid,text) security invoker',
      'alter function public.get_reviewable_family_members(uuid) volatile',
      "create function public.update_family_member_role(uuid) returns text language sql as 'select null::text'",
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].family_role_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${accessNoticeRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${accessGroupingRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${accessAddressRelease}'`,
      'grant execute on function public.begin_access_notice_handoff(uuid,uuid,uuid,text,integer,text,text) to anon',
      "create function public.begin_access_notice_handoff(uuid) returns text language sql as 'select null::text'",
      `create or replace function public.begin_access_notice_handoff(
        p_id uuid, p_recipient_id uuid, p_household_id uuid, p_kind text, p_attempt integer, p_email text, p_payload_digest text
      ) returns text language plpgsql security definer set search_path = '' as $$ begin return 'ready'; end; $$`,
      "create or replace function mintea_mail.queue_access(p_household uuid,p_recipient uuid,p_membership uuid,p_kind text,p_message text) returns void language plpgsql set search_path = '' as $$ begin return; end; $$",
      "create or replace function public.queue_family_member_joined_notification() returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$",
      'grant select (membership_token) on mintea_mail.access_outbox to service_role',
      'alter table mintea_mail.access_outbox disable row level security',
      'alter table mintea_mail.access_outbox alter column attempts set default 3',
      'alter table mintea_mail.access_outbox drop constraint access_outbox_recipient_id_fkey',
      'alter table mintea_mail.access_outbox drop constraint access_outbox_state_check',
      'alter table public.household_members disable trigger mintea_family_role_notice',
      'alter table public.accounts disable trigger mintea_family_sharing_notice',
      'alter table public.household_members disable trigger household_members_notification_joined',
      'alter policy notifications_current_in_app_preferences on public.notifications using (true)',
      'grant execute on function public.access_notice_page() to authenticated',
      'grant execute on function public.prune_notification_email_history() to anon',
      'grant execute on function public.record_tagged_notification_email_feedback(uuid,text,text,text) to authenticated',
      'revoke execute on function public.record_tagged_notification_email_feedback(uuid,text,text,text) from service_role',
      'revoke execute on function public.finish_access_notice_handoff(uuid,uuid,integer,uuid) from service_role',
      'grant execute on function mintea_mail.queue_access(uuid,uuid,uuid,text,text) to service_role',
      'alter function public.begin_access_notice_handoff(uuid,uuid,uuid,text,integer,text,text) security invoker',
      "create or replace function public.access_notice_page() returns jsonb language plpgsql security definer set search_path = '' as $$ begin return null; end; $$",
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].access_notice_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${mailRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${quietRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${coordinationRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${reviewReadRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${alertPriorityRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${legacyHoldRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${priorityRecheckRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${outcomeRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${mailCapacityRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${mailChoiceRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${mailHandoffRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${waitingAlertRelease}'`,
      `grant execute on function ${higherPriorityConnection} to authenticated`,
      `alter function ${higherPriorityConnection} volatile`,
      `create or replace function mintea_mail.higher_priority_connection_at(
        p_user_id uuid, p_household_id uuid, p_kind text, p_severity text, p_at timestamptz
      ) returns boolean language sql stable set search_path = '' as $$ select false $$`,
      `grant execute on function ${budgetConditions} to service_role`,
      `alter function ${budgetConditions} security definer`,
      `alter function ${budgetConditions} volatile`,
      'grant execute on function public.refresh_budget_notifications(uuid,uuid) to authenticated',
      'revoke execute on function public.refresh_budget_notifications(uuid,uuid) from service_role',
      `create or replace function mintea_mail.budget_notification_conditions(
        p_household_id uuid, p_recipient_user_id uuid, p_reporting_day date
      ) returns table (
        key text, severity text, icon text, title text, message text, action_label text, payload jsonb, accounts uuid[]
      ) language sql stable set search_path = '' as $$
        select null::text,null::text,null::text,null::text,null::text,null::text,null::jsonb,null::uuid[] where false
      $$`,
      `grant execute on function ${mailChoiceRpc} to service_role`,
      `revoke execute on function ${mailChoiceRpc} from authenticated`,
      `alter function ${mailChoiceRpc} security invoker`,
      'grant execute on function public.set_weekly_review_preference(boolean,boolean) to anon',
      'grant delete on public.notification_preferences to authenticated',
      'alter table public.notification_preferences alter column email_choice_version set default gen_random_uuid()',
      'alter table public.notification_email_suppressions disable trigger mail_lock_suppression_address',
      'grant execute on function mintea_mail.lock_suppression_address() to authenticated',
      'alter table public.notification_preferences disable trigger mail_legacy_email_lock',
      'drop trigger mail_legacy_email_versions on public.notification_preferences',
      'grant execute on function mintea_mail.legacy_email_choice() to authenticated',
      'grant execute on function mintea_mail.quiet_at(text,time,time,timestamptz) to authenticated',
      'grant execute on function mintea_mail.family_event_key(boolean,uuid,uuid) to anon',
      'grant execute on function mintea_mail.family_event_current(public.notifications) to service_role',
      'alter function public.queue_family_member_left_notification() security invoker',
      'alter table public.household_members disable trigger household_members_notification_left',
      'alter function mintea_mail.alert_source_at(uuid,integer,uuid,uuid,boolean,timestamptz,boolean) security definer',
      'alter table mintea_mail.handoffs disable trigger mail_reserve_capacity',
      'drop trigger mail_reserve_capacity on mintea_mail.handoffs',
      'alter table mintea_mail.send_counts disable row level security',
      'alter table mintea_mail.send_counts set unlogged',
      'alter table mintea_mail.send_capacity force row level security',
      'grant execute on function mintea_mail.check_capacity(boolean,boolean) to service_role',
      'alter table mintea_mail.send_capacity alter column optional_24h drop not null',
      'alter table mintea_mail.send_capacity drop constraint send_capacity_product_per_second_check',
      'grant update(paused_until) on mintea_mail.send_capacity to service_role',
      'grant select on mintea_mail.send_counts to authenticated',
      'alter function mintea_mail.reserve_capacity() reset lock_timeout',
      'grant execute on function mintea_mail.reserve_capacity() to service_role',
      'grant execute on function public.pause_notification_email_provider(integer) to anon',
      'revoke execute on function public.pause_notification_email_provider(integer) from service_role',
      'alter function public.pause_notification_email_provider(integer) security invoker',
      "create function public.pause_notification_email_provider(text) returns boolean language sql as 'select true'",
      `grant execute on function ${outcomeRpc} to authenticated`,
      `revoke execute on function ${outcomeRpc} from service_role`,
      `alter function ${outcomeRpc} security invoker`,
      'alter table mintea_mail.handoffs drop constraint mail_provider_outcome',
      'alter table mintea_mail.handoffs alter column provider_outcome_at set default now()',
      "create function public.record_notification_email_outcome(text) returns text language sql as 'select null::text'",
      `create or replace function public.record_notification_email_outcome(
        p_provider_id uuid, p_email text, p_outcome text, p_occurred_at timestamptz, p_reference text
      ) returns text language plpgsql security definer set search_path = '' as $$ begin return 'acknowledged'; end; $$`,
      `grant execute on function ${reviewReadRpc} to anon`,
      `grant execute on function ${reviewReadRpc} to service_role`,
      `revoke execute on function ${reviewReadRpc} from authenticated`,
      `alter function ${reviewReadRpc} security invoker`,
      'grant execute on function mintea_mail.review_key(uuid,uuid,date,text,timestamptz) to authenticated',
      'grant execute on function public.native_push_session_current(uuid,uuid,uuid) to service_role',
      'grant execute on function public.native_push_device_current(public.native_push_devices) to authenticated',
      'alter function public.native_push_request_session() security definer',
      'grant execute on function public.native_push_source_status(uuid,integer,uuid,uuid,boolean) to service_role',
      'grant execute on function mintea_mail.push_source_at(uuid,integer,uuid,uuid,boolean,timestamptz) to service_role',
      'revoke execute on function public.begin_native_push_handoff(uuid,uuid) from service_role',
      'grant execute on function public.begin_native_push_handoff(uuid,uuid) to authenticated',
      "create function public.acknowledge_weekly_review(text) returns boolean language sql as 'select true'",
      "create function public.begin_native_push_handoff(text) returns boolean language sql as 'select true'",
      `create or replace function public.acknowledge_weekly_review(
        p_user_id uuid, p_household_id uuid, p_report_day date, p_timezone text
      ) returns boolean language plpgsql security definer set search_path = '' as $$ begin return true; end; $$`,
      `create or replace function public.native_push_source_status(
        p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean
      ) returns text language sql stable set search_path = '' as $$ select 'ready'::text $$`,
      `create or replace function public.begin_native_push_handoff(p_user_id uuid, p_household_id uuid)
        returns table (id uuid, token text, attempt integer)
        language plpgsql security definer set search_path = '' as $$ begin return; end; $$`,
      `create or replace function public.notification_connection_conditions(
        p_household_id uuid, p_user_id uuid, p_as_of timestamptz
      ) returns table (reconnect boolean, critical boolean, stale boolean)
        language sql stable security definer set search_path = '' as $$ select true, true, true $$`,
      `grant execute on function ${pushTapRpc} to anon`,
      `grant execute on function ${pushTapRpc} to service_role`,
      `revoke execute on function ${pushTapRpc} from authenticated`,
      `alter function ${pushTapRpc} stable`,
      `alter function ${pushTapRpc} security invoker`,
      'grant select (weekly_opened_at) on public.native_push_deliveries to authenticated',
      'alter table public.native_push_deliveries alter column weekly_opened_at set default now()',
      'alter table public.notifications disable trigger notifications_version_connection_condition',
      'alter table public.notifications disable trigger notifications_reopen_connection_condition',
      'grant execute on function public.version_connection_notification() to authenticated',
      'alter function public.version_connection_notification() security invoker',
      'grant execute on function mintea_mail.reader_current(uuid,uuid,timestamptz) to service_role',
      'alter table public.notification_states disable trigger notification_states_bind_connection_read',
      "alter table public.notification_states alter column connection_read_severity set default 'warning'",
      'grant execute on function public.refresh_connection_notifications(uuid,uuid) to authenticated',
      'grant execute on function public.mark_connection_notification_read(uuid,uuid,text,text) to service_role',
      'grant execute on function public.notification_connection_conditions(uuid,uuid,timestamptz) to authenticated',
      'alter function public.reopen_connection_notification() security invoker',
      `create or replace function public.open_native_push_delivery(p_id uuid,p_device_id uuid)
        returns text language plpgsql volatile security definer set search_path = '' as $$ begin return 'alerts'; end; $$`,
      `grant execute on function ${quietRpc} to anon`,
      `grant execute on function ${quietRpc} to service_role`,
      `revoke execute on function ${quietRpc} from authenticated`,
      `alter function ${quietRpc} strict`,
      `alter function ${quietRpc} security invoker`,
      "create function public.set_alert_quiet_hours(text) returns void language plpgsql as $$ begin return; end; $$",
      `create or replace function public.set_alert_quiet_hours(
        p_user_id uuid,p_household_id uuid,p_timezone text,p_start text,p_end text,p_expected jsonb
      ) returns void language plpgsql security definer set search_path = '' as $$ begin return; end; $$`,
      'grant usage on schema mintea_mail to anon',
      'grant select (token_digest) on mintea_mail.handoffs to service_role',
      'alter table public.notification_preferences disable trigger notification_preferences_assign_consent',
      // Catch inherited opt-in, broken recipient scopes and missing or
      // conditional event handlers before scheduling any live mail.
      'alter table public.notification_preferences alter column email_enabled set default true',
      'alter table public.notification_preferences alter column email_enabled drop not null',
      'alter table public.notifications disable trigger notifications_enqueue_email',
      `create or replace function public.enqueue_notification_email()
        returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$`,
      'grant execute on function public.enqueue_notification_email() to authenticated',
      'revoke execute on function public.notification_dispatch_recipients(uuid,integer) from service_role',
      'grant execute on function public.notification_dispatch_recipients(uuid,integer) to authenticated',
      `create or replace function public.notification_dispatch_recipients(p_after_user_id uuid, p_limit integer)
        returns table (user_id uuid,household_id uuid) language sql stable security definer set search_path = ''
        as $$ select id,household_id from public.profiles $$`,
      `create or replace function public.notification_delivery_is_current(p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer)
        returns boolean language sql stable security definer set search_path = '' as $$ select true $$`,
      `create or replace function public.notification_delivery_scope_is_current(p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer)
        returns boolean language sql stable security definer set search_path = '' as $$ select true $$`,
      'alter table public.notification_states disable trigger notification_states_suppress_weekly_review_email',
      `create or replace function public.suppress_handled_weekly_review_email()
        returns trigger language plpgsql security definer set search_path = '' as $$ begin return new; end; $$`,
      `create or replace trigger notifications_enqueue_email after insert on public.notifications
        for each row when (new.notification_kind <> 'weekly-review') execute function public.enqueue_notification_email()`,
      `create or replace trigger notification_states_suppress_weekly_review_email
        after insert or update of read_at, dismissed_at, dismissed_until on public.notification_states
        for each row when (new.read_at is not null) execute function public.suppress_handled_weekly_review_email()`,
      'alter table public.notification_deliveries disable trigger notification_deliveries_bind_consent',
      'alter table public.notification_preferences disable trigger notification_preferences_cancel_email',
      'alter table mintea_mail.handoffs drop constraint mail_window',
      'alter table mintea_mail.handoffs drop constraint mail_access_notice',
      'alter table mintea_mail.handoffs drop constraint mail_reference',
      'alter table mintea_mail.handoffs drop constraint mail_admitted',
      'alter table mintea_mail.handoffs drop constraint handoffs_feedback_reference_key',
      'alter table mintea_mail.handoffs alter column access_notice set default true',
      'alter table mintea_mail.handoffs drop constraint mail_payload',
      'alter table mintea_mail.handoffs drop constraint handoffs_provider_id_key',
      'grant execute on function mintea_mail.reserve(uuid,uuid,uuid,integer,integer,text,text,text) to service_role',
      'grant execute on function public.notification_email_page(uuid,uuid) to authenticated',
      'revoke execute on function public.accept_notification_email_handoff(uuid,uuid,integer,integer,uuid) from service_role',
      'grant execute on function public.record_notification_email_feedback(uuid,text,text) to authenticated',
      'alter table mintea_mail.handoffs disable row level security',
      'grant execute on function public.unsubscribe_notification_email(text) to authenticated',
      'grant execute on function public.notification_dispatch_status(uuid,uuid,integer,integer,text) to service_role',
      'grant execute on function public.begin_weekly_review_email_handoff(uuid,uuid,integer,integer,text) to service_role',
      `delete from supabase_migrations.schema_migrations where version = '${mailChangesRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${recipientRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${optionalEmailRelease}'`,
      'grant execute on function mintea_mail.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text) to service_role',
      'revoke execute on function public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text,uuid) from service_role',
      "create function public.unsubscribe_notification_email(uuid) returns boolean language sql as 'select true'",
      `create or replace function public.begin_notification_email_handoff(
        p_delivery_id uuid,p_recipient_user_id uuid,p_household_id uuid,p_version integer,p_attempt integer,
        p_email text,p_token_digest text,p_payload_digest text,p_sender_review_id uuid
      ) returns text language plpgsql security definer set search_path = '' as $$ begin return 'ready'; end; $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].notification_email_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${connectBillingRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${closureRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${storeRetirementsRelease}'`,
      `grant execute on function ${storeRetirementsRpc} to authenticated`,
      `revoke execute on function ${storeRetirementsRpc} from service_role`,
      `alter function ${storeRetirementsRpc} security invoker`,
      `alter function ${storeRetirementsRpc} volatile`,
      "create function public.connect_store_retirements_confirmed(uuid) returns boolean language sql as 'select true'",
      `create or replace function public.connect_store_retirements_confirmed(
        p_billing_subject uuid,p_source text,p_app text,p_lineage text,p_predecessors text[]
      ) returns boolean language sql stable security definer set search_path = '' as 'select true'`,
      'alter table mintea_billing.policy disable trigger connect_keep_billing_policy',
      'alter table mintea_billing.subjects disable trigger connect_before_billing_detach',
      'alter table public.household_members disable trigger connect_before_family_departure',
      `create or replace trigger connect_before_family_departure before delete or update of created_at on public.household_members
       for each row execute function mintea_billing.observe_departure()`,
      'grant select (stripe_session) on mintea_billing.departures to service_role',
      'grant execute on function public.connect_closure_work(text,uuid) to anon',
      'grant execute on function mintea_billing.resolve_reviewed_checkout(uuid,text) to service_role',
      'grant execute on function mintea_billing.current_sales_review() to anon',
      'grant execute on function mintea_billing.carryable_checkout(mintea_billing.checkouts) to service_role',
      'alter function mintea_billing.current_sales_review() stable',
      'alter function mintea_billing.carryable_checkout(mintea_billing.checkouts) volatile',
      "create or replace function mintea_billing.current_sales_review() returns text language sql set search_path = '' as $$ select null::text $$",
      "create or replace function mintea_billing.carryable_checkout(c mintea_billing.checkouts) returns boolean language sql stable set search_path = '' as $$ select false $$",
      'alter table mintea_billing.events disable row level security',
      'grant select (source_reference) on mintea_billing.subscriptions to authenticated',
      'grant execute on function public.read_connect_billing(uuid,uuid,uuid,text) to anon',
      'revoke execute on function public.begin_connect_checkout(uuid,uuid,uuid,text,text,text,text) from service_role',
      "create function public.begin_connect_checkout(uuid,uuid,uuid,text,text,text) returns void language sql as 'select'",
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].connect_billing_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${receiptBudgetRelease}'`,
      `update mintea_deploy.backend set contract = '${registrationRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${receiptPrivacyRelease}'`,
      'alter table storage.objects disable trigger receipt_privacy_before_object_write',
      'alter table public.transaction_receipts disable trigger receipt_privacy_before_activation',
      'alter table public.transaction_receipts disable trigger receipt_budget_charge_reservation',
      'alter table public.transaction_receipts disable trigger receipt_budget_keep_reservation_size',
      'alter table mintea_receipt_budget.policy disable trigger receipt_budget_keep_lifetime_usage',
      'alter table mintea_receipt_budget.policy disable trigger receipt_budget_keep_policy_on_truncate',
      'alter table mintea_receipt_budget.policy disable row level security',
      'alter table mintea_receipt_budget.policy alter column activated set default true',
      'alter table mintea_receipt_budget.policy drop constraint policy_pkey',
      'grant select (used_bytes) on mintea_receipt_budget.policy to service_role',
      'grant usage on schema mintea_receipt_budget to anon',
      'grant execute on function mintea_receipt_budget.charge_reservation() to service_role',
      'alter function mintea_receipt_budget.charge_reservation() security invoker',
      `do $$ begin
        execute replace(pg_get_functiondef('mintea_receipt_budget.charge_reservation()'::regprocedure),
          'used_bytes + new.size_bytes', 'used_bytes');
      end $$`,
      `create trigger fixture_duplicate_charge after insert on public.transaction_receipts
        for each row execute function mintea_receipt_budget.charge_reservation()`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].receipt_budget_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const finalCheckBody = readFileSync(finalReturnCheckMigration, 'utf8').split('do $release$')[0];
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${finalReturnCheckRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${legacySavingsReturnRelease}'`,
      `grant execute on function ${finalReturnCheckRpc} to authenticated`,
      finalCheckBody.replace('or final_check_pending', ''),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_return_check_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }

    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${deletionRecoveryRelease}'`,
      `grant execute on function ${deletionRecoveryRpc} to authenticated`,
      `revoke execute on function ${deletionRecoveryRpc} from service_role`,
      'grant execute on function public.prepare_account_deletion(uuid) to service_role',
      'alter table mintea_account_deletion.review_generations disable row level security',
      'grant update (generation) on mintea_account_deletion.review_generations to service_role',
      'alter function public.prepare_reviewed_account_deletion(uuid,text) reset search_path',
      readFileSync('supabase/migrations/20261222154000_avoid_deletion_lock_inversion.sql', 'utf8').split('do $release$')[0],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].deletion_recovery_guard, false, drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const rateReviewRead = 'public.read_subscription_rate_reviews(uuid)';
    const rateConfirmation = 'public.confirm_subscription_rate_review_payment(uuid,uuid,integer,uuid,timestamptz)';
    const adoptManualPrice = 'public.adopt_manual_subscription_price(uuid,uuid,timestamptz,date,date,date,uuid,date,bigint)';
    const ratePaymentEligibility = 'public.subscription_rate_payment_is_eligible(public.subscription_rate_reviews,public.recurring_bill_plans,public.transactions,date)';
    const rateDuplicateCheck = 'public.subscription_rate_payment_has_duplicate(public.subscription_rate_reviews,public.recurring_bill_plans,public.transactions,date)';
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${rateRelease}'`,
      'alter table public.subscription_rate_reviews disable row level security',
      'drop policy financial_mfa_gate on public.subscription_rate_review_requests',
      'alter policy financial_mfa_gate on public.subscription_rate_reviews to anon',
      'alter policy financial_mfa_gate on public.subscription_rate_review_requests using (true)',
      'alter policy financial_mfa_gate on public.subscription_rate_reviews with check (true)',
      'create policy expose_request on public.subscription_rate_review_requests using (true)',
      'grant select on public.subscription_rate_reviews to authenticated',
      'grant select (reader_id) on public.subscription_rate_review_requests to service_role',
      'alter table public.subscription_rate_reviews drop constraint subscription_rate_reviews_payment_id_key',
      'alter table public.subscription_rate_reviews drop constraint subscription_rate_reviews_account_id_fkey',
      'alter table public.accounts disable trigger invalidate_subscription_rate_payment',
      'drop trigger invalidate_subscription_rate_plan on public.recurring_bill_plans',
      'alter table public.transactions disable trigger invalidate_updated_subscription_rate_debit',
      'drop trigger invalidate_deleted_subscription_rate_debit on public.transactions',
      'grant execute on function public.lock_subscription_rate_member(uuid) to authenticated',
      `do $drift$ begin
        execute replace(pg_get_functiondef('public.lock_subscription_rate_member(uuid)'::regprocedure),
          'for share of profile, member nowait', 'for share of profile, member');
      end; $drift$`,
      `create or replace trigger invalidate_subscription_rate_payment after update on public.accounts for each row
        when (old.visibility is distinct from new.visibility) execute function public.invalidate_subscription_rate_payment()`,
      'grant execute on function public.subscription_rate_plan_is_private(public.recurring_bill_plans,public.accounts) to service_role',
      `grant execute on function ${rateDuplicateCheck} to authenticated`,
      `grant execute on function ${rateReviewRead} to anon`,
      `grant execute on function ${rateConfirmation} to authenticated with grant option`,
      `revoke execute on function public.finish_subscription_rate_review_create(uuid,uuid) from authenticated`,
      `alter function ${rateConfirmation} security invoker`,
      `alter function ${rateReviewRead} set search_path to public`,
      `create function public.read_subscription_rate_reviews() returns int language sql as $$ select 0 $$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${rateConfirmation}'::regprocedure),
          'payment.updated_at is distinct from p_payment_revision', 'false');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${rateDuplicateCheck}'::regprocedure),
          'other.amount_cents = payment.amount_cents', 'false');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${ratePaymentEligibility}'::regprocedure),
          'coalesce(evidence.plaid_category->>''primary'', '''')', 'coalesce(payment.plaid_category->>''primary'', '''')');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${adoptManualPrice}'::regprocedure),
          '''LOAN_PAYMENTS_CREDIT_CARD_PAYMENT''', '''disabled''');
      end; $drift$`,
      `do $drift$ declare definition text := pg_get_functiondef('${rateReviewRead}'::regprocedure);
      begin
        drop function ${rateReviewRead};
        execute replace(definition, 'payment_cents bigint', 'other_amount bigint');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${rateReviewRead}'::regprocedure),
          '-evidence.amount_cents, evidence.updated_at', '-evidence.amount_cents, review.payment_revision');
      end; $drift$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, subscription_rate_review_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    await asUser(db, owner, async () => {
      const [{ journal }] = await rows(db, 'select public.read_credit_journal($1) as journal', [owner]);
      assert.deepEqual(journal.reviewed, { Experian: legacyReviewDate });
      assert.deepEqual(journal.reviewRevisions, { Experian: 1 });
    });
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${environmentMergeRelease}'`,
      `drop function ${environmentReader}`,
      `grant execute on function ${environmentReader} to anon`,
      `grant execute on function ${environmentReader} to service_role`,
      `revoke execute on function ${mergeEnvironmentPreview} from authenticated`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${mergeEnvironmentPreview}'::regprocedure),
          'destination_item.plaid_environment = source_item.plaid_environment', 'true');
      end; $drift$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, plaid_merge_environment_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const queuePageBody = readFileSync(savingsQueueMigration, 'utf8').split('revoke all')[0]
      .replace('create function', 'create or replace function');
    const queueSnapshotCheck = "result ->> 'snapshot' is distinct from p_snapshot";
    assert.ok(queuePageBody.includes(queueSnapshotCheck));
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${savingsQueueRelease}'`,
      `drop function ${savingsQueueRpc}`,
      `drop function ${legacySavingsQueueRpc}`,
      `grant execute on function ${savingsQueueRpc} to public`,
      `grant execute on function ${savingsQueueRpc} to authenticated`,
      `grant execute on function ${savingsQueueRpc} to anon`,
      `grant execute on function ${legacySavingsQueueRpc} to anon`,
      `grant execute on function ${savingsQueueRpc} to service_role with grant option`,
      `revoke execute on function ${savingsQueueRpc} from service_role`,
      `alter function ${savingsQueueRpc} volatile`,
      `alter function ${savingsQueueRpc} security invoker`,
      `alter function ${savingsQueueRpc} reset search_path`,
      queuePageBody.replace(queueSnapshotCheck, 'false'),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_recovery_queue_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const checks = [
      ...['20261224020000', '20261224030000'].map((step) =>
        `delete from supabase_migrations.schema_migrations where version = '${step}'`),
      ...savingsRpcs.flatMap((rpc) => [
        `drop function ${rpc}`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
      ]),
      'grant execute on function public.check_savings_contribution(uuid,uuid,text,bigint) to public',
      `create function public.check_savings_contribution(uuid,uuid,text,integer) returns uuid
        language sql as $$ select null::uuid $$`,
      `drop function public.check_savings_contribution(uuid,uuid,text,bigint);
        create function public.check_savings_contribution(p_household_id uuid, p_goal_id uuid, p_other_request_id text, p_amount_cents bigint)
          returns uuid language sql as $$ select null::uuid $$;
        revoke all on function public.check_savings_contribution(uuid,uuid,text,bigint) from public;
        grant execute on function public.check_savings_contribution(uuid,uuid,text,bigint) to authenticated`,
    ];
    for (const drift of checks) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '20261225082000'`,
      `drop function ${savingsPlanRpc}`,
      `revoke execute on function ${savingsPlanRpc} from authenticated`,
      `grant execute on function ${savingsPlanRpc} to public`,
      `grant execute on function ${savingsPlanRpc} to anon`,
      `grant execute on function ${savingsPlanLock} to authenticated`,
      `alter function ${savingsPlanRpc} reset search_path`,
      `alter function ${savingsPlanRpc} security invoker`,
      `alter function ${savingsPlanRpc} strict`,
      `alter function ${savingsPlanLock} reset search_path`,
      `create function public.save_savings_contribution_plan(uuid,uuid,integer,text,integer,date) returns void
        language sql as $$ select null::void $$`,
      readFileSync(savingsPlanMigration, 'utf8').split('do $release$')[0]
        .replace('if current_plan.next_due_on <= reporting_today then', 'if false then'),
      `create or replace function public.lock_savings_contribution_plan_goal(p_household_id uuid, p_goal_id uuid)
        returns public.savings_goals language plpgsql security definer set search_path = '' as $$
          begin return null; end;
        $$`,
      'grant update (amount_cents) on public.savings_contribution_plans to authenticated',
      `grant delete on ${planEntries} to authenticated`,
      'alter table public.savings_contribution_plans disable row level security',
      `alter table ${planEntries} disable row level security`,
      `drop policy ${planEntriesOwnerPolicy} on ${planEntries}`,
      `alter policy ${planEntriesOwnerPolicy} on ${planEntries} using (false)`,
      `alter policy ${planEntriesOwnerPolicy} on ${planEntries} to public`,
      `alter policy financial_mfa_gate on ${planEntries} using (true)`,
      `create policy qa_allow_plan_entries on ${planEntries} for select to authenticated using (true)`,
      `create policy qa_filter_plan_entries on ${planEntries} as restrictive for all to authenticated using (false)`,
      // The contribution review reads revision after the journal, and Plan loads the complete goal.
      ...['revision', 'saved_cents'].map((missing) => {
        const visible = ['id', 'owner_user_id', 'household_id', 'create_request_id', 'name', 'target_cents', 'saved_cents',
          'monthly_cents', 'target_date', 'revision', 'created_at', 'updated_at'].filter(name => name !== missing);
        return `revoke select on public.savings_goals from authenticated;
          grant select (${visible.join(',')}) on public.savings_goals to authenticated`;
      }),
      'alter policy savings_goals_read_owner on public.savings_goals using (false)',
      'create policy qa_filter_goal on public.savings_goals as restrictive for select to authenticated using (false)',
      `revoke select (contribution_id) on ${planEntries} from authenticated`,
      `revoke select (goal_id) on ${planEntries} from authenticated`,
      `grant select (plan_id) on ${planEntries} to authenticated`,
      `grant select (due_on) on ${planEntries} to anon`,
      `alter table ${planEntries} rename column due_on to original_due_on`,
      `revoke execute on function public.current_savings_household_id() from authenticated`,
      `create or replace function public.current_savings_household_id()
        returns uuid language sql stable set search_path = '' as $$ select null::uuid $$`,
      `create or replace function public.financial_mfa_authorized()
        returns boolean language sql stable security definer set search_path = '' as $$ select true $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_plan_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261225083000'",
      `delete from supabase_migrations.schema_migrations where version = '${returnChecksRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${recentMatchRelease}'`,
      `revoke execute on function ${recentMatchRpc} from authenticated`,
      `grant execute on function ${recentMatchRpc} to anon`,
      `grant execute on function ${recentMatchRpc} to service_role`,
      `alter function ${recentMatchRpc} reset search_path`,
      `alter function ${recentMatchRpc} volatile`,
      `alter function ${recentMatchRpc} security invoker`,
      `create function public.find_recent_savings_contribution(uuid) returns void language sql as $$ select null::void $$`,
      readFileSync(recentMatchMigration, 'utf8').split('do $release$')[0]
        .replace(/^[\s\S]*?create function public\./, 'create or replace function public.').replace('limit 1;', 'limit 2;'),
      'drop index public.savings_contribution_active_match_idx',
      `drop index public.savings_contribution_active_match_idx;
        create index savings_contribution_active_match_idx on public.savings_goal_contributions
          (goal_id, amount_cents, created_at desc, id desc) where reversed_at is not null`,
      `drop index public.savings_contribution_active_match_idx;
        create index savings_contribution_active_match_idx on public.savings_goal_contributions
          (goal_id, amount_cents, created_at, id desc) where reversed_at is null`,
      'alter function public.delete_savings_goal(uuid,integer) reset search_path',
      'grant execute on function public.delete_savings_goal(uuid,integer) to anon',
      readFileSync(returnChecksMigration, 'utf8').split('do $release$')[0].replace('work.check_after is not null', 'false'),
      'drop function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date)',
      'drop function public.delete_scoped_savings_goal(uuid,uuid,uuid,integer)',
      'revoke execute on function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) from authenticated',
      'grant execute on function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) to anon',
      'grant execute on function public.delete_scoped_savings_goal(uuid,uuid,uuid,integer) to public',
      'grant execute on function public.delete_scoped_savings_goal(uuid,uuid,uuid,integer) to service_role',
      'grant execute on function public.lock_savings_goal_edit_scope(uuid,uuid) to authenticated',
      'grant execute on function public.lock_savings_goal_edit_scope(uuid,uuid) to service_role',
      'alter function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) reset search_path',
      'alter function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) strict',
      'alter function public.delete_scoped_savings_goal(uuid,uuid,uuid,integer) security invoker',
      'alter function public.lock_savings_goal_edit_scope(uuid,uuid) security definer',
      `create function public.delete_scoped_savings_goal(uuid,uuid,uuid,bigint)
        returns void language sql as $$ select null::void $$`,
      `create or replace function public.lock_savings_goal_edit_scope(p_reader_id uuid, p_household_id uuid)
        returns void language plpgsql set search_path = '' as $$ begin null; end; $$`,
      `create or replace function public.delete_scoped_savings_goal(
          p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer
        ) returns void language plpgsql security definer set search_path = '' as $$
          begin
            perform public.delete_savings_goal(p_goal_id, p_revision);
          end;
        $$`,
      `drop function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date);
        create function public.save_scoped_savings_goal(
          p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer,
          p_request_id text, p_name text, p_target_cents bigint, p_saved_cents bigint, p_monthly_cents bigint, p_target_date date
        ) returns setof record language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_savings_goal_edit_scope(p_reader_id, p_household_id);
  return query select * from public.save_savings_goal(
    p_goal_id, p_revision, p_request_id, p_name, p_target_cents, p_saved_cents, p_monthly_cents, p_target_date
  );
end;
$$;
        revoke all on function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) from public, anon, service_role;
        grant execute on function public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date) to authenticated`,
      `create or replace function public.delete_savings_goal(p_goal_id uuid, p_revision integer)
        returns void language plpgsql security definer set search_path = '' as $$ begin null; end; $$`,
      'revoke execute on function public.save_savings_goal(uuid,integer,text,text,bigint,bigint,bigint,date) from authenticated',
      'grant update (name) on public.savings_goals to authenticated',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_goal_scope_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const [drift, failedGuards] of [
      ['alter table public.savings_goals disable row level security', { savings_goal_scope_guard: false }],
      ['alter role authenticated bypassrls', { balance_history_export_guard: false, ledger_label_guard: false }],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{
          ...expectedSchema, ...failedGuards, savings_plan_guard: false,
        }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261224040000'",
      `alter function ${importRpcs[0]} strict`,
      `alter function ${importRpcs[0]} reset search_path`,
      readFileSync(camtMigration, 'utf8').split('create or replace function public.import_reviewed_bank_statement')[0]
        .replace('order by (alternative.date is not null)', 'order by (alternative.date is null)'),
      ...importRpcs.flatMap((rpc) => [
        `drop function ${rpc}`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
        `alter function ${rpc} security definer`,
      ]),
      'create function public.import_reviewed_csv_transactions_v3(uuid,text,jsonb) returns boolean language sql as $$ select true $$',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, csv_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261224050000'",
      `delete from supabase_migrations.schema_migrations where version = '${suggestionRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${suggestionLockRelease}'`,
      'alter table public.transaction_category_corrections disable row level security',
      'grant select (user_id) on public.transaction_category_corrections to authenticated',
      'grant insert on public.transaction_category_corrections to anon',
      `alter function ${suggestionRead} security invoker`,
      `grant execute on function ${suggestionRead} to authenticated with grant option`,
      `alter function ${suggestionInternal} security definer`,
      `grant execute on function ${suggestionInternal} to authenticated`,
      `grant execute on function ${suggestionInternal} to service_role`,
      `create function public.private_purchase_category_suggestion(text) returns text language sql as $$ select 'other' $$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${suggestionInternal}'::regprocedure),
          'count(distinct entry.date) >= 3', 'count(distinct entry.date) >= 1');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${reviewedEditWrite}'::regprocedure),
          'suggestion.review_stamp = reviewed_suggestion.review_stamp', 'true');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${reviewedEditWrite}'::regprocedure),
          'for share of category, bucket nowait', 'for share of category, bucket');
      end; $drift$`,
      ...editRpcs.flatMap((rpc) => [
        `drop function ${rpc}`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
        `grant execute on function ${rpc} to public`,
        `alter function ${rpc} reset search_path`,
        `alter function ${rpc} ${rpc === reviewedRead ? 'security definer' : 'security invoker'}`,
        `create function ${rpc.split('(')[0]}(text) returns text language sql as $$ select ''::text $$`,
      ]),
      `drop function ${reviewedRead};
        create function public.read_reviewed_transaction_edit_snapshot(wrong_argument uuid)
          returns table (transaction jsonb, context jsonb) language sql set search_path = ''
          as $$ select null::jsonb, null::jsonb $$;
        revoke all on function ${reviewedRead} from public, anon, authenticated, service_role;
        grant execute on function ${reviewedRead} to authenticated`,
      `create or replace function public.read_reviewed_transaction_edit_snapshot(p_transaction_id uuid default null)
        returns table (transaction jsonb, context jsonb) language sql set search_path = ''
        as $$ select null::jsonb, null::jsonb $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, transaction_edit_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const alteredList = ({ argument = 'p_after_id', output = 'boolean', defaultLimit = '' } = {}) => `
      drop function ${activityRpc};
      create function public.list_savings_contribution_activity(
        p_household_id uuid, ${argument} uuid, p_limit integer${defaultLimit}, p_goal_id uuid${defaultLimit ? ' default null' : ''}
      ) returns table(id uuid,goal_id uuid,amount_cents bigint,created_at timestamptz,reversed_at timestamptz,can_reverse ${output})
        language sql stable security definer set search_path = '' as $$
          select null::uuid, null::uuid, null::bigint, null::timestamptz, null::timestamptz, null::${output}
        $$;
      revoke all on function ${activityRpc} from public;
      grant execute on function ${activityRpc} to authenticated;
    `;
    const plannedBodies = readFileSync(plannedUndoMigration, 'utf8');
    const plannedRead = plannedBodies.match(/create or replace function public\.read_savings_contribution_plan\([\s\S]*?\$\$;/)?.[0];
    const plannedRecord = plannedBodies.match(/create or replace function public\.resolve_savings_contribution_plan_occurrence\([\s\S]*?\$\$;/)?.[0];
    const versionedBodies = readFileSync(versionedUndoMigration, 'utf8');
    const versionedEligibility = versionedBodies.match(/create function public\.savings_contribution_can_reverse_v2\([\s\S]*?\$\$;/)?.[0];
    assert.ok(plannedRead && plannedRecord && versionedEligibility);
    const activeContributions = readFileSync('supabase/migrations/20261224060000_reverse_private_goal_contribution.sql', 'utf8')
      .match(/create or replace function public\.list_savings_contributions\([\s\S]*?\$\$;/)?.[0];
    const activeFilter = 'and contribution.reversed_at is null';
    assert.ok(activeContributions?.includes(activeFilter));
    await db.exec('begin');
    try {
      await db.exec(`grant execute on function ${savingsMonthDate} to service_role`);
      assert.deepEqual(await rows(db, releasedSchemaSql), [expectedSchema]);
    } finally {
      await db.exec('rollback');
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261224060000'",
      `delete from supabase_migrations.schema_migrations where version = '${plannedUndoRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${versionedUndoRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${plannedOutcomeRelease}'`,
      `alter function ${planOutcomeRpc} volatile`,
      'alter table public.savings_goal_contributions drop column reviewed_revision',
      'alter table public.savings_goal_contributions alter column reviewed_revision type bigint',
      'alter table public.savings_goal_contributions alter column reviewed_revision set not null',
      `drop function ${canReverseRpc}`,
      `grant execute on function ${canReverseRpc} to authenticated`,
      `grant execute on function ${canReverseRpc} to service_role`,
      `alter function ${canReverseRpc} security definer`,
      `alter function ${canReverseRpc} volatile`,
      `drop function ${canReverseV2Rpc}`,
      `grant execute on function ${canReverseV2Rpc} to authenticated`,
      `drop function ${savingsMonthDate}`,
      `alter function ${savingsMonthDate} called on null input`,
      `alter function ${savingsMonthDate} stable`,
      `alter function ${savingsMonthDate} security definer`,
      `alter function ${savingsMonthDate} reset search_path`,
      ...['public', 'anon', 'authenticated'].map((role) => `grant execute on function ${savingsMonthDate} to ${role}`),
      'create function public.savings_contribution_month_date(date) returns date language sql as $$ select $1 $$',
      `create or replace function public.savings_contribution_month_date(p_month date, p_anchor date)
        returns date language sql immutable strict set search_path = '' as $$ select p_month $$`,
      ...[planReaderRpc, planRecordRpc, planOutcomeRpc, activityRpc, activityV2Rpc, reverseRpc, reverseV2Rpc].map((rpc) => `
        create role mintea_savings_rpc_owner nologin;
        grant usage on schema public to mintea_savings_rpc_owner;
        alter function ${rpc} owner to mintea_savings_rpc_owner`,
      ),
      `create role mintea_savings_rpc_owner nologin;
        revoke usage on schema public from public;
        grant execute on function ${savingsMonthDate} to mintea_savings_rpc_owner;
        alter function ${planReaderRpc} owner to mintea_savings_rpc_owner`,
      `alter function ${planRecordRpc} strict`,
      `alter function ${planReaderRpc} volatile`,
      versionedEligibility.replace('create function', 'create or replace function')
        .replace('and contribution.amount_cents <= goal.saved_cents', 'and true'),
      plannedRead.replace('and contribution.reversed_at is null)', ')'),
      plannedRecord.replace("errcode = 'MT410'", "errcode = '40001'"),
      activeContributions.replace(activeFilter, ''),
      ...correctionRpcs.flatMap((rpc) => [
        `drop function ${rpc}`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
        `grant execute on function ${rpc} to public`,
        `alter function ${rpc} security invoker`,
        `alter function ${rpc} set search_path = public`,
        `create function ${rpc.split('(')[0]}(text) returns text language sql as $$ select ''::text $$`,
      ]),
      `alter function ${activityRpc} volatile`,
      `alter function ${reverseRpc} stable`,
      alteredList({ argument: 'wrong_argument' }),
      alteredList({ output: 'text' }),
      alteredList({ defaultLimit: ' default 100' }),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, private_goal_correction_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const alteredBillReader = ({ argument = 'p_household_id', output = 'bigint', defaultValue = '' } = {}) => `
      drop function ${readBillPayments};
      create function public.read_reviewed_bill_payment_matches(${argument} uuid${defaultValue})
        returns table (bill_id uuid, nominal_date date, payment_id uuid, payment_date date, amount_cents ${output},
          plan_revision timestamptz, occurrence_revision timestamptz, payment_revision timestamptz,
          review_token text, payment_description text)
        language sql stable security definer set search_path = '' as $$
          select null::uuid, null::date, null::uuid, null::date, null::${output},
            null::timestamptz, null::timestamptz, null::timestamptz, null::text, null::text where false
        $$;
      revoke all on function ${readBillPayments} from public, anon, authenticated, service_role;
      grant execute on function ${readBillPayments} to authenticated;
    `;
    const renewalEvidence = 'public.reviewed_bill_payment_evidence(public.recurring_bill_plans,public.recurring_bill_occurrences,public.accounts,public.transactions,date,uuid,text,boolean)';
    const renewalFunctions = readFileSync(renewalMigration, 'utf8').split('do $release$')[0];
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${previousBillRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${renewalRelease}'`,
      `grant execute on function ${renewalEvidence} to authenticated`,
      `alter function ${renewalEvidence} security definer`,
      `alter function ${renewalEvidence} strict`,
      `alter function ${renewalEvidence} reset timezone`,
      'alter function public.retire_reviewed_bill_payment_matches() strict',
      renewalFunctions.replace('p_nominal_date < (price.value', 'p_nominal_date <= (price.value'),
      renewalFunctions.replace('other.id <> plan.id and other.classification', 'false and other.classification'),
      renewalFunctions.replace('plan.id, p_nominal_date, 2) candidate', 'plan.id, p_nominal_date, 1) candidate'),
      ...[listBillPayments, saveBillPayment].flatMap((rpc) => [
        `alter function ${rpc} owner to authenticated`,
        `alter function ${rpc} strict`,
      ]),
      `alter function ${saveBillPayment} reset timezone`,
      renewalFunctions.replace('payment.amount_cents = -expected.cents', 'true'),
      renewalFunctions.replace('not payment.has_splits', 'true'),
      renewalFunctions.replace('payment.id = any(saved.evidence_ids)', 'false'),
      renewalFunctions.replace('source.payee_key = renewal.payee_key', 'true'),
      renewalFunctions.replace('new.cancellation_effective_date <= greatest', 'new.cancellation_effective_date > greatest'),
      renewalFunctions.replace('new.subscription_price_history := old.subscription_price_history;', "new.subscription_price_history := '[]';"),
      'alter function public.record_manual_subscription_price() security definer',
      'alter function public.record_manual_subscription_price() reset search_path',
      'grant execute on function public.record_manual_subscription_price() to service_role',
      'alter table public.recurring_bill_plans disable trigger record_manual_subscription_price',
      `create or replace trigger record_manual_subscription_price before update on public.recurring_bill_plans
        for each row execute function public.record_manual_subscription_price()`,
      `create or replace trigger record_manual_subscription_price before insert or update of amount_cents on public.recurring_bill_plans
        for each row execute function public.record_manual_subscription_price()`,
      `create or replace trigger record_manual_subscription_price before insert or update on public.recurring_bill_plans
        for each row when (false) execute function public.record_manual_subscription_price()`,
      ...billPaymentRpcs.flatMap((rpc) => [
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
        `grant execute on function ${rpc} to public`,
        `alter function ${rpc} ${rpc === confirmBillReminders ? 'security definer' : 'security invoker'}`,
        `alter function ${rpc} set search_path = public`,
        `create function ${rpc.split('(')[0]}(text) returns text language sql as $$ select ''::text $$`,
      ]),
      `alter function ${listBillPayments} volatile`,
      `alter function ${saveBillPayment} stable`,
      alteredBillReader({ argument: 'wrong_argument' }),
      alteredBillReader({ output: 'integer' }),
      alteredBillReader({ defaultValue: ' default null' }),
      ...billPaymentRelations.flatMap((relation) => [
        `alter table ${relation} disable row level security`,
        `drop policy financial_mfa_gate on ${relation}`,
        `alter policy financial_mfa_gate on ${relation} to anon`,
        `alter policy financial_mfa_gate on ${relation} using (true)`,
        `alter policy financial_mfa_gate on ${relation} with check (true)`,
        `grant select on ${relation} to public`,
        `grant insert on ${relation} to authenticated`,
        `grant update on ${relation} to service_role`,
      ]),
      'grant select (bill_id) on public.reviewed_bill_payment_matches to authenticated',
      'alter table public.accounts disable trigger retire_bill_matches_for_account',
      'alter table public.accounts disable trigger retire_bill_matches_for_account_deletion',
      'alter table public.recurring_bill_occurrences disable trigger retire_bill_matches_for_occurrence',
      'alter table public.recurring_bill_plans disable trigger retire_bill_matches_for_plan',
      'alter table public.recurring_bill_occurrences disable trigger guard_reviewed_bill_payment_occurrence',
      'grant execute on function public.retire_reviewed_bill_payment_matches() to authenticated',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, private_bill_payment_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const alteredSavedActivityReader = ({ cursorType = 'timestamptz', cursorName = 'p_before_created_at',
      purchaseType = 'uuid', purchaseName = 'p_before_purchase_id', includePurchase = true,
      returns = 'public.transactions', defaults = ' default null' } = {}) => {
      const purchaseSignature = includePurchase ? `${purchaseType},` : '';
      const purchaseArgument = includePurchase ? `${purchaseName} ${purchaseType}${defaults},` : '';
      const signature = `public.read_saved_activity_transaction_page_v2(uuid,uuid,uuid,integer,date,${cursorType},${purchaseSignature}uuid)`;
      return `
        drop function ${savedActivityPage};
        create function public.read_saved_activity_transaction_page_v2(
          p_household_id uuid, p_id uuid, p_revision uuid, p_limit integer,
          p_before_date date${defaults}, ${cursorName} ${cursorType}${defaults},
          ${purchaseArgument} p_before_id uuid${defaults}
        ) returns setof ${returns} language sql stable security invoker set search_path = '' as $$
          select null::${returns} where false
        $$;
        revoke all on function ${signature} from public, anon, authenticated, service_role;
        grant execute on function ${signature} to authenticated;
      `;
    };
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${splitActivityRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${firstActivityRelease}'`,
      ...[...activityPageRpcs, activityTimestamp, activityPurchase].flatMap((rpc) => [
        `drop function ${rpc}`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to service_role`,
        `grant execute on function ${rpc} to public`,
        `alter function ${rpc} security definer`,
        `alter function ${rpc} volatile`,
        `alter function ${rpc} set search_path = public`,
        `create function ${rpc.split('(')[0]}(text) returns text language sql as $$ select ''::text $$`,
      ]),
      alteredSavedActivityReader({ cursorType: 'timestamp' }),
      alteredSavedActivityReader({ cursorName: 'p_before_recorded_at' }),
      alteredSavedActivityReader({ includePurchase: false }),
      alteredSavedActivityReader({ purchaseType: 'text' }),
      alteredSavedActivityReader({ purchaseName: 'p_before_parent_id' }),
      `alter function ${activityPurchase} stable`,
      `drop function ${activityPurchase};
        create function ${activityPurchase} returns text language sql immutable security invoker set search_path = '' as $$ select null::text $$;
        revoke all on function ${activityPurchase} from public, anon, authenticated, service_role;
        grant execute on function ${activityPurchase} to authenticated;`,
      alteredSavedActivityReader({ returns: 'text' }),
      alteredSavedActivityReader({ defaults: '' }),
      ...['text', 'setof timestamptz'].map((returns) => `
        drop function ${activityTimestamp};
        create function ${activityTimestamp} returns ${returns}
          language sql stable security invoker set search_path = '' as $$ select null::${returns.replace('setof ', '')} $$;
        revoke all on function ${activityTimestamp} from public, anon, authenticated, service_role;
        grant execute on function ${activityTimestamp} to authenticated;
      `),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, chronological_activity_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    assert.deepEqual(await rows(db, releasedSchemaSql), [expectedSchema]);
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${bridgeRelease}'`,
      'grant usage on schema mintea_bridge to anon',
      'grant create on schema mintea_bridge to authenticated',
      'grant select on mintea_bridge.connections to service_role',
      'grant update (envelope) on mintea_bridge.connections to authenticated',
      'alter table mintea_bridge.connections disable row level security',
      'alter table mintea_bridge.connections drop constraint connections_household_id_owner_id_fkey',
      'alter table public.profiles disable trigger clear_previous_bridge_household',
      'alter table public.profiles disable trigger clear_deleted_bridge_profile',
      'alter function mintea_bridge.drop_old_connection() security invoker',
      `grant execute on function ${bridgeRpc} to public`,
      `grant execute on function ${bridgeRpc} to anon`,
      `grant execute on function ${bridgeRpc} to authenticated`,
      `revoke execute on function ${bridgeRpc} from service_role`,
      `alter function ${bridgeRpc} reset search_path`,
      `alter function ${bridgeRpc} security invoker`,
      `alter function ${bridgeRpc} stable`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${bridgeRpc}'::regprocedure),
          'current_link.read_activity_revision := mintea_bridge.require_activity();', '');
      end; $drift$`,
      `drop function ${bridgeRpc}`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, private_bridge_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `grant execute on function ${simplefinReviewRpc} to authenticated`,
      `grant execute on function ${simplefinImportRpc} to service_role`,
      `alter function ${simplefinImportRpc} security invoker`,
      'grant select on mintea_bridge.posting_receipts to authenticated',
      'alter table mintea_bridge.review_postings disable row level security',
      'grant select on mintea_bridge.linked_overlap_previews to authenticated',
      'alter table mintea_bridge.linked_overlap_previews disable row level security',
      'grant select (amount_cents) on mintea_bank.pending_transaction_observations to authenticated',
      'alter table mintea_bank.pending_transaction_observations disable row level security',
      'alter table public.transactions disable trigger transactions_updated_at',
      `create or replace trigger transactions_updated_at before update on public.transactions
        for each row when (false) execute function public.advance_transaction_revision()`,
      ...[['transaction_id', 'public.transactions'], ['item_id', 'public.plaid_items']].map(([column, parent]) =>
        `alter table mintea_bank.pending_transaction_observations
          drop constraint pending_transaction_observations_${column}_fkey,
          add constraint pending_transaction_observations_${column}_fkey foreign key (${column}) references ${parent}(id)`),
      `delete from supabase_migrations.schema_migrations where version = '${simplefinReceiptRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${simplefinRecheckRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${simplefinLedgerLockRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${simplefinOverlapRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${pendingFactsRelease}'`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('public.apply_plaid_transaction_delta_internal(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[])'::regprocedure),
          'having count(*) = 1', 'having count(*) > 1');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'order by tx.id for share of tx;', 'order by tx.id;');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          'case when not tx.date_overridden then tx.date end', 'tx.date');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinImportRpc}'::regprocedure),
          $guard$  if prior.request_id is not null then
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', prior.connection_id, null, prior.calendar);$guard$,
          '  if prior.request_id is not null then');
      end; $drift$`,
      `drop function ${simplefinReceiptRpc}`,
      `grant execute on function ${simplefinReceiptRpc} to anon`,
      `grant execute on function ${simplefinReceiptRpc} to service_role`,
      `revoke execute on function ${simplefinReceiptRpc} from authenticated`,
      `alter function ${simplefinReceiptRpc} stable`,
      `alter function ${simplefinReceiptRpc} reset search_path`,
      'alter table mintea_bridge.posting_imports drop constraint posting_imports_destination_scope',
      'alter table mintea_bridge.posting_imports drop column destination_visibility',
      `do $drift$ begin
        execute replace(pg_get_functiondef('${simplefinReceiptRpc}'::regprocedure),
          'account.visibility = saved.destination_visibility', 'true');
      end; $drift$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, simplefin_posting_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${creditRelease}'`,
      'grant create on schema mintea_credit to authenticated',
      'grant select on mintea_credit.reviews to service_role',
      'grant update (reviewed_on) on mintea_credit.reviews to authenticated',
      'alter table mintea_credit.entries disable row level security',
      `delete from supabase_migrations.schema_migrations where version = '${creditSandboxRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${creditConsentRelease}'`,
      'alter table mintea_credit.consents drop column login_session_id',
      'alter table mintea_credit.consents alter column login_session_id set default gen_random_uuid()',
      'grant select (login_session_id) on mintea_credit.consents to authenticated',
      'alter table mintea_credit.consents disable row level security',
      'create policy unreviewed on mintea_credit.consents for select using (true)',
      'grant execute on function mintea_credit.allowed_mode(uuid,uuid) to service_role',
      'grant execute on function public.claim_credit_report_action_v1(uuid,uuid,text,text,uuid,text,text) to service_role',
      'grant execute on function public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text) to authenticated',
      'revoke execute on function public.credit_report_status(uuid,uuid) from service_role',
      'alter function public.credit_report_status(uuid,uuid) reset search_path',
      'alter function public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz) security invoker',
      'create function public.credit_report_status(uuid) returns jsonb language sql as $$ select null::jsonb $$',
      `do $drift$ begin
        execute replace(pg_get_functiondef('public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz,text,text,boolean)'::regprocedure),
          'c.login_session_id = p_session', 'true');
      end; $drift$`,
      'grant execute on function public.inspect_credit_sandbox(uuid) to authenticated',
      'grant execute on function public.inspect_credit_sandbox(uuid) to anon',
      'revoke execute on function public.inspect_credit_sandbox(uuid) from service_role',
      'alter function public.inspect_credit_sandbox(uuid) volatile',
      'alter function public.inspect_credit_sandbox(uuid) reset search_path',
      'alter function public.inspect_credit_sandbox(uuid) security invoker',
      'create function public.inspect_credit_sandbox(text) returns jsonb language sql as $$ select null::jsonb $$',
      `do $drift$ begin
        execute replace(pg_get_functiondef('public.inspect_credit_sandbox(uuid)'::regprocedure),
          't.enabled_until > statement_timestamp()', 'true');
      end; $drift$`,
      'alter table mintea_credit.reviews alter column reviewed_on set not null',
      'alter table mintea_credit.reviews alter column revision drop not null',
      'alter table mintea_credit.reviews alter column revision set default 2',
      'alter table mintea_credit.reviews drop constraint reviews_revision_check',
      'grant execute on function mintea_credit.write_review(uuid,text,date) to authenticated',
      `grant execute on function ${reviewDateRpc} to public`,
      `grant execute on function ${reviewDateRpc} to service_role`,
      `revoke execute on function ${reviewDateRpc} from authenticated`,
      `alter function ${reviewDateRpc} reset search_path`,
      `alter function ${reviewDateRpc} security invoker`,
      `drop function ${reviewDateRpc}`,
      'create function public.set_credit_review_date(uuid,text,date) returns void language sql as $$ select null::void $$',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, credit_review_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${searchRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${literalSearchRelease}'`,
      readFileSync('supabase/migrations/20261225060000_find_activity_by_words.sql', 'utf8').split('do $release$')[0],
      `drop function ${activitySearch}`,
      `grant execute on function ${activitySearch} to anon`,
      `grant execute on function ${activitySearch} to public`,
      `revoke execute on function ${activitySearch} from authenticated`,
      `alter function ${activitySearch} security definer`,
      `alter function ${activitySearch} volatile`,
      `alter function ${activitySearch} strict`,
      `alter function ${activitySearch} reset search_path`,
      'create function public.ledger_matches_literal(text) returns boolean language sql as $$ select true $$',
      `create or replace function public.ledger_matches_literal(p_entry public.transactions, p_search text)
        returns boolean language sql stable security invoker set search_path = '' as $$
          select strpos(lower(p_entry.description), p_search) > 0;
        $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, activity_search_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '20261225081000'`,
      `grant execute on function public.stage_plaid_exchange(uuid,text,uuid,text,text) to authenticated`,
      `revoke execute on function public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text) from service_role`,
      `grant execute on function public.guard_account_deletion_during_plaid_exchange() to anon`,
      `grant execute on function public.plaid_exchange_scope_is_current(uuid,uuid,text,uuid,text) to service_role`,
      `grant execute on function mintea_plaid_escrow.review_exchange(uuid) to service_role`,
      `grant execute on function mintea_plaid_escrow.claim_reviewed_cleanup(uuid,text,text,text) to authenticated`,
      `grant execute on function mintea_plaid_escrow.finish_reviewed_cleanup(uuid,text,text,text) to anon`,
      `grant usage on schema mintea_plaid_escrow to service_role`,
      `grant select on mintea_plaid_escrow.removed_items to authenticated`,
      `alter table mintea_plaid_escrow.removed_items disable row level security`,
      `alter table public.plaid_exchange_requests disable row level security`,
      `grant select (provider_access_token) on public.plaid_exchange_requests to service_role`,
      `grant select (review_id) on public.plaid_exchange_requests to authenticated`,
      `grant select (lease_expires_at) on public.plaid_exchange_requests to service_role`,
      `grant execute on function public.read_plaid_exchange_status(uuid,uuid,text,uuid,text) to authenticated`,
      `revoke execute on function public.read_plaid_exchange_status(uuid,uuid,text,uuid,text) from service_role`,
      `alter function public.read_plaid_exchange_status(uuid,uuid,text,uuid,text) volatile`,
      `grant execute on function public.review_saved_plaid_exchange(uuid,uuid,text,uuid,text) to authenticated`,
      `grant execute on function public.finish_saved_plaid_exchange(uuid,uuid,text,uuid,text,text,text) to anon`,
      `revoke execute on function public.finish_saved_plaid_exchange(uuid,uuid,text,uuid,text,text,text) from service_role`,
      `grant execute on function mintea_plaid_escrow.lock_saved_exchange_candidate(uuid,uuid,text,uuid) to service_role`,
      `alter function mintea_plaid_escrow.saved_exchange_selector(uuid,timestamptz) called on null input`,
      `grant select (selector_digest) on mintea_plaid_escrow.saved_exchange_confirmations to authenticated`,
      `alter table mintea_plaid_escrow.saved_exchange_confirmations disable row level security`,
      `drop table mintea_plaid_escrow.saved_exchange_confirmations`,
      `alter table public.plaid_exchange_requests alter column membership_token set default gen_random_uuid()`,
      `alter table public.plaid_exchange_requests alter column staged_at set default now()`,
      `alter table public.plaid_exchange_requests alter column legacy_closed_at set default now()`,
      `alter table public.plaid_exchange_requests drop column legacy_closed_at`,
      `alter table public.plaid_exchange_requests drop constraint plaid_exchange_receipt_origin`,
      `grant update (closed_at) on public.plaid_exchange_requests to service_role`,
      `alter table public.plaid_exchange_requests drop constraint plaid_exchange_cleanup_reservation`,
      `alter table public.plaid_exchange_requests alter column review_id drop not null`,
      `alter table public.plaid_items disable trigger plaid_item_wait_for_escrow_cleanup`,
      `alter table public.plaid_items disable trigger plaid_item_keep_retirement_fence`,
      `alter table public.account_deletion_requests disable trigger account_deletion_wait_for_plaid_exchange`,
      `alter table auth.users disable trigger auth_user_wait_for_plaid_exchange`,
      `alter table public.households disable trigger household_wait_for_plaid_exchange`,
      `alter table public.plaid_exchange_requests disable trigger plaid_exchange_review_changed`,
      `drop index public.plaid_exchange_staged_item`,
      `drop index public.plaid_exchange_staged_item; create unique index plaid_exchange_staged_item on public.plaid_exchange_requests (environment, provider_item_id) where provider_access_token is null`,
      `create function public.close_plaid_exchange(uuid,text,uuid,boolean) returns boolean language sql as $$ select true $$`,
      `create function public.attach_plaid_exchange(uuid) returns boolean language sql as $$ select true $$`,
      `alter function public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text) security invoker`,
      `alter function public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid) strict`,
      `alter function public.record_account_deletion_disconnect(uuid,uuid) reset search_path`,
      `revoke execute on function public.preview_family_exit(uuid) from authenticated`,
      'grant execute on function public.preview_account_deletion(uuid) to authenticated',
      `create or replace function mintea_plaid_escrow.has_open_exchange(p_owner_id uuid, p_household_id uuid, p_whole_household boolean) returns boolean language sql set search_path = '' as $$ select false $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{
          ...expectedSchema,
          plaid_exchange_guard: false,
          plaid_pilot_guard: !drift.includes(beginPlaidExchangeRpc),
          deletion_recovery_guard: drift !== 'grant execute on function public.preview_account_deletion(uuid) to authenticated',
        }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const savingsReadDefinition = readFileSync(savingsAttentionMigration, 'utf8')
      .match(/create or replace function public\.read_automated_savings[\s\S]+?\$\$;/)[0];
    const goalScope = 'rule.goal_id = p_goal_id';
    assert.ok(savingsReadDefinition.includes(goalScope));
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${savingsAttentionRelease}'`,
      `revoke execute on function ${savingsReadRpc} from authenticated`,
      `grant execute on function ${savingsReadRpc} to anon`,
      `grant execute on function ${savingsReadRpc} to service_role`,
      'grant execute on function public.read_automated_savings_v1(uuid,uuid,date,uuid) to authenticated',
      'grant execute on function public.read_automated_savings_v2(uuid,uuid,date,uuid) to authenticated',
      'drop index public.automated_savings_occurrences_unresolved_idx',
      savingsReadDefinition.replace(goalScope, 'true'),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, savings_attention_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const finalChargeBody = readFileSync(finalChargeMigration, 'utf8')
      .match(/create function public\.save_reviewed_final_bill_charge[\s\S]+?\$\$;/)[0]
      .replace('create function', 'create or replace function');
    const chargeReader = readFileSync(chargeReadMigration, 'utf8')
      .match(/create function public\.(?:read_reviewed_final_bill_charge|check_reviewed_final_bill_charge_request)\([\s\S]+?\$\$;/g)
      .join('\n').replaceAll('create function', 'create or replace function');
    const receiptCheck = 'request.reader_id = viewer.user_id and request.request_id = p_request_id';
    assert.ok(chargeReader.includes(receiptCheck));
    const membershipCheck = 'saved_charge.membership_token is distinct from viewer.membership_token';
    assert.ok(chargeReader.includes(membershipCheck));
    const staleCheck = 'subscription.updated_at is distinct from p_plan_revision';
    const exactRetryCheck = 'previous.payload_digest is distinct from payload';
    for (const guard of [staleCheck, exactRetryCheck]) assert.ok(finalChargeBody.includes(guard), guard);
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${finalChargeRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${chargeReadRelease}'`,
      'alter table public.recurring_bill_plans disable trigger recurring_bill_final_charge_guard',
      'alter table public.recurring_bill_plans alter column final_charge_on_or_after set default current_date',
      'alter table public.recurring_bill_occurrences disable trigger recurring_bill_final_charge_move_guard',
      `alter table ${finalChargeReceipt} disable trigger reviewed_final_bill_charge_cutoff`,
      'alter function public.guard_reviewed_final_bill_charge() security invoker',
      'grant execute on function public.guard_reviewed_final_bill_move() to authenticated',
      'alter function public.record_final_bill_charge_cutoff() security definer',
      `create or replace trigger recurring_bill_final_charge_guard before insert or update of cadence
        on public.recurring_bill_plans for each row execute function public.guard_reviewed_final_bill_charge()`,
      `create or replace trigger reviewed_final_bill_charge_cutoff after insert on ${finalChargeReceipt}
        for each row when (new.bill_id is null) execute function public.record_final_bill_charge_cutoff()`,
      `create or replace function public.guard_reviewed_final_bill_move() returns trigger language plpgsql
        security invoker set search_path = '' as $$begin return new; end;$$`,
      `drop function ${chargeRequestRpc}`,
      `revoke execute on function ${chargeRequestRpc} from authenticated`,
      `grant execute on function ${chargeRequestRpc} to anon`,
      `grant execute on function ${chargeRequestRpc} to service_role`,
      `alter function ${chargeRequestRpc} security invoker`,
      `alter function ${chargeRequestRpc} reset search_path`,
      `alter function ${chargeRequestRpc} strict`,
      `alter function ${chargeRequestRpc} stable`,
      'alter function public.lock_ledger_bulk_scope() stable',
      'grant execute on function public.lock_ledger_bulk_scope() to authenticated',
      'alter function public.lock_ledger_bulk_scope() security definer',
      chargeReader.replace(receiptCheck, 'request.request_id = p_request_id'),
      `drop function ${chargeReadRpc}`,
      `revoke execute on function ${chargeReadRpc} from authenticated`,
      `grant execute on function ${chargeReadRpc} to anon`,
      `grant execute on function ${chargeReadRpc} to service_role`,
      `alter function ${chargeReadRpc} volatile`,
      `alter function ${chargeReadRpc} security invoker`,
      `alter function ${chargeReadRpc} reset search_path`,
      `alter function ${chargeReadRpc} strict`,
      'grant execute on function public.family_bill_member(uuid) to authenticated',
      'alter function public.family_bill_member(uuid) security definer',
      chargeReader.replace(membershipCheck, 'false'),
      `drop function ${finalChargeRpc}`,
      `revoke execute on function ${finalChargeRpc} from authenticated`,
      `grant execute on function ${finalChargeRpc} to public`,
      `grant execute on function ${finalChargeRpc} to anon`,
      `grant execute on function ${finalChargeRpc} to service_role`,
      `alter function ${finalChargeRpc} security invoker`,
      `alter function ${finalChargeRpc} reset search_path`,
      `alter function ${finalChargeRpc} strict`,
      `alter table ${finalChargeReceipt} disable row level security`,
      `drop policy financial_mfa_gate on ${finalChargeReceipt}`,
      `alter policy financial_mfa_gate on ${finalChargeReceipt} to anon`,
      `alter policy financial_mfa_gate on ${finalChargeReceipt} using ((select public.financial_mfa_authorized()) or true)`,
      `alter policy financial_mfa_gate on ${finalChargeReceipt} with check (true)`,
      `grant select (request_id) on ${finalChargeReceipt} to authenticated`,
      `grant insert on ${finalChargeReceipt} to anon`,
      `grant update on ${finalChargeReceipt} to service_role`,
      `create policy qa_final_charge_receipt on ${finalChargeReceipt} for select to authenticated using (true)`,
      'drop index public.reviewed_final_bill_charge_one_live_bill',
      finalChargeBody.replace(staleCheck, 'false'),
      finalChargeBody.replace(exactRetryCheck, 'false'),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, final_bill_charge_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const matcher = readFileSync(appleCardMigration, 'utf8').split('do $release$')[0];
    const previousCamt = readFileSync(camtMigration, 'utf8').split('do $release$')[0];
    const matchingFormats = "manual_account and p_format in ('ofx', 'qfx', 'apple-card')";
    const statementBodyChanges = [
      ["'qfx', 'camt', 'apple-card'", "'qfx', 'apple-card'"],
      ["'qfx', 'camt', 'apple-card'", "'qfx', 'camt'"],
      ["destination.type <> 'depository'", 'false'],
      ["p_format in ('camt', 'apple-card') and destination.plaid_item_id", "p_format = 'camt' and destination.plaid_item_id"],
      ["p_format in ('camt', 'apple-card') or match_manual_occurrences", "p_format = 'camt' or match_manual_occurrences"],
      ["destination.type is distinct from 'credit'", 'false'],
      ['destination.owner_user_id is distinct from p_reader_id', 'false'],
      ["destination.currency is distinct from 'USD'", 'false'],
      ["p_currency is distinct from 'USD'", 'false'],
      [matchingFormats, "manual_account and p_format in ('ofx', 'qfx')"],
      [matchingFormats, `${matchingFormats} or p_format = 'apple-card'`],
      ['coalesce(manual_match_strength[current_line], strength)', 'strength'],
      ['not match_manual_occurrences or signal.strength not in (6, 9)', 'true'],
      ['nullif(row.transaction_date::date, row.date)', 'null::date'],
      ['incoming.purchase_date in (holds.date, holds.authorized_date)', 'false'],
      ['(3, p.authorization_date, p.original_key)', '(3, null::date, p.original_key)'],
      ['(4, p.authorization_date, p.payee_key)', '(4, null::date, p.payee_key)'],
      ['when match_manual_occurrences then 1 else 2 end', 'when match_manual_occurrences then 2 else 2 end'],
    ];
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${statementRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${assignmentRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${appleCardRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${lateCardRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${depositoryOverlapRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${depositoryCreditEvidenceRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${walletPaymentRelease}'`,
      'alter table public.categories disable trigger seed_card_credits',
      'grant execute on function mintea_statement_import.seed_card_credits() to authenticated',
      `alter function ${walletRpc} security definer`,
      `grant execute on function ${walletRpc} to anon`,
      `drop function ${walletRpc}`,
      'alter table mintea_statement_import.overlap_undo_audiences disable row level security',
      'grant select (audience_stamp) on mintea_statement_import.overlap_undo_audiences to authenticated',
      'grant delete on mintea_statement_import.overlap_undo_audiences to service_role',
      'create policy accidental_reader on mintea_statement_import.overlap_undo_audiences for select using (true)',
      'grant execute on function mintea_statement_import.transaction_overlap_candidates(uuid,uuid,text,date,date) to authenticated',
      `grant execute on function ${depositoryOverlapRpc} to authenticated`,
      `alter function ${depositoryOverlapRpc} security definer`,
      `alter function ${depositoryOverlapRpc} reset search_path`,
      readFileSync(depositoryOverlapMigration, 'utf8').match(/create function mintea_statement_import\.depository_credit_overlap_candidates\([\s\S]*?\$\$;/)[0]
        .replace('create function', 'create or replace function'),
      readFileSync(lateCardMigration, 'utf8').match(/create function mintea_statement_import\.transaction_overlap_candidates\([\s\S]*?\$\$;/)[0]
        .replace('create function', 'create or replace function'),
      'grant execute on function mintea_statement_import.undo_ledger_bulk_change_existing(uuid) to authenticated',
      'alter function public.undo_ledger_bulk_change(uuid) security invoker',
      'grant execute on function public.read_csv_transaction_overlaps(uuid,date,date) to anon',
      'alter function public.read_csv_transaction_overlaps(uuid,date,date) reset search_path',
      'revoke execute on function public.hide_reviewed_csv_transaction_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz,text,text) from authenticated',
      `grant execute on function mintea_statement_import.card_credit_overlap_candidates(uuid,uuid,text,date,date) to authenticated`,
      `alter function mintea_statement_import.card_credit_overlap_candidates(uuid,uuid,text,date,date) strict`,
      `alter function mintea_statement_import.card_credit_overlap_candidates(uuid,uuid,text,date,date) security definer`,
      `create function mintea_statement_import.card_credit_overlap_candidates(uuid) returns boolean language sql as $$ select true $$`,
      `alter function public.csv_purchase_overlap_candidates(uuid,uuid,text,date,date) reset search_path`,
      `grant execute on function public.csv_purchase_overlap_candidates(uuid,uuid,text,date,date) to service_role`,
      `alter function public.csv_purchase_overlap_evidence(date,date,boolean,date,date,boolean) volatile`,
      `grant execute on function public.read_csv_purchase_overlaps(uuid,date,date) to anon`,
      `alter function public.read_csv_purchase_overlaps(uuid,date,date) security invoker`,
      `revoke execute on function public.hide_reviewed_csv_purchase_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz) from authenticated`,
      `alter function public.hide_reviewed_csv_purchase_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz) stable`,
      `create or replace function public.csv_purchase_overlap_evidence(p_first_date date, p_first_authorized date, p_first_bank boolean, p_second_date date, p_second_authorized date, p_second_bank boolean) returns text language sql immutable set search_path = '' as $$ select 'same-date'::text $$`,
      `delete from supabase_migrations.schema_migrations where version = '20261225080000'`,
      `alter function ${statementRpc} strict`,
      `delete from supabase_migrations.schema_migrations where version = '${occurrenceRelease}'`,
      readFileSync(assignmentMigration, 'utf8').split('do $release$')[0],
      readFileSync(occurrenceMigration, 'utf8').split('do $release$')[0],
      // Isolate the statement writer. This migration also contains an older
      // CSV writer, which is checked separately against the rules projection.
      previousCamt.slice(previousCamt.indexOf('create or replace function public.import_reviewed_bank_statement')),
      'alter table mintea_statement_import.receipts disable row level security',
      'grant update (inserted_lines) on mintea_statement_import.receipts to authenticated',
      'drop policy statement_receipts_insert on mintea_statement_import.receipts',
      'revoke execute on function mintea_statement_import.payee_key(text) from authenticated',
      'grant execute on function mintea_statement_import.payee_key(text) to anon',
      'alter function mintea_statement_import.payee_key(text) security definer',
      'alter function mintea_statement_import.payee_key(text) reset search_path',
      'alter function mintea_statement_import.payee_key(text) volatile',
      'drop function mintea_statement_import.payee_key(text)',
      `grant execute on function ${statementRpc} to anon`,
      `alter function ${statementRpc} reset search_path`,
      `alter function ${statementRpc} security definer`,
      `drop function ${statementRpc}`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, statement_import_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const [original, replacement] of statementBodyChanges) {
      assert.ok(matcher.includes(original), original);
      await db.exec('begin');
      try {
        await db.exec(matcher.replace(original, replacement));
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, statement_import_guard: false }], original);
        assert.deepEqual(await rows(db, ledgerReadySql), [], original);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261225081500'",
      'drop function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean)',
      'revoke execute on function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) from authenticated',
      'grant execute on function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) to public',
      'grant execute on function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) to anon',
      'grant execute on function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) to service_role',
      'alter function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) security definer',
      'alter function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) volatile',
      'alter function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) strict',
      'alter function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean) reset search_path',
      `create function public.verify_balance_history_export(uuid,uuid,uuid,timestamptz)
        returns jsonb language sql as $$ select '[]'::jsonb $$`,
      `create or replace function public.verify_balance_history_export(
          p_reader_id uuid, p_household_id uuid, p_account_id uuid, p_expected_updated_at timestamptz, p_is_asset boolean
        ) returns jsonb language sql stable security invoker set search_path = '' as $$ select '[]'::jsonb $$`,
      'alter table public.profiles disable row level security',
      'alter table public.accounts disable row level security',
      'alter table public.account_balances disable row level security',
      'alter policy accounts_read on public.accounts using (true)',
      `alter policy accounts_read on public.accounts using (
        household_id in (select public.current_household_ids())
          and (visibility = 'Family' or owner_user_id = (select auth.uid()))
      )`,
      'alter policy account_balances_rw on public.account_balances using (true)',
      'drop policy financial_mfa_gate on public.profiles',
      'alter policy financial_mfa_gate on public.account_balances using ((select public.financial_mfa_authorized()) or true)',
      'create policy balance_export_drift on public.accounts for select to authenticated using (true)',
      'revoke select on public.account_balances from authenticated',
      'alter table public.account_balances alter column balance_cents drop not null',
      'alter table public.account_balances disable trigger account_balances_stamp_currency',
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        // Accounts also hold the labels covered by the statement check.
        const affectsStatementText = drift === 'alter table public.accounts disable row level security';
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema,
          statement_text_guard: !affectsStatementText, balance_history_export_guard: false }], drift);
        if (affectsStatementText) assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `grant execute on function ${beginBalanceObservationRpc} to anon`,
      `revoke execute on function ${beginBalanceObservationRpc} from service_role`,
      `alter function ${beginBalanceObservationRpc} strict`,
      `create function public.begin_plaid_balance_observation(uuid,uuid)
        returns timestamptz language sql as $$ select now() $$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${beginBalanceObservationRpc}'::regprocedure),
          'and plaid_environment = ''sandbox''', '');
      end; $drift$`,
      `grant execute on function ${realtimeBalanceObservationRpc} to authenticated`,
      `grant execute on function ${balanceObservationRpc} to public`,
      `revoke execute on function ${realtimeBalanceObservationRpc} from service_role`,
      `alter function ${realtimeBalanceObservationRpc} security invoker`,
      `alter function ${balanceObservationRpc} set search_path to public`,
      `alter function ${realtimeBalanceObservationRpc} strict`,
      `create function public.apply_plaid_realtime_balance_observation(uuid,uuid,timestamptz,jsonb,boolean)
        returns boolean language sql as $$ select false $$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${realtimeBalanceObservationRpc}'::regprocedure),
          'p_accounts jsonb)', 'p_accounts jsonb DEFAULT ''[]''::jsonb)');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${realtimeBalanceObservationRpc}'::regprocedure),
          'return query select receipt.applied, receipt.accounts_updated, expected;',
          'return query select receipt.applied, receipt.accounts_updated, 0;');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${innerBalanceObservation}'::regprocedure),
          'last_balance_observation_expected_count = expected,',
          'last_balance_observation_expected_count = null,');
      end; $drift$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${innerBalanceObservation}'::regprocedure),
          'then null else target.cached_balance_error_code end', 'then null else null end');
      end; $drift$`,
      `create function public.finish_plaid_setup(uuid,uuid,uuid,jsonb,text,text,text)
        returns boolean language sql as $$ select true $$`,
      `grant execute on function ${finishPlaidSetupRpc} to authenticated`,
      `revoke execute on function ${finishPlaidSetupRpc} from service_role`,
      `alter function ${finishPlaidSetupRpc} security invoker`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${innerPlaidSetup}'::regprocedure),
          'error_message = case when setup_coverage_restored then null else i.error_message end',
          'error_message = null');
      end; $drift$`,
      `grant execute on function ${visibleBankConnectionsRpc} to public`,
      `revoke execute on function ${visibleBankConnectionsRpc} from authenticated`,
      `grant execute on function ${visibleBankConnectionsRpc} to authenticated with grant option`,
      `alter function ${visibleBankConnectionsRpc} security invoker`,
      `alter function ${visibleBankConnectionsRpc} volatile`,
      `create function public.get_visible_bank_connections(uuid) returns boolean language sql as $$ select false $$`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${visibleBankConnectionsRpc}'::regprocedure),
          'coalesce(item.realtime_balance_error_code, item.cached_balance_error_code)',
          'coalesce(item.cached_balance_error_code, item.realtime_balance_error_code)');
      end; $drift$`,
      'alter table public.plaid_items alter column cached_balance_incomplete set default true',
      'grant update (cached_balance_incomplete) on public.plaid_items to authenticated',
      `delete from supabase_migrations.schema_migrations where version = '${incompleteCoverageRelease}'`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${innerBalanceObservation}'::regprocedure),
          'then written < expected else target.cached_balance_incomplete end', 'then false else target.cached_balance_incomplete end');
      end; $drift$`,
      'alter table public.plaid_items alter column last_balance_observation_expected_count set default 0',
      'alter table public.plaid_items alter column last_balance_observation_expected_count type bigint',
      `do $drift$ declare check_name text; begin
        select conname into strict check_name from pg_constraint
          where conrelid = 'public.plaid_items'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%last_balance_observation_expected_count%';
        execute format('alter table public.plaid_items drop constraint %I', check_name);
      end; $drift$`,
      'alter table public.plaid_items disable row level security',
      'alter table public.plaid_items alter column balance_health_started_at set default now()',
      'alter table public.plaid_items alter column balance_health_started_at type text',
      'alter table public.plaid_items alter column balance_observation_invalid_through set default now()',
      'alter table public.plaid_items alter column balance_observation_invalid_through type text',
      'grant insert (balance_observation_invalid_through) on public.plaid_items to anon',
      'grant update (balance_observation_invalid_through) on public.plaid_items to authenticated',
      'grant insert (balance_health_started_at) on public.plaid_items to anon',
      'grant update (balance_health_started_at) on public.plaid_items to authenticated',
      `delete from supabase_migrations.schema_migrations where version = '${balanceCoverageRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${coverageLossRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${cachedCoverageRelease}'`,
      `grant execute on function ${cachedBalanceObservationRpc} to authenticated`,
      `revoke execute on function ${cachedBalanceObservationRpc} from service_role`,
      `do $drift$ begin
        execute replace(pg_get_functiondef('${cachedBalanceObservationRpc}'::regprocedure),
          'item.cached_balance_error_code is not null', 'false');
      end; $drift$`,
      ...['cached_balance_error_code', 'realtime_balance_error_code'].flatMap((column) => [
        `alter table public.plaid_items alter column ${column} set default 'ITEM_NOT_SUPPORTED'`,
        `alter table public.plaid_items alter column ${column} type varchar`,
        `grant insert (${column}) on public.plaid_items to anon`,
        `grant update (${column}) on public.plaid_items to authenticated`,
        `alter table public.plaid_items drop constraint plaid_items_${column}_check`,
        `alter table public.plaid_items drop constraint plaid_items_${column}_check,
          add check (${column} in ('ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED', 'OTHER'))`,
        `alter table public.plaid_items drop constraint plaid_items_${column}_check,
          add check (${column} in ('ITEM_NOT_SUPPORTED ', 'INSTITUTION_NO_LONGER_SUPPORTED'))`,
        `alter table public.plaid_items drop constraint plaid_items_${column}_check,
          add check (${column} in ('ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED')) not valid`,
      ]),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        // Institution names are checked on the same connection table.
        const affectsStatementText = drift === 'alter table public.plaid_items disable row level security';
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema,
          statement_text_guard: !affectsStatementText, balance_coverage_guard: false }], drift);
        if (affectsStatementText) assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const captureReceipts = 'public.manual_transaction_requests';
    const moveAuthorizationPair = 'manual_transaction_requests_move_authorization_pair';
    for (const drift of [
      ...[moveRelease, boundedMovePatch, moveGenerationPatch, versionedMovePatch].map((step) =>
        `delete from supabase_migrations.schema_migrations where version = '${step}'`),
      'create table public.retired_manual_transaction_moves (request_id uuid)',
      `create function public.settle_manual_transaction_move(${moveArgs},boolean) returns text language sql as $$ select 'retired'::text $$`,
      `alter table ${captureReceipts} disable row level security`,
      `alter table ${captureReceipts} force row level security`,
      `drop policy financial_mfa_gate on ${captureReceipts}`,
      `alter policy financial_mfa_gate on ${captureReceipts} to anon`,
      `alter policy financial_mfa_gate on ${captureReceipts} using ((select public.financial_mfa_authorized()) or true)`,
      `alter policy financial_mfa_gate on ${captureReceipts} with check (true)`,
      `alter table ${captureReceipts} drop constraint manual_transaction_requests_pkey`,
      `alter table ${captureReceipts} drop constraint ${moveAuthorizationPair}`,
      `alter table ${captureReceipts} drop constraint ${moveAuthorizationPair},
        add constraint ${moveAuthorizationPair} check (true)`,
      `alter table ${captureReceipts} drop constraint ${moveAuthorizationPair},
        add constraint ${moveAuthorizationPair} check ((pending_move_review is null) = (pending_move_expires_at is null)) not valid`,
      `alter table ${captureReceipts} drop column pending_move_review`,
      `alter table ${captureReceipts} alter column pending_move_expires_at type timestamp`,
      `alter table ${captureReceipts} alter column pending_move_expires_at set default now()`,
      ...['public', 'anon', 'authenticated'].flatMap((role) => [
        `grant select on table ${captureReceipts} to ${role}`,
        `grant update (pending_move_review) on table ${captureReceipts} to ${role}`,
      ]),
      ...['public', 'anon', 'authenticated', 'service_role'].map((role) => `grant execute on function ${processMoveRpc} to ${role}`),
      `alter table ${captureReceipts} alter column move_review_generation set default 1`,
      `alter table ${captureReceipts} alter column move_review_generation drop not null`,
      `alter function ${previewMoveRpc} volatile`,
      `alter function ${previewMoveRpc} security invoker`,
      `create function public.prepare_manual_transaction_move(${moveReviewArgs}) returns uuid language sql as $$ select null::uuid $$`,
      ...[previewMoveRpc, prepareMoveRpc, checkMoveRpc, legacyMoveRpc, writeMoveRpc].flatMap((rpc) => [
        `alter function ${rpc} owner to authenticated`,
        `revoke execute on function ${rpc} from authenticated`,
        `grant execute on function ${rpc} to authenticated with grant option`,
        `grant execute on function ${rpc} to service_role`,
        `grant execute on function ${rpc} to anon`,
        `grant execute on function ${rpc} to public`,
      ]),
      'create function public.prepare_manual_transaction_move(uuid) returns uuid language sql as $$ select null::uuid $$',
      ...[prepareMoveRpc, checkMoveRpc, legacyMoveRpc, writeMoveRpc, processMoveRpc].flatMap((rpc) => [
        `alter function ${rpc} security invoker`,
        `alter function ${rpc} stable`,
        `alter function ${rpc} strict`,
        `alter function ${rpc} reset search_path`,
        `do $drift$
          declare definition text := pg_get_functiondef('${rpc}'::regprocedure);
          begin
            execute overlay(definition placing '$function$' || chr(10) || '-- Changed body'
              from strpos(definition, '$function$') for length('$function$'));
          end;
        $drift$`,
      ]),
      `create role mintea_move_unprivileged nologin; alter function ${processMoveRpc} owner to mintea_move_unprivileged`,
      `alter function ${processMoveRpc} set timezone = 'America/New_York'`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        // Receipt visibility protects both the original save and a later move.
        const affectsCapture = drift === `alter table ${captureReceipts} disable row level security` ||
          drift === `alter table ${captureReceipts} force row level security` ||
          drift.startsWith(`grant select on table ${captureReceipts} to `);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema,
          capture_guard: !affectsCapture, transaction_move_check_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const staffShift = 'public.assisted_bill_staff_shift(boolean)';
    const staffAction = 'public.assisted_bill_staff_case(uuid,integer,uuid,text,jsonb)';
    const contact = 'bill_concierge.assignment_contact_recorded(bill_concierge.cases)';
    const staffView = 'bill_concierge.staff_view(bill_concierge.cases)';
    const activate = 'public.activate_automated_savings(uuid,uuid,uuid,integer,boolean)';
    const resolveLocal = 'public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)';
    const resolveLegacy = 'public.assisted_bill_resolve(uuid,integer,uuid,text,date)';
    // An owner may rely on an inherited grant when calling the new resolver.
    await db.exec('begin');
    try {
      await db.exec(`
        create role mintea_legacy_resolver nologin;
        grant usage on schema public to mintea_legacy_resolver;
        grant authenticated to mintea_legacy_resolver;
        alter function ${resolveLegacy} owner to mintea_legacy_resolver;
      `);
      assert.deepEqual(await rows(db, releasedSchemaSql), [expectedSchema]);
    } finally {
      await db.exec('rollback');
    }
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261225170000'",
      "delete from supabase_migrations.schema_migrations where version = '20261225171000'",
      `delete from supabase_migrations.schema_migrations where version = '${confirmationRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${playbookRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${publicationRelease}'`,
      `delete from supabase_migrations.schema_migrations where version = '${scheduleReviewRelease}'`,
      readFileSync(scheduleReviewMigration, 'utf8').split('revoke all')[0]
        .replace('c.bill_id = c.reviewed_bill_id', 'true'),
      `revoke execute on function ${publicationRead} from authenticated`,
      `grant execute on function ${publicationRead} to service_role`,
      `grant execute on function ${publicationRead} to anon`,
      `alter function ${publicationRead} volatile`,
      `alter function ${publicationRead} security invoker`,
      readFileSync(publicationMigration, 'utf8').split('revoke all')[0]
        .replace('create function', 'create or replace function').replace('e.actor_id = actor', 'true'),
      'alter table bill_concierge.providers disable trigger bill_concierge_revise_provider_scope',
      'grant update(playbook_review_through) on bill_concierge.providers to authenticated',
      'grant execute on function bill_concierge.approve_provider_playbook(text,jsonb,date,date) to service_role',
      'alter function public.assisted_bill_staff_prepare_contact(uuid,integer,text) stable',
      'alter function public.assisted_bill_options(uuid,timestamptz,text) security invoker',
      'revoke execute on function public.assisted_bill_submit(uuid,uuid,timestamptz,text,jsonb,integer) from authenticated',
      `create or replace function bill_concierge.playbook_state(p bill_concierge.providers, checked_at timestamptz)
        returns text language sql stable set search_path = '' as $$ select 'covered'::text $$`,
      `grant execute on function ${resolveLocal} to anon`,
      `alter function ${resolveLocal} security invoker`,
      `revoke execute on function ${resolveLegacy} from authenticated`,
      `create role mintea_legacy_resolver nologin;
        grant usage on schema public to mintea_legacy_resolver;
        alter function ${resolveLegacy} owner to mintea_legacy_resolver`,
      `create role mintea_local_resolver nologin;
        grant usage on schema public, bill_concierge to mintea_local_resolver;
        alter function ${resolveLocal} owner to mintea_local_resolver`,
      'alter function public.is_valid_reporting_timezone(text) set search_path = public',
      `create or replace function public.is_valid_reporting_timezone(p_timezone text)
        returns boolean language sql stable security definer set search_path = pg_catalog as $$ select true $$`,
      readFileSync(confirmationMigration, 'utf8').split('do $release$')[0]
        .replace('create function public.assisted_bill_resolve_local', 'create or replace function public.assisted_bill_resolve_local')
        .replace('p_confirmation_date date default null', "p_confirmation_date date default '2000-01-01'::date"),
      'alter table bill_concierge.events alter column occurred_at set default statement_timestamp()',
      `create or replace function bill_concierge.record_event(
        c bill_concierge.cases, actor uuid, request_id uuid, event_action text, event_details jsonb)
        returns uuid language sql volatile set search_path = '' as $$
          insert into bill_concierge.events (case_id, revision, actor_id, request_id, action, details, occurred_at)
            values (c.id, c.revision, actor, request_id, event_action, event_details, statement_timestamp())
            returning case_id;
        $$`,
      `alter function ${staffShift} security invoker`,
      `alter function ${staffAction} set search_path = public`,
      readFileSync(deskMigration, 'utf8').split('do $release$')[0]
        .replace('create function bill_concierge.assignment_contact_recorded', 'create or replace function bill_concierge.assignment_contact_recorded')
        .replace('p_result jsonb default null', "p_result jsonb default '{}'::jsonb"),
      'revoke execute on function public.assisted_bill_request(uuid) from authenticated',
      'alter function public.assisted_bill_request(uuid) volatile',
      `create or replace function public.automated_savings_bindings_ready(
        p_household_id uuid, p_user_id uuid, p_source_id uuid, p_destination_id uuid,
        p_provider text, p_source_generation uuid, p_destination_generation uuid, p_now timestamptz)
        returns boolean language sql stable set search_path = '' as $$ select false $$`,
      'grant execute on function public.automated_savings_bindings_ready(uuid,uuid,uuid,uuid,text,uuid,uuid,timestamptz) to authenticated',
      `alter function ${activate} stable`,
      `revoke execute on function ${activate} from authenticated`,
      `grant execute on function ${contact} to authenticated`,
      `grant execute on function ${staffView} to service_role`,
      `grant execute on function ${staffShift} to anon`,
      `grant execute on function ${staffAction} to authenticated with grant option`,
      `alter function ${contact} security definer`,
      'create function public.activate_automated_savings() returns boolean language sql as $$ select false $$',
      `create or replace function bill_concierge.assignment_contact_recorded(c bill_concierge.cases)
        returns boolean language sql stable set search_path = '' as $$ select true $$`,
      readFileSync(activationMigration, 'utf8').split('do $release$')[0].replace('clock_timestamp()', 'statement_timestamp()'),
      readFileSync(deskMigration, 'utf8').split('do $release$')[0]
        .replace('create function bill_concierge.assignment_contact_recorded', 'create or replace function bill_concierge.assignment_contact_recorded')
        .replace('and not bill_concierge.assignment_contact_recorded(c)', 'and false'),
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, service_consent_guard: false }], drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    for (const drift of [
      `delete from supabase_migrations.schema_migrations where version = '${distributionRelease}'`,
      'drop function public.mintea_distribution_version()',
      'alter function public.mintea_distribution_version() security invoker',
      'alter function public.mintea_distribution_version() reset row_security',
      'alter function public.mintea_distribution_version() set search_path = public',
      'alter function public.mintea_distribution_version() immutable',
      'alter function public.mintea_distribution_version() volatile',
      'grant execute on function public.mintea_distribution_version() to public',
      'grant execute on function public.mintea_distribution_version() to service_role',
      'grant execute on function public.mintea_distribution_version() to authenticated',
      'grant execute on function public.mintea_distribution_version() to anon with grant option',
      'revoke execute on function public.mintea_distribution_version() from anon',
      `create function public.mintea_distribution_version(text) returns text language sql as $$select $1$$`,
      `create or replace function public.mintea_distribution_version() returns text language sql stable security definer
        set search_path = '' set row_security = off as $$select public.mintea_release_version()$$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.equal((await rows(db, releasedSchemaSql))[0].distribution_guard, false, drift);
        assert.deepEqual(await rows(db, ledgerReadySql), [], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const receiptFunctions = readFileSync(receiptUploadMigration, 'utf8').split('do $release$')[0];
    for (const drift of [
      "delete from supabase_migrations.schema_migrations where version = '20261225165000'",
      `drop function ${receiptUploadRpc}`,
      `revoke execute on function ${receiptUploadRpc} from service_role`,
      ...['public', 'anon', 'authenticated'].map((role) => `grant execute on function ${receiptUploadRpc} to ${role}`),
      `grant execute on function ${receiptUploadRpc} to service_role with grant option`,
      `alter function ${receiptUploadRpc} security invoker`,
      `alter function ${receiptUploadRpc} set search_path = public`,
      `alter function ${receiptUploadRpc} set timezone = 'UTC'`,
      receiptFunctions.replace("'MTR01'", "'40001'"),
      receiptFunctions.replace(' and claimed.receipt_id is null', ''),
      `create function public.reserve_transaction_receipt_upload_v2(uuid)
        returns uuid language sql as $$ select null::uuid $$`,
      'alter table public.transaction_receipts disable trigger transaction_receipts_retire_upload_request',
      `create or replace trigger transaction_receipts_retire_upload_request after delete on public.transaction_receipts
        for each row when (false) execute function public.retire_receipt_upload_request()`,
      `create or replace function public.retire_receipt_upload_request()
        returns trigger language plpgsql security definer set search_path = '' as $$ begin return null; end; $$`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(drift);
        assert.deepEqual(await rows(db, releasedSchemaSql), [{ ...expectedSchema, receipt_upload_guard: false }], drift);
      } finally {
        await db.exec('rollback');
      }
    }
    const [{ id: purchase }] = await rows(db, `
      insert into public.transactions (household_id, account_id, date, amount_cents, description)
      values ($1,$2,'2026-12-20',-100,'Synthetic receipt purchase') returning id
    `, [home, cash]);
    const request = '03db0000-0000-4000-8000-000000000042';
    const reserveReceipt = (digest = 'a'.repeat(64)) => rows(db,
      "select * from public.reserve_transaction_receipt_upload_v2($1,$2,$3,'image/png',25,$4,$5)",
      [owner, home, purchase, request, digest]);
    await asUser(db, owner, () => assert.rejects(reserveReceipt(), { code: '42501' }));
    const asService = async (action) => {
      await db.exec('set role service_role');
      try { return await action(); } finally { await db.exec('reset role'); }
    };
    await assert.rejects(asService(reserveReceipt), { code: 'MTR02' });
    await db.exec('update mintea_receipt_budget.policy set privacy_hold = false');
    assert.deepEqual(await rows(db, launchHoldSql), [{ held: false }]);
    assert.deepEqual(await rows(db, ledgerReadySql), []);
    const [{ receipt_id: receipt, phase }] = await asService(reserveReceipt);
    assert.equal(phase, 'reserved');
    await assert.rejects(asService(() => reserveReceipt('b'.repeat(64))), { code: '40001' });
    await db.query('update public.receipt_upload_requests set sha256 = null where request_id = $1', [request]);
    await assert.rejects(asService(reserveReceipt), { code: '40001' });
    await db.query('delete from public.transaction_receipts where id = $1', [receipt]);
    await assert.rejects(asService(reserveReceipt), { code: 'MTR01' });
    assert.deepEqual(await rows(db, 'select receipt_id, sha256 from public.receipt_upload_requests where request_id = $1', [request]),
      [{ receipt_id: null, sha256: null }]);
    assert.deepEqual(await rows(db, 'select id from public.transaction_receipts where upload_request_id = $1', [request]), []);
    await assert.rejects(db.exec(hold), /Cannot hold writes after the Mintea compatibility upgrade/);
    await asUser(db, owner, () => assert.rejects(
      db.exec("update mintea_deploy.backend set revision = repeat('a',40)"), (error) => error.code === '42501'));
    await db.query('update mintea_deploy.backend set revision = $1', [revision]);
    await db.exec('set role anon');
    try {
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as version'), [{ version }]);
      await assert.rejects(db.exec('select * from mintea_deploy.backend'), (error) => error.code === '42501');
    } finally { await db.exec('reset role'); }
  }, { deferFrom: '20260809000700' }));

test('promotion uses one full commit and accepts only the matching deployment result', async () => {
  assert.equal(releaseRevision({ VERCEL_GIT_COMMIT_SHA: revision }), revision);
  assert.equal(releaseRevision({ ...env, VERCEL_GIT_COMMIT_SHA: revision }), revision);
  for (const invalid of [{}, { GITHUB_SHA: 'main' }, { GITHUB_SHA: '1'.repeat(39) },
    { VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40), ...env }, { GITHUB_SHA: revision + "'" }]) {
    let started = false;
    assert.throws(() => confirmRevision(() => { started = true; }, invalid), /full Git commit/);
    await assert.rejects(deployBackend({ env: invalid, checkMain: assert.fail, run() { started = true; } }), /full Git commit/);
    assert.equal(started, false);
  }
  for (const rows of [[], [{}], [{ revision: 'old' }], [{ revision }, { revision }]]) {
    assert.throws(() => confirmRevision(() => JSON.stringify({ rows }), env), /could not be recorded/);
  }
  assert.equal(readFileSync('supabase/functions/_shared/release.ts', 'utf8').includes(revision), false);
});
