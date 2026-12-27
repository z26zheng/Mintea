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

Run this check from a checkout with the intended backend contract after its
workers have been verified and the deployment record has been published.
Set `EXPECTED_REVISION` to the full Git SHA from the approved deployment,
`FREE_PLAN` to the [reviewed free plan](roadmap/P14-pricing.md#fund-the-free-launch),
and `PROVIDER_BUDGET` to a private JSON file containing the three required
numbers below. Include the fourth when relying on free provider capacity.

| Field | What to enter |
| --- | --- |
| `rentCastMonthlyRequestCap` | The number of reservations budgeted in a UTC month, including any retained reservations after a pause. |
| `rentCastMonthlyCostUsd` | The maximum RentCast cost in any provider billing month at that request cap. Include any minimums, existing commitments and overlapping UTC resets. Use zero only with confirmed zero exposure. |
| `otherMonthlyCostUsd` | Other monthly commitments covered by the plan's `otherProviderUsd`, without counting RentCast or Plaid again. |
| Optional `confirmedFreeRentCastRequests` | Maximum requests per UTC month covered at no cost under verified terms, after reserving for other projects and overlapping billing periods. A positive request budget with zero cost requires this allowance to cover the entire budget. |

Use the authorized PostgreSQL connection for the intended project. Keep both
inputs and the snapshot outside source control and shared output.

```sh
umask 077
FREE_DIR=$(mktemp -d)
node scripts/pricing.mjs --sql-free-rollout > "$FREE_DIR/snapshot.sql"
psql -XqAt -v ON_ERROR_STOP=1 -f "$FREE_DIR/snapshot.sql" > "$FREE_DIR/exposure.json"
jq -s --arg revision "$EXPECTED_REVISION" \
  '{plan: .[0], providerBudget: .[1], snapshot: .[2], expectedRevision: $revision}' \
  "$FREE_PLAN" "$PROVIDER_BUDGET" "$FREE_DIR/exposure.json" > "$FREE_DIR/rollout-input.json"
node scripts/pricing.mjs --check-free-rollout < "$FREE_DIR/rollout-input.json"
```

The query combines the same inventory with household, pilot and monthly
reservation and policy totals in one read-only statement. The snapshot must
come from the current UTC month, be at most 15 minutes old and match the
checkout's schema contract and the independently supplied deployment SHA.
If the policy migrations are unavailable or the workers are still awaiting
verification, hold rollout. The original inventory query above remains
available for pre-cutover reconciliation where its inventory tables exist.

| Plan bound | Evidence checked |
| --- | --- |
| `households` | All stored households, including inactive and Sandbox households that can incur service costs. |
| `legacyItems` | Saved and known detached Production Item candidates. |
| `pendingItems` | Unidentified Production exchanges, unattributed removal fences, and pilot dispatch reservations that could still become an additional charge. |
| `newItemsCap` | The enabled pilot's entire remaining global lifetime allowance, even if today's household limit is smaller. |
| `monthlyCallCap` | The greater of current UTC month Production balance reservations and the enabled service cap. |
| Private RentCast cap and `otherProviderUsd` | The greater of current UTC month estimate reservations and the enabled service cap. The plan must also fund the entered RentCast costs and other monthly commitments. |

The pilot ledger retains reservations for unsuccessful attempts and has no
provider Item reference. By default, budget every spent unit in
`pendingItems` even when the pilot is paused. To remove double counting after
private reconciliation, add an optional `pilotReconciliation` object to the
rollout input. Set `snapshotUtc` and `spent` to the exact snapshot timestamp
and pilot spent total. Set `accountedUnits` to the count of reservations
already covered by another funded line or proven to add no charge during
the runway. Reconcile each excluded dispatch separately. A saved Item can
already be funded in `legacyItems`, but that match alone cannot establish the
outcome of both the Link and exchange dispatch. For expired or removed Items,
confirm any remaining charge for the provider month and include it in the
plan before excluding associated units. Leave every unresolved outcome in the
budget.

The check prints a decision and blocker names only. It exits 0 when the
reviewed model and snapshot fit, 1 on a hold and 2 for invalid CLI input.
Collect a new snapshot after any rollout, reservation policy change or
update to provider reconciliation. The database can measure reservations,
including some requests that never reached the provider. Confirm remote
inventory, prior charges, account-wide activity, quotas and invoices with
the provider before spending or expanding access. A passing check makes no
changes to the deployment.
