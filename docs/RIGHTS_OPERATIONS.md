# Data rights and retention rehearsal

Use this offline check to practice a private request and verify recovery before
reopening an isolated restoration. The tool reads JSON from standard input,
compares evidence references in memory and returns a pass or findings. The
operations and privacy owners make the actual disposition and reopening
decisions. Establish the applicable deadlines, exceptions and verification
standard in the private case record.

## Handle a request

1. Intake through the account or public Privacy, Help or Delete account contact.
   Record the first receipt time and the approved response deadline. Record an
   extension only when authorized, and send the required notice before the
   original deadline. Assign a reviewer and a private case reference.
2. Confirm which person, records and action are in scope. Use an existing
   verified session for a routine request and a fresh check for erasure or a
   request involving authentication, credit, bank or billing records. For
   locked-out or former users, verify through an approved private recovery
   channel without creating a new account or bypassing sign-in protections.
   For a nonmember, verify control of the contact tied to the request. Confirm
   a representative's authority and exact scope before releasing records.
   Preserve verification evidence in restricted storage. Avoid passwords,
   reset links, authenticator codes and copies of identification in email.
3. Review only the verified person's records. A Family role, invite or shared
   account does not give someone access to another person's private records.
   Check an access export before delivery for records about other people,
   provider credentials and internal proof. Withhold or redact where required.
   For correction, document the change and any original source value that
   must remain. For withdrawal, verify that the specific permission and any
   retries stop. For erasure, verify the active outcome and document preserved
   shared records, pending provider actions and time-bounded exceptions.
4. Deliver the supported outcome through the verified destination. For a
   partial or refused request, record the approved reason, appeal instructions
   and the date of the response. A reply about insufficient verification can
   explain the next step without confirming an account or record exists.
   Refer a later appeal to a different reviewer and record its own deadline.
   Reserve `identity_unverified` for a generic refusal. For any partial
   release, including on appeal, verify authority and record the reason
   for withholding the remaining records.

## Review every store

Check the approved inventory against the released configuration. For each
case, record the result for each group below. Add the relevant service or
processor to the underlying evidence review if a feature now uses it.

| Store in the check | Scope to review |
| --- | --- |
| `auth`, `household` | Authentication, profile, active sessions, linked identities, access choices, financial records, plans and sync state |
| `family_invites`, `receipts` | Pending and expired invitations, cases for former members and nonmembers, shared history, receipt metadata and physical storage objects |
| `credit`, `bank` | Restricted credit journal and separate export, provider consent and cleanup evidence, connection grants, tokens and retained transaction history |
| `property`, `billing` | Addresses and estimate permissions; purchase, refund, dispute and settlement references for the original purchaser |
| `assisted_bills`, `savings` | Assistance permissions and handoffs, schedules, transfer outcomes, returns and pending cleanup |
| `notifications`, `support` | Preferences, queued and delivered messages, complaints, address suppression, mailbox forwarding and private support cases |
| `processor_records`, `service_logs` | Records and logs at identity, bank, billing, property and delivery providers, plus hosting, infrastructure and diagnostics |
| `backups`, `devices_and_exports` | Backup copies and their disposal or restricted recovery, on-device saved state, and files exported outside the service |

For retention exceptions, keep the approved purpose, restricted owner,
disposal deadline or trigger, and final check in the private source of truth.
Obtain independent evidence for processor copies and for anything that
cannot be erased from an active store. A request for access to a copy is
different from a request to erase it. Confirm the narrower scope before acting.

## Distinguish removal from erasure

Removing an entry or a manual account takes it out of ordinary views.
The ten-minute Undo on eligible transactions and the 30-day restore
window on eligible manual accounts limit recovery. Neither deadline
starts an automatic purge. Include removed and merged accounts when
reconciling the deletion review with what the requester can see.

1. Use a fictional solo household and a departing member with another
   member's records as a control. Keep the launch restrictions in place.
   Review an import with a possible match and a new row. Check the raw
   description and memo separately from the row shown in Activity.
2. On a statement save, check the reader, account, request, saved lines
   and input and approval digests in the retry record. A digest can cover
   reviewed rows omitted at approval. Treat linked records as potentially
   identifying. Check CSV and each statement format independently.
3. Remove the entry and the account. After the restore window, check
   remaining records, including any removal and import receipts. Confirm
   the outcome of the scoped database deletion and preservation of the
   other member's history. Repeat Auth, provider and file checks separately.
   [Local regression](../tests/manualAccountRecoveryMigration.test.mjs)
4. Include surviving Family invitation addresses, provider and billing
   references, mail suppression, logs and recovery copies in the response.
   Distinguish Plaid disconnection from deleting a saved SimpleFIN credential.
   The user revokes access separately in SimpleFIN.
5. Check the receipt object and attachment description separately from
   the upload request. After removal the request can still identify the
   owner and attempt. Verify the receipt ID and file fingerprint are
   cleared and the request disappears after Auth deletion. Include saved
   archives, private credit exports and device copies in the explanation.
   [Receipt removal regression](../tests/receiptMigration.test.mjs)

## Rehearse maintenance and recovery

- Set a review cadence that runs even when nobody signs in or requests
  deletion. In an approved low-traffic window, preview a bounded batch.
  Recheck the cutoff, the eligible population and any holds before applying
  an authorized operation. Reconcile examined, removed, kept and held counts.
  Assign another check with a definite time and owner. Record outstanding
  due work until verified. Use disposable or synthetic stores in this rehearsal.
- Restore in isolation with traffic, dispatch and background work fenced.
  Read the authoritative decisions and their scope from outside the
  restored snapshot. Account for applicable older decisions as well as work
  after the snapshot. Keep the fence through the final common cutoff to avoid
  missing a newer decision. Include completed work on partial responses and
  successful appeals. Always preserve the original subject and store.
