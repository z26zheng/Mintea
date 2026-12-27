# Plaid institution reliability snapshot

Use this operator report to find institutions with signs of trouble
across saved connections and decide where to evaluate alternate connector
coverage. Run it through the approved PostgreSQL operator connection with
read access across Plaid Items. The query runs in a read-only transaction and
fails if row-level security would limit its input to an incomplete view.

```sh
psql -X -qAt -v ON_ERROR_STOP=1 -f scripts/institution-reliability.sql
```

The report returns JSON from one database snapshot. It uses the Item's stored
Plaid environment, includes revoked Items still on file, and excludes Items with
a requested disconnect. Institution keys are public Plaid IDs. Resolve them
against a verified provider catalog when comparing coverage.

## Reading the report

- `connected_owner_cohort` is a band for distinct owners with a saved Item at
  the institution. Each prevalence band is the share of those owners with at
  least one Item matching the measure. Several measures can apply to an owner.
- `recorded_failure` covers unsupported Items, recorded sign-in or other Item
  errors, revocations, and expired consent. `consent_expiring` covers saved
  warnings or consent due to expire within 14 days.
- `unsupported` includes saved Items with `ITEM_NOT_SUPPORTED` or
  `INSTITUTION_NO_LONGER_SUPPORTED` in their current error state. It also
  includes an unresolved setup rejection and a cached or real-time balance
  rejection when the rest of the connection is healthy. A successful
  transaction refresh can coexist with either balance rejection. The owner
  can import statements for an unsupported connection. A balance-only
  warning directs them to their bank for the current amount. Temporary
  provider unavailability and product-specific errors do not qualify.
- `reconnect_suggested` estimates eligibility for the owner-facing reconnect
  prompt from saved Item status and consent. An unsupported connection is
  excluded. Expiring or expired consent takes priority over a balance-only
  warning because the owner can renew transaction access.
  An owner can still qualify through another Item. Prompt delivery and successful
  reconnects are outside this data.
- `setup_pending` means account setup remains incomplete. `recent_transaction_sync`
  and `stale_transaction_sync` describe the last committed transaction sync,
  split at 120 hours. A commit can contain zero new transactions. Missing
  timestamps and timestamps in the future contribute to
  `no_observed_transaction_sync`. These fields cannot establish balance
  freshness or explain what delayed an update.
- `owners_with_an_unmapped_item` gives a portfolio-wide prevalence band for at
  least one Item with a missing or malformed Plaid institution ID. Resolve
  well-formed IDs against the provider catalog separately.

The report lists institutions with at least 20 distinct owners and 20 distinct
households. Each reported band requires at least 10 distinct owners and 10
distinct households on both sides of the measure. A household on the affected
side must contain a matching Item. A `null` band means the report cannot
disclose a value. This includes no, few, or nearly all owners matching a
measure, as well as insufficient household diversity. An empty list provides
insufficient evidence to compare institutions. The query emits bands only and
keeps identifiers for owners, households and Items, free text, raw errors, and
individual timestamps inside the database.

Review disclosed unsupported and recorded failure bands alongside the cohort
size, reconnect eligibility, and freshness. The snapshot covers current saved
Items. A Link search with no match, a failed attempt before an Item was saved,
or a removed Item cannot enter the report. Temporary refresh failures and
conditions resolved by later syncs can also be missing from the snapshot.
Assess current availability and account-type support with a verified provider
catalog and a suitable provider test. Compare approved snapshots as separate
observations and keep them within operator access. Filtering by individual,
smaller cohorts, or repeated near-identical slices can undermine suppression.

The local report fixture splits ten affected owners and households evenly
between the two permanent errors. Their combined `unsupported` band is
disclosed and neither raw error code appears in the output.
[Report fixture](../tests/institutionReliability.test.mjs)
