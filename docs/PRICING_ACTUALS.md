# Check actual operating margin

Use the two most recent completed UTC calendar months to review a paid pilot
before any wider rollout. Close the books and reconcile each month against
store reports, provider invoices, operating expenses and household counts.
Both months must use the exact offer selected for rollout and the same cost
allocation. The check requires at least 20% operating margin before credits
in each month and revenue from paying households in both. It uses whole-cent
arithmetic, even at the margin boundary.

The US Connect offers eligible for rollout review cost $4.99 monthly or
$49.99 annually. The login limit applies both concurrently and to billed
logins per provider month.
The [launch candidate](CONNECT_STRATEGY.md) delivers one completed check
while budgeting two billable attempts per UTC month. Count failed and
uncertain provider attempts in `billedCalls`. Increase the modeled cap for
overlapping windows. Its combined rollout check also requires passing
opening assumptions. Earlier comparison offers below budget one billed
attempt per included request.

| Plan code | Bank logins | Live requests |
|---|---:|---:|
| `connect-us-499-4999-2-logins-1-check-v1` | 2 | 1 completed, up to 2 attempts |
| `connect-us-499-4999-2-logins-1-call` | 2 | 1 |
| `connect-us-499-4999-2-logins-2-calls` | 2 | 2 |
| `connect-us-499-4999-3-logins-2-calls` | 3 | 2 |

A replacement counts toward that month's billed login limit. No offer
includes extra billed slots for replacements. A change in price, login or
call terms requires two new comparable closed months. If a cohort mixes
offers, collect new evidence for the selected offer before expanding.

For closed-month comparison only, `connect-us-449-4999-2-logins-1-call-comparison-v1`
uses $4.49 monthly or $49.99 annually and the same two-login, one-request
limits. This code is available for standalone analysis. Keep fictional
records marked `illustration`.

## Run privately

From the repository root, use Node 22. Create a private directory outside Git,
shared folders and CI. The starter leaves all financial totals and counts blank.
Generate a fresh template for the combined review. It includes billed bank
quantities, operating cash totals, the prior paid household count, free and
paid service costs, and service time grouped by paid term duration.

```sh
umask 077
ACTUALS_DIR=$(mktemp -d)
node scripts/pricing-actuals.mjs --example > "$ACTUALS_DIR/input.json"
```

Fill in aggregates from the closed records. Set the top-level `plan` to the
offer under review. In each month, set `plan` to the offer actually sold that
month after checking the terms against the closed records. The check holds if
a month's plan differs from the selected offer. Use `null` for an unverified
total or a month with mixed or unverified offers. An unconfirmed plan holds
the check, and an unknown code is invalid input. Keep `source`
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

