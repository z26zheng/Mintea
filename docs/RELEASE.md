# Releasing Mintea

Before public rollout, confirm the [free service budget and spending limits](roadmap/P14-pricing.md#release-criteria).
Before charging, follow the [Connect billing runbook](CONNECT_BILLING.md).
Verify the opening economics against current private evidence, the store
products and the free experience after lapse. Check [renewal funding](CONNECT_RENEWALS.md)
with the reviewed households in scope and all server sales switches off.
Before expanding a paid pilot, reconcile [two closed months](PRICING_ACTUALS.md)
and review actual operating margin and cash movement separately.
An economic pass cannot activate billing or unlock provider access.

Production runs the public site and the Supabase project named in
[production-supabase.json](../scripts/production-supabase.json). A pull request
to main runs tests and builds. On a populated installation without a
published backend revision, a merge runs preflight and leaves production in
its current state. The owner authorizes the [upgrade or retry](#start-the-initial-upgrade)
with a recorded recovery decision. Normal main deployments resume automatically while
the backend records a published revision.
Vercel’s Git build can start before GitHub Actions finishes.
The current candidate requires contract `20261230030000` and the exact build
revision on the schema and Edge Functions. A clean database has 345 migration
records. A project with the [Family preview](#family-preview-history) has 348.

Keep [new accounts on hold](ACCOUNT_ELIGIBILITY.md) at the Auth service and
in both database markets. Verify returning sign-in separately. Follow the
[launch checklist](LAUNCH_SCOPE.md) before distributing any web or native
build. A successful build or an earlier account does not authorize a market.

Track [each integration's production approval](PRODUCTION_INTEGRATIONS.md)
separately from the release revision. A deployed worker can be disabled,
restricted to test data or missing delivery credentials.

### Inspect the deployed integrations

From the intended release checkout, load only the two production public
Supabase client settings described in [the web rehearsal](#rehearse-the-production-web-build-locally).
Use the full Git revision for the release you want to compare.

```sh
GITHUB_SHA="$(git rev-parse HEAD)" node scripts/check-integration-deployment.mjs
```

The [read-only check](../scripts/check-integration-deployment.mjs) reports
every Edge preflight, including when the version RPC is missing. It compares
the database marker before and after the probes and reports a fixed set of
public Auth flags. It also reads the current and legacy signup status. A
missing or malformed Boolean appears as `null`. A zero exit requires matching
revisions, readable Auth flags, email sign-in and confirmation enabled,
upstream signup and anonymous creation disabled, and both signup responses
closed. A missing response cannot count as closed. These reads create no
account and cannot prove what a provider would do with a signup attempt.
This check cannot confirm SMTP, social sign-in, provider contracts, regional
rollout, secret values or the served web client. It sends no customer request.

The backend rollout reads the upstream Auth settings **before changing the
published revision or pausing any worker**, then again after a worker drain.
It uses the same project URL and public client key as the web job. The first
check needs no registration RPC, so it works on the original installation.
After migration the rollout checks settings and both status functions before
installing the new workers and again before recording their revision. A
missing, malformed or open response stops the rollout. If a later check
fails during maintenance, keep the hold, check returning access and follow
the recovery procedure before retrying. A deferred read-only upgrade does
not run this change sequence or imply that registration has stopped.

Before a business launch, confirm the hosting plan permits the intended use.
Section 4 of [Vercel's terms](https://vercel.com/legal/terms) limits Hobby to
personal or noncommercial use. A free app and low traffic alone do not
establish eligibility. Confirm coverage or choose an approved hosting plan
before serving the business release. Preserve existing email, domain proofs
and sign-in returns if the host changes.

### Recheck launch settings after deployment

After the approved deployment, rerun the read-only hosted database check
on protected `main` at the exact published revision. On a fully migrated,
published database, the [preflight](../scripts/check-hosted-backend.mjs)
compares that revision, the contract and the current
[launch settings](../scripts/release/launch-scope.mjs) in one SQL statement.
Only a Boolean leaves that query. Stale revisions, changed settings and
ambiguous results stop the check. On an older or unpublished installation
the preflight can still review the upgrade plan. It explicitly reports that
launch settings remain unverified.

The [web and store verifier](../scripts/verify-production-readiness.mjs)
also makes a final anonymous GET to `mintea_distribution_version`. That
[read](../supabase/migrations/20261229002000_require_current_launch_holds.sql)
checks the publication and current database settings together. It returns only
the already public release stamp when all checks pass. A missing response,
a different stamp or a changed hold blocks distribution. The ordinary
`mintea_release_version` read remains available for diagnosis. The operator
checks the installed function, grants and matching policy before publication.
A public check requires only the project's public key.

Check again after web promotion and immediately before each store rollout.
The check describes one instant. An alias change or publication in a store
is a separate operation. Do not change launch settings during that window.

Record the matching result and the [public checks](#inspect-the-deployed-integrations)
when verifying the published website and before store distribution. Repeat
after restoring data or changing configuration. An earlier pass cannot
prove ongoing enforcement. Verify scheduled jobs, in-flight requests and
previously issued links separately. Keep database credentials out of web
and mobile build jobs.

## Backend deployment credentials

Use the GitHub Actions environment `mintea-backend` for both hosted database
checks and backend deployments. Under **Deployment branches and tags**, choose
**Selected branches and tags**. Allow the **branch** `main` only. Do not add
tags, wildcard rules or preview branches. Keep branch protection on `main`.

Store `SUPABASE_ACCESS_TOKEN` as an **environment secret**. GitHub also
makes repository secrets available to eligible jobs outside the environment.
A workflow condition alone cannot limit a repository secret to one branch.

When moving an existing installation, create a replacement token with the
minimum required project access and store it directly in the restricted
environment. Check the new token with a read-only preflight on protected
`main`. Remove the repository copy, revoke the superseded token at Supabase
and repeat the preflight. Check that no organization secret supplies the same
name. Do not print, export or copy the earlier token through a workflow.
Until the repository copy is removed and the old token revoked, the move is
incomplete. Verify the configured scope in GitHub as well as the job result.

## Stage the exact backend before merging

Use the **CI** manual workflow on the reviewed branch. Set **only**
`staging_revision` to its full commit SHA, or the full SHA of a reviewed
parent in the same stack. The selected workflow must contain the staging
job. Run once per candidate and repeat after bringing main forward.

```sh
gh workflow run ci.yml --ref "$REVIEWED_BRANCH" -f staging_revision="$CANDIDATE_SHA"
```

Verify **Disposable backend staging** ran and passed for the intended
commit in the job log. GitHub labels the run with the workflow commit,
which may differ from the staged parent. Record both revisions and the run
URL. Check the three ordinary required jobs separately on the actual PR.
Staging has its own concurrency group and skips production jobs, builds
and uploads. A skipped job is never staging evidence.

The runner installs PostgreSQL 17, PostgREST 16.8, GoTrue 2.200.0 and Deno
2.8.2. It deploys the selected migrations to disposable databases with
fictional households, rehearses the historical Family upgrade and exercises
the matching client, SQL and worker tests. The current release also checks
session continuity across the signup pause and migration, captured SMTP,
all packaged worker versions, maintenance responses and the final distribution
check. Older parents run the suites available at their contract. No hosted
project secret, public web promotion, upload of fixture logs or customer
delivery is needed. A failure, skip or missing suite stops the check.

To reproduce locally, use a clean checkout of the candidate, install its
dependencies, cache the matching worker imports and set
`MINTEA_LOCAL_LEDGER_PG_BIN`, `MINTEA_LOCAL_LEDGER_POSTGREST` and
`MINTEA_LOCAL_AUTH_GOTRUE`. Keep the GoTrue migrations next to the executable.
Run `node scripts/staging/verify.mjs "$(git rev-parse HEAD)"` from that
checkout, using the newer workflow's absolute script path for an older
parent. The runner reports the failing file. Rerun that file with the
same local fixture flags for private diagnostics. Keep action URLs and
credentials out of public logs.

This deployment verifies isolated services. It cannot establish managed
gateway configuration, regional propagation, production permissions, real
OAuth providers, inbox delivery, store signing or the live website. Keep
those checks separate. Do not switch a hosted client to the test runner.

## Before the first upgrade

The repository owner can select **Check the hosted database and recovery
metadata without deploying** in the manual CI workflow. Select protected
`main` and verify the selected commit. Other refs skip the hosted check. The runner
uses the existing deployment token for a backup metadata lookup, project
link, migration dry run and catalog read. It never holds writes, applies
migrations, changes the revision or deploys workers. Check the preflight
job itself succeeded. A skipped job is inconclusive. When backup metadata
is unavailable, the job can still check the hosted schema and migration plan.
The preflight cannot establish a usable recovery point or accept risk.
[Preflight](../scripts/check-hosted-backend.mjs)

For preflight, staging and every intermediate merge leave both rollout
inputs empty. Rehearse on isolated fixtures. Keep `recovery_revision` empty
unless the [recovery checklist](#start-the-initial-upgrade) is complete.

The same preflight checks the linked SQL role's schema usage, sequence and
table privileges, and effective RLS in `public`, `auth`, `storage`,
`supabase_migrations`, `bill_concierge` and the `mintea_` schemas. It reports
access gaps and missing roles. It distinguishes configured Storage buckets
from stored objects without printing names or counts. An incomplete or
unreadable Storage inventory stops the preflight. Verify the actual export
role, restored grants and RLS, and any Storage object files separately. Recheck
Storage coverage at the final recovery point.
The [writer inventory](RECOVERY_INVENTORY.md) reports whether the probe
can read both Auth identity tables without filtering and whether it saw
write locks, maintenance or active local schedules. These are observations
at the time of each probe. Verify the continuous pause or final delta
independently.

- Use an isolated populated database to rehearse from the 19 original
  migrations. Follow the [upgrade checks](PRODUCT_ROADMAP.md#upgrade-checks).
  Check the hosted recovery options and record any gaps. Keep
  existing bank connections and credentials out of test fixtures.
- Check how far the hosted project has progressed and how it got there.
  If a manual database push or a restore skipped a drain, inspect activity
  during that interval. A legacy Plaid sync may have used the retired
  household-wide merchant key against account-scoped records. An unfenced
  worker may already have obtained a credential for provider removal.
  The deployer repeats the full drain on an unpublished database. This
  protects the next migration and cannot reverse earlier activity.
- Check that the deployment token can link the intended project, read the
  migration history, use the linked SQL API and deploy functions. The
  pinned CLI reads email notification templates relative to `supabase/`.
  Other email templates use the project root. Check any existing PostgREST
  pre-request hook with the [MFA policy](roadmap/P0-data-trust.md#authenticator-sign-in).
- Provide the web project’s public URL, anon key, verified publisher and
  support contact in Vercel production.
  Keep Vercel system environment variables enabled. Confirm the production
  build sees `VERCEL_ENV` and `VERCEL_GIT_COMMIT_SHA` so it can identify
  its target and match the approved revision. Use a publishable key or a legacy
  anonymous key for this project. Metro rejects user sessions, privileged
  keys and incomplete client configuration before it bundles any platform.
  A GitHub-driven prebuilt deployment also needs those values in GitHub.
  When both environments supply a checked setting, their values must match
  exactly. [Deployment settings](../README.md#deployment)
- Verify access to rebuild the same approved commit in Vercel. With Git
  integration, Vercel and the backend deployment run independently.
  A failed frontend configuration check in Vercel will stop promotion
  there, but the backend upgrade can continue in GitHub Actions. Confirm
  both targets and the recovery decision before the upgrade. After a timeout,
  compare the served version with the merged commit before retrying.
- Allow for a maintenance window. Bank setup, disconnection and account
  deletion pause during the authorization cutover. The original schema
  upgrade also pauses bank sync, property lookups and alerts. Keep
  notification delivery in log-only mode and native push off. Tell active
  testers to finish edits before the window and reopen Mintea after it.

### Rehearse the production web build locally

Before authorizing the initial upgrade, verify the exact approved commit in a
clean worktree with dependencies already installed. Use the checked public
settings from Vercel **Production**, including the pinned Supabase URL and
publishable or anon key and the approved `EXPO_PUBLIC_MINTEA_SITE_URL`. Match
any configured web return origin or web sign-in settings. The public Mintea
site requires both approved contact fields even when `MINTEA_STORE_BUILD`
is unset. Keep privileged credentials out of the build settings.

```sh
node scripts/rehearse-production-web.mjs "$APPROVED_REVISION" --max-workers 1
```

The rehearsal runs Expo in offline mode with dotenv loading disabled. It checks the
compiled production client, its revision, public pages and linked assets in
`apps/mintea/dist`. Compare Vercel's project, Production settings and deployment
capacity separately. Vercel still checks the matching live backend before
publication, and both public hosts need verification after release.

### Start the initial upgrade

The **Initial upgrade deferred** and **Unpublished deployment deferred**
notices mean the CLI verified the plan and this run stopped before making
changes. An interrupted rollout may already have put workers in maintenance.
The deployment table can exist before worker verification. With a missing or
`NULL` revision, a populated database still requires owner approval.
Keep the scheduled backup, private export and restore evidence under
operator control. Never put records, secrets or export links in a PR or workflow input.
For a verified recovery point on a free project without a managed backup,
use the checklist below. For PostgreSQL 17 with an empty Storage object
catalog, the [private archive procedure](RECOVERY_ARCHIVE.md) includes
an offline rehearsal and comparison against the source.

- Capture an encrypted operator copy through existing authorized access with
  full read coverage. Include the full migration ledger, the application
  tables and Auth records needed to retain account identities. Record the
  compatible managed schemas, extensions, object ownership, role memberships
  and grants. Verify bucket settings and back up any needed Storage object
  files separately from their SQL metadata.
- Restore the copy into an isolated environment with equivalent role and
  extension support. Verify the exact migration history, accounts and Auth
  identity links, owner and Family visibility, denial for unrelated readers,
  and recovery of any required object files. Keep the restore offline from
  providers and outbound messaging. Remove temporary access and disposable
  restored data after recording the results privately.
- Record the verified recovery point in UTC and the acceptable data-loss
  window (RPO). Account for writes between that point and cutover with an
  independently verified final capture or delta, or quiesce the relevant
  writers from the verified capture through cutover. Include durable Auth
  changes, Storage operations, scheduled jobs, and operator writes. The legacy
  write guard only covers application tables and API roles. Confirm that the
  remaining window meets the agreed RPO before dispatching CI.

After staging, approval and target checks, the repository owner starts a
**new CI run** on the final protected `main`. Leave the hosted check off.
Supply the full current 40-character main commit in **exactly one** field.

| Field | Owner decision |
| --- | --- |
| `recovery_revision` | Recovery and coverage of later writes were verified as described above. |
| `backup_deferred_revision` | The owner explicitly accepts possible irreversible data loss for this upgrade without a verified backup. Record the decision, repair owner and stop conditions privately. The job emits a warning. A disposable rehearsal cannot recover production records. |

Deferral is limited to an unpublished, populated target. It cannot authorize
an empty or already published database. Neither decision changes the
signup pause, migration order, maintenance checks, write protection or
publication checks. Without a decision the unpublished upgrade stops after
preflight. Do not supply both fields, reuse a previous run or dispatch on
an intermediate commit. For an interrupted upgrade, check the applied
state, reassess recovery and start a new owner dispatch. A different
revision fails before linking on the first attempt. The job
repeats the target and migration checks. It verifies the remote main tip
before maintenance, after the drain before any write hold or migration push, and
before deploying workers and recording their verified revision. If main
advances during the run, review any changes already applied and follow
[Recovery](#recovery) from the new main revision.

[The Vercel Git check](../scripts/ignore-legacy-production.mjs) skips a
production build on main when PostgREST returns the specific missing-function
response for the release RPC. Previews still build. An ambiguous result runs
the normal publication checks, which require the exact released revision.
After the first upgrade, rebuild the deployed backend revision in Vercel
when the Git build was skipped. If the project has reached a deployment
limit, wait for capacity and check the production target before starting
the database upgrade. GitHub can finish its checks with only the backend
credentials. A successful run alone does not prove that Vercel published
the new client. Verify the served web revision and both
origins. The GitHub web job also requires a successful backend publication.

## Family preview history

The original notification migrations ended at `20260809000600`. A project
that also installed the Family preview has 22 records at this point. The
three additional versions are `20260809000300`, `20260809000400` and
`20260809000500`. The earlier `20260809000200` is the notification
foundation. Keep that version and every hosted history row intact.

The [history check](../scripts/release/migration-history.mjs) requires a
contiguous prefix of one of the two histories. It verifies the
[archived SQL](../supabase/legacy-family) against the source commit and
checks all 26 preview function bodies in PostgreSQL. Before the dry run or
worker interruption, it also verifies the expected signatures, triggers,
row policies, archive keys and migration privileges on that installation.
The local PostgreSQL rehearsal rejects seven simulated catalog changes.
These checks do not test the recovery copy or the contents of customer
records. The dry run and linked push use temporary, non-replayable placeholders for the three existing
versions only on this path. Each placeholder raises an exception if executed.
A clean project never sees the preview SQL. If the check rejects a partial
history or a changed definition, inspect the catalog and stop before
maintenance. Never change the ledger to make the check pass.

The [reconciliation migration](../supabase/migrations/20260809000800_reconcile_legacy_family_schema.sql)
preserves legacy contributions, activity, review assignments and budget
attribution in a private schema. It retires old functions, reconciles policy
and chart signatures, and keeps owner-only account and balance edits.
Retries after this migration check the archive and the absence of the
retired public functions. A private trigger removes matching user identifiers
from archived event metadata on hard Auth deletion. Preflight verifies
permission to install it, then verifies the installed trigger on retries.
The rehearsal also checks that deleting one participant preserves another
member’s identifiers. Review older orphaned events and any future soft
deletion process separately.

To rehearse with fictional data on PostgreSQL 17, use the same database
tools as the [local ledger check](../CONTRIBUTING.md#optional-local-ledger-integration-check)
and run `MINTEA_LOCAL_LEGACY_FAMILY_QA=1 node scripts/test-local-legacy-family-upgrade.mjs`.
It creates a disposable database on a private Unix socket and checks the
catalog before and after the upgrade.

For the encrypted restore rehearsal, also set
`MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA=1` and install matching `pg_dump`
and `pg_restore` beside `psql`. The test captures the 22-version fictional
database and a private file, then changes a transaction and adds a second
file. A separate cluster with its own private Unix socket and fixture roles
restores both captures. The first copy must fail verification against the
final state. The checks also reject a modified archive, a missing or
corrupt file and a revoked Storage grant.

The final restore checks the owner's Auth identity link, owner and Family
visibility, denial for an unrelated reader and the bytes behind the Storage
metadata. The upgrade must preserve the original migration
versions, names and SQL. Each fixture migration uses one statement array
entry containing the full SQL file. Use the CLI rehearsal to check its own
statement splitting. The test discards both clusters, files, archives and
key. Verify hosted Auth, Storage and coverage of writes separately.

## What runs on main

1. The [CI jobs](../.github/workflows/ci.yml) verify migration history,
   both TypeScript workspaces, app tests, the web export and the Edge
   entry points and tests. PRs also check both native bundles and generated
   project settings.
2. The backend job first checks the current revision of `main` on origin.
   If a first-attempt push was superseded, the job reports a skip and the
   matching Vercel job stays gated. A stale manual dispatch or rerun fails,
   as does a stale check after rollout starts.
   [Backend deployment](../scripts/deploy-backend.mjs) then links the pinned
   project, runs a dry run and reads the schema state. For an original
   populated installation it stops here unless the initial upgrade was
   authorized for this revision. Errors include the stage and safe diagnostic
   hints. Review database and provider details privately. On an upgraded
   database, it clears the recorded revision before starting maintenance
   or applying migrations.
   The check rejects a conflicting pre-request hook, including a database
   override that would disable the MFA hook by setting it to a blank value.
   After migration, the hook must exist and be configured on the gateway
   role. Retries check the same requirement.
3. The maintenance endpoints return a retryable 503 and keep their gateway
   JWT policies. The endpoints to pause depend on the starting schema.

   | Starting state | Before applying migrations |
   |---|---|
   | Populated installation before migration `20261221047000`, including an interrupted upgrade with a deployment table | Pause all eleven original Edge endpoints, including Plaid sync and the webhook. Apply or restore the legacy write guard after the drain. |
   | Populated installation with no published revision at or after `20261221047000` | Repeat the eleven-worker drain even when the bank authorization fence is present. The compatibility upgrade has already removed the guard. |
   | Published installation before the authorization fence | Pause `plaid-link-token`, `plaid-exchange`, `plaid-remove` and `delete-account`. |
   | Published installation before the [legacy bank permission check](PLAID_PERMISSIONS.md) at `20261228078000` | Pause `plaid-link-token`, `plaid-exchange`, `plaid-sync` and `plaid-webhook`. If installed from `20261228030000` onward, also pause `connect-balance`. |
   | Published installation before [monthly consent](PROPERTY_ESTIMATE_CONSENT.md) at `20261228074000` | Pause `property-value` to finish older work under the previous estimate and budget rules. |
   | Published installation before shared mail capacity at `20261228081000` | Pause `notification-dispatch` for both optional and Family mail. Let admitted requests finish before counting the retained attempts. |
   | Published installation before [deletion receipt binding](DELETION_RECEIPTS.md) at `20261228085000` | Pause `delete-account` so an older request cannot add a receipt after the registry has copied the pending requests. |
   | Populated installation before `20261228090000` or a retry without a published revision | Also pause the [launch workers](../scripts/release/launch-scope.mjs). Hold address search, estimates, welcome and alert dispatch, Plaid setup, exchange and sync. Include receipt uploads, native push, transfers, credit, SimpleFIN and Connect billing when their schema is present. Keep email feedback and the billing webhook available. |
   | Populated installation before `20261230020000` | Also pause `plaid-exchange`, `plaid-sync`, `plaid-webhook` and, if installed, `simplefin-connect`. Older workers may send a full label that the new storage checks reject. Confirm queued provider deliveries recover after maintenance. Keep owner disconnection available when no older cutover requires a pause. |
   | Fresh empty installation or published installation at or after `20261230020000` with authorization fenced | Proceed to migration and verification without a drain. |

   Combine all applicable rows in a single pause. An unpublished installation
   with `connect-balance` also pauses that worker alongside the original eleven.
   Published installations skip the legacy write guard.
   For every drain, wait until every paused endpoint reports maintenance
   in every region listed by the installed Supabase SDK. Wait 420 seconds,
   past the [400-second worker lifetime](https://supabase.com/docs/guides/functions/limits),
   and check the same endpoints again before changing the database. A response
   served from another region fails the check.
4. The original installation's [temporary write guard](../scripts/release/hold-writes.sql)
   starts after the second maintenance check, a fresh read of the hosted
   migration history and a check of the current main revision. If those checks
   fail, the run stops before installing a new guard. Any endpoints still paused
   remain in maintenance. An earlier run may already have installed the guard.
   The job checks main again immediately before pushing migrations.

   The guard blocks old client and service writes to the existing application
   tables, including writes through security-definer functions. A blocked write returns
   `PT503`. The migration session remains able to write. This prevents a
   worker using household-wide merchant matching or old removal behavior
   from updating account-scoped records. Keep the guard through the interim
   markers at `20261221045000` and `20261221046000`. The
   [last compatibility migration](../supabase/migrations/20261221047000_complete_account_upgrade.sql)
   updates the private contract to `20261221047000` with an empty revision,
   removes only the triggers bound to the temporary guard function in that
   same transaction and requests a schema reload. The following
   [calendar fix](../supabase/migrations/20261221048000_household_currency_calendar.sql)
   requires the household time zone for historical currency comparisons.
   The [credit limit migration](../supabase/migrations/20261221049000_review_manual_card_credit_limits.sql)
   adds the reviewed owner write. The [removed account policy](../supabase/migrations/20261221050000_hide_removed_account_records.sql)
   excludes removed and merged source accounts from the live API.
   The [reviewed CSV category migration](../supabase/migrations/20261221051000_review_csv_import_categories.sql)
   adds an optional category review to the existing statement matcher.
   [Active household checks](../supabase/migrations/20261221052000_scope_csv_imports_to_active_household.sql)
   lock the reader’s profile during the operation. All five import entry
   points reject a destination outside the active household, even if a
   membership still allows the reader to see that account.
   [Manual balance review](../supabase/migrations/20261221053000_review_balance_history_currency.sql)
   requires the saved currency as well as cents when an owner corrects an
   unverified amount after keeping a bank account. An older client cannot
   certify that amount. The [account removal review](../supabase/migrations/20261221054000_review_balance_currency_before_removal.sql)
   now expires when a saved currency changes, even if the amount stays the
   same. The [duplicate account review](../supabase/migrations/20261221055000_review_verified_merge_balances.sql)
   lets the owner retain a verified currency for identical dates and amounts.
   The [budget notification update](../supabase/migrations/20261221056000_reconcile_budget_split_adjustments.sql)
   reconciles bank corrections with the original income or expense. The
   [transfer removal migration](../supabase/migrations/20261221057000_review_removed_bank_transfers.sql)
   pauses sync for owner review when a bank removes a matched entry and
   advances the contract to `20261221057000`. Twelve subsequent migrations
   add private bill requests and staffing, test transfer schedules, the
   credit journal, one-time test reports and recovery. The
   [deletion review](../supabase/migrations/20261222123000_service_deletion_review.sql)
   checks active credit sessions and unresolved transfers. The
   [services cutover](../supabase/migrations/20261222130000_service_release.sql)
   advances the contract from `20261221057000` to `20261222130000` and clears
   the revision. The [reviewed removal](../supabase/migrations/20261222131000_undo_reviewed_manual_transaction_removal.sql)
   adds a private ten-minute Undo for qualifying manual transactions. The
   [next cutover](../supabase/migrations/20261222132000_manual_transaction_undo_release.sql)
   checks all three RPCs, advances the contract to `20261222132000` and
   clears any previous worker revision. The [MFA policy](../supabase/migrations/20261222133000_manual_transaction_undo_mfa.sql)
   adds the restrictive authentication check to the private Undo table
   and advances the contract to `20261222133000`. The next two migrations
   add reviewed moves between private manual accounts and the recent
   removal check. The [correction cutover](../supabase/migrations/20261222140000_transaction_corrections_release.sql)
   requires all three new functions and advances the contract to
   `20261222140000`. The [account-aware preview](../supabase/migrations/20261222141000_recent_manual_removal_account.sql)
   keeps the original review available for installed apps. Its
   [release check](../supabase/migrations/20261222142000_recent_manual_removal_release.sql)
   verifies that the updated function is available to authenticated readers
   and inaccessible to anonymous callers. The [bill evidence guard](../supabase/migrations/20261222142500_lock_bill_account_before_evidence.sql)
   locks the selected account before its payments and clears the prior
   deployment revision. The [recording lookup](../supabase/migrations/20261222143000_check_manual_recording.sql)
   binds new capture receipts to their original session. Old receipts
   retain their retry behavior. The [recording release check](../supabase/migrations/20261222144000_manual_recording_release.sql)
   requires authenticated execution, denies anonymous and service-role
   execution and clears the previous worker revision. The [balance confirmation](../supabase/migrations/20261222145000_confirm_manual_account_balance.sql)
   records a reviewed manual cash balance on the household reporting day.
   The [confirmation release check](../supabase/migrations/20261222146000_manual_balance_confirmation_release.sql)
   verifies authenticated execution and rejects anonymous and service-role
   grants. It requires the recording contract and clears the prior revision.
   The [bank observation writer](../supabase/migrations/20261222147000_preserve_plaid_transaction_observations.sql)
   keeps newly supplied posted values separately. It leaves existing
   purchases without a bank observation until another applicable sync.
   The [date](../supabase/migrations/20261222148000_restore_plaid_posted_date.sql)
   and [amount](../supabase/migrations/20261222149000_restore_plaid_amount.sql)
   reviews precede the [bank restore check](../supabase/migrations/20261222150000_plaid_restore_release.sql).
   Verify all four authenticated review and restore functions, the two
   service-only sync functions, the private helpers, and the observation
   table’s RLS and grants. The check advances the contract to
   `20261222150000` and clears the previous worker revision.
   Then apply the [existing-limit carry review](../supabase/migrations/20261222151000_adjust_reviewed_budget_carry.sql).
   Only authenticated household members with the required assurance should
   be able to apply it. At `20261222151000`, test a
   previously copied limit, a changed source purchase and a second submission
   of the same review. A conflicting submission must leave the saved limit
   intact.
   Apply the four deletion updates in order. First,
   [preserve remaining household records](../supabase/migrations/20261222152000_preserve_household_on_deletion.sql).
   Check that manual bills belonging to another member retain their terms
   and price history with matching paused. Next,
   [require the reviewed scope](../supabase/migrations/20261222153000_confirm_reviewed_account_deletion.sql).
   A change in members, accounts or bank connections must invalidate approval
   before any disconnect. Confirm the older preparation method is private.
   Then [handle simultaneous edits](../supabase/migrations/20261222154000_avoid_deletion_lock_inversion.sql).
   A busy record must require review again without preparing a deletion.
   This advances the contract to `20261222154000` and clears the previous
   deployment revision.
   Finally, [protect final cleanup](../supabase/migrations/20261222154500_lock_deletion_rows_before_cleanup.sql).
   This patch keeps the API contract and clears the deployment revision.
   A busy household or membership must interrupt cleanup before any deletion.
   Retry after the competing operation finishes. Check the remaining member’s
   account and the existing disconnection records.

   If migration history already includes a later contract but lacks
   `20261222154500`, stop before deploying. The cleanup patch requires
   `20261222154000` as its starting contract. Applying it out of order to
   the older development build failed and rolled back. Rebuild a disposable
   test fixture or prepare a reviewed forward migration for a persistent
   installation. Never mark the missing patch as applied to skip the check.

   Apply [manual card confirmation](../supabase/migrations/20261222155000_confirm_manual_card_balance.sql).
   Verify both a balance owed and a credit. Simultaneous confirmations
   must preserve the credit limit, activity and one dated observation.
   Apply [reviewed transfer removal](../supabase/migrations/20261222160000_remove_reviewed_manual_transfer.sql)
   and [the payment guard and retry checks](../supabase/migrations/20261222161000_reliable_manual_transfer_removal.sql).
   Confirm only authenticated owners can approve eligible pairs. Existing
   receipts and linked bill evidence must block removal. A private ignored
   match must stay private. Try a second submission after hiding the account
   and check that a stale bill cannot ignore a removed payment.
   Apply [currency-aware Activity search](../supabase/migrations/20261223013000_activity_currency_refinement.sql).
   The new ledger, list and open functions must be executable only by
   authenticated readers among API roles. Check the original ledger function
   and grants against their pre-upgrade values. Test two equal amounts across
   different currencies on separate pages. A legacy client must never
   silently widen a saved currency filter.
   Then apply the [recording visibility check](../supabase/migrations/20261223014000_review_recording_visibility.sql)
   and [legacy client handling](../supabase/migrations/20261223015000_legacy_recording_review.sql).
   New unreviewed Family entries require an update (`22023`). A reviewed entry
   whose sharing changed asks for another review (`MT409`).
   It keeps the current contract and clears the deployment revision. Change
   either transfer account from private to shared during a save. The write
   must stop before recording either entry. Review the new audience, retry
   and verify a single pair. An older client can still save private entries
   and recover existing receipts. It must update before sharing a new one.
   Apply [reversible category edits](../supabase/migrations/20261223022000_reversible_bulk_categories.sql)
   and [stored description replacement](../supabase/migrations/20261223033000_replace_manual_description.sql).
   Drop a successful category reply in a local test. Only the original
   editor with current access should be able to recover the change.
   Change a description on one affected entry and check that Undo leaves
   the entire batch unchanged. Confirm transfer edits update both labels
   together and that a changed Family audience invalidates the review.
   Next apply [reviewed savings contributions](../supabase/migrations/20261224020000_reviewed_savings_contributions.sql).
   This advances the contract from `20261223033000` to `20261224020000`.
   Apply the [contribution lookup](../supabase/migrations/20261224030000_check_savings_contribution.sql).
   Check contract `20261224030000`, then apply the
   [CSV purchase date check](../supabase/migrations/20261224040000_match_posted_csv_authorizations.sql).
   Check contract `20261224040000`, then apply the
   [transaction audience check](../supabase/migrations/20261224050000_bind_reviewed_transaction_edit_audience.sql).
   Check contract `20261224050000`, then apply the
   [private savings correction](../supabase/migrations/20261224060000_reverse_private_goal_contribution.sql).
   Check contract `20261224060000`, then apply
   [reviewed bill payments](../supabase/migrations/20261224070000_review_private_bill_payments.sql).
   Check contract `20261224070000`, then apply
   [chronological Activity paging](../supabase/migrations/20261224080000_order_activity_by_recorded_time.sql).
   Check contract `20261224080000`, then apply
   [split purchase times](../supabase/migrations/20261224090000_preserve_purchase_time_for_splits.sql).
   Check contract `20261224090000`, then apply
   [private SimpleFIN connections](../supabase/migrations/20261224100000_private_simplefin_bridge.sql),
   [private credit review dates](../supabase/migrations/20261224110000_credit_review_dates.sql)
   and [reviewed bank statement imports](../supabase/migrations/20261224120000_bind_reviewed_bank_statement_imports.sql)
   in that order. Confirm contract `20261224120000`, then apply
   [Activity word search](../supabase/migrations/20261225060000_find_activity_by_words.sql).
   Verify `20261225060000`, then apply
   [reviewed CAMT statements](../supabase/migrations/20261225080000_review_camt_bank_statement_imports.sql).
   Verify `20261225080000`, then apply the
   [bank authorization fence](../supabase/migrations/20261225081000_fence_plaid_exchange_cleanup.sql).
   Verify `20261225081000`, then apply the
   [balance export verification](../supabase/migrations/20261225081500_verify_balance_history_export.sql).
   Verify `20261225081500`, then apply the
   [manual contribution plan protection](../supabase/migrations/20261225082000_preserve_due_savings_contributions.sql).
   Verify `20261225082000`, then apply the
   [scoped private goal edits](../supabase/migrations/20261225083000_scope_private_savings_goal_edits.sql).
   Verify `20261225083000`, then apply the
   [Plaid balance refresh coverage](../supabase/migrations/20261225084000_record_plaid_balance_refresh_coverage.sql).
   Verify `20261225084000`, then apply the
   [balance coverage protection](../supabase/migrations/20261225134000_retain_plaid_balance_coverage_loss.sql).
   Verify `20261225134000`, then apply the
   [interrupted move check](../supabase/migrations/20261225141500_check_manual_transaction_move.sql).
   Verify `20261225141500` and apply the
   [move authorization patch](../supabase/migrations/20261225143000_bound_manual_transaction_moves.sql),
   the [concurrent move review check](../supabase/migrations/20261225143500_guard_manual_move_preparation.sql)
   and the [versioned move endpoint](../supabase/migrations/20261225144000_version_manual_transaction_moves.sql).
   These three patches preserve the contract and clear the deployment revision.
   Verify all four migration records, one pending authorization per transaction
   and rejection of expired or superseded confirmations.

   The current app submits server-issued requests to `move_manual_transaction_v2`.
   The original endpoint can replay an exact completed request. Other legacy
   attempts return an update instruction and SQLSTATE `22023` without consuming
   a pending review. An older app may show its generic review message. Reload
   the web client or update the installed app before starting a new move.

   Verify `20261225141500`, then apply the
   [manual statement matching upgrade](../supabase/migrations/20261225152000_match_manual_statement_occurrences.sql).
   Verify `20261225152000`, then apply the
   [same-day reassignment upgrade](../supabase/migrations/20261225161000_reassign_manual_statement_matches.sql).
   Verify `20261225161000`, then apply the
   [detected renewal matching upgrade](../supabase/migrations/20261225164000_review_detected_subscription_payments.sql).
   Verify `20261225164000`, then apply the
   [receipt upload retry upgrade](../supabase/migrations/20261225165000_signal_retired_receipt_upload.sql).
   Verify `20261225165000`, then apply the
   [concierge assignment and quote checks](../supabase/migrations/20261225170000_guard_assisted_bill_desk_actions.sql).
   Verify `20261225170000`, then apply the
   [savings activation deadline check](../supabase/migrations/20261225171000_check_savings_activation_time.sql).
   Verify `20261225171000`, then apply the
   [Activity search upgrade](../supabase/migrations/20261225180000_normalize_activity_search.sql).
   Verify `20261225180000`, then apply the
   [provider confirmation dates](../supabase/migrations/20261225213500_assisted_bill_confirmation_days.sql)
   migration. Verify `20261225213500`, then apply the
   [Apple Card statement migration](../supabase/migrations/20261225231000_review_apple_card_statements.sql).
   Verify `20261225231000`, then apply the
   [final bill charge migration](../supabase/migrations/20261225235000_review_final_bill_charge.sql).
   Verify `20261225235000`, then apply the
   [late card credit review](../supabase/migrations/20261226000500_review_late_card_credits.sql).
   Verify `20261226000500`, then apply the
   [Wallet payment classification](../supabase/migrations/20261226002000_classify_wallet_card_payments.sql).
   Verify the default expense category on existing and new households.
   A new household must still be able to join a Family, and a household
   with customized categories must still see a warning.
   Verify `20261226002000`, then apply the
   [Sandbox savings recovery queue migration](../supabase/migrations/20261226011000_page_sandbox_savings_recovery_queue.sql).
   Check that the operator can read a synthetic queue of more than 50 cases
   and that a read interrupted by a queue change reports an incomplete result.
   Verify `20261226011000`, then apply the
   [Plaid environment check](../supabase/migrations/20261226013500_guard_cross_environment_account_merges.sql).
   The new connection reader must return the same list as the installed
   client’s reader. Only the owner can see a connection’s environment.
   Check two existing Production connections after switching the household
   default to Sandbox in a disposable fixture. The pair must still qualify.
   A new Sandbox connection must not qualify with either Production one.
   Verify that confirmation also rejects a previously reviewed pair after
   an environment change, with no transaction move or account removal.
   After `20261226013500`, apply the
   [concierge playbook checks](../supabase/migrations/20261226061000_enforce_assisted_bill_playbooks.sql).
   Verify that a missing or expired review prevents intake and staff contact.
   Confirm an owner can still read and withdraw the request after permission ends.
   Changing the provider terms must invalidate past consent even if they change back.
   After `20261226061000`, apply the
   [savings return checks](../supabase/migrations/20261226062000_preserve_savings_return_checks.sql).
   Confirm that a scheduled or leased return check prevents goal removal until
   reconciliation finishes. Check full account deletion separately.
   After `20261226062000`, apply the
   [recent deposit lookup](../supabase/migrations/20261226064500_find_recent_savings_contribution.sql).
   Verify that an active match for the same amount remains visible beyond the
   first 500 older entries. Check a reversed deposit, a changed goal revision
   and a second Family member. Confirm that the private lookup returns at
   most one identifier and timestamp and has its active-entry index.
   After `20261226064500`, apply the
   [planned contribution correction](../supabase/migrations/20261226075000_reverse_planned_savings_contribution.sql).
   Deposits made before this migration remain ineligible for planned Undo.
   Verify the Undo flow after the versioned migration below. Run the reader drift check
   **only in a disposable local database**. Inside a transaction, substitute
   a reader that includes reversed amounts, verify the guard rejects it,
   then roll back. Keep the verified reader on the release target.
   After `20261226075000`, apply the
   [final charge lookup](../supabase/migrations/20261226083000_read_final_bill_charge.sql).
   Verify a missing result, a committed bill after a lost reply, a duplicate
   attempt and removal. Change the subscription revision, reader and account
   visibility separately. Each stale review must fail without exposing the
   saved bill. Try to change the bill to a recurring charge or move it
   before the cancellation date. Both edits must fail. Rename the bill
   and move it to the cancellation date, then retry the original request.
   The deployment check verifies the reader, writer, membership helper,
   private receipts, single-charge index, date column and three triggers.
   After `20261226083000`, apply the
   [unresolved savings transfer read](../supabase/migrations/20261226101000_automated_savings_attention.sql).
   Verify an unresolved transfer on a revoked schedule still appears on the
   goal and in Transfer activity after more than 20 later skips. Confirm the
   read requires the owner, current workspace and financial MFA, and the
   summary exposes the date, amount, status, review flag and the original
   account name only when that account remains visible to its owner.
   After `20261226101000`, apply the
   [staff publication check](../supabase/migrations/20261226102500_check_assisted_bill_publication.sql).
   Drop the response to a staff offer and verify the submitting worker can
   confirm the exact result after the assignment disappears. Another worker,
   a changed offer, a closed request or expired permission must yield no
   confirmation. An ended shift must deny the check.
   After `20261226102500`, apply the
   [SimpleFIN posting review](../supabase/migrations/20261226113000_review_simplefin_posting_receipts.sql).
   This retires SimpleFIN imports through the older statement function.
   Keep the connection feature gated until both the worker and the client
   use source-specific review IDs. Clear any older open preview before
   testing the new flow. Verify that approved file formats still work.
   After `20261226113000`, apply the
   [SimpleFIN receipt check](../supabase/migrations/20261226130500_check_simplefin_import_receipt.sql).
   Check the original count from a second request in the same session.
   Earlier saves lack a destination visibility record and still require
   the original review for exact replay.
   After `20261226130500`, apply the
   [session recheck](../supabase/migrations/20261226145500_reverify_simplefin_after_lock.sql).
   Hold the destination account lock in a test database. Expire the
   original session while a replay or preview is waiting. Neither request
   should return a result. A fresh login cannot claim the original receipt.
   After `20261226145500`, apply the
   [ledger lock](../supabase/migrations/20261226160000_serialize_simplefin_ledger_review.sql).
   Hold an edit to an existing transaction in a second session. Confirm a
   reviewed import waits and detects the newly matching amount or date.
   An expired session must receive no match details or import receipt.
   After `20261226160000`, apply the
   [versioned planned Undo](../supabase/migrations/20261226170000_version_planned_contribution_undo.sql).
   Verify that legacy activity still displays the deposit with Undo unavailable.
   Check that the legacy write rejects a planned deposit before and after the
   versioned Undo, and that the versioned write accepts only the reviewed due
   date. Record two equal deposits and undo the second from two sessions.
   Verify one balance change, one fewer active deposit, both entries in
   activity and the same next due date. The duplicate check must find the
   first deposit, and a retry of the second Record must report the reversal.
   Verify that manual Undo still works.
   Next apply the [assisted bill review](../supabase/migrations/20261226172100_bind_assisted_bill_schedule_review.sql).
   Verify a confirmed cancellation and an accepted offer remain linked
   to the original bill revision. Editing the schedule or changing
   membership must leave history readable without an action to apply
   the old outcome to the new schedule.
   Then apply the [planned contribution check](../supabase/migrations/20261226173000_check_planned_contribution_outcome.sql).
   Drop a successful Record or Skip reply, refresh the goal revision and
   check the original date. Reverse a recorded deposit in another session.
   The owner should see the reversal. Verify the check writes nothing,
   rejects a stale revision and reveals no decision to another reader.
   Apply [private rate review](../supabase/migrations/20261226182000_review_self_service_subscription_rate.sql).
   Save a provider-confirmed amount on a private subscription and check
   a delayed reply before trying again. Verify that only the reader can
   select and confirm the first posted charge. Change the linked account's
   visibility or edit the charge in another session. The old confirmation
   must no longer support a savings comparison. Check the request IDs,
   private tables, review functions and triggers with the release probe.
   Both private tables require the restrictive financial MFA policy for
   reads and writes. Neither grants direct access to API roles.
   Apply [reviewed category suggestions](../supabase/migrations/20261226193000_review_private_purchase_suggestions.sql).
   While a private suggestion is open, replace one correction with another
   for the same category. The old choice must fail even when the count is
   unchanged. With [category suggestion lock handling](../supabase/migrations/20261227001000_reject_busy_category_suggestions.sql),
   hold a category rename or group removal open while a second session saves.
   Verify that the save returns a refresh error while the lock is held and
   leaves the purchase untouched. Confirm that a fresh review and Undo preserve
   the original correction history. Check the read and write functions,
   their permissions and the private evidence helper in the release probe.
   Apply [checking and savings overlap review](../supabase/migrations/20261226212000_review_late_depository_credits.sql).
   Import a fictional deposit and refund, then apply the matching bank
   postings. Check that Hide leaves the bank entry, balance, notes, tags and
   attachments intact and that Undo restores the extra entry. Add an equal
   deposit with the same description just outside the review range and verify
   the pair disappears. Confirm that an owner cannot hide or undo from an old
   review after the audience changes. Check the private selector and the
   combined overlap function with the release probe.
   Apply [depository transfer checks](../supabase/migrations/20261226225000_review_depository_transfer_evidence.sql).
   Check a transfer with underscores in its description and a generic
   masked deposit. Neither should produce a suggestion. While an eligible
   pair is open, add a matching pending bank credit. The stale confirmation
   must fail. Check the deployed function body and its permissions.
   Apply [interrupted native account deletion recovery](../supabase/migrations/20261226231500_fence_interrupted_native_account_deletion.sql)
   before deploying `delete-account` or distributing a native build that uses
   it. In the local account deletion check, delay a confirmation before it
   records a request, then verify that device recovery makes that confirmation
   stale. Verify that an existing request, including an Auth-only request,
   keeps device saving paused. Updated native builds can recover a marker
   saved by an earlier build. Earlier native builds still use a read-only
   status check.
   Apply [subscription transfer exclusions](../supabase/migrations/20261226233000_exclude_transfers_from_subscription_evidence.sql)
   and then [category lock handling](../supabase/migrations/20261227001000_reject_busy_category_suggestions.sql).
   Verify that an earlier transfer cannot identify a new subscription payment.
   Keep ordinary bill matches intact and recheck the two concurrent category
   edits above.
   Apply [SimpleFIN linked account hold review](../supabase/migrations/20261227003000_review_simplefin_linked_account_holds.sql).
   Verify a SimpleFIN preview defers a matching hold on the reader’s linked
   account and a stale approval is rejected after the hold settles. Confirm
   the unrelated rows can be imported without adding a second copy.
   Apply [final savings return verification](../supabase/migrations/20261227004500_confirm_final_savings_return_check.sql).
   Verify an inconclusive final Dwolla Sandbox check leaves a read-only
   recheck scheduled and the goal protected until the outcome is confirmed.
   Apply [SimpleFIN pending bank observations](../supabase/migrations/20261227010000_preserve_simplefin_pending_bank_facts.sql).
   Change a linked hold’s amount and date in Activity and confirm the bank
   values still defer its SimpleFIN match. Verify that a repeat provider add
   preserves the original observation and settlement uses the posted evidence.
   Apply the [legacy Sandbox recheck](../supabase/migrations/20261227020000_recheck_legacy_dwolla_returns.sql).
   Previously closed, authorized Dwolla Sandbox settlements with no scheduled
   check need one more observation. Confirm that the worker reconciles the
   existing transfer and that an unclear outcome still prevents goal removal.
   Apply the [SimpleFIN review update](../supabase/migrations/20261227021000_bind_simplefin_changed_preview_evidence.sql).
   Settle a matching hold during review. Verify the updated choices can
   be approved once. A different type of account must not block an import
   because of a pending charge. Check posted matches across both types.
   Apply the [credit Sandbox inspection](../supabase/migrations/20261227030500_inspect_credit_sandbox.sql).
   Verify that ordinary clients cannot execute the inspection. After
   worker deployment, run the [read-only check](CREDIT_CENTER.md#check-spinwheel-setup-without-sending-a-text)
   before approved Sandbox testing. Keep the Sandbox disabled for the
   public release.
   Apply the [SimpleFIN activity control](../supabase/migrations/20261227054000_stop_simplefin_activity.sql).
   Check the [database switch](SIMPLEFIN_ACTIVITY.md) is closed. Rehearse an
   interrupted save, a pause during review, and a new preview after reopening.
   Apply the [paid balance limit](../supabase/migrations/20261227070000_limit_paid_plaid_balances.sql)
   and the [new connection budget](../supabase/migrations/20261227080000_limit_live_plaid_connections.sql).
   Keep both policies and the Edge enrollment setting off. Verify the
   [cached fallback](PLAID_BALANCE_COSTS.md), permissions and exact worker
   revisions. Check [recurring exposure](BANK_COST_RECONCILIATION.md)
   before approving a separate [pilot](PLAID_PILOT_BUDGET.md). A local
   count cannot establish the provider’s remaining quota.
   Apply [private manual rules](../supabase/migrations/20261227090000_manual_account_rules.sql).
   Check a lost save reply, a matching manual entry and QFX import, and
   an explicitly chosen CSV category. Recheck owner-only access from both
   old and current rule editors after sharing. Verify the four file writers.
   Apply the [property estimate limits](../supabase/migrations/20261227100000_limit_property_estimates.sql).
   Keep both [RentCast controls](PROPERTY_ESTIMATE_COSTS.md) disabled. Check
   simultaneous requests for the final household and service units, a lost
   response, session expiry under lock, a retry after a provider error and
   manual editing after exhaustion.
   Apply the [cached balance coverage receipts](../supabase/migrations/20261227110000_record_cached_plaid_balance_coverage.sql).
   Verify that earlier workers can still write cached observations and
   installed clients can still read connection health.
   Apply the [Link capacity check](../supabase/migrations/20261227120000_require_plaid_link_headroom.sql).
   In the local fixture, race two Link requests for the last two units and
   confirm a fresh exchange can use the final unit under both caps. Verify
   that earlier workers using the budget RPCs see the same limits.
   Apply the [manual entry rule exception](../supabase/migrations/20261227130000_skip_manual_rules_for_capture.sql).
   Replay an earlier receipt, then skip rules on one private entry. Drop
   the reply and confirm exactly one saved entry, with its original choices.
   Verify a later match applies the saved rule and that older clients can
   still record a normal entry. Reject an unsupported skip on older servers.
   Apply the [registration allowance migration](../supabase/migrations/20261227140000_limit_new_registrations.sql).
   Verify that the initial policy preserves account creation. In the local
   fixture, contend for the last slot and verify that existing profiles,
   Family changes, and deletion still work when the allowance is exhausted.
   Activate only after reviewing the [funded allowance](BANK_COST_RECONCILIATION.md#activate-a-funded-pilot).
   Keep the policy inactive for an ordinary upgrade. Before a bounded
   pilot, verify the anonymous status, enrollment cap and Family budget
   in the same private review.
   Apply the [receipt storage allowance](../supabase/migrations/20261227150000_limit_receipt_storage.sql).
   Keep the policy inactive for an ordinary upgrade. For a bounded pilot,
   set `activated = true` and the funded `lifetime_limit_bytes` in
   `mintea_receipt_budget.policy`. Set the limit to zero to pause new
   reservations. Usage starts at activation. Committed reservations count
   even if the upload fails or the receipt is later removed. Check that an
   exhausted allowance still permits an exact retry, download, or removal
   of an existing receipt.
   Apply the [adjacent-date CSV review](../supabase/migrations/20261227160000_review_adjacent_csv_postings.sql).
   Preview a CSV for your manual account with the same amount and memo one
   day apart. Verify that including the possible match adds one transaction
   and that retrying the same approval adds nothing.
   Apply the [private Connect seat guard](../supabase/migrations/20261227170000_guard_connect_pilot_seats.sql).
   Keep Connect enrollment off. In a disposable fixture, verify that a
   reviewed window with one carried login admits one Link reservation and
   only its confirmed exchange. Verify an unmatched token cannot spend a
   second unit and an exact retry cannot create another Item. Test late
   claims against both deadlines, removals, mandatory rollover review
   and disposal for a settled, deleted household. Deploy Link, exchange
   and webhook together. Confirm provider enablement and delivery of the
   [signed session result](PLAID_PILOT_BUDGET.md#complete-one-login)
   on standard Link before any private opt-in. Exercise slow key lookups,
   an expired key, a signature aging out during lookup and temporary service
   overload. Verify the exact retry remains available for at most two minutes
   from bank sign-in completion and never survives a login change.
   [Resolve an interrupted Link](PLAID_PILOT_BUDGET.md#resolve-an-interrupted-link)
   before closing its window. Verify only its owner sees the hold, that
   deleting a household or leaving a Family cannot bypass it, and that an
   exchange closed without a grant still requires independent Link evidence.
   Apply the [CSV override evidence check](../supabase/migrations/20261227180000_bind_csv_override_evidence.sql).
   Replace a possible match with a different posting that still matches the
   same CSV row. Verify that both ordinary and category-reviewed saves return
   a fresh review with no new transactions. Check exact retry after a successful save.
   Apply the [read-only bank availability check](../supabase/migrations/20261227190000_preview_plaid_pilot_availability.sql).
   Verify that checking [bank availability](PLAID_PILOT_BUDGET.md#check-availability-without-spending-a-slot)
   before setup or disconnecting leaves the same remaining allowance, even
   after repeated checks. Test the latest client against the earlier worker.
   A rejected preview cannot create a bank login or block a disconnection.
   Apply the [cached balance advisory](../supabase/migrations/20261227200000_warn_incomplete_cached_plaid_balances.sql).
   The first accepted cached observation after the migration establishes
   the advisory for an existing connection. Rehearse a Production webhook
   with a cached amount missing for one account.
   Reopen Bank connections and verify the owner sees the balance advisory
   and a Family reader sees a generic warning. A complete cached reply clears
   it. Replaying an earlier observation or committing a live one cannot clear
   it. Verify that the webhook and ordinary refresh only use cached balances.
   Apply the [CSV posting review lock](../supabase/migrations/20261227210000_stabilize_csv_override_postings.sql).
   During a blocked CSV review, edit a different posting so it becomes a
   possible match, then verify that both plain and categorized saves require
   fresh approval even when the possible file lines stay the same. Move the
   only matching posting outside the date range during a preview and a save
   and verify the returned classification and evidence agree.
   Apply the [Plaid Item read permissions](../supabase/migrations/20261227220000_revoke_anonymous_plaid_item_reads.sql).
   Verify on a database with platform default table grants that an anonymous
   session cannot read `plaid_items`. Verify that the authenticated owner
   can still read their connection and that a Family reader gets only the
   scoped connection summary.
   Apply the [manual Plaid refresh limit](../supabase/migrations/20261227230000_limit_manual_plaid_refreshes.sql).
   From two signed-in clients, refresh the same bank and verify that one request
   proceeds. With several banks, confirm another eligible bank can still
   refresh. Verify a brief retry delay after failure, immediate repair after
   an ordinary failure, and recovery after an abandoned lease. Confirm signed
   webhooks still use the existing automatic sync path and Production keeps
   serving cached balances.
   Apply the [Connect billing boundary](../supabase/migrations/20261228010000_connect_billing_boundary.sql)
   and [paid bank admission guard](../supabase/migrations/20261228020000_guard_paid_plaid_connect.sql).
   Keep `MINTEA_PLAID_PAID_CONNECT_ENABLED` unset through the worker rollout.
   Verify Link, exchange, Refresh and signed webhooks against the new schema
   before setting it to `true` for an approved rollout.
   Rehearse checkout for an explicitly managed household with an enabled bank
   policy, a reconciled provider window and enough audited global dispatch units
   to fund every enabled paid window. The provider window includes carried
   logins. Verify both Link and exchange recheck coverage, an expired plan pauses
   Refresh and automatic sync, and an exact saved authorization can still attach.
   Apply the [one-bank balance allowance](../supabase/migrations/20261228030000_connect_current_balance.sql)
   and [first transaction history receipt](../supabase/migrations/20261228033000_record_plaid_initial_history.sql).
   Verify a failed or incomplete read cannot count as a delivered balance.
   Replaying an initial sync after an interrupted save must respect its cooldown.
   Apply [billing departure recovery](../supabase/migrations/20261228040000_reconcile_connect_departures.sql)
   and [paid Plaid retirement](../supabase/migrations/20261228050000_reconcile_lapsed_connect_plaid.sql).
   Rehearse an interrupted closure, verified termination and safe reactivation.
   Verify saved history survives and earlier bank connections stay untouched.
   Apply [in-flight bank coverage checks](../supabase/migrations/20261228060000_fence_paid_plaid_automation.sql).
   Revoke coverage during a sync. Verify no later page can be dispatched and
   no staged bank update can commit. Follow the [billing runbook](CONNECT_BILLING.md)
   for separate storefront, provider, cost and operations checks. All sales
   stay disabled through deployment.
   Apply [credit consent binding](../supabase/migrations/20261228061000_bind_credit_consent_to_login.sql).
   Older active test consents lose access and retain their cleanup records.
   Verify that the private login column, permission checks and worker
   functions match the migration. Confirm that another sign-in for the
   same tester cannot continue a report, and that withdrawal and cleanup
   still work. Keep live bureau access off.
   Apply [store subscription history](../supabase/migrations/20261228062000_confirm_connect_store_retirements.sql).
   Check the worker-only lookup against a closed cadence change and an
   outstanding approval for each store. Keep the hold when a predecessor,
   billing subject, app or lineage does not match the verified handoff.
   Apply the [optional email limits](../supabase/migrations/20261228063000_limit_optional_notification_email.sql).
   Verify the private handoff history, consent IDs, claim order, feedback
   matching and worker-only access. This upgrade retires pending email
   created before consent tracking. The previous status and weekly handoff calls now deny the old
   dispatcher. Keep product mail paused until the replacement worker
   and unsubscribe route are verified together.
   Apply [deletion receipts](../supabase/migrations/20261228064000_private_account_deletion_receipts.sql).
   Verify worker-only preparation, the Auth deletion cascade and an anonymous
   POST with a private receipt. Check a lost response, rollback, expiry and
   [same-device recovery](DELETION_RECEIPTS.md). Repeat the
   [GoTrue rehearsal](DELETION_RECEIPTS.md#real-gotrue-rehearsal)
   with the actual deletion worker. Disable request body logging.
   Apply the [membership-bound sharing review](../supabase/migrations/20261228065000_bind_family_visibility_to_memberships.sql).
   A preview from before the upgrade or a member's departure and return
   must fail. Review again with the current audience to change sharing.
   Apply [reviewed Family roles](../supabase/migrations/20261228066000_review_family_member_role_changes.sql).
   Verify both the current and earlier callers lose permission after demotion.
   The reviewed path must also reject a changed target and keep a last owner.
   Hold a role edit open and try to record a private subscription price for
   each participant. Both writes must report contention without waiting for
   the household. Confirm neither price was saved and a fresh review works.
   Apply [Family access notices](../supabase/migrations/20261228067000_confirm_family_access_changes.sql).
   Verify one private notice for a changed role or newly exposed account owner.
   Confirm a bulk sharing change creates only one in-app event per peer. Check
   the scheduler permissions, independent access switch and recipient
   eligibility before handing anything to a provider.
   Apply [Family email grouping](../supabase/migrations/20261228068000_coalesce_unsent_family_notices.sql).
   Confirm a temporary address lookup failure followed by a second role
   change produces a single email. Preserve any request already handed to
   the provider. When a member returns, verify that their earlier departure
   stops sending and another member’s departure stays eligible.
   Apply [personal quiet hours](../supabase/migrations/20261228070000_set_alert_quiet_hours.sql).
   Set an overnight window in Alerts and verify the four saved topics,
   the time zone and unchanged consent. Check a competing edit, a changed
   household, a stale time zone, a held alert and clearing the schedule.
   Apply [alert delivery coordination](../supabase/migrations/20261228071000_coordinate_alert_delivery.sql).
   Open a weekly review from a push before its optional email is sent.
   Check the read state, replay the tap and verify no duplicate mail.
   Rehearse the change from an advance warning to a bank sign-in failure
   with and without an active snooze. Check the shared limits in both cases.
   Apply [Plaid permission reconciliation](../supabase/migrations/20261228072000_reconcile_plaid_permissions.sql)
   after draining the old bank workers. Rehearse signed withdrawals, deferred
   and partial permission checks, an out-of-order login repair and a real
   repair using [fictional Items](PLAID_PERMISSIONS.md).
   Apply [Family invitation retention](../supabase/migrations/20261228073000_minimize_stale_family_invitations.sql).
   Check an expired invitation, a concurrent redemption and a changed batch.
   The migration adds [review and cleanup tools](FAMILY_INVITATION_RETENTION.md).
   It authorizes no hosted deletion.
   Apply [monthly property consent](../supabase/migrations/20261228074000_version_rentcast_monthly_consent.sql)
   after draining the old property worker. Confirm that older settings
   cannot authorize recurring sharing. Test a one-time estimate, stopping
   estimates and the [versioned consent checks](PROPERTY_ESTIMATE_CONSENT.md).
   Apply [weekly review acknowledgement](../supabase/migrations/20261228075000_acknowledge_weekly_review.sql).
   Open the report directly before Monday at 9 a.m. in the household time
   zone. Verify the next check leaves no duplicate reminder. Preserve an
   explicit unread choice and a snooze. A login change must cancel a stale read.
   Apply [Family address checks](../supabase/migrations/20261228076000_recheck_family_notice_address.sql).
   Change a confirmed address during lookup. Check a fresh lookup before
   admission and a hold if an earlier attempt reached the provider.
   Apply [alert priority checks](../supabase/migrations/20261228077000_recheck_alert_priority.sql).
   Compare partial and blocked permission changes in Alerts, email and
   push. Rehearse an escalation during a snooze and a change of severity
   during email preparation. Recheck the login after a blocked push claim.
   Verify that a stale lookup cannot redirect an admitted email.
   Apply the [legacy Production bank hold](../supabase/migrations/20261228078000_hold_legacy_plaid_permissions.sql)
   after draining bank workers. Confirm that a previously unscoped bank
   needs a verified owner reconnect before automated reads resume. Replay
   a signed withdrawal during repair and check that the older snapshot fails.
   Apply the [priority recheck](../supabase/migrations/20261228079000_recheck_optional_notification_priority.sql).
   A newly due bank warning takes precedence over routine Family and budget
   alerts. Recheck snoozed and dismissed warnings and an existing retry.
   Apply [mail outcomes](../supabase/migrations/20261228080000_track_notification_delivery_outcomes.sql).
   Verify a matched receipt, a delayed or failed send and a duplicate
   before enabling the new provider callbacks. Reconcile uncertain sends
   before rolling out changed email links. Leave product sending paused.
   Apply [shared mail capacity](../supabase/migrations/20261228081000_protect_product_email_capacity.sql)
   with both senders paused. Verify the initial closed limits, carried
   attempts, restricted pause RPC and a concurrent last-slot rehearsal.
   Keep limits at zero until the [capacity review](roadmap/P11-notifications.md#check-mail-volume).
   Apply the [email choice checks](../supabase/migrations/20261228082000_guard_alert_email_choices.sql)
   before publishing the new clients. Replay a delayed opt-in after a
   second session turns everything off. Confirm that the delayed write
   fails, the new choice survives and a fresh opt-in still works. Include
   an absent topic and an older client. Check that leaving and rejoining
   suppresses obsolete roster alerts while preserving inbox history.
   Rehearse the Monday reminder boundary, a repeated clock hour and a
   quiet period starting during a queue wait. Commit an address complaint,
   hard bounce or Family exit during the wait. Confirm zero provider calls
   and unchanged usage in each blocked case.
   Apply the [final email checks](../supabase/migrations/20261228083000_recheck_alert_handoff.sql).
   Clear an over-budget warning with a refund while dispatch waits for
   the address lookup and again while it waits for capacity. Verify that
   neither obsolete warning reaches the provider or spends an email slot.
   Repeat with a current warning. Check that the provider allowance and
   the handoff receipt record the same time after the wait.
   Apply the [priority recheck](../supabase/migrations/20261228084000_recheck_waiting_alert_priority.sql).
   While routine Family mail waits for capacity, trigger an urgent bank
   warning. Confirm that only the warning sends and the waiting message
   keeps its attempt and allowance. Repeat with an exact provider retry.
   Apply the [deletion receipt binding](../supabase/migrations/20261228085000_bind_deletion_receipt_to_request.sql).
   Run both [deletion rehearsals](DELETION_RECEIPTS.md#local-verification).
   Verify that two requests cannot reuse a receipt, including after
   eviction, and that a lost reply can be checked after sign-out.
   Apply the following migrations in order. At each step verify
   the exact previous contract was required and the revision is cleared.

   | Contract | Required rehearsal |
   |---|---|
   | `20261228085500` | [New accounts](ACCOUNT_ELIGIBILITY.md) stay closed through email, social, invitation and old-client paths. Existing sign-in and recovery work. |
   | `20261228085550` | A reader can review and withdraw their own declaration. Check expiry, the quiet-period preview and a lost response with fictional accounts. |
   | `20261228085600` | Verify older clients cannot add Family members or expand an account audience. Revoke an old invitation, narrow access, and leave. |
   | `20261228085700` | [Receipt intake](RECEIPT_LAUNCH_PRIVACY.md) blocks legacy and gallery reservations, pending object writes and activation. Preserve owner downloads and removal. |
   | `20261228090000` | [Optional mail](OPTIONAL_EMAIL_WITHDRAWAL.md) has no active or future sender review. Prune before a signed-out stop on day 60, retry it and verify the saved choice with the test owner. |
   | `20261229000500` | [Email recipient and delivery checks](OPTIONAL_EMAIL_WITHDRAWAL.md) reject an old opt-in after an address change. Test an exact signed event after a lost API response and cleanup, followed by withdrawal 60 days after sending. |
   | `20261229002000` | [Distribution check](#recheck-launch-settings-after-deployment) requires the current revision and all holds in one read. Exercise a switch changed after publication and a reset revision. |
   | `20261229012000` | [Optional email changes](OPTIONAL_EMAIL_WITHDRAWAL.md) turn off saved topics before closing remaining grants. Check simultaneous opt-out and address change, plus a signed event after day 90 while the link is still valid. |
   | `20261230020000` | Verify [statement text checks](STATEMENT_TEXT.md) on fictional files, including omission, preview, save and comparison. Check older writes fail atomically and previous entries can be corrected, hidden and restored. |
   | `20261230030000` | Verify [ledger label comparisons](LEDGER_LABELS.md) with separate households and competing edits. Check that the updated client sends names in request bodies and that stale edits cannot overwrite a later choice. |

   Require `20261230030000` and a cleared deployment revision before
   deploying workers. The [publication checks](../scripts/release/launch-scope.mjs)
   test the closed settings after schema verification and in the final
   revision write. Web and store checks also require Auth signup and
   anonymous access disabled, email sign-in enabled, auto-confirm off and
   explicit closed replies from both public status functions. Check the authenticated transaction read, hide
   and Undo operations and the purchase-only APIs for installed clients.
   Confirm that private receipt metadata stays inaccessible. Check that an imported refund and a
   later bank posting can be compared, then hide the extra entry and
   undo it. Confirm that a competing payment prevents the match. Change
   sharing in a second session and check that the original confirmation
   and Undo both stop.
   In the local ledger integration check, hold a
   cancellation update open while another client saves a reviewed final
   charge. Confirm the stale save leaves neither a bill nor a receipt.
   Discard a successful reply and verify the saved one-time bill from a
   second client for the owner. Confirm the original request can be
   replayed exactly and direct receipt access remains denied.
   With fictional data, verify that an Apple Card file
   needs an owned USD credit card and a fresh review after a visibility
   change. Replay a saved request against a manual card and a linked card.
   Each payment should appear once and balances should stay unchanged.
   Verify that an unpaired payment contributes no income and a credit
   reduces spending. A refund with the description PAYMENT must stay
   separate from a bank payment for the same amount.
   Check a purchase made on Friday that clears the following week.
   Test a matching manual entry, a linked authorization and a pending
   hold. A single row can explain only one occurrence. Changing the
   original transaction date must invalidate a saved request.
   Check that the [service consent probe](../scripts/release/service-consent.mjs)
   rejects stale function bodies, extra grants and changes to event timing.
   Verify that the owner can read an interrupted bill request and that
   omitted staff action results default to null. Confirm a fictional offer
   on either side of midnight UTC and verify that the new local-date RPC
   retains the date chosen by the owner. Replay the same outcome through
   the UTC compatibility function and check for one history entry.
   Check the funding verification
   function used by the savings approval as well as the approval itself.
   Leave concierge intake and live transfers disabled during release checks.

   With synthetic receipts, drop a successful upload reply and retry
   the same request. Confirm a single file. Remove it and replay that request.
   Only a confirmed removal can return `receipt_upload_retired`. An unrelated
   file or a live legacy reservation must never authorize a new request.

   The search migration uses PostgreSQL 17's built-in `pg_c_utf8`
   collation. Confirm that a single accented word matches the same letters
   stored with a combining accent. Test a reference containing a digit,
   a percent sign and an underscore in Activity and in a saved search.
   Check the stored matcher body and execution privileges with
   the [release probe](../scripts/deploy-backend.mjs). The probe also
   checks the reviewed statement function body, security settings and
   permissions. Confirm a previous OFX receipt survives the upgrade. Preview
   two manual QFX charges against one nearby posting before upgrading. A
   stale approval must require another preview and leave all rows intact.
   Replay a saved receipt and check that its rows are counted only once.
   For two equal charges at different merchants, test a same-day amount
   match plus a next-day payee match. Both should need review when two
   postings can cover them without weakening the same-day match.

   Use synthetic responses to reject a cached and a real-time balance read
   separately. Verify the owner sees a balance warning and Family sees
   only the general warning. Apply a successful transaction delta, then an
   incomplete balance response. Neither can clear a balance warning.
   A full current response clears only its own endpoint. Verify a pending
   setup and a rejected reconnect, then revoke consent before a delayed
   provider error arrives. Keep the revoked state until verified repair.

   Delay a cached or paid rejection across a transaction-only commit.
   It should still appear for the owner. Repeat after a newer observation,
   verified consent repair, and an already applied result. The old rejection
   must have no effect. Confirm a consent repair leaves the paid cooldown
   intact. Retry a denied initial setup with a complete account list and
   pending transaction history. Only the setup warning should clear. For
   a new account referenced by incoming activity, reject account discovery
   and check that the cursor stays unchanged and no paid call follows.
   An older cached response must leave the new discovery warning intact.
   A concurrent paid response can still update the accounts it covers.
   Start a balance refresh on the preceding schema. Apply the migration
   before returning an in-currency observation and check its dated receipt.

   In Activity, search for two words from a single purchase’s description
   and memo in reverse order. Repeat with a saved search. Use separate
   allocations and another member’s private purchase as negative controls.
   Check a reference with punctuation and a search containing accented
   letters on the deployed database.

   Check ordinary, filtered and saved searches with equal dates and
   timestamps. Page a category filter and a saved search through two
   purchases with the same recorded timestamp. Have another member split
   the purchase after the cursor. Its allocations should appear once in
   the original purchase’s place. Only authenticated users may run the
   new reads. Previous functions must still accept their original cursors.

   On a private manual plan, leave a contribution due and attempt to
   change its amount, frequency and first date. Each edit must fail.
   Record or skip the oldest date and replay the request. Verify one
   decision, at most one addition and no transfer. Confirm that stopping
   the plan keeps its history. Check both the plan and goal release guards.

   Interrupt a private goal creation after commit. Check status under the
   original login, retry the same request and verify one goal. Try the
   wrong reader, household, assurance level and revision on a separate
   change. Confirm that a stale removal leaves the goal intact and that
   the current owner can remove the correct revision.

   Use two clients to submit the same amount from the same goal revision
   with distinct requests. Confirm a single increase and one history entry.
   Only the successful request should match the receipt, including after
   another client acknowledges it.
   Verify that neither the receipt list nor history exposes request keys.
   Check the activity and correction RPC permissions. A Family member must
   have no access to a private contribution. Race two owner sessions undoing
   the same reviewed entry. Confirm the balance and revision change once,
   the correction remains visible and the original request returns `MT410`.
   Confirm that a stale balance or revision cannot change the goal.
   Export the owner’s data and verify the original contribution amount
   and both timestamps in `savings_contributions`. Check budget totals
   and the repeat warning against active contributions only.
   For CSV, preview a bank charge whose posting date is outside the statement.
   A matching purchase date, signed amount and original description should
   put it in **Possible matches**. Submit the same separate purchase with
   and without a category from two clients. Confirm one insert. Repeat
   with the other client first. Both previews should then find an exact match.
   For a transaction edit, save a memo, close the editor and use Undo in
   Activity. Repeat while another session shares the account or changes
   membership. The stale write must fail with `40001` and leave the newer
   record intact. Verify that checking a lost response makes no write.
   For a bill payment, confirm that existing paid, moved and ignored
   occurrences survive the upgrade and heuristic matches still need review.
   Submit a reviewed match for a payment from the bill owner’s private
   account. Only the bill owner should be able to read the association.
   A reminder candidate prepared before the match should be excluded while
   the match is valid. Correct the ledger payment and confirm that the
   reminder is eligible again.
   For a subscription saved from an estimate, preview one eligible renewal
   and post a second exact debit. Both the stale and refreshed proofs must
   fail with `40001` while both debits qualify. Invalidate the second debit,
   confirm the first and replay the same request. Check one private receipt
   and unchanged ledger rows and balance across confirmation and replay.
   Rename the detected plan and verify its receipt survives. Change the
   price and move a historical occurrence. Its original due date must select
   the historical price, and the posting window must follow the moved date.
   Repeat manual payment selection with two eligible choices.
5. The job verifies the schema, checks that the temporary write hold is
   gone and confirms that the bill evidence guard is enabled. It also verifies
   the cleanup migration and service-only access to the completion function.
   The recording check requires the reviewed signature and its authenticated
   grant, with no earlier overload left available.
   The savings check requires both contribution migrations, the expected
   argument types and names for all four functions and one definition per
   name. The CSV check verifies the matching migration, both import signatures,
   argument names and caller permissions. Both imports must run with the
   caller’s privileges. Only the authenticated role among the three API roles
   may execute these six functions. The transaction gate also checks
   `transaction_edit_audience_stamp`, `read_reviewed_transaction_edit_snapshot`
   and `save_reviewed_transaction_edit`. Verify one signature per name,
   the expected arguments and search path, invoker rights on the read,
   definer rights on the other two functions and authenticated-only API
   access. The private bill payment gate checks the candidate, read,
   save and reminder RPCs, including their full result shapes and
   authenticated-only execution. It also checks that row security is enabled
   and API roles lack direct access to both private bill payment tables.
   The final charge gate verifies the definer RPC body, exact signature and
   authenticated grant. It also checks that the receipt table has the
   restrictive financial MFA policy for reads and writes, no other policies,
   no direct API grants and a single live charge per cancellation.
   The triggers that protect occurrence edits and retire invalid matches
   must be enabled. The job verifies the renewal function bodies and the
   permissions on their internal helpers. It also verifies private savings
   corrections and chronological Activity, including the split purchase
   time field.
   It checks the SimpleFIN storage permissions, household cleanup triggers
   and service-only connection RPC. The posting check verifies the private
   tables, service-only preview, authenticated import and retirement of
   the old SimpleFIN path. It also checks the authenticated receipt lookup
   and destination permissions. It verifies the private credit journal
   and its authenticated review date functions. The statement gate checks
   the caller-rights import RPC and its reader-scoped receipt storage.
   The authorization gate checks receipt storage, worker permissions,
   retirement fences and the guards for unresolved exchanges.
   The Sandbox savings queue check verifies the new paged RPC and the
   legacy queue RPC, their function bodies and service-role-only access.
   A missing or failed check stops the job before worker promotion.
   It deploys the new Edge Functions and checks the version on the
   client endpoints and Plaid webhook via regional OPTIONS requests. Email
   feedback and native dispatch require their own
   [provider checks](roadmap/P11-notifications.md) before enablement. Only
   after every region passes does the job record the full Git SHA in
   `mintea_deploy.backend`. Clients can read the version RPC. The deployment
   record stays outside the public API.
6. After `vercel pull --environment=production` and `vercel build --prod`,
   GitHub verifies the compiled artifact before checking backend readiness.

   ```sh
   node scripts/check-client-export.mjs production-web .vercel/output/static --vercel-env
   ```

   The verifier parses `.vercel/.env.production.local` as data and uses only
   allowlisted public build settings. It reports conflicting settings by name
   and keeps their values and unrelated secrets out of the output. It checks
   the configured website and web return origins in the compiled client. For
   Home, Help, Privacy and Delete account, it verifies canonical URLs, linked
   assets and contact details. The official site requires the approved custom
   domain, publisher and support mailbox. These must agree with the
   [reviewed release identity](STORE_SUBMISSION.md#verify-the-upload-file).
   A separate personal deployment can omit both contact settings.
   The verifier rejects stale or duplicate contact sections. It also
   requires the startup scripts to identify the intended site mode. A
   leftover file or a route downloaded later cannot satisfy that check.
   It checks the exact Apple association when the iOS bank return is enabled and rejects a leftover
   association when it is disabled. The Vercel build also runs the verifier
   with its own build environment. Hosted redirects, headers and association
   delivery require separate checks. [Export verification](../scripts/check-client-export.mjs)

   The readiness probe checks the anonymous version RPC before and after
   all 20 Edge preflights. The push scheduler and email feedback handler
   return the release header on an empty response without reading credentials,
   processing an event or sending anything. Each result must equal
   `20261230030000@<full commit SHA>` for the exact build.
   A bare schema version, a different commit or a maintenance response
   cannot promote a client. The final read verifies [current launch
   settings](#recheck-launch-settings-after-deployment) on that same revision.
   It performs no bank operation and returns no household data.
   An early Git build can wait
   for the backend. It stops accepting results after 35 minutes, including
   request time.
   A failed probe leaves the last production web version in place. [Readiness probe](../scripts/verify-production-readiness.mjs)

### Verify the published web revision

Before upload, CI records the executing scripts, baseline stylesheets and
SHA-256 digests for the public pages, sign-in and recovery routes, Family
invitation, bank callbacks and deletion review. It also records a digest of
each public page’s metadata, links and content available without JavaScript,
including any configured publisher contact. After the promotion attempt, a
separate step compares both production hosts with that manifest. It allows
up to three probes with five seconds between attempts and has a
two-minute limit. The check runs even if the Vercel command fails after the
attempt starts. It keeps checking the attempted revision if main advances.
A newer commit on main alone gives no evidence of what either host serves.

To check independently, use a checkout with the project dependencies installed.
Set `APPROVED_REVISION` to the full Git SHA shared by the backend and both web hosts.

```sh
node scripts/check-client-export.mjs production-web-revision "$APPROVED_REVISION"
```

The check reads the pages anonymously on `mintea-ai.app` and
`mintea-seven.vercel.app`. Each page must serve the selected revision directly.
Sign-in, recovery, Family and bank return paths require `Cache-Control: no-store`
and `Referrer-Policy: no-referrer`. The probe requests Home with each of
`code`, `error`, `error_code`, `error_description`, `access_token`, `refresh_token`,
`provider_token` and `provider_refresh_token` separately. It uses fictional query values
and checks the same privacy headers. Without a build manifest, each return
must match the public metadata and fallback content at the bare Home URL
on that host. The standalone command checks the
scripts against their declared integrity values and confirms the stylesheets load.
CI also compares the script and stylesheet paths, full file digests and
public page content with the verified build. The production export and the
responses on both published hosts must match the pinned SHA-256 of each
fully decoded landing WebP. The standalone check enforces the same pins
without a prebuilt manifest. If either host fails the check, inspect both
aliases and the live backend revision before retrying. User sessions, email
delivery and bank connections require separate verification.

Verify the source images from a trusted checkout with libwebp's `dwebp` on
`PATH` (the `webp` package on Ubuntu or Homebrew).

```sh
node scripts/landing-webp.mjs
```

When replacing an image, give it a new versioned filename so previously
cached URLs keep serving the same bytes. Update the component and the path in
[landing-webp.mjs](../scripts/landing-webp.mjs), then run the command below.
It prints the new SHA-256 pins after fully decoding both source files. Update
the pins and the release test fixture paths in the same reviewed change, then
run verification again.

```sh
node scripts/landing-webp.mjs --print
```

## Rehearsal and verification

The rehearsal at `7c6da51e` used a schema with 269 migrations on a clean database.
The encrypted restore test recovered a fictional 22-record Family installation
in a separate cluster and upgraded it to 272 records. All 35 PostgreSQL
and PostgREST ledger checks passed. Two clients tried to save the same
SimpleFIN posting to different destinations. One import committed and
its original request recovered the result after a lost reply. A concurrent
receipt check waited for the save and confirmed its original row count.
A different session or changed destination visibility withheld the result.
The destination-lock test expired the session while an account update
was in flight. The blocked preview and exact replay both refused to return
data. A retry with the valid test session left just one saved purchase.
Other cases include provider approval expiring under lock,
a final charge checked and renamed in another session, rejected recurring
or pre-cancellation edits, a stale duplicate check and concurrent attempts to undo one scheduled
deposit after a lost reply. The deletion suite verified six scenarios.
These checks leave the hosted database unchanged.

The December 26 [hosted preflight](https://github.com/z26zheng/Mintea/actions/runs/51977580727)
found 22 migration records through `20260809000600`, including the three
historical Family versions. No completed managed backup was reported.
A separate [main run](https://github.com/z26zheng/Mintea/actions/runs/51940143148)
also completed read-only checks. [The next main check](https://github.com/z26zheng/Mintea/actions/runs/51962912982)
confirmed that the upgrade remains deferred. Follow the
[owner decision procedure](#start-the-initial-upgrade) before starting the upgrade.
The [main check at 746ff0d2](https://github.com/z26zheng/Mintea/actions/runs/51977552826)
also deferred the rollout. Both production hosts served the previous
home page to signed-out Chrome at the help, privacy and deletion paths.
Require the [public route checks](STORE_SUBMISSION.md#public-urls)
on both hosts after the deployment.

On December 26 a disposable PostgreSQL 17.12 instance with the 22-record
Family preview history passed the dry run and a full push using Supabase
CLI 2.111.0. The dry run skipped the three historical files. The push added
240 records and left the original versions, names and stored statements
intact. The 262-record database passed the release checks, the private
archive checks and the shared balance read and owner-only write checks.
A separate canonical installation reached 259 records. These local checks
do not establish a hosted recovery point or deployment.

The 258-migration rehearsal on PostgreSQL 17.12 and PostgREST 16.8
preserved row fingerprints and cent totals through both upgrade steps.
The first step took 19 migrations to 209 with six accounts, 300 transactions
and 2,706 observations. After adding a synthetic fixture, the second step
retained seven accounts, 303 transactions and 2,708 observations. All 25
schema checks and 29 ledger checks passed. Of 61 gateway scenarios, 60 passed
immediately. The receipt scenario passed after the fixture checked the new
409 code and confirmed that a deleted upload could not be recreated. Storage,
identity and provider responses were simulated. Verify the hosted recovery
point and production settings separately.

The [December 25 upgrade](PRODUCT_REVIEW.md#current-release-candidate)
at `b0ab4a33` moved a populated PostgreSQL 17 database from 19 to 252
migrations. It reached contract `20261225231000` with seven accounts,
303 transactions and 2,708 observations. All 61 API scenarios and 26
ledger checks passed. The release check rejected 39 changes to statement
imports, including lost transaction dates and payment hold evidence.
All services used local fixtures.

The earlier December 25 [combined rehearsal](PRODUCT_REVIEW.md#current-release-candidate)
at `594b6e55` upgraded from 19 to 251 migrations and reached contract
`20261225213500`. All 61 API scenarios and 25 ledger checks passed.
The release probe rejected 11 changes to Activity search, 26 to statement
imports, 86 to move recovery and 27 to concierge and savings consent.
The 21 authenticated bank callback checks included legacy, opted-out
and opted-in iOS requests. The rehearsal used fictional data and
simulated providers. The hosted deployment still needs the same release
checks before any client can be promoted.

In an earlier December 25 PostgreSQL 17 and PostgREST upgrade,
`49751662` reached contract `20261225164000` after 244 migrations. It
preserved seven accounts, 303 transactions and 2,708 observations. All 61
API scenarios and 17 local ledger checks passed, including rejected
ambiguous confirmations, private receipt reads and exact replay of a
detected renewal match. The release gate rejected 37 changes to bill
payment checks, 46 to purchase move recovery, 26 to the statement contract
and 58 to balance coverage. WebKit confirmed exactly one detected renewal
in its posting month, then removed the match. The ledger and provider state
stayed unchanged. [Candidate verification record](PRODUCT_REVIEW.md#current-release-candidate)

The latest read-only production check at `58b5574c` returned HTTP 404 for
`mintea_release_version` and for the OPTIONS probes to `simplefin-connect`,
`savings-transfer-worker`, `transaction-receipt` and `credit-report`.
Eleven other workers responded without the required revision. No deployment
took place. Keep publication blocked until the exact database contract,
worker revision and public page checks pass. [Public page gates](STORE_SUBMISSION.md#publisher-setup-and-remaining-gates)

On December 25, the local PostgreSQL 17 upgrade at `d986bac6` reached
`20261225161000` through checkpoints 239 to 243. Seven accounts,
303 transactions and 2,708 observations survived. All 61 API scenarios
passed. The guard rejected 58 changes to the balance coverage contract,
44 to purchase move recovery and 26 to the statement contract, including reinstating the
previous matcher while keeping the current revision.

The read-only production check for that revision returned HTTP 404 for
`mintea_release_version` and for the OPTIONS probes to `credit-report`,
`transaction-receipt`, `simplefin-connect` and `savings-transfer-worker`.
Eleven other workers returned HTTP 200 without the expected release
revision. Keep publication blocked until the database, workers and
[public pages](STORE_SUBMISSION.md#publisher-setup-and-remaining-gates)
pass on the intended release. Repeat the checks after the worker drain
and cutover. No provider action is needed for these probes.

The earlier populated PostgreSQL 17 rehearsal for `76e12f62` reached 234 migrations
through `20261225080000`. It retained seven accounts, 303 transactions,
2,708 balance observations and the sum of balances. All 61 local API
scenarios passed, along with simulated credit, bills, savings, SimpleFIN
and bank callback checks. All 101 altered configurations were rejected.
At `1fa200ca`, the local rehearsal advanced the same populated fixture
through migrations 19, 209, 234 and 235. The last upgrade preserved those
counts. It held the open legacy receipt for reconciliation. All 61 local
API scenarios and 15 authenticated callbacks passed. The release checks
also rejected 48 changes to the Plaid authorization contract. The exercise
used a simulated provider. Repeat the cutover checks below on the exact
release commit and verify the hosted worker drain, redirects, approved
provider access and signed devices separately.
[Candidate verification record](PRODUCT_REVIEW.md#current-release-candidate)

Web builds check the stylesheets linked from the exported HTML. If the
layout utilities are missing, repeat the export with a clean Metro cache.
Treat literal `@tailwind` directives in the shipped CSS as a build failure.
Verify a phone and desktop layout before promotion.

### Partial balance refreshes

- With fictional provider responses and a test policy that would grant
  a live Production claim, refresh one connection and then all connections.
  Verify cached observations, the balance freshness notice and zero paid
  claims. Repeat after reconnecting without the transaction-only flag.
  Require consent verification and transaction sync alone. Exercise
  live results with Sandbox or the isolated helper tests below.
- In a disposable household, prepare four active linked accounts and one
  archived account. Return a zero balance in the right currency, a missing
  amount, a wrong currency and one omitted row. Require one observation
  out of four eligible accounts. Check that only the zero received a new
  dated balance. A response with no usable balance must leave the prior
  real-time refresh date alone.
- Start a cached refresh before account discovery reports a balance
  restriction. Return the earlier complete cached response and verify
  the restriction remains. A later complete cached response can clear
  it. Verify a simultaneous paid response can still settle, the cooldown
  remains intact and an upgrade preserves a valid in-flight claim.
- Start with a Production connection that has only a saved real-time
  denial. Check that both connection readers and the operator report use
  cached coverage. Record a cached denial and retry with missing or
  mismatched amounts. A complete cached retry for another connection
  leaves the warning visible. A complete retry for the affected connection
  clears its warning and keeps the cached freshness notice.
- Change the account list and replay the same service request. Require
  the original counts. Verify an older receipt still returns an unknown
  expected count and a cached webhook keeps its previous response.
  Begin disconnecting an Item and confirm the stale write fails.
- Check the stored functions, grants, count constraint and write path
  against the [release check](../scripts/release/balance-coverage.mjs).
  Only the service role can invoke the real-time write. Test Accounts and
  Settings with a partial result, a retry during the hourly limit and a
  later full result. Confirm the warning survives the skipped refresh.

### Dated balance export checks

- With more than 1,000 readings, compare the downloaded file with every
  stored date. Include exact cents beyond JavaScript's safe integer range,
  a debt overpayment and an investment whose recorded currency is missing.
  The CSV must leave that currency blank even if a portfolio label exists.
- Change a historical amount between the initial read and the final
  check. Require a refresh even if the date count and account revision
  stayed the same. Repeat after access changes and while hiding the page.
- Verify the reader's permissions and row policies, the currency trigger
  and the exact SQL for `verify_balance_history_export`. The final check
  reads every date and the current account in one statement.

### Saved bank authorization checks

Use a disposable populated database and a simulated Plaid provider. Run
these checks on the exact candidate.

- Start with a published database before the authorization fence. Check
  the four-worker drain and interrupt it after the revision is cleared.
  On a new approved retry, verify that all eleven original handlers enter
  maintenance in every region before the 420-second wait starts. Repeat
  with the fence already applied and the revision still missing. After
  publication, a fenced installation can proceed without another drain.
- Upgrade with an open legacy receipt and two closed attempts. Use one
  without a known provider Item and one that conflicted with an existing
  Item. Both old close times must be retained for review. Check that the
  conflict cannot release a credential or interrupt the existing account.
  Waiting 24 hours must leave unresolved work blocking account deletion
  and affected Family transitions.
- Check the independent provider removal record before treating a legacy
  closure as settled. Match the provider Item, owner, household and
  environment. A recorded Item ID alone cannot establish removal. Keep
  successful attachments intact.
- Verify that an operator cannot reserve removal of an attachable grant.
  Delete or expire the original session, replace the membership or remove
  write access. With verified evidence, reserve cleanup once. Check that a
  later attachment fails and that the hold remains until confirmed removal.
  Losing MFA assurance alone must keep the credential protected. Exercise a
  local Item retirement and a late provider reply. Neither proves revocation.
- Stage a single eligible grant. Check status and the saved connection list
  before opening the preview. Change the login, household, membership, Plaid
  environment, writable role or required MFA assurance before confirming.
  Verify that each stale scope blocks attachment. Also test a changed saved
  connection list, a competing attempt, an expired preview and a grant
  older than 24 hours.
- Discard a successful **Finish saved authorization** reply. Use **Check
  bank connections** to find exactly one saved Item. Verify that confirmation
  never calls Plaid again or imports accounts. Use **Refresh banks** and
  verify that it imports accounts and activity for that Item.
- Verify the cold and expired web return with the scoped status check. Only
  a current `none` result should enable plain `/import`. Exercise pending,
  uncertain, legacy and unavailable results. Check that the return ignores
  replies after a change of login, household or Link attempt.
  [PR #126](https://github.com/z26zheng/Mintea/pull/126)

### Earlier rehearsals

On December 24, a local PostgreSQL 17 rehearsal upgraded a populated
database from 19 to 209 migrations. After adding test records, the upgrade
from 209 to 224 preserved seven accounts, 303 transactions, 2,708 balance
observations and the sum of account balances. All 61 local API scenarios
passed through PostgREST at contract `20261224040000`.

A second populated run upgraded from 209 to 225 migrations with the same
counts and balance sum. All 61 scenarios passed at `20261224050000` after
the core client started fetching the reviewed audience for bank edits
and category suggestions. Simulated credit, assisted bill and savings
workflows also passed. The separate ledger fixture held Undo behind a
concurrent change from private to Family. The old private description and
memo stayed out of the shared account.

A third populated run reached 226 migrations and `20261224060000` with the
same counts and balance sum. The local ledger tests also discarded a
successful correction reply and raced two owner sessions. The recorded
balance changed once, and a later deposit of the same amount remained
independent.
A fourth populated run reached 227 migrations and `20261224070000`.
All 61 API scenarios passed with seven accounts, 303 transactions,
2,708 observations and an unchanged sum of balances. Fifteen deliberate
changes to grants, restrictive policies and triggers each closed the
private bill payment check. Each change was rolled back locally.
The next populated run reached 228 migrations and `20261224080000`.
The counts and balance sum matched again. Changing the execution rights,
search path, volatility, name or security mode of either new function
blocked release in all 16 local checks.

The 229-migration run reached `20261224090000` with the same counts and
balance sum. All 61 API scenarios passed, as did the simulated credit,
bills and savings flows. Extending those 16 checks to the split time
field blocked all 24 changes. Check the exact hosted revision and
reminder worker separately.
[December 24 results](PRODUCT_REVIEW.md#everyday-checks-december-24)

In the previous rehearsal, all 61 local API scenarios passed on a fresh PostgreSQL 17 and PostgREST
installation with 221 migrations through contract `20261223033000`.
A separate populated upgrade from 209 to 221 preserved rows, revisions,
capture receipts, and each reader’s access. It confirmed that older clients
can still save and replay private activity. New unreviewed Family entries
returned HTTP 400 with `22023`. Stale reviewed transfers returned `MT409`.
The rejected requests left the ledger and receipts intact.
[Local database results](PRODUCT_REVIEW.md#local-database-checks-december-23)

The local out-of-order checks for `20261222154500`, `20261223014000`, and
`20261223015000` each returned `P0001` and rolled back. Migration history,
the backend contract, the recorded revision, and the RPC definition stayed
intact. See the
[guide to running the focused database checks](../CONTRIBUTING.md#optional-local-account-deletion-check).
Hosted deployment and worker verification remain separate release gates.

The local PostgreSQL 17 upgrade from 215 to 216 retained all 30 accounts,
343 transactions and seven memberships. It preserved the earlier ledger
function and its grants. A fresh installation at `20261223013000` passed all
61 API scenarios. Additional PostgREST checks covered currency filtering
before pagination, reader isolation, saved definitions, archive output and
legacy callers. [Observed results](PRODUCT_REVIEW.md#amount-search-and-upgrade-checks-december-23)

The populated upgrade from migration 214 to 215 kept all 24 accounts,
336 transactions and seven memberships. A separate clean installation at
`20261222161000` passed 61 local API scenarios on PostgreSQL 17.
[Card and transfer results](PRODUCT_REVIEW.md#everyday-account-and-activity-checks-december-23)

An earlier PostgreSQL 17 run reached contract `20261222154000` with 212
migrations, 302 transactions and seven accounts. All 61 local API scenarios
passed. [Deletion review checks](PRODUCT_REVIEW.md#account-deletion-december-23)
exercised interrupted confirmation, changes to the household and retention
of another reader’s subscriptions.

The everyday controls build extended the populated PostgreSQL 17 environment
to 193 migrations. The first Undo cutover kept all nine accounts, 303 transactions
and seven memberships. After adding test accounts, the 194th migration
kept 14 accounts, 304 transactions and seven memberships. The upgrades to
197 and 199 migrations retained the same counts. The new review returned
the original account ID to a second session belonging to the owner. PostgREST
rejected another household’s requests and
an unrelated removal ID. Two simultaneous sends and two Undo requests
restored one original private entry. The release tests also check that a
previous service version with a matching Git SHA cannot promote the client.

Before the bill guard was added, the recording upgrade kept all 16
accounts, 306 transactions and seven memberships intact. After the upgrade
the original login could confirm a new recording through PostgREST. An
independent login for the same owner, an unrelated household, an unknown
request and a receipt aged by 25 hours all returned no confirmation.
Retrying the exact request kept one live transaction.

For the bill guard an isolated PostgreSQL 17 database advanced from
199 to 200 migrations and then to 202. The bill guard preserved the two
accounts and payment and cleared the earlier build revision. Two sessions
competed for the same payment. A bill that finished first blocked the move.
A move that finished first prevented the bill from attaching the payment
to the old account. Both operations finished without a deadlock. The second
upgrade kept the moved payment intact. Applying the guard to the larger
fixture also retained all 16 accounts, 310 transactions and seven memberships.

The two balance migrations brought both isolated databases to 204. The
larger fixture retained 16 accounts, 312 entries and seven memberships.
The bill guard fixture retained two accounts and one payment. With PostgREST,
two concurrent confirmations of $5,841.75 produced one observation. A second
reader, an older revision and changes to the amount, currency or reporting
day all failed. A competing $5,900 observation required fresh review.
Re-confirming after review left the account revision, earlier dates and
ledger intact.

The initial compatibility rehearsal used PostgreSQL 17 and Supabase CLI 2.111.0. A
two-person fixture with six accounts and 11 transactions moved from the
19 original migrations to 179. The rehearsal counted 22 guarded tables and
verified `PT503` on representative signed-in and service writes. The guard
survived an interruption before the compatibility cutover. The deployment
stopped before updating workers both with the guard active and at each
incomplete contract after its removal (`20261221047000`, `20261221048000`,
`20261221049000`, `20261221050000`, `20261221051000`, `20261221052000`,
`20261221053000`, `20261221054000`, `20261221055000` and `20261221056000`).
Applying the transfer-removal migration and retrying preserved the records.
The rehearsal used simulated worker deployment and regional checks. It also
verified that a failed subsequent rollout cleared the prior SHA and that a
retry published the new SHA.

A second isolated PostgreSQL 17 rehearsal upgraded the original 19 migrations
to all 191 with six fictional accounts and 299 transactions. The local
PostgREST and Edge setup ran 61 existing scenarios with test identities and
simulated providers. Service exercises confirmed all of the following.

- Credit required current consent, rejected a bad code and a duplicate pull,
  and held account deletion until the temporary connection was removed.
- Savings required explicit authorization. A simulated $25 occurrence settled
  exactly once across repeated worker runs. Revoking future dates kept the
  deletion hold on the pending occurrence. The ledger stayed unchanged.
- A new staff shift displaced an older session. Cancellation steps and a
  negotiation quote stayed private to the owner. Withdrawal removed the
  assignment without changing the tracked amount or cancellation date.

These exercises used local authentication, storage and external-service
substitutes. They do not verify hosted Auth, provider contracts, real SMS,
funds movement or external operator access.

For a web upgrade, keep one older signed-in page open during the local
rehearsal. Withhold the previous sign-in bundle once. Confirm an exit in
Profile and check that the browser loads a fresh sign-in page once. Test
Back and a second tab before entering any credentials. A failed download
during an edit must leave a manual recovery option. The loopback exercise
matched the sign-out path. The deployed CDN still needs this check.

In production, check the public version and regional headers against the
approved main commit after deployment. Use the demo for public UI checks.
Run write tests, account removal, import and recovery in disposable local
households. Avoid sending email, bank requests or notifications to real
households during verification.

## Services and mobile release gates

Keep the production launch usable with every optional service off. Successful
OPTIONS requests establish the worker revision. Verify provider credentials,
scheduled operations and enabled services separately.

- [Credit center](CREDIT_CENTER.md) and [automated savings](AUTOMATED_SAVINGS.md)
  ship with provider tests disabled. Before enabling them, verify test users,
  configuration, worker monitoring and staff coverage for cleanup and
  reconciliation. Keep service credentials and test phones out of the client.
- [Concierge](ASSISTED_BILLS.md) starts with no approved staff or providers.
  Verify private support, staff MFA, regional provider procedures, assignment
  expiry and withdrawal before enabling intake. Self-service guides and
  templates work independently.
- Verify account deletion with a disposable identity in the isolated rehearsal.
  Check the public help, privacy and deletion pages signed out. Then verify
  the private review after authentication without confirming permanent deletion
  on a real account. Check the package and declarations against
  [store build verification](STORE_BUILDS.md) and the
  [submission checklist](STORE_SUBMISSION.md).
  On a signed native build, also rehearse deletion with a cold profile cache
  and a legacy device plan. A new deletion records the household in secure
  device storage before confirmation so an Auth-only retry can clear that
  legacy plan. An older interrupted request whose profile is already gone
  may lack the identifier needed to locate its legacy plan on that device.

### Reviewed statements and SimpleFIN

- With SimpleFIN disabled, verify free CSV, OFX, QFX, QBO and CAMT.053 imports on web and
  signed devices using fictional statements. For OFX, QFX and QBO, check that
  posting dates, signed amounts and currency survive the preview and that the
  selected bank or card account has the right type and currency. Reject
  investment, pending, correction and multi-account files. Review possible
  duplicates and deferred bank matches before approval. [Import checks](roadmap/P8-connectivity.md#review-a-bank-statement)
- Open an unsupported account and select a mismatched QBO. The account
  suggestion must disappear. Repeat with a compatible file, choose the
  account explicitly and save it. Open the same file as OFX and verify
  the exact match. For a detailed Rocket Money export, remove the
  institution from one row. Only the complete row can enter the preview.
- For CAMT.053, use one complete UTF-8 file for each supported version.
  Verify a matching bank account, private and shared readers, and a
  second preview of the same file. Check separate purchases at the
  same merchant on the same day. A similar posting can be reviewed
  while a pending hold must wait. Try a mismatched count and an
  inconsistent opening and closing booked balance.
- Discard a successful import reply. Check the receipt without a second write
  and verify only the remaining rows can be imported after another review.
  Change the destination currency or sharing between preview and save and
  confirm fresh review is required. Check that another reader cannot recover
  the receipt, balances stay intact and Activity shows only approved rows.
  The app reads the source file locally and sends transaction data for review.
  Receipts keep Mintea request evidence and line numbers without source files
  or bank identifiers. [Statement migration](../supabase/migrations/20261224120000_bind_reviewed_bank_statement_imports.sql)

#### SimpleFIN rollout and rollback

SimpleFIN bills its existing subscribers separately. Mintea file imports are
free. Keep provider credentials and the access policy in the Edge secret store.
The [database activity switch](SIMPLEFIN_ACTIVITY.md) starts closed. Keep
it closed while verifying the worker settings below. Enable it only after
checking the deployed revision and approving the intended reader scope.

Native setup and preview also require `MINTEA_NATIVE_SIMPLEFIN=true` in
the target build after platform review. Leave it unset or `false` for the
default management-only experience. Inspect both signed packages with the
matching build setting. This switch changes the native interface. It grants
no server permissions and leaves web access unchanged. To stop new claims
and previews on installed builds, pause access at the server. Verify status
and removal for existing owners. [Package checks](STORE_BUILDS.md)

| Intended access | `MINTEA_SIMPLEFIN_ENABLED` | `MINTEA_SIMPLEFIN_SCOPE` | `MINTEA_SIMPLEFIN_TESTER_ID` |
| --- | --- | --- | --- |
| Off by default or during a pause | `false` or unset | Retain current setting | Retain current setting |
| Approved pilot | `true` | `pilot` or unset | Approved Mintea user UUID |
| Approved access for all eligible readers | `true` | `all` | Unset or empty |

An empty tester ID closes pilot access. An unknown scope, an unusable
encryption key, or `all` with a nonempty tester ID blocks setup and preview.
The signed-in connection owner can still check and forget saved access after
session and financial verification. Other household members cannot read or
remove that connection. The app receives the availability result without the
server settings or tester ID.

Set `MINTEA_SIMPLEFIN_ENCRYPTION_KEY` to 32 random bytes encoded as standard
base64 with padding. Keep an existing key through releases, pauses and
rollbacks. The saved credential is bound to the reader, household and
connection. Plan provider revocation and reconnection before replacing the key.
[Edge settings](../supabase/.env.example) · [Rollout gate](../supabase/functions/simplefin-connect/run.ts) · [Credential storage](../supabase/functions/simplefin-connect/vault.ts)

1. Check existing settings before upgrading. An enabled older worker with a
   usable key and an unset tester ID permits all eligible readers. For already
   approved broad access, set `MINTEA_SIMPLEFIN_SCOPE=all` before upgrading to
   preserve it. Where broad access lacks approval, disable SimpleFIN with
   `MINTEA_SIMPLEFIN_ENABLED=false` or configure the approved tester UUID
   before upgrading. An existing pilot with a valid tester ID can keep its settings.
2. To change access after the upgrade, close the database switch first.
   Set `MINTEA_SIMPLEFIN_ENABLED=false` and verify the pause and updated worker
   revision before changing scope or clearing a tester ID. Set the approved
   scope and tester. Enable the worker, then reopen the database switch and
   run the access checks below. Coordinate store approval before broad access.
3. For rollback, close the database switch and turn
   `MINTEA_SIMPLEFIN_ENABLED` off before restoring an older
   worker. Keep the encryption key and stored connections. If restoring a
   pilot, set the approved tester UUID and verify the active worker before
   enabling it. An older worker ignores `MINTEA_SIMPLEFIN_SCOPE`.

Pausing only the Edge worker leaves outstanding reviews usable. A committed
database pause blocks a new import even with an issued review. A save that
already holds the lock can finish before the pause commits. Its receipt and
exact replay remain available. Owners can still check and forget connections.
Require a fresh read and review after reopening. Keep prior imports intact.

#### SimpleFIN operator checks

- In one preview, submit an import and lose the reply. Select a different
  source and reuse the same destination. Verify that the extra confirmation
  is required and that closing the preview clears that mapping.

Use a simulated Bridge, fictional statements and disposable Mintea readers.
Keep setup tokens, access credentials, tester IDs and financial details out of
logs, screenshots and PRs. An OPTIONS check verifies the worker revision. Use
signed-in requests to check access and recovery.

- Verify that disabled, missing-tester pilot, and conflicting configurations
  block setup and preview. Confirm an approved pilot can use both and a second
  eligible reader cannot. In a synthetic `all` rehearsal, check both eligible
  readers and confirm their saved connections are independent. Use a separate
  saved connection to check and forget access as its owner while disabled.
  Verify that checking and forgetting call no provider endpoint.
- In **Import → Open SimpleFIN**, verify that setup and preview wait for a
  successful account lookup. A verified empty list allows a read-only preview.
  Add the first account from the source card in its currency. Refresh the list
  during setup and drop the save reply. Verify that the same preview returns
  without another hourly read. A failed lookup must keep setup unavailable.
  To import, select a visible, active manual bank or credit card account the
  reader owns in the current household.
  The selected source and destination must share a supported currency. Try a
  linked account, another member’s shared account, and a currency mismatch.
  The reader can use **Choose statement file** for a compatible existing
  linked account. Check and Forget remain available to the verified connection
  owner when there are no eligible destinations.
- Claim one synthetic setup token. The app waits up to 15 seconds for each
  SimpleFIN request. The Edge worker has a separate 12-second provider
  deadline. Simulate a lost or delayed setup reply. Use **Check connection**
  before trying again. While setup is pending, wait a minute and check again.
  If it remains unconfirmed, revoke that authorization in SimpleFIN before
  creating a replacement token. An interrupted request can reach the server.
- Request a read-only preview for today and the prior 29 household reporting
  dates. Once reserved, a preview attempt uses the hourly refresh even if
  interrupted. Check the remaining wait after a lost reply. Verify pending
  activity and unsupported currencies are omitted and that an eligible account
  remains selectable in a mixed preview. Try a source with no posted rows, one
  with no matching currency and one exceeding 20,000 rows. Check that leaving
  Import, hiding the tab, backgrounding the app or changing reader or household
  clears preview data and ignores late replies.
- Confirm one source through statement review. Verify the selected destination
  again at save and ensure only the approved rows reach Activity, with the
  recorded account balance and balance history intact. Family members with
  access to a shared destination can see the saved rows. If the save reply is
  lost, check the same review for imported rows while it remains open.
- Interrupt a save by hiding the tab or backgrounding the app. Return
  to the open Import screen and choose **Check import receipt**. Verify
  the preview disappeared and the request returns only the original count,
  with no new import, balance change or provider call. Check while the save
  holds its lock, then release it. Confirm that another session, revoked
  membership, changed visibility or a hidden destination withholds the count.
  A missing receipt leaves the save uncertain. Check Activity before retrying.
  Closing Import, switching users or changing households must clear the
  in-memory request ID. Late replies must stay out of the next screen.
- Try another source’s review ID, a different session, a changed reporting
  timezone, an expired preview and the previous statement function.
  Each must reject a new SimpleFIN import. Refresh successfully and verify
  that the earlier preview no longer authorizes new rows.
- Save the same posting concurrently to two destinations. Verify a single
  entry, then edit, split or delete it and refresh. Verify the same source
  posting stays excluded. Change the provider posting time, amount, currency
  or displayed description with the same provider IDs. Confirm that the
  change is flagged and cannot be forced through as a new posting.
  In a fresh preview, change only the reporting time zone so an unchanged
  posting moves across midnight. Verify it remains an exact match and
  that the reviewed date cannot be replaced with the previous local date.
  For an earlier import without a receipt, check an adjacent-day payee
  against an unrelated charge for the same amount on the original date.
  The matching payee should be the possible duplicate.
- Open **Forget SimpleFIN connection** and try **Keep connection** before
  confirming **Forget connection**. Verify that confirmation removes saved
  access and preview references from Mintea and preserves imported rows
  and private posting receipts. Verify that ending the importing reader’s
  membership clears their receipts. After a lost reply, use
  **Check connection** to verify the result. Revoke provider access separately
  in SimpleFIN. [Privacy worksheet](store/privacy-worksheet.md)
- Before enabling SimpleFIN for a distributed build, verify provider terms,
  supported territories, payment treatment and privacy disclosures. Update
  store declarations and review notes for the exact enabled build and backend.
  [Store submission](STORE_SUBMISSION.md#optional-simplefin-bridge)

## Custom public domain

Public page metadata, new production Family invitations and product email
links default to `https://mintea-ai.app`. Keep
`https://mintea-seven.vercel.app` serving earlier links. Verify both hosts,
Supabase redirects, outbound mail and publisher content during rollout.

1. Attach the approved domain to the existing Vercel production project and
   verify DNS and TLS. Pin `EXPO_PUBLIC_MINTEA_SITE_URL` in Vercel Production
   and EAS to the same exact HTTPS origin without a path, port or query.
   For an independent deployment, pin its own published HTTPS origin. For a
   separate authorized web deployment on the same project, set
   `EXPO_PUBLIC_MINTEA_WEB_ORIGIN` to its exact HTTPS origin. This setting
   allows browser returns for that deployment. The published site setting
   still controls its canonical URLs. Canonical Mintea web releases require
   the approved `EXPO_PUBLIC_MINTEA_PUBLISHER_NAME` and
   `EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL` even before store submission. Use
   `https://mintea-ai.app` as the published site. Independent personal
   deployments and offline demos may omit both contact fields.
   Set `MINTEA_STORE_BUILD=1` in Vercel Production for the store release.
   Repeat the [signed-out page checks](PUBLIC_PRIVACY_RELEASE_CHECKS.md)
   on both hosts. Verify the Help link and a monitored reply before
   enabling public signup or sending email.
   Verify the organization's hosting terms before public distribution.
   [Web settings](../apps/mintea/.env.example) · [Prebuilt deploy](../.github/workflows/ci.yml)
2. In hosted Supabase, open **Authentication → URL Configuration** and set
   **Site URL** to the new origin after confirming the new redirects work.
   Use the [Auth return allowlist](#auth-return-allowlist) for the current
   builds. Keep the required callbacks on the previous approved origin
   while its sign-in and recovery links are still in use.
3. Pin the Edge `MINTEA_APP_URL` to the same approved origin for welcome,
   alerts and weekly review email links. Supabase Auth uses its own URL
   configuration. Keep the original Vercel host serving the app during the
   transition. Browser authentication attempts use PKCE storage on the
   initiating origin, so preserve callbacks on both origins while previously
   issued links are usable. [Email origin](../supabase/functions/_shared/emailOrigin.ts)
4. For store release, run `node scripts/check-client-export.mjs store-target`
   before building. Supply the approved custom HTTPS origin, publisher and
   support mailbox along with the production Supabase settings. After the
   web build, run `node scripts/check-client-export.mjs store-web apps/mintea/dist`
   with the exact build environment. The check compares the compiled app and
   all four public pages, including Home, with the configured website,
   publisher and email. It also rejects pages referencing stale entry files.
   After publishing, run
   `node scripts/check-client-export.mjs store-site --revision "$APPROVED_BACKEND_REVISION"`
   with the same public settings and the full revision shared by the
   website and backend. Append `--ios-bank-return` for an enabled iOS bank
   callback. This verifies each active script’s revision and SHA-256
   integrity and checks
   the deletion review and account returns, including the response privacy
   headers on the [return URLs](#auth-return-allowlist). It never exchanges
   a code or follows a redirect. [Store checks](STORE_SUBMISSION.md)
   Before updating public listings, verify `/`, `/help`, `/privacy` and
   `/delete-account` signed out on the new host. Check company contact details,
   canonical metadata and the social image. Use disposable identities to
   test signup confirmation, recovery, enabled provider sign-in, enabled
   email changes and earlier and newly issued Family invitations. Confirm
   welcome and alert link destinations with controlled messages before
   enabling delivery. [Vercel routes](../vercel.json) · [Public URLs](STORE_SUBMISSION.md#public-urls)

### Auth return allowlist

In Supabase **Authentication → URL Configuration**, allow the exact approved
return URLs the client submits. Supabase Auth matches additional redirect
globs against the submitted URL including its query and omitting its fragment.
Its matcher treats `.` and `/` as separators. Paste `[?]` as written to match
the literal query delimiter. The hosted dashboard rejects backslashes.
Each plain `?` inside the attempt pattern matches one character in the
generated UUID. Supabase Auth accepts the primary **Site URL**
by scheme, host and port before it checks additional rules. Its public
implementation also accepts loopback IPs and relaxes the port check for a
loopback Site URL. Use the app's exact loopback origin even there.
[Supabase redirect documentation](https://supabase.com/docs/guides/auth/redirect-urls) · [Auth URL matching](https://github.com/supabase/auth/blob/513f51435e080d9c41b2844ff1ed007a2b198192/internal/utilities/request.go#L94-L138) · [Auth glob compilation](https://github.com/supabase/auth/blob/513f51435e080d9c41b2844ff1ed007a2b198192/internal/conf/configuration.go#L1285-L1294)

The browser returns to the same origin that started the request. Mintea
accepts the published origin, the legacy Vercel origin or an exact explicitly
configured web origin. A loopback page can return to its own origin when the
Auth project also runs on loopback or the build explicitly allows that
loopback origin. Mintea rejects a request from any other origin before it
submits a return URL. Keep the PKCE completion in the initiating browser and
on its original origin during the transition. [Browser return policy](../apps/mintea/lib/siteUrl.js)

For each approved web origin, replace `https://mintea.example.com` with the exact
origin. The first three lines cover signup, confirmation resend and both
password reset flows. Use the last two lines only for enabled features.
For an authorized preview or loopback build, set `EXPO_PUBLIC_MINTEA_WEB_ORIGIN`
to that exact origin and use it in the same rules.

```text
https://mintea.example.com/auth/callback[?]flow=signup&attempt=mail.????????-????-4???-[89ab]???-????????????
https://mintea.example.com/reset-password[?]flow=recovery&attempt=mail.????????-????-4???-[89ab]???-????????????
https://mintea.example.com/reset-password[?]flow=recovery&attempt=signed-in.????????-????-4???-[89ab]???-????????????
https://mintea.example.com/auth/callback[?]flow=oauth&attempt=????????-????-4???-[89ab]???-????????????
https://mintea.example.com/auth/email-change
```

For signed Android and iOS builds, paste the native rules with two slashes
after `mintea:`. Supabase Dashboard rejects the three-slash forms for these
signup and recovery globs. Use the last two lines only for enabled features.

```text
mintea://auth/callback[?]flow=signup&attempt=mail.????????-????-4???-[89ab]???-????????????
mintea://reset-password[?]flow=recovery&attempt=mail.????????-????-4???-[89ab]???-????????????
mintea://reset-password[?]flow=recovery&attempt=signed-in.????????-????-4???-[89ab]???-????????????
mintea://auth/native-callback[?]flow=oauth&attempt=????????-????-4???-[89ab]???-????????????
mintea://auth/email-change
```

Save the entries and reload URL Configuration. Check that the literal
brackets, the dots in the attempt prefixes and the exact origin survived.
Verify a sample link from each enabled flow before retiring an older rule.
Install a build that sends these two-slash redirects before requesting a test
email. The app can still receive earlier three-slash links with a valid
pending attempt and PKCE verifier.

On December 26, the hosted project kept the first three native rules above
after reload, alongside the six existing web entries. The optional native
provider and email-change rules were left out. With a local GoTrue server and captured synthetic mail, an Android API 36
emulator opened a signup link in a stopped Release app. The app exchanged
the code, signed out through Profile and opened the password reset screen
from a second link while running. The test stopped with both new-password
fields empty. Repeat with the store-signed apps and hosted mail. For the
scope and remaining checks see the [native test record](IOS_ANDROID_PLAN.md#current-state).

Keep the applicable web rules on the former published origin while it serves
supported clients or unexpired links. Earlier clients also used these forms.
Add an entry only if the installed build or an unexpired link needs it.

| Earlier flow | Rule relative to the exact web origin | Signed native rule |
|---|---|---|
| Signup or provider sign-in through Home | `/` | `mintea:///` |
| Signup with a flow and no attempt | `/auth/callback[?]flow=signup` | `mintea:///auth/callback[?]flow=signup` |
| Recovery with no query | `/reset-password` | `mintea:///reset-password` |

Some clients from before the `mail.` prefix used an unprefixed attempt for
signup or recovery with a continuation. For a build observed sending an
unprefixed UUID, copy the corresponding `mail.` rule and remove that prefix.
If the installed build sends a different attempt shape, retain its scoped
compatibility rule until that build and its issued links retire.

These older forms have separate limits. The [protected email page](AUTH_EMAIL.md#protect-one-time-links)
requires a current attempt for confirmation and recovery. It rejects the
earlier forms even if Auth still accepts the redirect. Before a global
template change, inventory the supported builds and rehearse new requests
from each one, then check older, unexpired direct links separately. Keep
current templates in place if any supported build needs an incompatible
return. The release check requires all three current email patterns on
both published web origins and the signed app scheme.

Use a disposable account to check both the existing installed build and the
candidate before changing the hosted **Site URL** or removing a compatibility
rule. Verify the submitted URL first, then the return with Supabase’s code or
error attached. Keep host-wide globs, wildcard hosts and Expo Go redirects
out of production.

At Google or Apple, use the Supabase project's exact HTTPS
`/auth/v1/callback` as the provider return. Mintea app returns belong in the
Supabase allowlist. Family invitations and Plaid use their own routes.

### Preserve provider-only access before changing sign-in

This candidate permits **email-only** sign-in on the official web release
and both store submissions. The general web client displays Google when
`EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN` is unset, empty or `true`. The
release checks reject that default. They inspect the active web entry,
including each legacy return, and the native submission settings. Those
checks cannot establish access to a mailbox.

1. **Before authorizing promotion**, follow the
   [controlled recovery sequence](AUTH_EMAIL.md#before-changing-sign-in-options)
   on both sites as currently served and each supported installed client.
   Keep existing providers enabled. Verify actual delivery and return to
   the same identity, household and MFA state for each provider-only or
   relay address path in use. Record results privately.
2. **Rehearse the candidate separately.** Use an isolated, revision-matched
   web build and test signed candidate apps on a controlled distribution
   track. Check fresh requests, pending links and an upgrade during provider
   sign-in. The ordinary Vercel preview is an offline demo. Neither that
   preview nor a simulated client can prove real recovery. If the current
   flow cannot recover an account, keep its existing sign-in and stop.
   If that release would remove an existing sign-in method, stop and
   follow the [Google compatibility review](#review-google-sign-in-for-the-website).
3. **Authorize the exact web build only after those checks.** Until then,
   keep the current setting. Review the Vercel Git integration and the
   CLI pipeline before selecting `EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN=false`.
   The CLI has no manual pause between its last automated check and moving
   the aliases. Vercel Git can publish independently.
4. **Immediately after promotion**, verify the served revision and repeat
   controlled recovery, pending returns and MFA on both newly served hosts.
   Check both even if the deploy command reported an error. On failure,
   stop distribution, follow the approved rollback plan and restore the
   working sign-in path. Before publishing dependent templates or releasing
   store builds, verify the protected confirmation page and all required
   return routes. Repeat recovery after each change.
5. Keep the upstream providers enabled for existing clients. To offer
   Google publicly, review a separate release after the consent screen
   shows `support@mintea-ai.app`, the audience is approved and returning
   accounts work. Keep the installed app review separate.

A reader who previously used Google can choose **Previously used Google?**, enter their existing verified
email and select **Send reset link**. Opening the link in the initiating
browser uses the standard recovery flow to set a Mintea password for the
existing account. If Google is shown but fails, use **Forgot your password?**
with that same address. Confirm live provider and mail behavior separately.
Android and iOS use their independent provider switches. Changing a client
switch does not change the provider's public consent screen.

### Review Google sign-in for the website

The reviewed [release identity](../scripts/production-identity.json) pins
the website login methods. Keep the current `email-only` decision until the
review below is complete. A build variable alone cannot change it.

1. Confirm the exact Google client on the hosted project. Check that
   Google actually shows `support@mintea-ai.app`, the approved publisher
   and domains. Verify the audience and requested scopes. Keep private
   administrative mail separate. Do not use a customer account.
2. On each existing site, verify an authorized returning account can sign
   in, complete any MFA and see its original household. Test the original
   tab, a canceled attempt, switching accounts, expired attempts and a
   pending return across the upgrade. Preserve both sites and email recovery.
   Never forward a code or copy a session between origins.
3. For a separate release that keeps Google, propose changing only
   `webSignIn` to `email-and-google` after recording that evidence privately.
   Review that change through the protected branch. Rehearse the proposed
   revision with `EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN=true` and the
   approved web settings. Repeat on final main before upgrading.
4. The Google selection requires email and Google enabled, the remaining
   provider switches off, and the existing signup and service checks. A
   closed signup alone does not prove that the returning user can sign in.
   Check the explicit build selection, then check the active entry on
   every return on both hosts. Repeat returning access after promotion.
   If the client or service differs, stop distribution and restore access
   using the reviewed rollback procedure.

This review does not enable Google or Apple in a native package, close
registration, activate a market, or verify the hosting plan.

Serve the dedicated [confirmation page](AUTH_EMAIL.md#protect-one-time-links)
at `https://mintea-ai.app/auth/confirm` before syncing Auth templates. The
page is an intermediate step. Do not add it to the Auth return allowlist.
The site check verifies its exact body and privacy headers independently
of the app shell. Preserve the original callback routes and prior links.

Check that the deployed `/auth/callback`, `/auth/email-change`,
`/reset-password`, `/family/accept`, `/sign-in` and `/verify-mfa` responses
serve `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
The `store-site` check probes account callback, recovery and email-change
URLs using fixed fictional parameters. With `--revision` it checks the
active app scripts on every page, including legacy returns. The combined
store submission command always supplies the approved revision. It also checks each legacy Home
query marker independently, including access, refresh and provider tokens. Ordinary Home requests keep their existing policy.
For `https://mintea-ai.app`, the check probes account returns on both the
configured site and `https://mintea-seven.vercel.app`. Both hosts must serve
the return pages directly with the privacy headers and usable app assets
on the same origin. Each return page on the original host must load an active
entry script with the approved production Supabase project and public key.
Other configurations check the configured site only.
Publisher contact, canonical metadata, and the optional iOS bank return
are checked on the configured site. Test browser authentication and
delivery separately with a disposable identity.
[Web auth returns](../apps/mintea/lib/authFlow.ts) · [Native sign-in](STORE_BUILDS.md#native-provider-sign-in) · [Vercel headers](../vercel.json)

## Bank connection returns

Register the precise paths in the Plaid Dashboard. Keep Supabase Auth
callbacks separate. The Edge Function uses the household’s environment
for new connections and the saved Item’s original environment for reconnects.
Confirm Sandbox access for the test household and any existing Item first.

The workspace reviewed December 27 had the correct Android package and
no registered redirect URIs. Verify the approved site serves each intended
return, including the iOS association, before registering its exact URI.
Recheck the application profile and contract for business use. Keep live
enrollment paused while the website or provider registration is incomplete.

| Client | Configuration | Verification |
|---|---|---|
| Web Sandbox | On an isolated HTTPS test site set `EXPO_PUBLIC_MINTEA_SITE_URL` to the origin and `EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH=true`. Set Edge `PLAID_SANDBOX_WEB_REDIRECT_URI` to that same origin plus `/link/oauth`. | Return to the original browser tab and confirm only the original Link token is used. Check sign-out, a different household, expiry, blocked storage and a duplicate return. |
| iOS | Use a separate `/link/ios` on the approved custom origin. Publish and verify the association, sign with Associated Domains and register the exact URI with Plaid. [iOS setup](STORE_BUILDS.md#ios-bank-return) | Check an active LinkKit session, a cold app start and a browser fallback. Only an active session may resume. |
| Android | Register `com.mintea.app` in Plaid and confirm `PLAID_ANDROID_PACKAGE_NAME` matches the installed build. | Check return to the app and the selected connection after external sign-in. |

Leave the web Sandbox switch off on shared, production and store builds.
Production and store checks reject it. The web test flow is for a confirmed
Sandbox household on its configured origin. It requires working browser
storage and either Web Locks or the IndexedDB fallback. Only an opaque
claim is shared across tabs.
The original tab stores the temporary Sandbox Link token with its login,
household, origin, optional connection ID and expiry. The claim is single
use and expires after at most 15 minutes. An expired or malformed return
opens recovery without starting a new connection. A different phone number
continues to use the in-page flow.

Rehearse the scoped import fallback and recovery together before
publication. [Saved authorization checks](#saved-bank-authorization-checks)

Use fictional provider responses to check a rejected bank sign-in, an
unaccepted verification, a temporary outage and an exit without an error on
web and native. Confirm reader-facing messages omit provider details and a
late callback stays tied to the original sign-in and route. Make the saved
bank list unavailable with a verified household and no outstanding exchange.
**Import statements** should open with the destination unselected.

Rehearse both `ITEM_NOT_SUPPORTED` and `INSTITUTION_NO_LONGER_SUPPORTED`
on an already saved Item. Confirm a current transaction sync can record the
error and the owner sees statement import. For a balance-only failure, check
that the guarded health update reaches the Item and that a definite rejection
releases the balance claim. Check stale and disconnected Items separately.
The operator snapshot counts recorded coverage loss from saved production
Items and cannot measure unsuccessful searches inside Link.
[Worker fixture](../supabase/functions/plaid-sync/health_test.ts) · [Operator snapshot](INSTITUTION_RELIABILITY.md)

Deploy the token and exchange workers before enabling the updated
clients. The web client specifies `webRedirectMode` as `in-page` or
`sandbox-resume`. Verify the returned mode. A preexisting callback
setting must never redirect an in-page request on the updated worker.
Older workers can omit the mode. Keep their legacy redirect setting
unset during the transition. A conflicting mode or unexpected callback
must stop Link. For Sandbox resume, also test a missing callback, a
different origin and a non-Sandbox household.

The client gives token creation and sign-in rechecks 15 seconds each.
Exchange and sync each have a 45-second limit. A client timeout leaves
the server outcome unknown. From **Review bank connections**, choose
**Check bank connections**. The authenticated `plaid-exchange` status
request reads counts for the current owner, household and environment.
Check the `private, no-store` response. Only `pending`, `uncertain` or
`none` should reach the client. A missing receipt can coincide with a
saved connection. Check that the saved list refreshes and a stale review
cannot start an additional connection. Confirm that the status request
makes no provider calls and returns no bank identifiers or credentials.

Existing web clients can still use `PLAID_REDIRECT_URI` on the same origin
at `/link/oauth`. Remove stale settings. Registering a URI alone does not
add a resume flow to legacy clients. Older deployments that reused this
setting for iOS need the separate iOS registration. A blank iOS setting
leaves ordinary Link available. Keep bank return addresses out of logs,
screenshots and support tickets. Verify the deployed callback responses
carry `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

[Plaid OAuth](https://plaid.com/docs/link/oauth/) · [Callback selection](../supabase/functions/_shared/plaidLinkCallback.ts) · [Web setup](../apps/mintea/lib/useWebPlaidFlow.ts)

## Verified email changes

Leave `EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE` unset or false until
the target project passes the checks below. Production web builds read
the public switch from the Vercel environment. Set it separately for a
verified native release in the EAS environment. Disabling it in a new
build hides new requests. Previously sent links can still be active,
so keep both confirmations required on the server.

1. In Supabase Auth, require confirmed email and Secure Email Change.
   Local configuration sets `double_confirm_changes = true`. Verify the
   hosted setting separately. Confirm the change template is present,
   that both inboxes receive a message, and that only the intended
   origin can receive the result.
2. Add `/auth/email-change` on the approved published origin. Keep
   `https://mintea-seven.vercel.app/auth/email-change` available while the old
   site serves earlier links. For an enabled mobile build, also allow
   `mintea://auth/email-change`.
   Check a cold launch and a warm return. No callback should replace a
   verified login, consume another password reset or join a Family.
3. With two disposable inboxes, test both confirmation orders. After
   one link the old address must still work. After both, the new address
   must sign in to the same account and the old one must no longer work.
   Check the original session can refresh and an enrolled account still
   requires its authenticator. Check status, a replacement request,
   a used link, and a change of reader while the form is open.
   Verify an expired link leaves only the unavailable status in the URL,
   offers recovery guidance and never displays another reader’s address.
   An ordinary return must wait for **Check this account** before checking
   for a pending change. A missing pending change alone cannot prove success.
4. Verify search, Help and the provider-only fallback on web and both
   native builds. Keep the feature off when the project or a return
   route cannot be verified. Never put verification links in logs or PRs.

For an isolated loopback test with local SMTP capture, follow
[the auth integration procedure](../CONTRIBUTING.md#optional-local-authentication-integration-check).
Use `MINTEA_LOCAL_AUTH_EMAIL_CHANGE=1` in the test process. A local UI
build uses `EXPO_PUBLIC_MINTEA_LOCAL_EMAIL_CHANGE=true` only when the Auth
service and the browser are both on loopback. Keep it out of releases.

## Delivery settings

Follow the [customer email release plan](roadmap/P11-notifications.md#customer-email-release-plan).
Verify [Auth and security messages](AUTH_EMAIL.md) before public signup.
Keep alert scheduling and welcome delivery off until their separate
checks pass. Before enabling a financial service, run the
[required notice checks](FINANCIAL_NOTICES.md) for that channel. Verify the
sender, delivery time, content and authorized recipient for each purpose.
For Stripe, Apple and Google, also [reconcile sales, refunds and receipts](FINANCIAL_NOTICES.md#connect-receipt-reconciliation)
against the corresponding payout and bank posting. The examples always
hold. These offline checks neither send messages nor enable delivery.

Keep both dispatchers paused during the upgrade. After verifying the
sending domain, feedback signature, suppression and test recipient, configure
`RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO` and the approved public
`MINTEA_APP_URL` in the Edge environment. Published workers require
`Mintea <support@mintea-ai.app>` as From and `support@mintea-ai.app` as
Reply-To before reading a recipient or reserving a delivery. Recheck both
in the received message. Set `RESEND_NOTIFICATION_WEBHOOK_SECRET` for feedback and an
independent `MINTEA_ALERT_UNSUBSCRIBE_SECRET` of 32 random bytes encoded
as 64 hex characters. Keep these settings out of clients and logs.
Verify that `SUPABASE_URL` is the same project's public HTTPS origin and
that the [unsubscribe checks](roadmap/P11-notifications.md#optional-mail-budget)
pass. Test both signed headers in a received optional message. Open the
link in a browser and verify it offers [free signed-out withdrawal](OPTIONAL_EMAIL_WITHDRAWAL.md)
without a change on open. Confirm the saved state and pending suppression
after cleanup through day 60. Require an empty 200 for one-click POST and
no redirect. A future approved optional rollout also requires a matching
`MINTEA_OPTIONAL_EMAIL_REVIEW_ID`, verified sender and postal details and
current per-topic consent. Leave this review unset for this release.
Keep tracking off. Verify the original recipient and delivery tag on signed
feedback, including after an interrupted send. Both paths require
`EMAIL_DELIVERY_MODE=send`, their own switch and a current [approved
capacity policy](roadmap/P11-notifications.md#protect-sign-in-and-recovery-capacity).
The initial ceilings are zero. Reserve headroom for Auth SMTP and Family
access before considering optional delivery.

| Path | Additional switch | Verification |
|---|---|---|
| `POST /functions/v1/notification-dispatch/access` | `MINTEA_ACCESS_EMAIL_ENABLED=true` | Only a protected scheduler with service authorization may call this route. Start with one five-job page per minute. Verify [Family access checks](roadmap/P11-notifications.md#family-access-notices) with optional mail off. |
| `POST /functions/v1/notification-dispatch` | `MINTEA_NOTIFICATION_EMAIL_ENABLED=true` | A signed-in request processes only that member. A protected scheduler follows the returned cursor across opted-in members. Verify quiet hours, renewed consent, weekly timing and both rolling caps. |

With sending enabled, stop on `deferred` or `rateLimited`. Follow the
[429 instructions](roadmap/P11-notifications.md#recover-from-a-dispatch-429),
respect `retryAfterSeconds` and retain the incoming optional cursor.
The first count means the database declined a new attempt. The second
means the provider declined the request for rate or quota reasons. Check
the private team meters for both daily and monthly exhaustion. Keep the
senders paused until capacity is confirmed.

A disabled or log-only authorized dispatch returns HTTP 503 with a 60-second
retry interval and leaves queued messages untouched. Inspect pending jobs
before enabling either schedule. Confirm Auth still works with both paused.
Investigate any nonzero Family `uncertain` count even if `attempted` is
zero. An authorization or receipt response may have been lost. Check the
job lease and original provider key before reconciling it.
Keep signed feedback and one-click unsubscribe reachable. Schedule a separate
daily service-role call to `public.prune_notification_email_history()` even
when sending is off. Follow the [cleanup limits](roadmap/P11-notifications.md#optional-mail-budget)
until the backlog clears. No scheduled jobs are installed by these migrations.
Native push requires separate configuration and consent.

## Recovery

- **Before maintenance**, fix the failed preflight. No cutover has begun.
- **After maintenance starts**, check which functions report the maintenance
  header and which migrations have run. Fix the cause and review whether a
  verified recovery point still covers the deployment. Without one, assess
  forward repair and potential data loss before proceeding. If the populated
  database has no published revision, the repository owner starts
  [CI on the reviewed main commit](#start-the-initial-upgrade) with its exact
  revision and a fresh recovery decision. This also applies after a later rollout clears its revision
  and stops before publishing the next one. In both cases the run repeats the
  legacy worker drain, including Connect balance when present. It
  reinstalls the write guard only when the verified
  history ends before `20261221047000`. The earlier deployment marker
  `20261221046000` alone does not prove that the compatibility upgrade finished.
  Record only completed migrations. Leave any interim write guard in place
  until the compatibility migration removes it.
- **After the authorization fence**, keep the fenced schema and deploy
  matching workers. Leave the revision empty until their regional checks pass.
  Reconcile potentially dispatched removals when the original drain is
  uncertain. Old workers may already hold the provider credential. Never
  restore an unfenced worker. Confirm provider evidence before resolving a
  held receipt. A local Item deletion fences later attachment and leaves
  provider revocation unconfirmed. Unknown outcomes retain their evidence.
  Escrow revocation requires operator review and has no scheduled cleanup.
- **After a bank permission upgrade**, keep pre-consent workers paused.
  Reconcile missed or acknowledged Plaid withdrawals with current provider
  evidence. Keep reads disabled when the active grant is unknown.
- **After the property budget or consent migration**, keep the RentCast worker setting
  off until the matching worker and schema are verified. A legacy worker can
  send requests outside the new budget. If the original drain is uncertain,
  reconcile prior use with the provider before enabling estimates.
- **After a web promotion attempt**, inspect the deployment assigned to each
  alias in Vercel. Check remote main and the live backend revision, including
  the [backend readiness probe](../scripts/verify-production-readiness.mjs),
  and run the [independent alias check](#verify-the-published-web-revision).
  If either alias or the backend has moved to a newer revision, leave the
  aliases in place while verifying the newer release. If the approved
  revision remains current on main and the matching backend still passes
  verification, correct only aliases that serve the wrong build. Use the
  verified production deployment. If it is unavailable, rebuild that current
  revision through the web release checks. Confirm both hosts and the intended
  project before asking people to reload. Reopen old reviews, especially
  duplicate account merges. A stale confirmation must fail.
- Reconcile pending bank updates from the latest committed cursor. Check
  missed schedules and delivery records before retrying external actions.
  Follow the [connection checks](roadmap/P8-connectivity.md) and the
  [mobile matrix](IOS_ANDROID_PLAN.md). A successful preflight does not
  verify a provider connection, a delivered notification or a device login.

For a future incompatible release, plan which workers need to drain.
Publish a new version marker in an appended migration and corresponding
Edge and web checks when changing their contract.
