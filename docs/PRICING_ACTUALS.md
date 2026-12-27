# Check actual operating margin

Use the two most recent completed UTC calendar months to review a paid pilot
before any wider rollout. Close the books and reconcile each month against
store reports, provider invoices, operating expenses and household counts.
Both months must use the exact offer selected for rollout and the same cost
allocation. The check requires at least 20% operating margin before credits
in each month and revenue from paying households in both. It uses whole-cent
arithmetic, even at the margin boundary.

Both supported US Connect offers cost $4.99 monthly or $49.99 annually.
Each allows two live balance requests per household per UTC month and at most
two billed requests per household per provider month.

| Plan code | Simultaneous bank logins per household | Billed logins per household per provider month |
|---|---:|---:|
| `connect-us-499-4999-2-logins-2-calls` | 2 | 2 |
| `connect-us-499-4999-3-logins-2-calls` | 3 | 3 |

A replacement counts toward that month's billed login limit. Neither offer
includes extra billed slots for replacements. A change in price, login or
call terms requires two new comparable closed months. If a cohort mixes
offers, collect new evidence for the selected offer before expanding.

## Run privately

From the repository root, use Node 22. Create a private directory outside Git,
shared folders and CI. The starter leaves all financial totals and counts blank.
Regenerate any older input that lacks the monthly and annual revenue breakdown.

```sh
umask 077
ACTUALS_DIR=$(mktemp -d)
node scripts/pricing-actuals.mjs --example > "$ACTUALS_DIR/input.json"
```

Fill in aggregates from the closed records. Set the top-level `plan` to the
offer selected for rollout. In each month, set `plan` to the offer actually
sold that month after checking the terms against the closed records. The check
holds if a month's plan differs from the selected rollout. Use `null` for an
unverified total or a month with mixed or unverified terms. Keep `source`
marked `illustration` while preparing the review. Once each month is
reconciled, set its `reconciledOn` date and change `source` to `reconciled`.
Leave a month unreconciled while a material invoice or expense is unresolved.
The current month, duplicates, gaps and a stale pair produce a hold.
A reconciliation date must be a real UTC date after its month ended and no
later than today. For example, a check on January 7 needs November and December.

```sh
node scripts/pricing-actuals.mjs --report < "$ACTUALS_DIR/input.json" > "$ACTUALS_DIR/report.json"
node scripts/pricing-actuals.mjs --check < "$ACTUALS_DIR/input.json"
```

`--report` shows both monthly results in date order. `--check` returns only
the decision and fixed blocker codes. Each exits 0 on pass, 1 on hold and 2
for invalid input. Blocker positions count from the older supplied month.
The script runs offline. Keep names, account or provider identifiers,
transaction-level records, credentials and contract text out of its input.

## Match the forecast before expansion

Two separate green checks can describe different plans. A budget for two
bank logins could pass while serving three would lose money. Before expanding
the pilot, run the combined check on both original inputs. Use `PLAN` from
the [private pricing review](roadmap/P14-pricing.md) and the closed-month
file above. Keep the command piped directly into the checker.

```sh
{
  printf '{"forecast":'
  cat "$PLAN"
  printf ',"actuals":'
  cat "$ACTUALS_DIR/input.json"
  printf '}'
} | node scripts/pricing-actuals.mjs --check-rollout
```

The combined check reruns both reviews on the same UTC date. It matches
the forecast's monthly and annual prices, simultaneous and monthly billed
login limits, and included and billed call limits to the closed-month offer.
`forecast_plan_mismatch` holds expansion when any term differs. Other codes
start with `forecast_` or `actuals_` and identify the failing review. Only
the decision and blocker codes are printed. This checks the economics.
It grants no entitlement and cannot turn on purchases or bank access.

## Prepare the monthly totals

Use nonnegative integer USD cents, up to 1,000,000,000,000 cents per field.
Store fees, provider costs, direct service costs and overhead each need a
positive reconciled value before expansion. Enter zero for acquisition or
losses only when the records establish no expense. Keep credit amounts
separate from the underlying expense.

