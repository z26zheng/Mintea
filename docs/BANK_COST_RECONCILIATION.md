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
