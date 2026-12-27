# Plaid balance costs

Ordinary Production refreshes sync transactions and can read Plaid’s cached balances through `/accounts/get`. These balances may reflect an earlier bank update. The app uses its existing cached-balance notice. Reconnecting verifies consent and runs a transaction-only sync. Sandbox refreshes can request live balances when due.

A complete cached observation resolves a saved balance warning for that Production connection. A partial, empty, skipped or superseded observation can leave the warning in place. The freshness notice still advises checking the bank for current balances.

## Production balance policy

Migration `20261227070000` creates a disabled policy in `mintea_plaid_balance.policy`. Keep it disabled for the free release, including during deployment while earlier workers may still serve requests. The current `plaid-sync` worker serves cached Production balances regardless of the policy setting.

To stop new reservations from an earlier worker, a database owner can disable the policy. Previously issued reservations expire within 30 seconds.

```sql
update mintea_plaid_balance.policy set enabled = false where singleton;
```

A future live balance action requires explicit confirmation for one owned, active Production connection and a funded policy. The reservation helper checks both household and service limits before `/accounts/balance/get`. Limits use UTC calendar months, and each connection has a one-hour cooldown. The helper waits up to three seconds for a claim and drops a late grant. Allocate the service budget across projects if they share the Plaid agreement.

## Usage and billing reconciliation

The private `service_usage` and `household_usage` tables contain UTC month buckets and counts. The household table also carries Mintea household IDs. The tables contain no access tokens, balance amounts, transaction details, or provider payloads. The app receives only a cached-balance indicator.

A reservation consumes one request even if the worker stops, the provider rejects the request, the response is lost, or the database write fails. Compare these conservative usage counts with Plaid’s invoice when reviewing the budget. Keep current-month counters intact. Production reservation issuance pauses in the final 30 seconds of each month to leave time for an in-flight provider request to finish.

Include uncertain reservations in [free launch funding](roadmap/P14-pricing.md#fund-the-free-launch). A failed cached balance read can still require a reconnect or a coverage warning.
