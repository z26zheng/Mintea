# Plaid recurring exposure snapshot

Use this aggregate to reconcile Mintea's Plaid inventory with authorized
provider billing evidence. Run it from the repository root in a fresh,
already authorized PostgreSQL operator connection to the intended deployment.

```sh
psql -XqAt -v ON_ERROR_STOP=1 -f scripts/bank-cost-reconciliation.sql
```

The statement runs read-only with a timeout. It requires existing access to
the full private inventory and fails if row-level security would hide part of
it. The JSON contains only global counts by recorded environment and a UTC
snapshot timestamp. It creates no backup and needs no provider call or bank
credential. Keep the report in the operator workspace.

## Interpret the counts

`production` and `sandbox` each contain the same fields. A saved Item uses its
stored environment and an exchange uses the environment recorded when it
started. Changing the household's Link environment does not reclassify its
earlier Items. Before Mintea recorded environments, the migration labeled
existing Items Production. Consider that assumption when reconciling legacy
inventory.

| Field | Meaning |
| --- | --- |
| `saved_item_candidates` | Stored Plaid Items without recorded provider removal. Includes setup pending, disconnect requested, sign-in required, errors, expiration warnings and locally revoked Items. Local status alone cannot establish billing cessation. |
| `saved_items_with_confirmed_removal` | Stored rows with local evidence of provider removal through a removal fence, disconnect receipt, or completed provider removal recorded during account deletion. Excluded from saved candidates. |
| `saved_candidate_status` | Counts of saved candidates by Plaid Item status. These buckets partition the saved candidates. |
| `saved_candidates_with_disconnect_requested`, `saved_candidates_with_setup_pending` | Two subsets of saved candidates. They can overlap each other and the status buckets. |
| `linked_financial_account_rows`, `saved_candidates_without_linked_accounts` | Current unmerged, undeleted account rows linked to saved candidates, and the count of saved candidates with none. Hidden rows still count. One Item can have several financial accounts. Billing comparisons use Items. |
| `known_detached_item_candidates` | Distinct provider Item references in open exchanges or surviving evidence of past attachment, without a saved row in that environment or recorded provider removal. Multiple receipts for one reference count once. |
| `unidentified_open_exchange_receipts` | Open, unattached exchange attempts without a known provider Item reference. A request may have stopped before creating an Item, or the provider may have accepted it before Mintea recorded a reply. |
| `legacy_open_exchange_receipts` | Open, unattached exchanges without provider removal evidence that predate saved session binding or were reopened from an earlier closure. Some also contribute to another count. |

The global `unattributed_local_removal_fences` counts local retirement markers
with neither confirmed provider removal nor a surviving Item or exchange
reference. These markers lack environment coverage. Keep them outside the
Production Item count and reconcile them against authorized provider evidence.

For a pricing sensitivity check, start with Production `saved_item_candidates`
plus Production `known_detached_item_candidates`. Keep the unidentified
receipts and unattributed fences separate until their outcomes and environments
are established. Sandbox inventory stays outside the Production model.

A local snapshot can miss provider-only orphans, missing exchange evidence,
and traffic from another project on the same provider account. It cannot
reconstruct a billing period, trial quota consumption, product subscription
activation, usage charges, credits or minimums. Confirm the provider's
inventory and contract, then reconcile the relevant period's invoice before
using the counts for a recurring cost commitment or public pricing decision.

## Check the funded free rollout