| Field | Monthly input |
|---|---|
| `period`, `reconciledOn` | The UTC month as `YYYY-MM` and the reconciliation date as `YYYY-MM-DD`. Use `null` while the month is open or unverified. |
| `plan` | The supported offer actually used by the paying cohort that month. Use `null` for mixed or unverified terms. |
| `households`, `payingHouseholds` | All households with ongoing service costs and the subset receiving paid service that month. Count each household once. Include relevant inactive households and annual subscribers during their recognized service months. |
| `grossCents` | Gross recognized Connect subscription revenue from the closed books before store commissions and refunds. Allocate every charge to its service period, including annual and partial months. Exclude tax collected on behalf of governments. |
| `revenueByCadence.monthly`, `revenueByCadence.annual` | For each cadence, enter `households` served, `serviceSeconds` of earned paid time in the UTC month, and `grossCents` recognized from that time. Enter three zeros for a verified unused cadence. Use `null` for a total still being reconciled. |
| `storeFeesCents`, `lossesCents` | Recognized store and billing fees, plus refunds, chargebacks and other reconciled revenue deductions outside those fees. Record each deduction once. Enter expenses before credits. |
| `providerCents` | Provider charges attributable to the month, including invoice minimums, calls, retained or replaced connections, legacy items and other charges. Reconcile recurring obligations to the period and enter expenses before credits. |
| `acquisitionCents` | Actual acquisition costs assigned to the month. Include each expense once. Exclude this amount from service and overhead and leave modeled lifetime amortization out of the actuals. |
| `serviceCents`, `overheadCents` | Direct costs of serving both free and paying households, and business overhead. Include support, infrastructure and labor. Exclude the amounts already entered in other fields. |
| Optional `creditsCents` | Documented credits against expenses in the closed records. Enter the aggregate once. The reported operating result includes these credits. The expansion threshold uses the margin before credits. |
| Optional `cash` | `receivedCents` and `paidCents` are nonnegative operating cash totals for the month. Enter both or omit the object. If receipts reflect net payouts, record only additional cash payments in the outflow. |

Build the cadence totals from store charges and paid service intervals. Clip
each interval to the closed UTC month and count each elapsed second of a
household's paid service once, even if store periods overlap. One day is
86,400 seconds. If a household changes cadence during the month, assign the
service time to the corresponding terms. Count that household once in each
applicable cadence and once in `payingHouseholds`. Include paid access even
when the household does not use the app. The checker holds for inconsistent
household counts or service time beyond what the reported households can fit
in the month. The cadence revenue totals must add to the independently
reconciled `grossCents`.

The revenue ceiling uses the highest daily yield for each supported ticket,
spreading $4.99 over 28 days and $49.99 over 365 days. The calculation uses
the exact reported service seconds and allows each household's cadence
subtotal to round up to a whole cent. Group each household's recognized
revenue by cadence before allocating it to whole cents. For 31 complete days
the ceiling per household is $5.53 on monthly billing or $4.25 on annual
billing. Partial service yields a smaller ceiling. This check expects
recognition over actual elapsed service time. Reconcile any schedule or
rounding differences against the books before submitting the review. Record
actual payouts in cash receipts and recognize annual charges over the earned
service period.

Operating result subtracts the six cost totals from recognized gross revenue
and adds documented credits. Operating margin divides that result by gross.
The report also shows the margin before applying credits, which must reach
20% in each month. Adoption divides paying households by total households.
Percentages round down to two decimal places. Cash movement subtracts cash
paid from cash received and stays outside the margin decision. Annual
collections and delayed payouts can make cash movement and recognized profit
differ substantially.

The plan codes, source and dates record the operator's review of the
underlying records. This check measures two closed periods using the supplied
totals. Forecasts, annual renewal rates, cash runway, provider limits and
wider rollout still require the separate
[pricing release criteria](roadmap/P14-pricing.md#release-criteria).
