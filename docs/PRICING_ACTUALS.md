# Check actual operating margin

Use the two most recent completed UTC calendar months to review a paid pilot
before any wider rollout. Close the books and reconcile each month against
store reports, provider invoices, operating expenses and household counts.
Use the same US Connect offer ($4.99 monthly or $49.99 annually) and cost
allocation in both months. The check requires at least 20% operating
margin before credits in each month and revenue from paying households in
both. It uses whole-cent arithmetic, even at the margin boundary.

## Run privately

From the repository root, use Node 22. Create a private directory outside Git,
shared folders and CI. The starter leaves all financial totals and counts blank.

```sh
umask 077
ACTUALS_DIR=$(mktemp -d)
node scripts/pricing-actuals.mjs --example > "$ACTUALS_DIR/input.json"
```

Fill in aggregates from the closed records. Use `null` for an unverified total
and keep `source` marked `illustration` while preparing the review. Set `plan`
to `connect-us-499-4999` only after confirming both months contain revenue
from that offer and the full costs of running the service. Once each month
is reconciled, set its `reconciledOn` date and change `source` to
`reconciled`. Leave a month unreconciled while a material invoice or expense
is unresolved. The current month, duplicates, gaps and a stale pair produce
a hold. A reconciliation date must be a real UTC date after its month ended
and no later than today. For example, a check on January 7 needs November
and December.

```sh
node scripts/pricing-actuals.mjs --report < "$ACTUALS_DIR/input.json" > "$ACTUALS_DIR/report.json"
node scripts/pricing-actuals.mjs --check < "$ACTUALS_DIR/input.json"
```

`--report` shows both monthly results in date order. `--check` returns only
the decision and fixed blocker codes. Each exits 0 on pass, 1 on hold and 2
for invalid input. Blocker positions count from the older supplied month.
The script runs offline. Keep names, account or provider identifiers,
transaction-level records, credentials and contract text out of its input.

## Prepare the monthly totals

Use nonnegative integer USD cents, up to 1,000,000,000,000 cents per field.
Store fees, provider costs, direct service costs and overhead each need a
positive reconciled value before expansion. Enter zero for acquisition or
losses only when the records establish no expense. Keep credit amounts
separate from the underlying expense.

| Field | Monthly input |
|---|---|
| `period`, `reconciledOn` | The UTC month as `YYYY-MM` and the reconciliation date as `YYYY-MM-DD`. Use `null` while the month is open or unverified. |
| `households`, `payingHouseholds` | All households with ongoing service costs and the subset receiving paid service that month. Count each household once. Include relevant inactive households and annual subscribers during their recognized service months. |
| `grossCents` | Gross recognized Connect subscription revenue before store commissions and refunds. Allocate every charge to its service period, including annual and partial months. Exclude tax collected on behalf of governments. |
| `storeFeesCents`, `lossesCents` | Recognized store and billing fees, plus refunds, chargebacks and other reconciled revenue deductions outside those fees. Record each deduction once. Enter expenses before credits. |
| `providerCents` | Provider charges attributable to the month, including invoice minimums, calls, retained or replaced connections, legacy items and other charges. Reconcile recurring obligations to the period and enter expenses before credits. |
| `acquisitionCents` | Actual acquisition costs assigned to the month. Include each expense once. Exclude this amount from service and overhead and leave modeled lifetime amortization out of the actuals. |
| `serviceCents`, `overheadCents` | Direct costs of serving both free and paying households, and business overhead. Include support, infrastructure and labor. Exclude the amounts already entered in other fields. |
| Optional `creditsCents` | Documented credits against expenses in the closed records. Enter the aggregate once. The reported operating result includes these credits. The expansion threshold uses the margin before credits. |
| Optional `cash` | `receivedCents` and `paidCents` are nonnegative operating cash totals for the month. Enter both or omit the object. If receipts reflect net payouts, record only additional cash payments in the outflow. |

The revenue check bounds recognized gross by the paying household count
times the largest plausible daily yield. It spreads $4.99 over 28 days,
multiplies by the number of days in the closed month and rounds up to a
whole cent per household. For a 31-day month this permits up to $5.53 per
paying household. Annual subscribers and households with partial service
months can yield less. Counting annual cash collections as a single month's
revenue or including another offer can exceed this ceiling.

Operating result subtracts the six cost totals from recognized gross revenue
and adds documented credits. Operating margin divides that result by gross.
The report also shows the margin before applying credits, which must reach
20% in each month. Adoption divides paying households by total households.
Percentages round down to two decimal places. Cash movement subtracts cash
paid from cash received and stays outside the margin decision. Annual
collections and delayed payouts can make cash movement and recognized profit
differ substantially.

The plan, source and dates record the operator's review of the underlying
records. This check measures two closed periods using the supplied totals.
Forecasts, annual renewal rates, cash runway, provider limits and wider
rollout still require the
separate [pricing release criteria](roadmap/P14-pricing.md#release-criteria).
