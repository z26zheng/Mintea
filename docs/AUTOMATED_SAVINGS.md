# Automated savings transfers

Use **Plan recurring savings** in Search for everyday savings. Set up,
change or stop real transfers in your bank's app or website. On a manually
tracked goal, set contribution due dates and record money you've already
set aside. On a linked goal, use **Transfer receipts** to review eligible
posted transfers. The linked balance already reflects those deposits.
[Recurring contribution plans](roadmap/P5-goals.md#recurring-contribution-plans)

Open **Plan → Savings** or search for **Test savings transfers**. Setting up
a test transfer schedule requires an enrolled test workspace, a healthy
worker and two verified USD accounts. The schedule runs from the owner’s
enrolled checking account to the enrolled savings account linked to their
private, synced goal. An enrolled owner may be prompted to link an eligible
savings account. The local simulator and Dwolla Sandbox use synthetic
accounts. No real funds move.

## What the owner reviews

Give each enrolled checking account a distinct name in **Accounts**. If
two names differ only in capitalization or spacing, setup leaves both out
until you rename one and reopen setup. Other sources remain available.
A name change between selection and review requires a fresh selection.

The review names both accounts, the amount, checking reserve, first and last
dates, cadence, household time zone and maximum total. It shows up to five
scheduled dates and the maximum number and total of possible transfers. The
first date must be one to 90 days away on the household calendar. A
server or device on a different day does not change that window. The rule ends within 365 days of its
first date or when the remaining cap is smaller than one transfer. Monthly
schedules keep the original day of the month, using the last day of shorter
months. The test program limits each transfer to $0.01–$1,000 and each
rule to $10,000. The minimum checking reserve is $25.

Review lasts ten minutes and can be accepted only by the same signed-in goal
owner in the same current workspace. The consent binds the versioned terms,
time zone, immutable schedule and both verified funding references. Renewing a
binding for a different account requires a new authorization. Changes to the
goal's account link pause the schedule. If the review expires, return to the
editable draft and review it again before authorizing.

Activation rechecks the review deadline and both account verifications
after waiting for any concurrent changes. If a deadline passes during the
wait, Mintea creates no schedule or activation event. Renew any expired
account verification and start a fresh review. A previously successful
activation still returns its original receipt when retried.

A schedule request stops waiting after 15 seconds. If activation, pause,
resume or revocation is unconfirmed, choose **Check current schedule**.
Review the result before taking another action. A timeout does not cancel
a submitted request. A late response cannot overwrite a newer check.
Closing a review discards consent. Review the current terms again before
authorizing another schedule.

To change a schedule, revoke it and select **Set up new schedule**. The new
draft carries over the previous amount, checking reserve, cadence and usable
dates. Enter a new maximum total, select a checking account if several are
eligible, and authorize the replacement in a fresh review.

Pause and revoke stop future authorization. A transfer already authorized for
submission may finish or return. Resume uses the next future scheduled date.
A missed date expires at local midnight. The worker skips a scheduled date
if the accounts or balance cannot be verified, another transfer from this
checking source is unresolved, or the available balance would fall below the
reserve. Other bank activity can change availability before settlement.

The owner can see scheduled dates, outcomes and recent rule changes in
**Transfer activity**, including for revoked schedules and while setup is
unavailable. A schedule may end while an authorized transfer is still being
confirmed. The goal card and **Transfer activity** show the date, amount and
status of an unresolved transfer for that goal, even if more recent scheduled
dates have filled the first page. A transfer with conflicting records takes
priority. Mintea displays the original checking account when you still have
access, even if you’ve set up a replacement schedule. While the goal is
visible and online, Mintea checks active schedules and unresolved transfers
every 30 seconds, including while the transfer worker is unavailable. A failed
refresh hides the current status and next attempt until a fresh check succeeds.
You can still open transfer activity or retry the schedule check from **Manage
transfers**. Verified schedules can be paused or revoked while the worker is
unavailable. If provider review is needed,
contact support with the date and amount. Goal progress comes from its linked account, and transfer history is
separate from recorded contribution history.

Deleting a goal or the Mintea user is blocked while a transfer is submitting,
processing or has an uncertain outcome. Pause, rule revocation and enrollment
revocation leave that work eligible for read-only reconciliation. Keep the
worker running while confirming the outcome in Sandbox.

Removing a goal also waits for any scheduled or in-progress return check on
a settled Dwolla Sandbox transfer. Revoke the schedule in **Plan → Savings**
if you want to stop future transfers while the worker finishes the read-only
checks. Dwolla Sandbox monitoring runs through the final check at the end of
the 65-day window. A delayed worker can finish after that day. A reported
conflict still requires operator review before removal. Simulator schedules
have no settled return checks. Full Mintea account deletion retains its
unresolved-transfer protection and removes settled records with the account.

An older worker could close a return check without recording whether it
got a conclusive reply. The [upgrade](../supabase/migrations/20261227020000_recheck_legacy_dwolla_returns.sql)
schedules one read-only check for each previously closed, authorized Dwolla
Sandbox settlement. Even a successful check from the older worker can run
again because the stored outcomes look the same. The transfer stays settled
and the schedule stays in its prior state. The worker never resends a
transfer for this check.

## Customer notices

The [financial notice rehearsal](FINANCIAL_NOTICES.md) takes an ordered history
of verified savings transitions for one authorized owner. Use local numeric
aliases for a mandate and each debit. Keep account details, provider
references, amounts, identities and delivery addresses in the private evidence.
The message directs the owner to signed-in transfer activity.

| Notice | Private evidence to verify |
|---|---|
| Consent confirmation | The `activated` rule event, its matching mandate and terms version, and the owner's recorded acceptance. A draft preview or successful bank enrollment is insufficient. |
| Scheduled debit or change | The active rule and exact revision, the authorized amount and funding scope, and the projected `(rule_id, due_on)` in the rule's time zone. The worker creates occurrence rows on the due date, so project the debit from the confirmed schedule before then. A resumed or replaced schedule must preserve the old cutoff and use the revised debit date. Check the required lead time against the earliest authorized execution. |
| Pause, cancellation or withdrawal | A matching `paused` or `revoked` rule event, or recorded enrollment revocation for the exact owner and funding scope. These stop future authorization. A debit already authorized for submission can still settle or return. |
| Settlement | An authorized occurrence with status `settled`, verified debit identity, evidence of both linked legs and no unresolved review. A submission, pending credit or inconclusive lookup leaves settlement unconfirmed. |
| Skipped or failed | A due occurrence skipped for reserve, availability or another unresolved transfer, or a definitive authorized occurrence with status `failed`. An ambiguous response keeps reconciliation open and cannot create a failure notice. |
| Return or reversal | A terminal `returned` record with verified debit identity. After credit evidence, require the matching operator recovery entry confirming the return, including when the transfer previously settled. A contradiction under review cannot confirm a return. |

Stop an outstanding advance notice at the first superseding transition,
including pause, revocation, replacement or authorization for submission.
Occurrence rows retain current status rather than a complete transition
history. Live readiness requires durable evidence of each obligation,
approved lead times and disclosures, the designated sender and delivery proof.
The offline rehearsal records no sends.

## Execution and recovery

- A scheduler calls the `savings-transfer-worker` Edge Function with an
  authenticated POST and a JSON body of `{"provider":"simulator"}` or
  `{"provider":"dwolla-sandbox"}`. It supplies both the service-role bearer
  credential and `x-mintea-savings-worker-secret`, matching the server-side
  `MINTEA_SAVINGS_WORKER_SECRET`. Use a five-minute cadence. Requests handle
  bounded batches and return aggregate counts. Dwolla Sandbox passes verify
  application access before staging work or refreshing the heartbeat, even
  when the work queue is empty. Failed access verification returns a non-2xx
  response. An existing heartbeat expires on its normal schedule.
- The scheduler stages one occurrence per rule and calendar date. Before
  authorizing a submission, Postgres rechecks ownership, current workspace,
  approved accounts and goal link, program status, schedule, pending
  transfers, remaining cap, and a source availability observation no older
  than five minutes. The dispatch window closes no later than the occurrence's
  local midnight. A worker heartbeat older than fifteen minutes makes the
  workspace unavailable for enrollment. Before submission, Dwolla Sandbox
  verifies availability again using a reading at least as recent as the one
  that authorized the attempt.
- A consumed authorization transitions the occurrence to reconciliation.
  The occurrence UUID stays the processor correlation and idempotency key.
  After a timeout, later ticks make read-only status calls. The rule cap counts
  authorizations, including returns and unresolved attempts. A pending or
  ambiguous result blocks another run from the same checking account until it
  is resolved. The worker rechecks ordinary pending outcomes every five
  minutes and backs off repeated unresolved lookups up to six hours.
- The simulator stores its test debits, holds, credits and returns in dedicated
  tables. Dwolla Sandbox moves funds from checking into the verified customer's
  Dwolla Balance, then into savings. Both verified legs must succeed for
  settlement. The worker checks the customer and funding-source links before
  accepting the debit reference or settling the transfer. It can recover an
  unverified reference using the original correlation key. A duplicate or
  incomplete correlation result keeps the debit unresolved. Once the worker
  verifies a debit and its linked credit, an unavailable credit response keeps
  the transfer pending and preserves the link. A returned debit that later
  omits that link still requires operator review. A verified credit with
  conflicting account, amount or debit details also requires review. A later
  ordinary status response cannot release that reservation. The worker
  rechecks settled Dwolla Sandbox transfers daily for 65 days. If the final check
  is inconclusive, the worker keeps the settled status visible and schedules
  another status check. Goal removal waits for a confirmed result.
  [Dwolla Me-to-Me guide](https://developers.dwolla.com/docs/transfer-money-me-to-me) ·
  [Dwolla transfer links](https://developers.dwolla.com/docs/api-reference/transfers)
- Pause a single rule in Goals. For an operational pause, set the workspace's
  program `active` field to false and keep the processor worker running for
  reconciliation. Disabling the adapter stops provider calls, including
  reconciliation, until it is enabled again.

The processor contract requires verified, distinct funding sources of the
same customer, source-specific availability, a stable key and dispatch
deadline, and status lookup by the occurrence key. The adapter receives opaque
references, verified generations and approved amounts. Provider secrets stay
at the worker. Provider references stay out of client responses and logs.
[Processor interface](../supabase/functions/savings-transfer-worker/processor.ts)

Plaid activity sync can track an account. The separate Plaid Transfer product
uses a platform-ledger and funding-account model. Mintea's existing Plaid
connection does not establish authorization for consumer bank-to-bank debits
and credits. [Plaid Transfer documentation](https://plaid.com/docs/transfer/) · [Plaid Transfer API](https://plaid.com/docs/api/products/transfer/initiating-transfers/)

Dwolla Sandbox uses its dedicated Sandbox API host. Its integration needs a
verified personal Sandbox customer, two verified test bank funding sources and
an eligible Bank Balance Check result for the checking source.
[Dwolla developer documentation](https://developers.dwolla.com/docs/)

## Verify Dwolla Sandbox API access

On December 27, Mintea obtained an application token and verified the
authenticated Sandbox root. A [separate check](#verify-open-banking-access)
confirmed a fictional customer and identified a missing permission before
any bank was linked.

An authorized operator can check a Dwolla Sandbox application key and secret
before enrolling a workspace. Supply `MINTEA_DWOLLA_SANDBOX_KEY` and
`MINTEA_DWOLLA_SANDBOX_SECRET` through the private process environment. To pin
the application account, set `MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID` to the UUID
verified independently in the intended Sandbox account. Leave the variable
unset to check access without a pin. A supplied empty or malformed value stops
the check before requesting a token. Run from the repository root with Node 22.

```sh
MINTEA_DWOLLA_SANDBOX_CHECK=1 node scripts/check-dwolla-sandbox.mjs
```

The check requests a short-lived application token and makes one authenticated
read of the Sandbox API root. It verifies the account using the root link.
Each Sandbox request by the diagnostics and adapter has a 6.5-second deadline
covering headers and body and a 64 KiB limit on JSON responses. Redirects end
the request. The check prints a fixed result and keeps credentials, the root
response and account IDs private.

Exit 0 with `status: verified` confirms Dwolla Sandbox accepted the credentials
and authorized the root read. Exit 1 reports a fixed error code for local
configuration, rejected credentials, token exchange failure, root read
failure or a pinned account mismatch. Customer eligibility, funding
verification and transfer behavior require separate verification.
[Dwolla application token](https://developers.dwolla.com/docs/api-reference/tokens/create-an-application-access-token) ·
[Dwolla API root](https://developers.dwolla.com/docs/api-reference/root)

## Verify Open Banking access

On December 27 the pinned Sandbox application verified one
[fictional personal customer](https://developers.dwolla.com/docs/testing).
The partner directory listed Plaid and MX as active. A request for an
exchange session with each returned HTTP 401 `InvalidScope`. The Sandbox
dashboard showed Open Banking disabled. Access to the customer's Dwolla
Balance does not establish the available balance of a checking account.
No bank was linked, no bank balance was checked and no transfer was sent.

Use the key and secret above, require the independently verified
`MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID` and supply the matching
`MINTEA_DWOLLA_SANDBOX_CUSTOMER_ID` in the private process environment.
Use a disposable personal customer created with the documented
`verified` first name. Never use consumer details. Inspect either partner
without creating a session.

```sh
MINTEA_DWOLLA_SANDBOX_CHECK=1 node scripts/check-dwolla-open-banking.mjs --inspect plaid
MINTEA_DWOLLA_SANDBOX_CHECK=1 node scripts/check-dwolla-open-banking.mjs --inspect mx
```

`session: untested` confirms only customer and directory checks.
Wait for Dwolla to enable the intended partner, Instant Account
Verification and [Bank Balance Check](https://developers.dwolla.com/docs/open-banking/bank-balance-check)
on the Sandbox application. Then request **one** disposable session
for the approved partner. Substitute `mx` for `plaid` when testing MX.

```sh
MINTEA_DWOLLA_SANDBOX_CHECK=1 node scripts/check-dwolla-open-banking.mjs --request-session plaid
```

The script never retrieves a session token, follows a provider link,
links a bank or starts a transfer. It prints fixed findings only.

| Result | Next step |
|---|---|
| `sandbox_open_banking_scope_missing` | Confirm permissions with Dwolla before another request. Listing a partner in the directory is insufficient. |
| `sandbox_session_denied` | Check the account, application and access privately. |
| `sandbox_session_unconfirmed` | Check the provider's history first. A lost response may have created a session. Each invocation uses a new request key. |
| `session: created` | Test the [bank verification flow](https://developers.dwolla.com/docs/open-banking/plaid) separately with two distinct same-owner synthetic funding sources. Verify checking availability through the processor before enrollment. Micro-deposit verification alone cannot establish available funds. |

### Price automated savings separately

Obtain an [itemized quote](https://support.dwolla.com/s/article/How-much-do-Dwolla-s-Open-Banking-Services-cost)
before a live pilot. Include setup, minimums, identity and bank verification,
enrollment checks, and at least two source availability observations per
scheduled submission. Check pricing for each ACH leg, failed attempts,
returns, repeated status reads and 65 days of settlement monitoring. Price
support, reconciliation and losses as well. Check whether each item is
included, metered or covered by a minimum. Keep these costs out of the
[Connect offer](roadmap/P14-pricing.md#what-a-household-gets) while transfers
are disabled. Budget any existing contractual commitments even with zero usage.

## Operator enrollment and one-time invocation

Dwolla enrollment uses a sandbox workspace, its existing synthetic Mintea
owner, and two existing, owned manual USD **Cash or bank** accounts. The
operator must independently verify that the already verified personal Dwolla
Sandbox customer and the Mintea owner represent the same legal owner. Record
an opaque UUID for that verification in the operator's audit system. Enter
the UUID and the IDs for the test customer, funding sources, Mintea owner and
accounts. The tool records IDs and verification timestamps. It neither
requires nor stores a name, routing number or bank account number. It
creates transfer bindings for existing accounts and leaves their balances
and account records untouched.

Run the operator command from the repository root. Set `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` in the server environment. Set
`MINTEA_DWOLLA_SANDBOX_KEY` and `MINTEA_DWOLLA_SANDBOX_SECRET` for the two
enrollment checks. Set `MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID` in the operator's
process environment to require the same application account pin when attesting
or enrolling. The worker invocation uses `MINTEA_SAVINGS_WORKER_SECRET`
and the same service credential the Edge Function expects. Configure distinct
values for the worker secret and service credential. Restrict Deno
network permissions to the Supabase host and the Dwolla Sandbox host.

```sh
savings_operator() {
  deno run --no-lock --node-modules-dir=none \
    --allow-env=SUPABASE_URL,SUPABASE_SERVICE_ROLE_KEY,MINTEA_DWOLLA_SANDBOX_KEY,MINTEA_DWOLLA_SANDBOX_SECRET,MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID,MINTEA_SAVINGS_WORKER_SECRET \
    --allow-net="$MINTEA_SAVINGS_OPERATOR_HOSTS" scripts/automated-savings.ts "$@"
}

savings_operator attest --household "$HOUSEHOLD_ID" --owner "$OWNER_ID" \
  --customer "$CUSTOMER_ID" --attestation "$ATTESTATION_ID" --confirm-same-owner

savings_operator enroll --household "$HOUSEHOLD_ID" --owner "$OWNER_ID" \
  --customer "$CUSTOMER_ID" --attestation "$ATTESTATION_ID" \
  --checking "$CHECKING_ACCOUNT_ID" --savings "$SAVINGS_ACCOUNT_ID" \
  --checking-funding "$CHECKING_FUNDING_ID" --savings-funding "$SAVINGS_FUNDING_ID" --check
```

Set `MINTEA_SAVINGS_OPERATOR_HOSTS` to the allowed host and optional local
port, followed by `api-sandbox.dwolla.com` for enrollment. The first command
verifies the application account before checking that the test customer is
still verified. The second verifies local ownership and account compatibility
before checking the application account and the two distinct funding sources,
including fresh checking availability. For enrollment and new submissions,
the worker requires a complete funding-source list and rejects a bank
fingerprint that appears on multiple funding sources. Read-only reconciliation
can continue after bank verification is withdrawn. If the checking balance
endpoint returns `InvalidScope` with HTTP 401 or 403, the operator command
reports the Bank Balance Check permission and stops before recording enrollment.
A missing or stale balance skips a scheduled debit. Remove
`--check` to record those verified bindings. Attestations expire after 30
days. Renewal requires new evidence and the enrollment check. Renewing an
expired or revoked account binding also requires a new schedule authorization.

### Check or invoke the deployed worker

For a hosted worker command, obtain `EXPECTED_SUPABASE_ORIGIN` from the
intended project's settings independently of the `SUPABASE_URL` you loaded
with the service credential. Pass the exact origin with no trailing slash.
The operator sends credentials only if the two origins match. Loopback worker
commands can omit `--project-origin`.

```sh
savings_operator check-worker --project-origin "$EXPECTED_SUPABASE_ORIGIN"
```

The check authenticates to the deployed worker and checks its enabled flag,
configured Dwolla application credentials and the Sandbox API root. If the
expected Dwolla Sandbox application account UUID is known, set
`MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID` in the worker environment to require an
exact account match. The worker checks the ID in the root's account link
without opening it. The same gate applies to scheduled invocations. The check
leaves the database and heartbeat untouched. It covers application access,
while enrollment and transfer behavior require separate verification.

Direct callers can send an authenticated POST with `{"mode":"check"}` and
the same two credentials used by the scheduler. Omit `provider` so older
deployments reject the request. A successful check returns
`{"environment":"sandbox","status":"verified"}`. The operator check exits 1
when verification fails. Run the check after deploying this worker version
before using the updated `run` command, which expects its summary fields.

Once an enrolled workspace has a healthy worker, the user can open a private
synced goal, link the enrolled savings account and review a schedule. The
owner authorizes each schedule in the app. Attestation and enrollment alone
give the worker no consent to debit the checking account.

```sh
savings_operator run --provider dwolla-sandbox --project-origin "$EXPECTED_SUPABASE_ORIGIN"

savings_operator revoke --household "$HOUSEHOLD_ID" --owner "$OWNER_ID" \
  --customer "$CUSTOMER_ID" --attestation "$ATTESTATION_ID"
```

The `run` command makes one worker request and prints aggregate counts. The
`submitted` field counts attempts to submit through the adapter, including
attempts that stop before a transfer POST. The `reconciled` field counts
lookup attempts. The `unsuccessful` field counts failed and returned
observations. A pass can report both unsuccessful and uncertain results.
An empty or skipped pass may exit successfully.

- Exit 0 means the pass reported no failed, returned or uncertain observations.
- Exit 1 means the invocation or its summary could not be verified.
- Exit 2 means the pass reported uncertainty. Inspect `review` and let normal
  recovery reconcile those occurrences.
- Exit 3 indicates an adapter-observed failure or return in a pass without
  unknown observations. The `review` queue retains returns that contradict
  earlier credit evidence for operator review.

Use `--provider simulator` for the loopback simulator. An existing scheduler
can invoke the command. Enrollment revocation closes future authorization for
that customer while previously authorized transfers continue through
reconciliation. It requires the current attestation UUID.

### Evidence-backed recovery

Use `savings_operator review` to list the oldest outstanding Sandbox outcomes
and cases requiring operator review. The list includes the opaque occurrence ID,
which is also the Dwolla correlation key, scheduled date, and next check.
Cases requiring review appear first. Within each group the oldest authorizations
appear first. The command reads 50 cases per request and checks that every page
comes from the same queue state. On success it prints the complete JSON array.
Use the array length for the total. If the queue changes or a page fails, the
command exits 1 with an incomplete-queue message and no partial list. Run
`review` again to start over. A successful list describes one point in time.
Recent or temporary provider delays can resolve through normal worker ticks.

If the provider confirms the definitive disposition, retain the provider's
confirmation in the authorized operator audit system and use its opaque
evidence UUID. A missing search result alone cannot prove that a request was
never accepted. For `no-transfer`, verify that the original request cannot
still create a transfer and that funds did not move. For `returned`, verify
that the known transfer was reversed and no funds remain in transit. For
`recheck`, first confirm that the contradictory provider state has been
corrected. The next worker tick then checks the existing transfer through the
provider and may record settlement if both legs match. The operator command
records evidence and changes recovery state without initiating a transfer.

```sh
savings_operator review
savings_operator resolve --occurrence "$OCCURRENCE_ID" --evidence "$EVIDENCE_ID" \
  --resolution recheck --confirm-provider-evidence
```

## Isolated local exercise

Run the migration and worker harness from the root. It creates its own
synthetic users, testing enrollment, reservation, the scheduled worker,
timeout reconciliation and ledger isolation without connecting to a bank.

```sh
node --experimental-strip-types --test --test-concurrency=1 tests/automatedSavingsMigration.test.mjs
deno test --cached-only --no-lock --node-modules-dir=none supabase/functions/savings-transfer-worker/
```

To run just the Dwolla lifecycle case, add
`--test-name-pattern='Sandbox operator and worker'` before the test file.
It runs the operator, Edge handler, and database authorization against a
fake Dwolla transport. The fake provider accepts one transfer and drops the
reply. It then supplies a duplicate correlation result and the worker blocks
another due occurrence from the same checking account. After enrollment is
revoked, the worker recovers the linked debit while the credit is unavailable.
A later contradictory return goes to operator review. The operator records
corrected fixture evidence and the worker confirms both linked legs. The fixture
checks that there is one transfer POST and no change to Mintea balances or
transactions. A separate fixture revokes the schedule after a balance reading
but before authorization, then verifies that the owner can start a fresh review.
This verifies Mintea's lifecycle offline. Live Sandbox proof requires an
authorized test customer with two eligible synthetic funding sources.

For a local UI exercise, start an isolated Supabase CLI project and connect the
app to its loopback URL. Create a synthetic Mintea user and two owned, manual
USD **Cash or bank** accounts. Use only synthetic names and amounts.

Via the local database console, set the psql variables `household_id`,
`user_id`, `checking_id` and `savings_id` to those local fixture IDs. Then
classify the two fixtures and provision their bindings as the local database
operator.

```sql
begin;
update public.households set plaid_environment = 'sandbox' where id = :'household_id';
update public.accounts
set subtype = case when id = :'checking_id' then 'checking' else 'savings' end
where id in (:'checking_id', :'savings_id') and household_id = :'household_id'
  and owner_user_id = :'user_id' and type = 'depository' and currency = 'USD'
  and is_manual and plaid_item_id is null and plaid_account_id is null;

insert into public.automated_savings_programs (household_id, provider, active)
values (:'household_id', 'simulator', true);

insert into public.automated_savings_bindings
  (account_id, household_id, owner_user_id, provider, customer_reference, funding_reference, verified_until)
select id, household_id, owner_user_id, 'simulator', owner_user_id::text, id::text, now() + interval '30 days'
from public.accounts where id in (:'checking_id', :'savings_id')
  and household_id = :'household_id' and owner_user_id = :'user_id'
  and is_manual and plaid_item_id is null and plaid_account_id is null;

insert into public.automated_savings_simulator_accounts (account_id, available_cents)
values (:'checking_id', 100000), (:'savings_id', 0);
commit;
```

Serve the worker with `MINTEA_SAVINGS_SIMULATOR_ENABLED=true` and a distinct
local `MINTEA_SAVINGS_WORKER_SECRET`. The simulator also requires a local build
and the Supabase CLI gateway or loopback URL. Invoke the worker once to record
its heartbeat, then link the savings account to a private synced goal and use
the goal to review and authorize a schedule. Future
ticks execute due dates and reconcile outcomes. The Node harness uses fixture
dates to exercise due occurrences immediately.

Dwolla Sandbox is separately disabled by default. It requires
`MINTEA_DWOLLA_SANDBOX_ENABLED=true` and server-side Sandbox keys in the
worker, plus the workspace's verified enrollment. Provisioning Sandbox
resources and testing against Dwolla's network require an authorized
Sandbox operator.

Keep automated transfers closed to customers and continue offering manual plans
and transfer receipts. The December 27 provider evidence confirms Sandbox
application access and one fictional customer. Before expanding Sandbox testing,
obtain Open Banking, the intended partner, Instant Account Verification and Bank
Balance Check permissions. Verify two distinct same-owner synthetic funding
sources and a current checking balance. Rehearse submission, both linked legs,
returns and evidence-backed recovery in Sandbox. A live rollout also needs an
approved processor relationship, production account and consent enrollment,
applicable compliance and disclosures, and tested financial operations for
returns, partial settlements and customer support. The current schema and worker
accept only test providers.