- Include a row in both lists for each applicable subject and store. Verify
  every scoped change in the underlying evidence, including repeated changes.
  Use one consolidated outcome per subject and store. If obligations conflict
  or cannot be represented in one outcome, keep the restoration isolated for
  manual review. Never discard a decision to make the lists agree.
  - For an erasure, verify the removed data is gone (`erased`).
  - For a correction, verify the effective value and related copies
    (`corrected`). A row that still exists can contain stale information.
  - For notifications, verify the withdrawal prevents delivery (`suppressed`).
    For other withdrawals, check the actual permission, including outstanding
    work and service provider access where relevant (`withdrawn`).
  - For a change request answered with `no_record`, verify that restoring an
    older copy did not bring back the scoped record (`absent`). An access-only
    response does not require a change to the stored data. Consult the
    private evidence for lawful new records or a subsequent decision.
- Compare the independent journal with observations from the restored stores
  after replay. Probe that an erased record no longer resolves, that an opted
  out recipient would remain suppressed, and that an unrelated fixture still
  resolves. Repeated replay should preserve the same results. An unexpectedly
  missing unrelated record, an open replay gap, an unverified provider outcome
  or an unreconciled count keeps the restoration isolated.
- Use one subject alias consistently across cases and both restore lists.
  Keep at least one `preserved` test subject outside every case and all
  changes in the journal. An unaffected record belonging
  to someone in the case cannot serve as the only isolation control.
- Use separate references for the journal and the restored observations.
  The check rejects observations that cite `sourceEvidence` or any required
  row's evidence. One independent observation report can cover many rows.
  If a single file contains both reports, cite the distinct supporting
  sections. The operator must still confirm their origin and independence.

[Invitation cleanup procedure](FAMILY_INVITATION_RETENTION.md) ·
[Deletion receipts and local integration](DELETION_RECEIPTS.md) ·
[Public intake checks](PUBLIC_PRIVACY_RELEASE_CHECKS.md)

## Run the check

From the repository root with Node 22, run the fictional request and stale
restore fixtures. They check the rendered report and exit status as well as
observed record removal and suppression in disposable stores.

```sh
node --test tests/rightsOperations.test.mjs
node scripts/rights-operations.mjs --check < "$PRIVATE_REHEARSAL_JSON"
```

Use positive integer aliases through one billion for people, case references,
reviewers and evidence. Keep the crosswalk and approvals in the restricted
system that already holds them. The report contains finding codes and case
array positions. Input accepts at most 2 MiB, 500 cases and 10,000 rows per
restore list. Use UTC ISO timestamps with milliseconds and a trailing `Z`.

| Input | Required fields |
| --- | --- |
| Root | `asOf`, `cases`, `maintenance`, `restore`. Use a single evidence cutoff. |
| Case | `ref`, `subject`, `subjectKind` (`account` or `nonmember`), `channel` (`signed_in`, `locked_out`, `nonmember` or `representative`), `operation` (`access`, `correction`, `withdrawal`, `erasure` or `appeal`), `receivedAt`, original `dueAt`, `deadlineEvidence`, `scopeEvidence`, `appealOf` (prior refusal or partial response reference, otherwise null), `extension`, `scope` (store names), `verification`, `stores`, `response`. |
| Verification and extension | Verification has `kind` (`session`, `fresh_session`, `private_recovery`, `contact_control` or `representative_authority`), `at`, `evidence`. Use null when unverified. `extension` is null or has `noticeAt`, the extended `dueAt`, and `evidence`. |
| Store result | One row per store with `store`, `subject`, `outcome` and `evidence`. Use `released`, `corrected`, `withdrawn`, `erased`, `no_record`, `held` or `refused` inside scope. Use `outside_scope` with a null `subject` and scope evidence outside it. Use `pending` with null `subject` and `evidence` when no in-scope result exists yet. |
| Response | `state` (`granted`, `partial`, `refused` or `pending`), `sentAt`, `recipient` (`subject`, `representative` or `generic_reply`), `evidence`, `reviewer`, `reason` (`identity_unverified`, `scope`, `third_party_data`, `retention_hold` or `unavailable`) and `appealEvidence`. For `pending` set the remaining fields to null. For `granted` set reason and appeal evidence to null. For a generic unverified refusal, associate only refusal outcomes and use `generic_reply`. |
| Maintenance | `mode` (`scheduled` or `manual`), `owner`, `ruleEvidence`, `windowEvidence`, `batchEvidence`, `cutoffAt`, `windowStart`, `windowEnd`, `finishedAt`, `nextCheckAt`, batch `limit`, `examined`, `removed`, `retained`, `held`, `remainingDue`. Counts are nonnegative. Keep proof of the actual reviewed scope, scheduled window and batch. |
| Restore | `snapshotAt`, `isolatedAt`, `through`, `checkedAt`, `sourceEvidence`, `fenceEvidence`, `reviewerEvidence`, `expectedCount`, `required` and `observed`. Bind `through` and `checkedAt` to `asOf`. The source evidence covers the complete authoritative journal and independent expected count for that cutoff. Each row has `store`, `subject`, `state` (`suppressed`, `erased`, `corrected`, `withdrawn`, `absent` or `preserved`) and `evidence`. Include a `preserved` control and build observations independently of the required list. |

The fixtures in [rightsOperations.test.mjs](../tests/rightsOperations.test.mjs)
show complete examples, including a locked-out refusal and appeal and a
nonmember invitation erasure. Keep names, addresses, record contents, secrets,
case notes and actual provider identifiers out of the rehearsal input. A pass
records consistency of supplied evidence. Keep the separate authorization,
private artifacts and independent review with the operator case.