`--report` shows both monthly results in date order and the cash draw to fund.
`--check` returns only
the decision and fixed blocker codes. Each exits 0 on pass, 1 on hold and 2
for invalid input. Blocker positions count from the older supplied month.
The script runs offline. Keep original transaction exports, names, account
or provider identifiers, credentials and contract text out of its input.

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
`forecast_plan_mismatch` holds expansion when any term differs.
`comparison_offer_analysis_only` holds the illustrative $4.49 offer even
when its terms and closed months match. The prefixes
`forecast_` and `actuals_` identify the individual review that failed.
For the Connect launch offer, both months also need [version 2 reconciled
paid-term evidence](#reconcile-provider-paid-terms) and the independently
reconciled closing count from the month preceding the pair.

Once those checks pass, the combined review tests the proposed population
at **each month's observed demand and cost**. Expansion must fund at least
as many households and subscribers as each closed pilot month. A cap on
future sales cannot end existing paid terms. Reconcile current inventory,
annual commitments and recent signups separately before each increase.

Include [unsettled connection costs](roadmap/P14-pricing.md#fund-new-bank-connections)
even if subscriber numbers fall. The extra capacity in `unsettledItemCap`
is for possible charges. When an invoice confirms a billable login outside
the paid average, count it in the reviewed inventory and rerun the model.
The expansion check continues to compare billed quantities with the
confirmed inventory and subscriber averages. A larger uncertainty
allowance cannot conceal higher observed usage.

Apply the observed paying share to all planned households, up to the funded
number of subscribers. A household paying for a few days can still incur a
full provider charge. Round households with costs up. Preserve the exact
share of paid seconds, including when the cap binds. Use the lowest revenue
supported by the forecast, the observed monthly and annual service mix and
the actual recognized receipts. For each cadence, divide the recognized
amount by its exact earnings at the confirmed offer's list price, capped at
100%. Apply this fraction to the forecast and the 28-day yields. A long
pilot month can otherwise hide a discount that causes a short-month loss.
This test cannot authorize a change of offer. For store commissions and
losses separately, use the higher of the forecast and reconciled percentage
of gross. A lower loss rate cannot cancel out a higher store fee. The ratios use integer
arithmetic independently of displayed percentages.

For example, in a plan for 10,000 households with capacity for 1,000
subscribers, 200 subscribers who each paid for half a month in a
1,000-household pilot support only 500 equivalent months at that capacity.
The review still counts 1,000 paying households for expenses. With P14's
example rates that fails the expected and heavy-use margins.

Reconcile **free and paid direct service costs separately** in both closed
months. The forecast applies these costs to different populations. A paid
cap can leave fewer subscribers per free household as the service grows.
For example, 50 free households at $0.55 and 50 annual subscribers at $0.65
cost $60 per month to serve. A forecast using $0.01 and $1.19 also totals
$60 at that mix. At 500 households capped at 50 paid subscriptions, the
forecast gives $64 for direct service but those measured rates give $280.
The expansion check holds when either cohort exceeds its own forecast rate,
even when the combined cost matches.

The first month is the older one. Each code below has the prefix
`observed_month_1_` or `observed_month_2_`.

| Code | What to check before expanding |
|---|---|
| `capacity_exceeded` | Increase the funded household or subscriber count. Resolve past obligations before relying on a smaller cohort. |
| `missing_paid_starts`, `acquisition_cost` | Reconcile acquisition spending to first or returning paid starts in the same cohort. Budget for the observed acquisition cost before expanding. |
| `missing_prior_paying`, `starts_below_growth` | For earlier research offers, provide the previous distinct paid headcount if the older month includes starts. Verify that recorded starts cover the net increase. |
| `acquisition_reserve` | Fund that month's replacement pace at full paid capacity over the remaining reserve period. |
| `missing_provider_usage` | Supply both billed quantities and the bank subtotal. Earlier records without these totals can still produce a standalone margin report. |
| `provider_cost` | Reconcile actual login, call and minimum charges at observed quantities and the remaining nonbank provider charges. Allow one rounding up to cents per subtotal. |
| `provider_volume` | The forecast needs higher usage or extra commitments. Include retries, replacements and billed connections outside paid allowances. |
| `operating_cost` | Compare combined direct service costs and fixed overhead with the forecast at the observed household counts. |
| `missing_service_cohort_costs`, `unallocated_service_cost` | Close both allocations and reconcile their sum to `serviceCents` before expansion. Keep any unallocated amount in the standalone report's total. |
| `free_service_cost`, `paid_service_cost` | Compare each cohort's direct service cost at its own observed count against the modeled subtotal at full precision. For example, 41¢ for 10 free households requires at least $0.041 per household. Round up the forecast rate to the next supported increment when necessary. |
| `missing_free_service_cohort` | A month with only paying households cannot verify the cost of an expanded free population. Include a free cohort under the same cost assumptions before expanding. |
| `base_margin`, `stress_margin` | Revisit adoption, paid time, recognized prices, commissions, refunds, service and provider limits. |

For the Connect launch offer, set `priorClosingPayingHouseholds` at the top
level of the actuals file. Use the number of households with paid service
immediately before the older month begins, reconciled from the previous
month's closing records. Enter zero for a confirmed empty cohort or leave it
null while reconciling. Expansion compares that count with the older month's
opening and compares the older month's calculated closing with the newer
month's opening. The terms determine each boundary count and the month's
distinct starting or returning households.

For each month, treat starts up to the increase in the closing paid population
as growth. The remaining starts replace customers who left. For example, if
800 households were active just before opening and closing and 200 households
started midmonth when 200 others left, all 200 starts are replacements even
though 1,000 distinct households received paid service during the month.
Divide replacements by earned paid household-months across monthly and annual
terms. Verify renewals, lapses and retention against the private records.

Earlier research offers still use `priorPayingHouseholds`, the distinct
households served during the month preceding the pair, when the older month
includes starts. Their newer month uses the older month's distinct household
count. Set that field to zero for a confirmed empty month and leave it null
during reconciliation.

For each month's margin checks, price those replacements at the reviewed
acquisition cost per start and scale them with the projected paid service.
Use the highest of this expense, [planned replacement costs](roadmap/P14-pricing.md#pay-for-subscriber-turnover)
and acquisition spread over the paid lifetime. Count the expense once.
The launch reserve already funds an initial start for each paid household.
For the rest of the runway, apply the observed replacement pace to the full
funded paid capacity and round the cumulative start count up once. Fund the
higher of planned and observed replacement starts. Add the worksheet's
`additionalPaidStarts` for commitments outside the replacement forecast.

For example, 200 billed logins at $0.40 and 50 live requests at $0.08 cost
$84 without minimums. A reconciled $124 invoice at those quantities requires a
review even if the pilot earned 20%. A minimum can hide a higher unit rate.
Check the per-product tariff and contract independently. Never replace
observations with a desired cost to pass the review.

Keep demand, retention and acquisition
evidence current. These checks cannot establish demand beyond the pilot.
The command prints only the decision and blocker codes. It grants no
entitlement and cannot turn on purchases or bank access.

### Compare reconciled cash draw

For expansion, reconcile operating cash receipts and payments for both closed
months. `observed_month_1_missing_cash_totals` and
`observed_month_2_missing_cash_totals` identify missing or unverified amounts
in date order. Standalone margin checks can still run without cash totals.

The private report shows `peakCashDrawCents`, the largest potential decline
from a cash high to a later low across the review period. It is null if a
month lacks cash totals. The rollout holds with
`observed_cash_draw_exceeds_reserve` if the draw exceeds `reserveBudgetUsd`.
Use the higher of this amount and the separate forecast requirement.

By default, the check assumes payments could all fall together before a
payout, even across a month boundary. To show when money arrived, add
`cash.daily` with one aggregate per active UTC day in ascending order.
Include both amounts in whole cents on every row. Leave out days with no
movement. Rows must match both monthly totals. Payouts and bills on the
same day are tested in the more expensive order. No account details belong
in the file.

```json
{
  "receivedCents": 800000,
  "paidCents": 800000,
  "daily": [
    { "day": 1, "receivedCents": 0, "paidCents": 400000 },
    { "day": 10, "receivedCents": 800000, "paidCents": 0 },
    { "day": 20, "receivedCents": 0, "paidCents": 400000 }
  ]
}
```

This example needs $4,000 if the other month has no cash movements.
The same books with both bills before the payout need $8,000. The
month ends with no net change in either case.

Use operating cash from the same cohort and scope as the reconciled periods.
Exclude financing and internal transfers. Count refund payments when cash
leaves and credits when they affect cash. If store receipts are net payouts,
include separate debits in outflows and count withheld amounts once. Keep
annual collections, delayed payouts and credits separate from earned margin.
Reconcile the next payment dates, outstanding obligations and the full
modeled runway separately. A historical draw cannot establish future liquidity.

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
| `revenueByCadence.monthly`, `revenueByCadence.annual` | For each cadence, enter `households` served, `grossCents` recognized, and a `terms` array with one row per distinct paid term duration. Enter zero households, zero cents and `[]` for a verified unused cadence. Use `null` when a total or the term breakdown is still being reconciled. |
| Each row in `terms` | `termSeconds` is the full duration from start to end of a store charge's paid term. `serviceSeconds` is the sum of the seconds of service in the closed UTC month from charges with that duration. Both are positive whole seconds. |
| `termEvidence` | Anonymous locally reconciled provider terms. Version 2 is required for both closed months before expanding the Connect launch offer. The report includes the derived coverage and revenue totals. |
| `storeFeesCents`, `lossesCents` | Recognized store and billing fees, plus refunds, chargebacks and other reconciled revenue deductions outside those fees. Record each deduction once. Enter expenses before credits. |
| `providerCents` | Provider charges attributable to the month, including invoice minimums, calls, retained or replaced connections, legacy items and other charges. Reconcile recurring obligations to the period and enter expenses before credits. |
| `providerUsage` | For expansion, include whole `billedLogins` and `billedCalls` from the invoices within the same reporting period and `bankCents` for those products including applicable minimums. Count every billed login-month and call, including charges for prior commitments. Use `null` for each missing value. The bank subtotal is included in `providerCents` and is never deducted twice. Enter additional commitments in the remainder. |
| `acquisitionCents` | Actual acquisition costs assigned to the month. Include each expense once. Exclude this amount from service and overhead and leave modeled lifetime amortization out of the actuals. |
| `paidStarts` | For expansion, count distinct households that began paid service or returned after a lapse during the month. Exclude simple renewals. Match the acquisition spend to those starts. Count each household once and include any repeated acquisition expense. Keep the field null until timing differences and campaign costs are reconciled. |
| `serviceCents`, `overheadCents` | Combined direct service costs, and business overhead. Include support, infrastructure and labor. Exclude the amounts already entered in other fields. |
| `serviceByCohort` | Enter `freeCents` and `paidCents` as whole cents on the same basis as `serviceCents`. Use the same household classification as the counts, including annual and partial-month subscribers in the paid cohort. Allocate shared direct costs using documented usage. Record fixed business costs in overhead. Enter zero only for a verified zero, including an empty cohort. Use `null` for an amount still being reconciled. Standalone margin checks also accept older records with this field omitted. |
| Optional `creditsCents` | Documented credits against expenses in the closed records. Enter the aggregate once. The reported operating result includes these credits. The expansion threshold uses the margin before credits. |
| `cash` | `receivedCents` and `paidCents` are nonnegative whole cents of operating cash for the month. Both are required for expansion. Use `null` while a value is unverified. The optional `daily` breakdown can refine the [cash requirement](#compare-reconciled-cash-draw). For standalone margin reporting, the object can be omitted. |

Use the store charge's service start and end timestamps to compute the full
term duration. Clip the same interval to the closed UTC month to compute the
earned seconds in that month. Count each second of a household's paid access
once, even when store periods overlap or the household never opens Mintea. If
the cadence changes, assign each second to its corresponding term. Count the
household once per applicable cadence and once in `payingHouseholds`.
Group the clipped seconds by cadence and full term duration. A day has
86,400 seconds.

For example, a $4.99 term from October 20 to November 20 at midnight UTC
lasts 31 days. It contributes 19 days to November, so add 1,641,600 to
`serviceSeconds` in the November monthly row with `termSeconds` 2,678,400.
A renewal from November 20 to December 20 contributes the remaining 11 days
to November in the 30-day row. Together those portions earn about $4.89
in November before rounding. A $49.99 charge with 365 paid days uses a
31,536,000-second row. A charge whose paid term spans 366 days uses a
31,622,400-second row. Record payouts in `cash` and allocate annual revenue
over the earned service period.

For each cadence, the checker uses the ticket price of that month's confirmed
offer. It multiplies that price by the fraction of service earned in each term
group using exact arithmetic. The total is a revenue ceiling with an
allowance of less than one cent of rounding per household and cadence.
Sum each household's earned revenue for the cadence before allocating whole
cents. The reported cadence gross must add to the
independently reconciled month gross. The check also holds when the reported
household counts or service seconds do not fit.

`invalid_cadence_term` indicates that a duration or the claimed service time
in an aggregate-only report cannot fit a calendar term intersecting the
reporting month. The calendar
check allows month-end billing anchors, leap years and up to one hour for
daylight changes. Each local billing date can extend into its adjacent UTC
dates within the UTC+14 and UTC−12 offset limits. For example, a 28-day
monthly term starting in February cannot earn more than its 28 days in March.
Different local time zones can shift the possible dates without adding paid
time. With a stable monthly billing anchor, the check permits more than one
term of a given length only when a renewal of that length can also overlap
the month. Review changes of billing anchor separately.
Duration groups within each billing cadence share the same hours when their
possible dates overlap. A household cannot claim five days of service across
two groups confined to the same three dates. The aggregate is a reasonableness
check.
Keep charge-level records private and reconcile actual service windows,
rounding and any atypical store extension or nonstandard offer against those
records. Leave that month unverified if you cannot prepare a supported
breakdown.

### Reconcile provider paid terms

For the Connect launch offer, reconcile each charge to the provider invoice or
transaction and the household's paid coverage in your local closed records.
Use the original charge boundaries for the full term and the verified paid
access intervals for earned service. An early cutoff reduces the earned
interval and preserves the original charge duration. Exclude unpaid grace and
assign each paid second to one term across providers and cadence changes.
Keep the provider records and household mapping in your private reconciliation
workspace.

In the month, supply `termEvidence` with `version` set to `2` and a `groups`
array. A group contains a positive `households` count and the `terms` for
one anonymous household's paid service. Combine households only when their
entire term and service histories for this reconciliation are identical. Use a
count of one for a distinct history. Include terms with paid service in the
closed UTC month and any term covering the instant immediately before it.
Include a term that ends at opening midnight even when it earns nothing in the
new month. Put an expiring term and its midnight renewal in the same household
history to show continuous service. The groups contain no household, customer,
subscription, invoice, transaction or account identifiers.

Each term contains the provider `source` (`stripe`, `apple` or `google`),
`cadence` (`monthly` or `annual`), `chargeCents` for the actual charge before
tax, and the nominal `startsAt` and `endsAt` in UTC with optional millisecond
precision. A term may include `service`, an array of chronological
`startsAt` and `endsAt` pairs within the nominal term. Include relevant
paid intervals before the month as well as service within it. Omit `service`
when the full nominal interval is covered. The checker accepts verified
monthly durations from 27 through 33 elapsed days and annual durations
from 364 through 368 elapsed days.

```json
{
  "version": 2,
  "groups": [
    {
      "households": 1,
      "terms": [
        {
          "source": "google",
          "cadence": "monthly",
          "chargeCents": 499,
          "startsAt": "2026-11-01T00:00:00Z",
          "endsAt": "2026-12-04T00:00:00Z"
        }
      ]
    }
  ]
}
```

The checker clips the verified paid intervals to the month and rejects
overlapping intervals within any household history. Coverage is half-open
and opening and closing count households active immediately before each UTC
boundary. A first purchase starting at opening midnight counts as a start.
Adjacent windows continue the same service, including a renewal or a change
of cadence or provider at midnight. A household with a positive gap before
resuming service counts once in `paidStarts`, including when it lapses more
than once in the month. Coverage ending at opening midnight contributes to the
opening count alone when the household receives no paid service in the month.

The checker allocates each charge
using its full duration. For whole cents, it rounds the cumulative earned
amount at each UTC month boundary to the nearest cent, with half cents
rounded up, then takes the difference. This allocates the exact original
charge over a fully delivered term across any number of months. Reconcile
rounding to the closed records before submitting the gross amounts.

Report each cadence's household count and earned gross and the month's
paying household count and gross. Set each cadence's aggregate `terms` to
`null` to use the computed breakdown, or provide durations and service
totals that match it exactly. A month receives `term_evidence_mismatch` when
its reported totals or supplied term breakdown differ. A reported `paidStarts`
count must match the coverage-derived starts or the month receives
`paid_starts_mismatch`. Expansion requires an entered `paidStarts` value for
the acquisition check. Version 1 evidence remains readable for revenue reports.

Expansion receives `term_evidence_required` for a missing proof month and
`paid_coverage_required` for a version 1 proof. `prior_closing_paying_required`
means the independently reconciled prior closing count is missing.
`opening_paying_mismatch` means the opening differs from the preceding
closing. The checker prints aggregate results and fixed diagnostics, with an
8 MiB private input limit. Matching boundary totals verify the headcount.
Reconcile household continuity, charge identity and complete service histories
in the private records before removing identifiers and submitting the proof.

Operating result subtracts the six cost totals from recognized gross revenue
and adds documented credits. Operating margin divides that result by gross.
The report also shows the margin before applying credits, which must reach
20% in each month. Adoption divides paying households by total households.
`paidServicePct` divides paid service seconds by all household seconds
in the month. Two half-month subscriptions contribute one household-month.
Percentages round down to two decimal places. Cash movement subtracts cash
paid from cash received and stays outside the margin decision. Annual
collections and delayed payouts can make cash movement and recognized profit
differ substantially.

The plan codes, source and dates record the operator's review of the
underlying records. This check measures two closed periods using the supplied
totals. Forecasts, annual renewal rates, cash runway, provider limits and
wider rollout still require the separate
[pricing release criteria](roadmap/P14-pricing.md#release-criteria).
