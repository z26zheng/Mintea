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
  warnings or consent due to expire within 14 days. `reconnect_suggested`
  measures eligibility for the owner-facing reconnect prompt. Unsupported Items
  route to statement import and have their own measure. Prompt delivery and
  successful reconnects are outside this data.
- `setup_pending` means account setup remains incomplete. `recent_transaction_sync`
  and `stale_transaction_sync` describe the last committed transaction sync,
  split at 120 hours. A commit can contain zero new transactions. Missing
  timestamps and timestamps in the future contribute to
  `no_observed_transaction_sync`. These fields cannot establish balance
  freshness or explain what delayed an update.
- `owners_with_an_unmapped_item` gives a portfolio-wide prevalence band for at
  least one Item with a missing or unrecognized institution ID. Those Items
  cannot be attributed to an institution.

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
size, reconnect eligibility, and freshness. Check whether a candidate
connector supports the same institution and required account types. Each
snapshot covers current saved Items. Failed Link attempts, removed Items,
transient refresh errors, and attempts later repaired are missing or
incompletely captured. Compare approved snapshots as separate observations
and keep them within operator access. Filtering by individual, smaller cohorts,
or repeated near-identical slices can undermine the suppression thresholds.
