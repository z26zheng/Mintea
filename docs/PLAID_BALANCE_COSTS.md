# Plaid balance costs

Production uses cached balances by default. A user refresh still syncs transactions and can read Plaid’s cached balances through `/accounts/get`. Balance amounts may reflect the last bank update. The app displays a notice when a production refresh uses only cached balances for any connection.

Only an authenticated refresh of an owned, active production connection can request `/accounts/balance/get`. The server must reserve one request against both the household and service allowances before contacting Plaid. Each allowance resets naturally at the start of a UTC calendar month. The existing one-hour guard still applies to each connection. Sandbox balance requests and cached balance reads use the existing observation path.

## Operator control

Migration `20261227070000` creates a disabled policy in `mintea_plaid_balance.policy`. A database owner can enable production real-time balances after confirming Plaid’s contracted per-request cost and selecting both monthly request limits. Keep the household limit at or below the service limit. The service limit covers all production connections using this database. If several projects dispatch paid requests against the same Plaid agreement, allocate the agreement’s budget across the projects.

In an operator `psql` session, set `household_limit` and `service_limit` to the approved positive integers and update the policy together:

```sql
update mintea_plaid_balance.policy
set enabled = true,
    household_monthly_limit = :'household_limit'::integer,
    service_monthly_limit = :'service_limit'::integer
where singleton;
```

Disable new reservations with this update. Previously issued reservations expire within 30 seconds.

```sql
update mintea_plaid_balance.policy set enabled = false where singleton;
```

When either cap is reached, Mintea uses cached balances where the observation rules allow. Lowering a cap takes effect for subsequent reservations. Re-enabling the policy preserves the current month’s usage. Cached reads, transactions, disconnect, and reconciliation continue under their existing rules.

The worker waits up to three seconds for a production reservation. A late
grant cannot start a paid call. A failed cached read can still require a
reconnect or a coverage warning. Count an uncertain reservation against the
limit during [free launch funding](roadmap/P14-pricing.md#fund-the-free-launch).

## Usage and billing reconciliation

The private `service_usage` and `household_usage` tables contain UTC month buckets and counts. The household table also carries Mintea household IDs. The tables contain no access tokens, balance amounts, transaction details, or provider payloads. The app receives only a cached-balance indicator.

A reservation consumes one request even if the worker stops, the provider rejects the request, the response is lost, or the database write fails. Compare these conservative usage counts with Plaid’s invoice when reviewing the budget. Keep current-month counters intact. Production reservation issuance pauses in the final 30 seconds of each month to leave time for an in-flight provider request to finish.

Apply the migration before or together with the `plaid-sync` deployment. Applying it first makes earlier workers skip production real-time refreshes. Deploying the function first makes it use the cached path until it can verify a reservation.
