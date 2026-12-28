# RentCast estimates and spending limits

A household can enter a property value manually. Optional estimates send
an address and any provided property details to RentCast. Before launch,
verify the right to share these details, permitted use, retention, billing
period, included requests, retry pricing and production quota. Address
search through Photon or the US Census is a separate service. Monthly
estimates require a [versioned consent receipt](PROPERTY_ESTIMATE_CONSENT.md).
The [market-review hold](PROPERTY_ESTIMATE_CONSENT.md#property-lookups-during-the-market-review)
takes precedence over these settings and budgets.

## Two controls

The [Edge worker](../supabase/functions/property-value/index.ts) requires
`MINTEA_PROPERTY_RENTCAST_ENABLED=true` and its server-only provider key.
The [database policy](../supabase/migrations/20261227100000_limit_property_estimates.sql)
also starts disabled. Keep the worker setting off until the updated worker
and schema are verified together. During the first budget rollout, the
[backend deployment](RELEASE.md#what-runs-on-main) drains the older property
worker before applying the migration.

Set hard limits per UTC calendar month for the whole service and each
household. Reserve capacity for any other applications on the same provider
account and for any usage before the cutover in the same provider billing
period. A different provider billing cycle may cover parts of two UTC months.
Budget for both or use a stricter upstream limit. Include the maximum cash
cost in the [household budget](roadmap/P14-pricing.md) once, including any
commitment that applies at zero requests.

After the operator approves a budget, set both positive integer limits
in a private database owner session. The household limit cannot exceed
the service limit. Use approved values for the two psql variables.

```sql
update mintea_property_estimates.policy
set household_monthly_limit = :'household_limit'::integer,
    service_monthly_limit = :'service_limit'::integer,
    enabled = true
where singleton;
```

Stop new reservations with the following statement. Also turn off the
Edge setting when rolling back a worker or pausing the integration.

```sql
update mintea_property_estimates.policy set enabled = false where singleton;
```

## Verify and reconcile

An approved preview, single-property refresh or bulk refresh consumes a unit
from both counters for each permitted outbound attempt. Only the worker can
request a unit. Saved properties require the current owner and property
revision. Bulk updates additionally require active monthly consent and an
estimate at least 25 days old or no prior valuation. A paused or exhausted
budget stops the batch and leaves deferred properties unchanged.

A pending saved-property request prevents another single or bulk refresh
of that property from spending a unit for up to one minute. This includes
a retry after a provider failure updates the saved property. Bulk refreshes
can continue with other properties. If a single refresh loses its response,
reload the saved property before requesting another estimate. You can still
set a manual value. Saving a new property with a manual value cancels the
form's wait for a preview.

A dispatch grant lasts up to 30 seconds and closes before the session's
recorded expiry or the UTC month boundary. A timeout, lost response or failed save may
consume a unit. Pausing and reopening the policy keeps the same usage.
Counters contain no address. Compare service counts with provider statements
privately. Reservations can exceed dispatched requests. Confirm invoices directly.

```sql
select month_start, requests from mintea_property_estimates.service_usage
order by month_start desc limit 3;
```

Before opening either control, rerun the [local ledger rehearsal](../scripts/local-ledger-property-budget.mjs).
It uses fictional properties and held database locks to check contention,
a lost reply, a session expiring during a wait, overlapping refreshes,
a retry after a provider error changes the revision and manual edits after
exhaustion. Verify live metering with the provider and confirm customer
consent before expanding access.
