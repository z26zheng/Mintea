# Check actual operating margin

Use the two most recent completed UTC calendar months to review a paid pilot
before any wider rollout. Close the books and reconcile each month against
store reports, provider invoices, operating expenses and household counts.
Work with the same product scope and cost allocation in both months. The
check requires at least 20% operating margin in each month and revenue from
paying households in both. It uses whole-cent arithmetic, even at the margin
boundary.

## Run privately

From the repository root, use Node 22. Set `ACTUALS` to a new file in a private
directory outside Git, shared folders and CI. Keep reports in the same private
workspace. The example contains fictional amounts and always produces a hold.

```sh
umask 077
node scripts/pricing-actuals.mjs --example > "$ACTUALS"
node scripts/pricing-actuals.mjs --report < "$ACTUALS"
node scripts/pricing-actuals.mjs --check < "$ACTUALS"
```

Replace every fictional amount with an aggregate from the closed records.
Keep the input marked `illustration` while preparing it. Once each month is
reconciled, set its `reconciledOn` date and change `source` to `reconciled`.
Use zero for a cost only when the records establish no charge. Leave a month
unreconciled while a material invoice or expense is unresolved. The current
month, duplicates, gaps and a stale pair produce a hold. A reconciliation
date must be a real UTC date after its month ended and no later than today.
For example, a check on January 7 needs November and December.

`--report` shows both monthly results in date order. `--check` returns only
the decision and fixed blocker codes. Each exits 0 on pass, 1 on hold and 2
for invalid input. Blocker positions count from the older supplied month.
The script runs offline. Keep names, account or provider identifiers,
transaction-level records, credentials and contract text out of its input.

## Prepare the monthly totals

Use integer USD cents, up to 1,000,000,000,000 cents in absolute value per
field. Positive cost entries are expenses. Use a negative cost only for a
documented net credit to that category in the closed records.

| Field | Monthly input |
|---|---|
| `period`, `reconciledOn` | The UTC month as `YYYY-MM` and the reconciliation date as `YYYY-MM-DD`. Use `null` while the month is open or unverified. |
| `households`, `payingHouseholds` | All households with ongoing service costs and the subset receiving paid service that month. Count each household once. Include relevant inactive households and annual subscribers during their recognized service months. |
| `grossCents` | Gross recognized subscription revenue before store commissions and refunds. Allocate annual receipts to the service months under the same accounting policy in both periods. Exclude tax collected on behalf of governments. |
| `storeFeesCents`, `lossesCents` | Recognized store and billing fees, plus refunds, chargebacks and other reconciled revenue deductions outside those fees. Record each deduction once. |
| `providerCents` | Actual provider charges attributable to the month, including invoice minimums, calls, retained or replaced connections, legacy items and other charges. Use the invoice total after credits, with recurring obligations reconciled to the period. |
| `acquisitionCents` | Actual acquisition costs assigned to the month. Include each expense once. Exclude this amount from service and overhead and leave modeled lifetime amortization out of the actuals. |
| `serviceCents`, `overheadCents` | Direct costs of serving both free and paying households, and business overhead. Include support, infrastructure and labor. Exclude the amounts already entered in other fields. |
| Optional `cash` | `receivedCents` and `paidCents` are nonnegative operating cash totals for the month. Enter both or omit the object. If receipts reflect net payouts, record only additional cash payments in the outflow. |

Operating result subtracts the six cost totals from recognized gross revenue.
Operating margin divides that result by gross. Adoption divides paying
households by total households. Both display percentages round down to
two decimal places. Cash movement subtracts cash paid from cash received and
stays outside the margin decision. Annual collections and delayed payouts
can make cash movement and recognized profit differ substantially.

The dates and source field record the operator's review. This check measures
two closed periods using the supplied totals. Forecasts, annual renewal
rates, cash runway, provider limits and wider rollout still require the
separate [pricing release criteria](roadmap/P14-pricing.md#release-criteria).