Run this from the checkout matching the verified deployment. Start with the
[free plan](roadmap/P14-pricing.md#fund-the-free-launch) and the current
provider terms. Keep customer data, identifiers, credentials and invoice
text out of all inputs. Use only aggregate numbers in an operator directory
outside source control, shared folders and CI.

### Review provider obligations

Create a private worksheet. Its blank entries prevent accidental approval.
Enter whole counts and nonnegative USD amounts with up to four decimal
places. Use zero only for verified zero exposure.

```sh
umask 077
FREE_DIR=$(mktemp -d)
PROVIDER_BUDGET="$FREE_DIR/provider-budget.json"
node scripts/pricing.mjs --example-provider-budget > "$PROVIDER_BUDGET"
```

| Field | What to enter |
| --- | --- |
| `inventoryReviewedOn` | Today's UTC date as `YYYY-MM-DD` after checking account-wide usage, approval, contract, remaining capacity, invoice boundaries and open liabilities. Repeat after a change, even on the same day. |
| `additionalBillableItems`, `removedBillableItems` | Additional recurring Items missing from the local candidate counts, including other projects on this budget, and separate already removed Items still owed on the provider invoice. Fund both in `legacyItems`. Count each once. |
| `additionalPendingItems` | Unresolved exposures outside the snapshot. Include provider-only attempts and outstanding tokens unless already budgeted. Leave uncertain outcomes funded. |
| `remainingItemCapacity`, `plannedPilotUnits` | Verified unused provider capacity after reserving for uncertain outcomes, other projects and already-issued tokens, and the entire additional lifetime allowance intended for this pilot. Use a finite approved ceiling even on a metered contract. Removing an Item does not restore a Plaid trial slot. |
| `otherBankCallsCovered` | Enter `true` only after confirming that repair, account and institution lookup, sync pages, retries and other operations outside the caps add no unfunded marginal charge. Unknown or unbounded metered paths hold rollout. |
| `balanceUtcMonths`, `rentCastUtcMonths` | Maximum number of Mintea UTC calendar months that can overlap a single provider billing window. Use 1 for a matching UTC month. Use 2 or 3 only after checking reset times, short months and daylight saving changes. A longer or unknown window needs separate review. |
| `additionalBalanceCalls` | Maximum additional calls on the same invoice outside the measured Mintea reservations. Include legacy activity and commitments on the same budget. |
| `rentCastMonthlyRequestCap` | Upper bound for Mintea estimate requests in any provider billing window. Include retained reservations, planned limits, retries and charges missing locally. |
| `rentCastIncludedRequests`, `rentCastMonthlyFeeUsd`, `rentCastExtraRequestUsd` | Remaining included requests per provider month after other projects, base fee including any commitment, and cost per additional request. Round up for stepped pricing. If a price cannot be safely bounded, leave estimates off. |
| `otherMonthlyCostUsd` | Other monthly commitments funded by the plan’s `otherProviderUsd`. Exclude bank, property and receipt charges already listed separately. |
| `extraBankInvoices` | Additional bank bills due during the three-month launch reserve beyond the three already funded. Include even a partial extra invoice at the full maximum bill. |
| `extraRentCastInvoices`, `otherAdvanceUsd` | Count additional estimate invoices beyond three and enter the total extra dollars due early to all remaining providers, excluding separate receipt payments. Each extra estimate invoice includes the base fee and all maximum overages. Together with extra receipt payments these require at least that much in the plan’s `otherProviderAdvanceUsd`. |
| `outstandingCostsUsd` | Setup costs, prior unpaid invoices and other cash liabilities outside the monthly amounts. Fund these once through `pendingCostsUsd`. |

Check the [payment dates](roadmap/P14-pricing.md#invoice-timing) separately
from the UTC usage windows. One bill can cover multiple UTC months. A short
cycle can also collect four payments in three calendar months. Review both
before entering zero extra bills.

The estimate budget includes the monthly fee plus every request above
the included quota at the extra request rate. For example, a $20 fee with
six included requests and $1 per extra request costs $70 at 56 requests.
A flat fee with no extra rate needs enough included requests to cover the
entire allowance. This is a fictional example.

### Budget for new households

The [market and signup hold](ACCOUNT_ELIGIBILITY.md) is independent of this budget. It starts closed. Raising a budget cannot open signup.

The [registration policy](../supabase/migrations/20261227140000_limit_new_registrations.sql)
starts inactive. It applies a separate lifetime limit when activated. The
funded launch check requires an active policy. The [read-only inventory](../scripts/pricing/free-rollout-snapshot.sql)
reads its lifetime limit and usage alongside household counts. It also
verifies that the same bootstrap, trigger and permissions checked for
deployment are still in place. The check changes no settings.

Each new Auth record uses one slot when the transaction commits, including
unconfirmed accounts, first-time OAuth and admin-created users. A failed
bootstrap rolls back. A lost reply after commit still counts. Confirmation
of an existing record, sign-in, profile edits and Family moves do not use
slots. Deletion and expiration do not refill them. A Family invitation
may require the recipient to create a new account. Budget promised seats.

### Activate a funded pilot

Before first activation, review the intended rollout, freeze new signup
and admin provisioning during cutover, and confirm sign-in and recovery
still work for existing users. The operator can set an initial limit of
zero in a private database owner session. This also closes first-time
signup by clients that do not check availability. Activation is permanent.
Only an authorized operator can change the cumulative limit afterward.

```sql
update mintea_registration.policy
set activated = true, lifetime_limit = 0
where singleton and not activated
returning activated, lifetime_limit, used;
```

Run the inventory and funding checks below while signup is closed. Review
the proposed number of remaining registrations and any commitments. After
a pass, use the snapshot's exact `used` and `lifetime_limit` as the two
reviewed values below. Set `approved_remaining` to the funded additional
seats. This is a cumulative limit, with no monthly reset.

```sql
update mintea_registration.policy
set lifetime_limit = used + :'approved_remaining'::bigint
where singleton and activated
  and used = :'reviewed_used'::bigint
  and lifetime_limit = :'reviewed_limit'::bigint
  and :'approved_remaining'::bigint >= 0
returning activated, lifetime_limit, used;
```

If no row changes, take a fresh snapshot and review the new state. Repeat
the funded check with the **actual** remaining allowance before reopening
signup. Test registration with a disposable identity in the intended
environment and count that slot. Verify returning email and OAuth users,
existing confirmations, password recovery, Family actions, export and
deletion. To stop allocating new slots immediately, set `lifetime_limit`
to zero on the active singleton. Preserve `used` and the policy row.

Only a boolean is public. A full pilot offers sign-in, resend, a sample
household, Help and another availability check. A timeout or older server
leaves the normal form usable. The database decides on creation. The
boolean does not measure unrelated Auth provider or rate-limit settings.

### Prepare the enrollment worksheet

```sh
ENROLLMENT="$FREE_DIR/enrollment.json"
node scripts/pricing.mjs --example-enrollment > "$ENROLLMENT"
```

After the snapshot below, fill in these fields before assembling the input.

| Field | What to enter |
| --- | --- |
| `snapshotUtc` | Copy the exact `snapshot_utc` from this inventory. Check settings and outstanding registrations against the same snapshot. |
| `mode` | Use `paused` when new registrations are closed, or `limited` after testing an enforced upper bound across email, OAuth, invitations and admin-created users. An open signup page, a campaign target or an email rate limit cannot prove this bound. Leave it blank if unknown or unrestricted. |
| `remainingRegistrations` | Maximum additional registrations allowed over the funded period, including planned increases. Cover at least `max(0, lifetime_limit - used)` from the same snapshot. Use zero for a paused plan. |
| `pendingHouseholds` | Additional households that can still be created outside that limit, including in-flight work and outstanding commitments missing from the inventory. Count each once. |

The inventory counts existing households and sets aside space for every
additional member of a shared household to move out. For example, three
people in one Family can occupy three households. An empty household still
counts. At 100 households with no Family splits, $2 service per household
and $100 fixed costs per month, three months cost $900. Allowing 50 more
registrations raises the reserve to $1,200. Include a separately funded
buffer for support, storage and changes in cost per person.

For `unverified_registration_policy`, verify the active policy, bootstrap,
trigger, permissions and deployed release first. For `unverified_enrollment_limit`
or `unreviewed_registrations`, check the updated worksheet against the
database. For `unfunded_enrollment` or `household_exposure`, raise
the funded household count and cash reserve or reduce future admissions.
Do not restrict sign-in, recovery, Family exit, export or deletion. Monitor
remaining capacity and recheck before adding seats or renewing a limit.

### Budget for receipts

Use the [capacity estimator and server allowance](RECEIPT_CAPACITY.md#limit-new-attachments).
Check the provider’s meters against the same inventory. Keep file names,
paths, object IDs, owners and invoice text out of this worksheet.

```sh
RECEIPT_BUDGET="$FREE_DIR/receipt-budget.json"
node scripts/pricing.mjs --example-receipt-budget > "$RECEIPT_BUDGET"
```

| Field | What to enter |
| --- | --- |
| `snapshotUtc` | Copy the exact inventory timestamp after reconciling the provider meters. |
| `plannedRemainingBytes` | Maximum additional bytes to permit over the runway, including any planned increase. Cover at least `max(0, lifetime_limit_bytes - used_bytes)`. A paused service can still review a funded increase. |
| `outsideLedgerBytes` | Storage already used or promised outside the receipt rows. Include orphaned objects, unrecorded copies, commitments and other projects sharing this budget. |
| `storageBudgetBytes` | Confirmed upper limit for all these stored bytes after reserving a safety buffer. |
| `monthlyEgressBytes`, `monthlyEgressBudgetBytes` | Forecast peak receipt transfers for the largest funded library and the available provider-window budget after unrelated traffic and a buffer. Include repeat reads and all billed transfer legs. Use positive coverage whenever files can exist. |
| `billableCopiesPerRead` | Count at least one full-file transfer per download. Use two when both Storage and Edge count against the same meter. The forecast must cover at least one read of the largest existing or permitted file across these legs. Review separate meters individually. |
| `repeatReadsCovered` | Enter `true` only after confirming that repeat downloads cannot generate unfunded costs. Review provider limits, overages and access under load. An upload cap alone is insufficient. |
| `monthlyCostUsd`, `extraPaymentsUsd` | Additional monthly storage and transfer charges at these limits, and additional upfront payments beyond three months. Include them once in `otherProviderUsd` and `otherProviderAdvanceUsd` respectively. Use zero only if already included in funded capacity. |

The check adds stored and reserved bytes in every state, bytes outside
the ledger, and the larger of current or proposed upload capacity.
For example, 490 MB in the ledger, 10 MB elsewhere and 300 MB of new
uploads need 800 MB of funded capacity after buffers. A separate 1 GB
of lifetime usage can include removed files. Only its unspent allowance
adds future exposure.

For `unverified_receipt_policy`, check the active policy, release and
trigger permissions. For `missing_receipt_budget` or `unreviewed_receipt_uploads`,
check the worksheet against fresh counters. For `receipt_storage_exposure`,
reduce future admissions or fund the additional bytes. For
`receipt_egress_exposure` or `unbounded_receipt_reads`, resolve download
capacity and cost before expansion. Preserve access and deletion.

### Compare the deployed limits

Set `EXPECTED_REVISION` to the full independently verified Git SHA of
the deployed backend and `FREE_PLAN` to the reviewed free plan file.
Keep new enrollment off in Edge until the updated workers have been verified
and the previous workers have drained. Include the intended lifetime units
in the review even while the database policy is paused. Use an authorized
operator connection to the intended project.

```sh
node scripts/pricing.mjs --sql-free-rollout > "$FREE_DIR/snapshot.sql"
psql -XqAt -v ON_ERROR_STOP=1 -f "$FREE_DIR/snapshot.sql" > "$FREE_DIR/exposure.json"
```

Verify enrollment, receipt usage and [operating expenses](OPERATING_COSTS.md)
against that inventory. Generate `node scripts/pricing.mjs --example-operations`
into `$FREE_DIR/operations.json` and replace the illustrative values. For
`--report-operations`, use the funded household count, zero payers and a
three-month payout period. Use the smaller of the household count and the
sum of legacy, pending and new Item limits as `checkoutLimit` to budget
incremental bank traffic. This reserves capacity only. Free has no checkout.
The rollout digest binds the numeric worksheet, prices and snapshot. Cover
at least `busy.fixedUsd` in fixed costs, `busy.receiptUsd` in the receipt
worksheet and `busy.pendingCostsUsd` **in addition** to outstanding provider
invoices. Combine the six private files.

```sh
jq -s --arg revision "$EXPECTED_REVISION" \
  '{plan: .[0], providerBudget: .[1], snapshot: .[2], enrollment: .[3], receiptBudget: .[4], operations: .[5].operations, expectedRevision: $revision}' \
  "$FREE_PLAN" "$PROVIDER_BUDGET" "$FREE_DIR/exposure.json" "$ENROLLMENT" "$RECEIPT_BUDGET" "$FREE_DIR/operations.json" > "$FREE_DIR/rollout-input.json"
```

The read-only query collects the inventory, household count, policy limits,
receipts and reservations for the current and two previous UTC months in one
statement. Snapshot version 5 must match the published contract and revision,
be from the current UTC month and be at most 15 minutes old. Missing policy
migrations or an unpublished backend hold rollout. The original inventory
query above remains available when its tables exist.

| Plan bound | Evidence checked |
| --- | --- |
| `households` | Stored households including inactive and Sandbox households, extra Family members who may leave, pending commitments and remaining allowed registrations. |
| Receipt capacity | All recorded and outstanding stored bytes, other usage, remaining upload capacity, download coverage and associated costs. |
| `legacyItems` | Saved and known detached Production Item candidates plus additional and removed billable Items. |
| `pendingItems` | Unidentified Production exchanges, unattributed removal fences, additional uncertain exposures and pilot reservations whose costs are unresolved. |
| `newItemsCap` | Planned lifetime units must fit provider capacity and the funded plan. The entire enabled global allowance must fit the plan and the reviewed units even if the household cap is smaller. |
| `monthlyCallCap` | Retained balance reservations across the applicable provider window plus additional calls. Keep live Balance disabled for this free release. |
| Estimate cap and `otherProviderUsd` | Retained and possible estimate requests across the billing window must fit the reviewed cap. The plan must fund that cap and all other monthly commitments. |

The check compares service counters to the sum of household counters. It
uses the higher of this month's reserved units and the enabled cap. For a
window spanning multiple months, it compares every possible combination
of adjacent previous reservations and future monthly limits that includes
the current month. At a 28-request cap with 35 requests still charged from
last month, a two-month window requires 63 requests. A pause retains the 35
and any current reservations. Review earlier unpaid invoices separately.

The pilot ledger keeps unsuccessful reservations and has no provider Item
reference. By default, every spent unit remains in `pendingItems`. After
private reconciliation an optional `pilotReconciliation` object can
remove double counting. Set `snapshotUtc` and `spent` to the exact snapshot
timestamp and pilot spent total. Set `accountedUnits` to the count of units
already funded elsewhere or proven to add no charge during the runway.
Reconcile each exclusion. A saved Item alone cannot establish the outcome
of both Link and exchange dispatches.

### Confirm the review

Review the complete input, including any reconciliation, then generate its
ID. Copy that ID into the top-level `reviewedRollout` field of the same file.

```sh
node scripts/pricing.mjs --id-free-rollout < "$FREE_DIR/rollout-input.json"
node scripts/pricing.mjs --check-free-rollout < "$FREE_DIR/rollout-input.json"
```

The ID detects changes to the plan, enrollment, receipt budget, provider terms, deployment, snapshot or
reconciliation. It cannot establish the identity of the reviewer or confirm
a provider invoice. The check prints only a decision and blocker names. It
exits 0 on pass, 1 on hold and 2 on invalid CLI input. A pass changes no
settings and authorizes no purchase. Recheck with fresh evidence after a
deployment, policy change or invoice adjustment. If the database pilot
was disabled at preflight, verify the actual enabled cap while Edge
enrollment is still off. Preserve repair, removal and cleanup throughout.

### Size signup from available cash

With a fixed reserve, use `--report-free` or the calculator’s **Fund the free
launch** panel to find the total households that cash can fund for three
months. The model first sets aside overhead, provider costs, unpaid bills and
early payments, then rounds down to whole households. Enter the full cost of
serving each household. A zero per-household cost leaves capacity unknown.

For the reviewed rollout, write the optional report to the private directory.

```sh
node scripts/pricing.mjs --report-free-rollout < "$FREE_DIR/rollout-input.json" > "$FREE_DIR/capacity.json"
```

`cashFundedRemainingRegistrations` subtracts existing households, possible
Family separations and commitments outside the signup limit.
Both cash and registration counts stop at the reviewed household limit.
Reprice the next tier and verify performance before increasing capacity. `additionalRegistrationSlots` shows the room beyond the larger of
the live and planned allowances. Check `liveSlotsToCut` and
`plannedSlotsToCut` if either allowance exceeds the funded plan. If
`existingObligationsCovered` is false, fund current obligations before
opening new slots. The report uses the same exit codes as the check and
withholds capacity when required evidence or provider limits cannot be verified.

Choose a total remaining allowance within the reviewed plan, enter it in the
enrollment worksheet, and repeat the review before updating the policy.
Use that total for `approved_remaining`. Record the next funding review before
the three-month window ends. Pause new registrations if funding has expired.
