[Roadmap](../PRODUCT_ROADMAP.md) · [Competitor review](../COMPETITIVE_GAP_ANALYSIS.md) · [Production access](../PRODUCTION_INTEGRATIONS.md)

# P14 · Pricing and profitability

**Release decision on December 27, 2026. Keep Mintea free.** Before a public
rollout, fund the free service, set limits on provider spend and prove which
capabilities can sustain a paid plan. Prices below are a US proposal. The app
collects no card, starts no trial and charges no household.

**Recommendation.** Make day-to-day money management free and charge for
automatic bank updates only when they can pay for the free tier. Test one
optional household subscription. A lower-priced service with clear limits
is easier to fund than unlimited refreshes. Compare the [monthly cost of
the free service](#fund-the-free-launch) and the [paid model](#what-the-numbers-mean)
separately. Review [two closed months of actual results](../PRICING_ACTUALS.md)
before expanding paid access.

## Launch bundle and comparison scenarios

Refresh any opening review recorded before the full-attempt model. Its older
review ID no longer passes. Recheck both the subscriber threshold and the
bank rate ceiling with the entire attempt allowance.

Use [the household strategy](../CONNECT_STRATEGY.md) and `--example-connect`
for the candidate sold on web, iOS and Android. It budgets **two provider
attempts for one delivered check**. `--check-connect` requires matching terms,
verified opening cost inputs and cash. The earlier one-attempt scenarios below
remain useful benchmarks. Their results alone cannot clear the release.
Compare [additional providers](../CONNECT_STRATEGY.md#when-does-a-second-connector-help)
and [refresh packs](../CONNECT_STRATEGY.md#why-skip-refresh-bundles) separately.

At 10,000 households and 1,000 payers, the current illustrative offer
earns $560.36 per month at expected use and loses $610.03 at full
use under stress. A simultaneous opening loses $1,410.03. The steady-state
model requires 2,200 payers for both margins. These are modeled outcomes.
No public competitor price establishes Mintea's private cost.
Check the [full assumptions](../CONNECT_STRATEGY.md#model-decisions).

**Infrastructure and operating expenses are a release dependency.** The
[operating worksheet](../OPERATING_COSTS.md) estimates $945.33 in a
typical month and reserves $1,067.06 in a busy month. It covers Vercel
Pro, Supabase compute, storage, egress, email, monitoring, mobile builds,
annual store fees, security, insurance and maintenance labor. Verify the
rate card, actual invoices and load-test capacity before admitting anyone.
Use `--example-operations` and `--report-operations` to review the workload
separately. The Connect approval digest covers the worksheet and references
to the supporting evidence. Recheck after any tier or usage change.
Older comparison examples with $600 flat overhead remain historical
benchmarks. Use the current Connect calculation to decide whether to launch.

The server and three clients implement the guarded household offer.
[Payment setup](../CONNECT_BILLING.md) still requires commercial access,
signed store verification, a real cost review and reconciled funding.
Free remains the default.

## What a household gets

| | Free · $0 | Connect · proposed $4.99 monthly or $49.99 annually |
|---|---|---|
| Household | One shared plan with separate logins, private accounts and selective sharing | Same household, one subscription and no per-person fees |
| Money management | Manual balances and activity, reviewed statement imports, categories and rules, splits, tags, custom budgets and rollover, reports, net worth, recurring bills, goals and payoff scenarios | All free tools |
| Self-service | Credit score journal, report and dispute guidance, cancellation and bill negotiation guides, on-device receipt recognition where available | All free tools |
| Automation | File updates and on-device insights. Preserve existing connections during the pilot. | Test **two bank logins**, automatic transaction updates, cached balances and **one completed current balance check per household per UTC month** |
| Control | Export, correction, recovery, sign-out, revocation and deletion | Same controls, plus clear renewal, cancellation and restore options |

One bank login can cover several checking, card and savings accounts. Count
provider connections across the household. Show the cost of a connection
before starting a link. Let the user choose which bank gets a live request.
Confirm the bank and available allowance first. Cache hits, ordinary
transaction sync and reconnecting the same login do not buy another refresh.
Only a complete saved result uses the household allowance. A failed or
uncertain request can still use paid provider capacity. Show the date of the
last balance and fall back to cached data when needed. No overage charges.

**Two billable bank logins per household per provider month.** Count
every login carried into the month and every new billable connection.
A login closed after the provider bills it still counts that month. For
example, after using both, a household can disconnect at any time,
repair an existing login or import a file. It can connect a different bank
when a slot opens at the next reset. Show that date **before** disconnection.
Reserve a slot for uncertain creations until reconciled. A repair keeping
the same billable connection uses no new slot. The private pilot
can reserve two slots. Production purchase verification is still required.

**Keep the offer on hold until both logins can actually connect.** The
[separate cost check](#fund-new-bank-connections) covers attempts that may
create additional charges. It also tests what happens if everyone starts
linking banks in the same provider month.

**One delivered check per household each UTC month.** Keep automatic
transaction updates and cached balances available. Identify the selected
bank and show the remaining count. Use cached data when the check has
been delivered or provider capacity is unavailable. Verify how the provider month lines up with UTC.
If one invoice can include two resets, budget both allowances or align the
limits before advertising this price.

The current free worker uses cached balances for every ordinary Production
refresh and skips live requests during repairs. Funding the limits alone
cannot activate this proposed benefit.

Charging **$49.99 once per year** saves **$9.89** against twelve monthly
payments of $4.99. Show the full renewal amount and date alongside the
roughly $4.17 monthly equivalent. Keep the permanent free tier as the way
to try Mintea. Exclude a card-required trial, pay-per-click upsells, data
sales and advertising from this proposal.

Reconsider the earlier $44.99 annual proposal if provider or store costs
fall and the two margin tests still pass. Recheck adoption at that price.
Before adding a fourth bank slot, rerun the model with four billed logins
and include any same-month replacements allowed on top of those four.

**Choose a single offer before taking payment.** The earlier one-attempt
example cleared both margin tests at 10% adoption. With a second attempt
and support costs the proposed bundle misses the stress margin at that
same adoption. Compare that with two requests and with a third bank login.
Both upgrades need better rates or more paying households. Measure how many
households can connect the banks they actually need and whether they
keep paying. Preserve the terms already purchased. If no offer can fund the free service, keep
the free tools and hold the paid pilot.

**A lapse preserves the free product.** Keep adding entries, editing budgets,
importing files and exporting history. Explain which automatic updates
will end and when. Honor paid time, obtain any needed authority to end a
provider connection, verify remote removal and keep a retry path. Freezing
the UI or a scheduler can leave billable connections open. Review older
connections with their owners and budget for them separately. Never convert
a current reader into a subscriber without a deliberate purchase.

Do not include bureau reports, [automated transfers](../AUTOMATED_SAVINGS.md#price-automated-savings-separately), staffed cancellation,
bill negotiation or unlimited third-party calls in this price. Price each
service from its own terms, expected use and complaint costs before offering
it. Keep the free alternatives available. A bank provider's approval grants
neither consent nor a verified cost ceiling.

## Competitive check

US public pages checked December 27, 2026. Compare standard prices in the
same country, duration and channel, before tax. Recheck offers before making
a public comparison.

| Product | Published price | How to interpret it |
|---|---|---|
| [Monarch Core](https://www.monarch.com/pricing) | $14.99 monthly or $99.99 annually | Mintea's proposal saves $10 per month or $50 per year at those list prices. Monarch advertised 50% off the first year of Core for eligible direct purchasers, close to Mintea’s proposed renewal price. |
| [Rocket Money](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost) | Free, Premium typically $7–$14 monthly, Premium+ $15 monthly | The proposal is $2.01 below the low end of the stated typical monthly Premium range. Actual offers vary. |
| [YNAB](https://www.ynab.com/pricing) | $14.99 monthly or $109 annually | Compare budgeting workflows and household sharing. |
| [Lunch Money](https://lunchmoney.app/pricing) | $10 monthly, annual choices from $60 | Sets a second annual comparison point. |
| [Quicken Simplifi](https://www.quicken.com/products/simplifi/) | Listed $6.99 per month billed annually, with a $50.33 first year displayed | The introductory total is only $0.34 above the proposal. Compare actual checkout totals and renewal dates. Offers vary. |

Rocket Money’s [feature table](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost)
reserves manual transactions, tags, notes, splits, transaction rules,
exports, custom categories, net worth and sharing with a partner for
paying customers. Test each workflow in Mintea Free with no bank login
or payment method. Rocket Money also offers free bank linking. Mintea
should make that difference clear. Never advertise blanket parity or a
guaranteed lowest price. Verify a full week on web, iOS and Android before
publishing individual feature comparisons.
The development client now supports [future rules on a private manual
account](P1-smart-transactions.md#free-rules-for-manual-accounts).
Include a file, a manual purchase and an explicit category override in that
test. Automatic bank linking must stay optional.

The [mobile setup check](../IOS_ANDROID_PLAN.md#starting-without-a-bank-connection)
covered fictional households on both platforms. In the current candidate,
open **Settings → Profile → Mintea Free** or search Settings, Help or the
workspace for “What’s included for free?”. Confirm the answer explains
Family sharing, the absence of renewal charges and separate third-party
subscriptions. Check “no bank connection”, “split a purchase” and “manual
rules” in Help. After a statement import, try the optional [calendar
check-ins](P8-connectivity.md). A household can plan six monthly updates
without a paid feed. Check that the file excludes account details. The public FAQ explains the supported file formats and
distinguishes SimpleFIN Bridge's separate subscription.

## Where money goes

- [Plaid billing](https://plaid.com/docs/account/billing/) applies a
  Transactions subscription per active Item. An Item can still cost money
  when login is broken or calls stop. A paid upgrade can activate charges on
  old trial Items. Reconcile production inventory, pending exchanges and
  provider-side removals before upgrading. Do not count account rows as Items.
- Cached `/accounts/get` and ordinary `/transactions/sync` are the default.
  The latter runs under the Transactions subscription. Budget separately
  for `/accounts/balance/get`, paid refresh endpoints and extra products.
  Compute recurring bills locally from posted data. Do not add a recurring
  data product when enabling Transactions. Use the actual billed unit for
  every alternative provider, including setup fees, minimums and support.
- On December 27, the Plaid dashboard displayed separate pay-as-you-go
  estimates for Transactions per Item-month and Balance per call. Billing
  showed UTC cycles and no invoices. Verify the business agreement and
  billing boundaries before launch. An individual Trial and an estimator
  cannot establish commercial terms. Keep rates and invoices private.
- [Apple subscriptions](https://developer.apple.com/app-store/subscriptions/)
  generally yield 70% in the first paid year and 85% after, before tax
  adjustments. Use 30% expense until a lower rate is confirmed. The
  [Small Business Program](https://developer.apple.com/app-store/small-business-program/)
  requires enrollment. [Google Play](https://support.google.com/googleplay/android-developer/answer/112622)
  lists 15% for automatically renewing subscriptions. Check region and
  channel before relying on either rate. Separate monthly and annual buyers
  by store. If selected, include [RevenueCat](https://www.revenuecat.com/pricing)
  and reconcile gross tracked receipts, especially annual prepayments.
- Include delivery, data retention, storage and egress, authentication, support,
  complaints, engineering time, compliance, insurance, payroll, acquisition,
  refunds, taxes absorbed and fixed infrastructure. Count each cost once.
  A founder working unpaid still has a labor cost. Keep one-time setup,
  payout delays, working capital and income taxes in the cash plan.
- Hosting quotas can stop service even when the cash reserve is funded. An
  approved Netlify Free deployment has a 300-credit monthly ceiling. Estimate
  deploy traffic and requests and transfer from both signed-in and public
  visitors, including repeat asset loads under `Cache-Control: no-store`.
  Check plan terms and quota headroom separately. [Netlify pricing](https://www.netlify.com/pricing/)

## Run the model privately

Use Node 22 from the repository root. The self-contained calculator works
offline. Its built-in example is fictional, including **all provider rates**.
Generate both templates again when updating an earlier review. Both now
separate provider minimums and early payments. Paid reviews also need both
billing ceilings, a service-wide limit for uncertain bank charges,
worst-case deductions, heavy-use support, one-time costs, payout delays
and a funding date. Enter the recurring replacement rate and verify acquisition costs before using a paid review. Recalculate the review IDs
after checking the new inputs.

```sh
umask 077
mkdir -p .artifacts
node scripts/pricing.mjs --html-connect > .artifacts/household-pricing.html
node --test tests/householdPricing.test.mjs tests/webPricing.test.mjs tests/blendedChannels.test.mjs
```

The Connect example includes two billed attempts for one delivered check.
Its opening table adds a separate provision for late store approvals. It
assumes one possible checkout per projected subscriber. Use the full approved
checkout limit for a real launch. The older `--html` and `--example` commands
retain the one-attempt comparison.

For real assumptions, set `PLAN` to a private file **outside** source
control, shared folders and CI. Start from `node scripts/pricing.mjs --example-connect`
and replace all illustrative inputs. No account identifiers or credentials
belong in the scenario. Store provider agreements separately. A custom HTML
file embeds its starting assumptions. Keep the file and reports private.
Use a fresh private directory outside Git for the outputs. Only the check
is suitable for a shared terminal.

```sh
umask 077
REVIEW_DIR=$(mktemp -d)
node scripts/pricing.mjs --html-input < "$PLAN" > "$REVIEW_DIR/private-pricing.html"
node scripts/pricing.mjs --id < "$PLAN" > "$REVIEW_DIR/scenario-id.txt"
node scripts/pricing.mjs --report < "$PLAN" > "$REVIEW_DIR/paid-report.json"
node scripts/pricing.mjs --check < "$PLAN"
```

The report includes modeled amounts. Thresholds use exact arithmetic before
formatting the results. The check prints a decision and blocker names only.
Both return 0 for passing economics, 1 for a hold, and 2 for invalid input.
A pass never enables billing or provider access.
If a required cost is zero, the calculator withholds paid results and the
private report omits its projections. Enter both store commissions, the
applicable bank rates, household service costs and overhead first.

| Input | Meaning |
|---|---|
| `households`, `paying` | All households with costs and the subset receiving paid service in the month. Count distinct households across the whole period, including those that leave or join partway through. Include dormant households carrying ongoing expense. |
| `monthlyUsd`, `annualUsd`, `annualPct` | US ticket prices and the percentage of subscribers billed annually. |
| `iosMonthlyPct`, `iosAnnualPct` | iOS percentage **within each billing period**. Android receives the remaining share in that group. The [web comparison](#compare-direct-web-pricing) uses separate payment fees. |
| `iosFeePct`, `androidFeePct`, `lossesPct`, `worstLossesPct` | Store commissions and additional gross revenue deductions. Enter the weighted average and highest deductions across each billing period and store. Use realized statements for taxes, refunds, billing fees and reserves. Full use takes the higher deduction rate. |
| `includedItems`, `monthlyBillableItemsCap`, `avgItems` | Simultaneous logins, maximum billed logins in one provider month and average billed logins per paying household. A plan with two concurrent logins and an immediate billable replacement needs a ceiling of at least three. |
| `includedCalls`, `monthlyBillableCallsCap`, `avgCalls` | Live requests offered per household per UTC month, the maximum billed per provider month and the average billed. Include retries, overlapping limits and attempts with uncertain responses. |
| `itemUsd`, `callUsd` | Price per Item-month and live call. Read the current price sheet privately. The public example is unsuitable for contracting or forecasting. |
| `legacyItems`, `extraCalls` | Additional billable connections and calls outside those averages, including grandfathered activity. Reconcile the inventory first. Avoid double counting existing subscribers. |
| `unsettledItemCap` | Maximum extra possible billed logins across the entire service, including after cancellation. Count pending and abandoned connections, carryovers and independent charges until reconciled. Exclude charges already in forecast billed usage or confirmed inventory. Count a billed replacement only once. Use zero only with proof that no extra exposure is possible. |
| `minimumUsd`, `itemMinimumUsd`, `callMinimumUsd` | Use one shared monthly minimum covering both charges, **or** model each product's own minimum. Set unused minimums to zero. A $100 login minimum with $80 of logins and $30 of calls costs $130. The same usage with a shared $100 minimum costs $110. |
| `otherProviderUsd`, `pendingCostsUsd` | Add monthly commitments outside these products and any outstanding one-time cash expenses respectively. Count each cost once. Review stepped pricing and annual commitments separately before relying on a monthly estimate. |
| `freeServiceUsd`, `paidServiceUsd`, `fixedUsd` | Monthly operating cost per free and paying household, and fixed overhead for the entire business. Reconcile direct costs for each cohort before expanding. Exclude amounts counted elsewhere. |
| `extraSupportUsd` | Additional monthly support and service cost per paying household at full use. Include it in the heavy-use margin and launch reserve. Use zero only when `paidServiceUsd` already covers that load. Budget the busy month for free households in `freeServiceUsd`. |
| `acquisitionUsd`, `retainedMonths` | Cost to acquire one paying household and expected paid lifetime. Amortize for operating results. Recheck after churn changes. |
| `monthlyReplacementPct` | Percentage of paying households replaced each month to sustain the same paid count. Include returning subscribers who incur acquisition costs. Use zero only for a pilot without replacements. |
| `additionalPaidStarts` | Other paid starts during the reserve window beyond the initial subscribers and the recurring replacement forecast. Include one-time reactivations or other planned starts outside that forecast. The reserve adds these starts to its replacement estimate. |
| `payoutLagMonths` | Months from first sale to usable proceeds, rounded up. Use the slowest active channel, including web when applicable. Include settlement delays and holds. |
| `extraBankInvoices`, `otherProviderAdvanceUsd` | Extra full bank invoices and additional cash due to other providers above one month of expense per month of runway. See [invoice timing](#invoice-timing). |
| `minimumMarginPct`, `reserveBudgetUsd` | Proposed minimum operating margin and separately committed cash reserve. A reserve is funding, never revenue. |

### What the numbers mean

Monthly revenue combines monthly prices and one twelfth of annual prices.
Deduct store fees on the matching revenue, reserves, household service,
the higher of amortized and replacement acquisition expense, provider spend and fixed costs. Divide the remaining
operating result by gross recognized revenue for the margin. The break-even
calculation fixes the total household count and finds the first whole number
of subscribers covering both the usage and minimum obligations. It reports
an unreachable target explicitly. At zero revenue the margin is undefined.

The calculator and `--report` show which monthly and annual prices meet
both targets. Test one price at a time. Each range holds the other price
fixed and keeps a genuine annual discount. Changing both requires a new run.
Require **20% expected operating margin** or a higher chosen target. Require
**5% in a 28-day month at full use**. For Connect, take the lower of the
monthly price × 28/33 and annual price × 28/368, using the longest terms
accepted by store verification. Earlier allowance comparisons used
calendar terms with one extra hour for a clock change, or monthly price ×
672/745 and annual price × 672/8,785. Charge the full provider bill, the higher store fee and
the higher deduction rate. Use 12 paid months or the entered lifetime if shorter. A shorter
lifetime raises monthly acquisition costs. A safety margin reduces exposure
to invoice corrections and support costs. These are proposed business
thresholds. Validate demand, channel fees and available store prices separately.

**Illustration with invented costs.** At 10,000 households, 1,000 paying,
70% on annual billing and 60% on iOS in each group, the example assumes
$0.40 per login, $0.08 per call, $600 fixed costs and 20 months of paid
retention. All inputs, including labor and acquisition, need real evidence.

| Monthly outcome | Operating result | Decision |
|---|---:|---|
| Expected use, two billed logins and half a live call on average | +$1,071.55 | 24.28% margin. Ordinary break-even is 483 paying households. |
| Three logins and two calls, average monthly yield, 20 paid months | +$121.11 | A year-round average can mask losses in a short month. |
| Three logins and two calls, 28 days at full use, 12 paid months | −$241.30 | Hold. Both margins require 1,763 paying households. |
| Two logins and two calls, 28 days at full use, 12 paid months | +$158.70 | 4.15% margin. Needs 1,034 paying households or better rates. |
| **Two logins and one call, 28 days at full use, 12 paid months** | **+$238.70** | **6.24% margin.** Test whether this offer can attract and keep at least 955 paying households. |
| Two logins, one call and an additional $0.25 per payer for support, 28 days at full use | −$11.30 | Hold. Needs 1,254 payers or a rate of $0.2987 per login with calls at $0.08. |
| Half the expected payers, two logins and one call, 28 days at full use | −$380.65 | Cut acquisition spend if conversion slips. Review the runway immediately. |
| Four billed logins and two calls, 28 days at full use | −$641.30 | Do not promise unlimited replacements. |
| One extra bank login for every free household at expected paid use | −$2,528.45 | Keep free manual entry and imports. |

The illustration assumes $0.15 per paying household covers all service
costs. The heavy-use margin has only about $47.51 of monthly room above
the 5% floor. If 5% of payers need ten extra minutes of help at $30 per
hour, add $0.25 per payer. Three months of launch funding rise from
$9,970 to $10,720. Record the workload and labor-rate review in
`supportStressReviewedOn` even if the extra cost is zero.

At 1,000 paying households, two logins and one live request support an annual
price of **$48.99–$59.87**. A second request raises the floor to **$50.68**.
An annual price change alone cannot fix the three-login case because the
monthly ticket can also earn too little in 28 days.

Before raising prices, use `bankRateCeilings` to negotiate. To keep $49.99
annually at $0.08 per call, the two-login pilot can pay up to **$0.4237**
per login with one request or **$0.3837** with two. With three logins and
two requests the limit is **$0.2558**. Each ceiling holds the other rate
fixed. A `null` means no positive
rate fits at four-decimal precision, or that calls are unused. Never combine
both ceilings without rerunning the tests. `sponsoredItems` is the smaller
of the extra login counts each scenario can sustain, at most one per free
household. It excludes additional calls and replacement costs. Review those
and reserve funding before offering any subsidy. Trial capacity is finite.

The calculator and private template start with **two logins and one live
request**. Under **Which bank allowance fits?**, choose any supported offer
that covers measured use. Compare the short-month result, subscriber
threshold and reserve. Custom prices or extra billing slots keep their own
assumptions and disable the offer buttons.
The report's `affordableLoginLimit` tests the largest allowance up to the
entered proposal while preserving average billed use, live calls and extra
replacement slots. This sensitivity analysis can include a single login.
`pilotAllowance` recommends only the three [supported offers](../PRICING_ACTUALS.md).
It tests three logins and two requests, two and two, or two and one. It preserves
measured use and never drops extra commitments from the billing ceilings.
An unsupported custom offer gets no recommendation. Neither calculation
verifies funding, contracts or demand.

### Test a lower monthly price

**Lead with $4.99 monthly or $49.99 annually.** Compare $4.49 monthly
with the same annual price and benefits before choosing the offer. At $4.49
the annual saving falls to $3.89. A smaller discount could change the share
of households choosing yearly billing. Check adoption and cash timing again.

Use **Price test** in the offline calculator or `monthlyPriceWindow` and
`monthlyComparison` in the private report. With the fictional costs above,
holding 70% annual billing and the same service-wide limit on uncertain
charges, the lower price reduces monthly operating profit by $109.50 at
1,000 paying households. The following figures cover two logins and one
live request. Required cash includes acquisition at the new volume.

| Extra possible billed logins | Monthly range at $49.99 annually | Payers needed at $4.49 for both margins | Payers to also preserve $4.99 profit | Cash at that volume |
|---|---|---:|---:|---:|
| 0 | $4.17–$6.99 | 955 | 1,056 | $10,360.32 |
| 118 | $4.24–$6.99 | 1,000 | 1,056 | $10,501.92 |

The ranges apply at 1,000 paying households. At 118 extra charges the
annual floor is $49.99 with the proposed monthly price. The lower monthly
price alone cannot improve the full-use margin because the annual plan
already earns less per day. Recheck provider capacity for each cohort.
The 118 extra charges require a real enforceable limit.

1. Invite volunteers into a clearly labeled price study. Show the same free
   tools, bank coverage, renewal terms and limits in both versions. Assign
   each household one price. Collect aggregate interest and preferred billing
   period without taking payment or asking for bank details.
2. In this example, the $4.49 option must lift paid adoption from 10% to at
   least 10.56%, or 56 additional households per 10,000. That is a 5.6%
   relative increase. Treat stated intent as a signal only. Check actual
   conversion, retention, channel mix, acquisition and support costs in an
   approved pilot before choosing a lower renewal price.
3. Verify the store price points, service terms, affordability of any
   additional connections and funding at the new scale. Keep prior purchases
   on their agreed terms. Review [closed-month results](../PRICING_ACTUALS.md)
   for the exact offer. The $4.49 comparison code cannot authorize expansion.

### Compare direct web pricing

**Test $4.49 monthly or $44.99 yearly for a household on the web.** This
saves $8.89 against twelve monthly payments. Keep one set of household
benefits and start with one simple offer until the cost difference is
verified. Compare independent web demand with store demand. Keep purchases,
marketing to native users and changes to existing terms out of this test.

Consider channel fees alongside the bank contract. In the fictional example
above, app stores cost **$1,059.14** each month and banks cost **$840**.
At the same 1,000 payers, the store forecast earns $1,071.55. The web
comparison holds total households, bank limits, use and the 70% annual mix
fixed. Start with zero extra overhead, setup, sales tax and subscriber costs
to isolate the fee difference.

| Web price per month / year | Monthly fees | Monthly profit | Full use in 28 days | Payers for both margins | Payers to also match app profit | Cash at that count |
|---|---:|---:|---:|---:|---:|---:|
| $4.99 / $49.99 | $293.08 | $1,837.61 | $1,206.12 | 512 | 731 | $8,095.07 |
| **$4.49 / $44.99** | **$279.00** | **$1,423.27** | **$849.66** | **614** | **855** | **$8,959.35** |
| $3.99 / $39.99 | $254.17 | $1,019.69 | $495.49 | 762 | 1,026 | $10,151.22 |

The first three money columns use 1,000 payers. The final column funds
the alternative subscriber count immediately to its left. The full cohort
still needs **$9,970** before payouts at every tested price. Keep funding
existing commitments. The lowest price still meets both margins here but
would need 26 more payers to preserve expected app profit.

At $4.49 / $44.99, extra fixed costs of **$351.72** per month leave the web
plan just ahead of the original app forecast. At $351.73 it takes another
payer. If both stores charge 15%, the app forecast rises to $1,468.73.
The same web offer then earns **$45.45 less** before any extra expense and
needs 1,019 payers to catch up. Confirm store program eligibility first.

#### Check fees and cash

US reference rates checked December 27, 2026. [Stripe pricing](https://stripe.com/en-us/pricing)
lists 2.9% plus $0.30 per domestic card charge, 0.7% for pay-as-you-go
Billing and 0.5% for Tax Basic through its no-code integration. The model
includes all three. It requires prices at or above the
[USD settlement minimum](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts)
of $0.50. Verify merchant eligibility, the service used and its exact terms.
The reference is a comparison only. No integration or processor is selected.

- In **Web pricing**, enter only additional expenses for this channel.
  `monthlyOverheadUsd` stays fixed across volumes. `perPayerUsd` scales
  monthly support and other incremental costs with web subscribers.
  `setupUsd` covers setup and additional web cash due before payout.
  Include fees that require a separate advance once. At $100 per month plus $200 setup,
  three months of cash rise by $500. At $0.50 extra per payer alone, the
  $3.99 plan needs 1,364 payers and $14,553.08 to match app profit.
- Enter `salesTaxPct` for tax collected on top of the advertised price.
  Exclude this tax from revenue, reserve it for remittance and conservatively
  apply each fee to the full charge. Round tax and each fee up to cents.
  At 8%, estimated fees for the $4.49 / $44.99 offer rise from $279 to
  $290.75 per month. Confirm local obligations, fee bases and actual rounding.
  Tax software alone does not cover registration, filing or payment.
- Spread one annual charge and its fees across the year. Test all-monthly
  and all-annual subscribers separately at full use. Both must meet the
  heavy-use margin. The calculator highlights the lowest tested pair that
  reduces both prices, keeps both margins and preserves expected profit at
  the entered volume. It checks the cash shortfall separately.
- This comparison models a separate US web cohort. Reconcile actual discounts,
  payment failures, fraud, disputes, refunds, payment method and country
  mix, support, retention and acquisition. Include any fees debited before
  settlement and use the actual payout delay. Rerun when adoption or annual
  billing share changes. Use the [combined model](#combine-web-and-store-subscriptions)
  when customers can also pay through the stores.

Use the private directory from [Run the model privately](#run-the-model-privately).
Generate a separate template and set `WEB_PLAN` to your reviewed copy. The
report contains sensitive projections. It cannot pass the rollout check.

```sh
node scripts/pricing.mjs --example-web > "$REVIEW_DIR/web-template.json"
node scripts/pricing.mjs --report-web < "$WEB_PLAN" > "$REVIEW_DIR/web-report.json"
```

Before selling on the web, verify processor and hosting permissions, store
rules by region, purchase verification, cancellation, refund and shared
entitlement behavior. Prevent duplicate subscriptions across platforms.
Complete a separate reconciliation with actual web charges and payouts.
Keep the free workflows available during every test.

### Combine web and store subscriptions

**Keep one price until the lower web price can cover its extra costs at
a realistic sales mix.** In the calculator, open **Sales mix**. Adjust
the share of monthly and annual subscribers who pay on the web and the
two proposed web prices. The comparison above supplies the extra web
costs and sales tax. The main result at the top still describes stores alone.

In the fictional 1,000-payer case, 70% buy annual plans. At 50% web
adoption within both groups, 150 monthly and 350 annual households pay
directly. The remaining 500 split into 300 Apple and 200 Google Play
subscriptions. The model applies the fee to each of the six groups.
It bills bank minimums, hosting, free households and support once. Only
web buyers incur extra per-subscriber web service costs. The entire
web setup cost and fixed monthly expense apply even if nobody buys online.

| Same households and bank use | Expected monthly profit | Full use in 28 days | Cash needed |
|---|---:|---:|---:|
| Stores alone | $1,071.55 | $238.70 | $9,970 |
| Half on the web, no extra overhead | $1,247.41 | $544.18 | $9,970 |
| Half on the web, $250 extra each month | $997.41 | $294.18 | $10,720 |
| All in stores with web still costing $250 | $821.55 | −$11.30 | $10,720 |
| No subscribers with web still costing $250 | −$1,250 | −$1,250 | $3,750 |

**Check slower adoption before committing to web costs.** With $250
in extra overhead and just 500 subscribers split evenly across web and
stores, expected monthly profit turns into a $126.29 loss. In the short
month at full use, the loss is $477.91. If all 500 pay in stores while
the web cost stays, that loss rises to $630.65. The calculator tests these
cases automatically, rounding half adoption down to whole households.
It also tests the entire cohort and the half-adoption cohort on the web.
Keep $10,720 funded if the service still promises capacity for 1,000
subscribers.

For this $250 example, **71.08%** web share in both groups matches the
expected profit from stores alone. At 71.07% it falls short. If only 50%
of monthly buyers pay directly, at least 75.49% of annual buyers need to.
If only 50% of annual buyers do, even moving all monthly buyers to web
falls short. Test the separate shares. A lower store fee can reverse
the benefit, in which case the calculator shows a maximum share.

Check expected profit, both margins and cash separately. The full-use cases
test all monthly or all annual at the corresponding entered web share and
higher commission for remaining store sales. Fund the highest reserve across
the forecast, full use, all-store sales and all-web sales at the full
subscriber count. Both endpoints keep committed web setup and overhead
and use their route's acquisition, replacement and per-subscriber costs.
The profit forecast can use fractional
households. For cash, test both adjacent whole-household allocations with
their own service and acquisition costs. At the example rates, 1,001 subscribers
with a 50% web share and $0.50 extra service cost per web buyer need $10,728.47
for that mix. The 501-web-buyer allocation sets the mix amount. Fund
$11,478.47 because all 1,001 buyers can choose web.
When buyers choose the channel, fund the most expensive whole-household
allocation, including mixes between the endpoints. Replacement starts round
up separately on routes with different acquisition rates. Reserve other
unallocated starts at the more expensive route.
The cash target rounds up to the nearest $0.0001 the budget accepts. Review
the zero-sales costs before committing to a channel. Free rollout uses its
[own caps and inventory](#fund-the-free-launch).

**Check when fees leave the account.** The forecast assumes the processor
deducts them from proceeds. At 10% added sales tax, the example’s 150
monthly and 350 annual web payments incur $897 in estimated fees on the
first collection. At the same web shares, all monthly subscribers cost
$260 in initial fees and all annual subscribers cost $1,170. Check the
full payment calendar including new starts, renewals, disputes and holds.
For fees paid separately before settlement, add the maximum extra cash
needed to `setupUsd` once. Recalculate at every volume and price. Never
charge that amount to monthly profit again. Include sales tax remittance
timing and reserve collected tax separately.

Generate a private template and set `MIX_PLAN` to the completed file in
the private directory from [Run the model privately](#run-the-model-privately).

```sh
node scripts/pricing.mjs --example-mix > "$REVIEW_DIR/mix-template.json"
node scripts/pricing.mjs --report-mix < "$MIX_PLAN" > "$REVIEW_DIR/mix-report.json"
```

The report gives the cash target, shortfall and coverage under `funding`.
`downside.noWebSales.funding` gives the all-store requirement with committed
web costs. The report is research only. Use verified regional terms and a common
household entitlement before offering payments across channels. Check
sales by store and billing period, price differences, cost of acquisition,
retention, refunds and payout dates against actual settlements. Keep an
offer on hold if the forecast requires an unsupported channel shift, if
two services bill one household or if any applicable release check fails.

#### Which subscribers would switch?

**Test who would buy on the web before offering a discount.** The savings
depend on the fees Mintea would otherwise pay. Use the calculator’s **Who
switches to the web** section, or start with the private example below.
Each blank field in the calculator or `null` in the example follows the main
scenario. Changing the web forecast keeps the original store forecast intact.

```sh
node scripts/pricing.mjs --example-channel-downside
node scripts/pricing.mjs --report-channel-downside < "$CHANNEL_PLAN"
```

Here is a separate experiment with 1,000 paying households, 50% of each
billing group on the web and **$100 in monthly web costs**. Hold the other
example inputs fixed. The original stores-only profit is $1,071.55 per
month. Each row changes one assumption from the first row.

| Assumption | Monthly operating profit | Change from stores alone |
|---|---:|---:|
| 60% Apple among remaining store buyers, same losses and retention | $1,147.41 | +$75.86 |
| 400 Google Play buyers and 100 Apple buyers switch, leaving only Apple buyers in stores | $1,015.02 | −$56.53 |
| Losses average 8% on web sales and 3% in stores | $1,048.13 | −$23.42 |
| Web subscriptions cost $10 to acquire and 20% need replacement each month | $247.41 | −$824.14 |

Use `remainingIosMonthlyPct` and `remainingIosAnnualPct` for the Apple
share of **remaining store sales** within each billing period. Check the
`migrationFeasible` flags. For example, if 600 Apple buyers and 400 Play
buyers start in stores and 500 move to the web, at least 100 Apple buyers
must remain. Zero Apple buyers in stores would require a different
audience. The projected break-even ranges hold the remaining store mix
fixed. Verify that mix is possible at the web share under consideration.

Use `webLossesPct` and `webWorstLossesPct` for expected and high-use web
deductions. Count each refund, chargeback and tax absorbed once. Enter
`webAcquisitionUsd`, `webRetainedMonths` and `webMonthlyReplacementPct`
separately. A high acquisition cost concentrated among people who leave
quickly can disappear in an average. In the final row, replacing 100 web
subscriptions costs $1,000 a month. The three-month launch funding
requirement rises to $15,270. Recheck channel terms, retention by billing
period, support needs and actual bank usage before selecting a price.
Both channels still share the same bank usage model.

If store buyers cost $10 to acquire and web buyers cost $1, low web uptake
can raise the cash requirement even when both cases meet their margins. At
1,000 subscribers, $20 fixed overhead and $100 in monthly web costs, the
50% web mix needs $10,030. The same cohort buying entirely through stores
needs $14,530. Set aside the higher amount before committing to web costs.

### Fund new bank connections

The illustration above assumes **no extra unresolved charges**. A bank
login may include several accounts. Starting Plaid Link and exchanging the
result can each carry a risk of a new billable Item. Mintea cannot prove
the two requests concern one billable Item from the client response alone.
This uncertainty can change whether the proposed price works.

The private calculator's **Simultaneous linking** section and the
`connectionCapacity` field in `--report` show how many additional Item
charges fit both margins, then how many also fit the cash reserve. Those
are total limits across the service. A limit of zero means one more
charge would exceed at least one constraint. An infeasible limit means
even the plan without extras falls short.

Using the same fictional rates, with two logins and one balance request
for each of 1,000 subscribers in 10,000 households, each extra charge costs $0.40.

| Extra possible charges | 28-day operating result | Operating margin | Required cash |
|---:|---:|---:|---:|
| 0 | +$238.70 | 6.24% | $9,970.00 |
| 118 | +$191.50 | 5.01% | $10,111.60 |
| 119 | +$191.10 | Below 5% before rounding | $10,112.80 |
| 2,000 | −$561.30 | −14.68% | $12,370.00 |

At the proposed annual price, the highest affordable login rate drops
from **$0.4237 to $0.2118** if each new login can leave a second charge.
Both ceilings keep calls at $0.08. The last row assumes everyone links
at once, starting with an empty pool of pending charges. The calculator
keeps a larger entered limit. Add earlier unresolved charges, retries
and abandoned links to the scenario when those can overlap.

**Decision.** Negotiate a rate that covers those costs, obtain verified
provider evidence that releases extra charges, or test a smaller intake
before selling access. A $9,970 reserve alone leaves no cash for additional
Items in this example. With $10,111.60, 118 possible extras would cover at
most 59 two-bank starts before reconciliation, assuming no other pending
charges. That is a ceiling on new attempts under those assumptions. It
does not establish that a 59-subscriber business is profitable.

### Check the first provider month

**Can the first paying group use everything we sell?** Run both checks
against the same private file. The ordinary check covers monthly operations.
The opening check assumes every paying household uses its entire billed
login allowance in one provider month. In the private plan's `opening`
object, set `minimumPaidServiceDays` to the minimum whole paid days each
new subscriber earns before that provider month closes, capped at 28.
Use zero if any subscriber could start with less than a day of paid time.
The expected result recognizes the minimum days divided by 28 of a normal
month's earnings.
The heavy-use result prorates the longest paid terms. Both charge the full
opening provider bill, including every funded live attempt even when prior
average use was lower.

Set `otherUnsettledItems` to possible charges from earlier holds, abandoned
attempts and extra retries that can overlap with the new cohort. Exclude
charges already counted as regular billed logins or confirmed legacy Items.
The check adds this count to one extra possible charge per new billed login.
Enter at least the combined count in `scenario.unsettledItemCap` and keep a
larger reviewed ceiling if required. Enter zero only after checking that
there are no other holds. Keep an unverified value `null`.

```sh
node scripts/pricing.mjs --check < "$PLAN"
node scripts/pricing.mjs --check-opening < "$PLAN"
```

The opening check requires the ordinary check to pass, a supported offer,
a reviewed ceiling large enough for that volume, both margins and enough
cash. It holds with `opening_assumptions_unverified` when either opening
input is missing. It prints only a decision and blocker names. The private report
includes `openingCostPass`, `openingBlockers` and
`connectionCapacity.allNewMinimum`. In the calculator, follow **First
month of linking** to test earned service days and earlier holds, and see
the change in operating result, cash and the maximum affordable rate.
Changing either opening input or the scenario invalidates the prior
review. Reconcile the enrollment schedule and provider invoice boundary
before recording a new `--id`. If the earliest available opening creates
too few paid days, delay enrollment or budget a separate opening period.

| Fictional two-login offer, 10,000 households | Ongoing service with no extra charges | Everyone starts together with 28 paid days and no earlier holds |
|---|---:|---:|
| 28-day operating result at 1,000 paying households | +$238.70 | −$561.30 |
| Cash needed at 1,000 paying households | $9,970 | $12,370 |
| Paying households needed for both margins | 955 | 4,041 |

At a fictional negotiated rate of $0.20 per billed login, with all 1,000
subscribers on the $49.99 annual plan and no other holds, the 28-day opening
earns $238.70 at full use. Starting with 14 paid days in that billing period
loses $1,042.31. Both require $9,970 in cash.

The opening threshold grows the number of possible charges with the
number of payers. At 4,041 payers, the estimate includes 8,082 possible
additional charges and requires $40,864.17 in cash. It would be risky to
plan on that level of adoption. Seek a lower rate or verified pairing of
requests before expanding. More cash alone cannot repair a negative
operating margin.

This is a financial check for a simultaneous opening. It cannot verify
the provider's real billing rules, available inventory, transaction limits
or customer demand. Any different launch schedule needs its own evidence
for the maximum number of overlapping requests. Recheck each offer at
the lower paid volume before using a smaller group. Keep the current
free service and all checkout controls unchanged.

Use `node scripts/pricing/connect-login-example.mjs` to rehearse the
following with fictional records. This exercise neither communicates with
a provider nor grants access.

1. Track a household's active and billed bank logins separately from
   potential provider charges. Reserve a customer slot on a new exchange.
   Each fresh Link and exchange also needs independent provider capacity.
   Starting Link requires room for both requests. A competing exchange
   can take the second unit before the first Link finishes.
2. Without verified pairing, two provider units can fund one complete
   login. Four can cover both. Consolidate charges only for the exact
   earlier Link and saved exchange with trusted evidence for the same
   billable Item and window. Keep uncertainty through resets. Confirmed
   removals stay in the current month's billed totals.
3. Before charging, verify both limits on the server with overlapping
   requests and real contract boundaries. Fund every unresolved charge
   even at zero sales. Reserve capacity before a provider request. Do
   not sell an allowance that concurrent signups can make unusable.
   Keep earlier receipt recovery, disconnection and free features
   available when new work is paused. Record the review date in
   `connectionExposureReviewedOn` only after checking this evidence.

The [private Connect limit](../PLAID_PILOT_BUDGET.md#rehearse-the-private-connect-seat-guard)
reserves one of two bank slots before opening Link and leaves room to
finish every pending login under both lifetime limits. The worker
registers a one-way token reference and waits for a signed Plaid
confirmation of the exact public token before exchange. Unmatched
sessions cannot spend another login’s reservation. Each fresh exchange
and its lease commit together. Missing confirmation keeps the slot held.
A [read-only check](../PLAID_PILOT_BUDGET.md#check-availability-without-spending-a-slot)
shows whether another login could start. The disconnection review can
show the verified period end. Neither guarantees a new slot.
The next window requires a review of every earlier start. Even a valid
match needs invoice evidence before treating two requests as one charge.

Keep the guard off. Confirm [Link event access](https://plaid.com/docs/api/link/#session_finished)
for standard Link on the commercial account and verify arrival times,
retries and provider cutoffs. Test cancellation and replacement when
every slot is occupied. Verify server purchase and entitlement expiry,
reconcile charges at both limits and verify deletion after settlement.
Keep paid enrollment closed until provider evidence supports the offer.

### Start with a funded group

A small group can test usability and willingness to pay. Size that pilot
from cash on hand. Use **Can the first 100 households cover costs?** in the
calculator or `cohortSensitivity` in the private report. Compare complete
launches at the same paid share, with sales rounded down to whole households.
Keep fixed expenses, commitments and earlier obligations intact. Never use
the smaller row to exclude existing users.

With the example's 10% paid share and $600 per month of overhead, the
two-login pilot needs separate funding well into the thousands of users.

| Households | Paying | Expected result | Heavy use in 28 days | Maximum fixed costs per month | Cash before payouts |
|---:|---:|---:|---:|---:|---:|
| 100 | 10 | −$583.28 | −$591.61 | $6.47 | $1,881.70 |
| 1,000 | 100 | −$432.84 | −$516.13 | $64.75 | $2,617.00 |
| 5,000 | 500 | +$235.78 | −$180.65 | $323.75 | $5,885.00 |
| 10,000 | 1,000 | +$1,071.55 | +$238.70 | $647.50 | $9,970.00 |

The fixed limit rounds down to whole cents and preserves both margins.
At 100 households even 100 subscribers would lose $480.13 in a short
month at $600 fixed. If total fixed costs truly reached just $6 with ten
subscribers, the example would earn $10.72 normally and $2.39 in the heavy
month, requiring $99.70 before payouts. Include labor and compliance before
using that assumption. A funded test can lose money. A profitable model
can still lack cash to open.

Begin with free manual tracking and imports under verified limits. Measure
returning households and how many can cover their banks with two logins.
Test descriptions with consent, without taking payment. Start a paid test
only after the applicable release criteria pass, then verify actual results
before expanding. Price and usage controls cannot replace a provider agreement.

### Test the effect on demand

Use **Would fewer bank logins still pay off?** to change the smaller
allowance, the number of households willing to pay and their average billed
logins. This side-by-side comparison leaves the current forecast untouched.
Unedited fields follow the current plan, with one fewer login and an average
no higher than the smaller billing ceiling. The live call limits and number
of allowed replacements stay fixed. The forecast cannot predict conversions.

With two logins and one live request, **955** paying households cover both
margins but earn **$978.33** per month at expected use. Preserving the
original $1,071.55 profit still takes **1,000** payers at two billed logins
on average. At 1.8 billed logins it takes **963**. The calculator compares
unrounded amounts. Two UTC allowances on one invoice double the billed
call ceiling. For the one-request pilot that raises the threshold to
**1,034**. For the two-request alternative it rises to **1,239**.

Compare alternative launches before anyone subscribes. To revise an existing
offer, include earlier obligations separately. An extra 750 billable logins
at $0.40 each add $300 per month and $900 to three months of runway.
They turn the proposed pilot's $238.70 short-month profit into a $61.30
loss. Enter `legacyItems` for additional login costs and `extraCalls` for
additional calls. Reconcile offers with different terms separately.

Before selling anything, test the descriptions at the same price with
consenting households. Record aggregate counts for offer views, households
whose banks fit, willingness to pay and expected login use. Keep the free
option visible. Do not present an interest response as a purchase. Compare
the lower end of plausible conversion with each threshold. If no
offer meets the margins, renegotiate the contract or defer the paid pilot.
Use actual paid retention and costs before expanding.

**Cash before the first payout.** Hold at least three months of operating
costs, or more if the payout delay is longer. Use the higher monthly cost
of zero sales and maximum usage by the planned cohort. Fund acquisition
for all starts over that window and include outstanding cash obligations once. In this
example the two-login, one-request pilot needs **$9,970** at 1,000 payers,
including three months at $1,990 and $4,000 in initial acquisition.
Two requests need $10,210. A third login with two requests needs $11,410.
This assumes commissions and revenue deductions come from payouts and
no additional starts incur acquisition costs. Include cash refunds and any
separate debits due before settlement in outstanding costs. Never count
unpaid store proceeds as cash.

### Pay for subscriber turnover

A steady subscriber count can hide expensive churn. Measure the percentage
of paying households that leave and must be replaced each month. In
**Operating costs**, change **Payers replaced each month**. The forecast
takes the higher of the cost to replace these households and the cost of
acquiring a subscriber spread over the expected paid lifetime. Charging
both would count the same expense twice.

For 1,000 subscribers at $4 per paid start, the example below holds all
other costs and prices fixed. It assumes replacements begin after the first
month, with no other starts or overlapping bank charges.

| Replaced per month | Expected monthly profit | Heavy-use profit in 28 days | Three-month cash needed |
|---:|---:|---:|---:|
| 0% | +$1,071.55 | +$238.70 | $9,970 |
| 8% | +$951.55 | +$238.70 | $10,610 |
| 10% | +$871.55 | +$172.04 | $10,770 |
| 40% | −$328.45 | −$1,027.96 | $13,170 |

At 8%, replace 80 households a month for $320. The expected lifetime
assumption covers $200 a month, so the replacement pace adds $120 of
expense. The heavy-use calculation already includes $333.33 a month.
Both margin targets still hold. At 10% the service earns money but fails
both targets. The 40% case loses money even with the full reserve funded.

**How many subscribers can we replace?** and `replacementCapacity` in the
private report give the largest monthly percentages that preserve both
margins and that also fit available cash. The example permits **9.52%**
before the heavy-use margin fails at 9.53%. With $10,502 funded, cash
limits replacements to **6.65%**. A ceiling of zero means the original
cohort fits. A missing ceiling means it fails even with no replacements.
These percentages measure acquisition costs only. They assume the same
service time and fees. Validate retention and pricing separately.

**What if we cannot replace subscribers?** Each new purchase uses a place
in the initial checkout budget. A cancellation does not return it. Once
the approved sales window closes, an unused place cannot generate a sale.
The initial budget now tests how many households would still pay if the
monthly replacement percentage became attrition with no replacement revenue.
It compounds for the longer of 12 months or the modeled payout delay, then
rounds down once. It retains the reviewed costs and tests the remaining
count against both billing cadences at the highest applicable fees. Annual
earnings at this lower count test a possible future sales mix. Existing
annual customers retain their service through expiry.

For example, 1,500 paying households at 10% monthly attrition fall to 423
after 12 months. At 2%, 1,177 remain. In a separate 10,000-household test
using **$600 historical overhead**, $0.25 per login, $0.08 per call,
15% store fees, $4 acquisition, 4% deductions, $0.25 additional support
under stress and 3,000 possible extra billed logins, the 10% case fails
both cadence checks. The 2% case passes at that lower overhead. The
[current $1,067.06 budget](../CONNECT_STRATEGY.md#model-decisions) fails
at 2% even at a $0.20 login fee. Review this result with
`--report-connect-budget` and obtain a fresh v6 budget digest. See [first cohort approval](../CONNECT_BILLING.md#approve-the-first-cohort).

For cash, count the initial starts, the other starts entered and the higher
of the recurring forecast across later months and the
[observed replacement pace](../PRICING_ACTUALS.md#match-the-forecast-before-expansion)
when available. Round each cumulative projection up to whole starts.
At 8% over three months, the 160 replacements need $640 in cash. If another
20 starts are possible, enter **20** in **Other paid starts during the
reserve period**. The reserve funds 180 starts beyond the initial cohort
and rises from $10,610 to $10,690. An extra 160 bank logins that remain
billable at $0.40 cost $64 per month. With the 160 replacements alone, this
raises the three-month requirement to $10,802. Reconcile charges per provider
billing period and pause new sales before exceeding either budget. Confirm
the acquisition cost, replacement pace and other starts in `acquisitionReviewedOn`.

### Invoice timing

List every payment due from launch through the last day of the reserve
period. Use three months for free access and at least three for a paid
cohort. Repeat after changing launch dates, renewal dates or payout delays.
The model already funds one provider bill per calendar month. For the
bank contract enter the number of **additional** invoices in
`extraBankInvoices`. Each adds the largest modeled bank bill, including
minimums, heavy usage, earlier connections and overlapping calls. For other
providers enter the **additional dollars** in `otherProviderAdvanceUsd`.
Keep past debts and one-time fees in `pendingCostsUsd` only. Never subtract
early payments from expected monthly earnings a second time.

For example, an upfront $20 property estimate fee every 30 days starting
August 1 can be collected August 1, August 31, September 30 and October 30.
Three monthly fees plus $1 in monthly service cost would suggest $63.
The fourth bill increases the cash reserve to **$83**. For a recurring
noncalendar agreement, also convert the annualized cost into a conservative
monthly rate for the margin check. Reconcile increments above the costs
already funded in that model. Do not rely on a monthly estimate if the
payment calendar cannot be bounded.

## Fund the free launch

Use the [recurring inventory](../BANK_COST_RECONCILIATION.md) alongside
invoices and provider records. Check the [new connection pilot](../PLAID_PILOT_BUDGET.md)
and [balance request caps](../PLAID_BALANCE_COSTS.md) on the deployed
workers. These controls start disabled. Pilot units count outbound attempts
and cannot substitute for the provider’s billable Item count. Compare
[hosting capacity](../STATIC_HOSTING.md#estimate-the-monthly-traffic-budget)
with expected traffic separately. Check [receipt storage and downloads](../RECEIPT_CAPACITY.md)
over the full time people may keep attachments. Budget [property estimates](../PROPERTY_ESTIMATE_COSTS.md)
at their service cap in `otherProviderUsd` or leave them off. Include each
remaining cost once in the appropriate budget line. An exhausted free
service can interrupt access even with a fully funded cash budget.

Run the free-launch check on its own private scenario before public rollout.
It uses no subscription prices, forecast revenue, or store fees. The
calculator’s **Fund the free launch** panel uses the shared household, cost
and reserve assumptions and the separate free-launch limits from its controls.

```sh
umask 077
FREE_DIR=$(mktemp -d)
node scripts/pricing.mjs --example-free > "$FREE_DIR/template.json"
node scripts/pricing.mjs --id-free < "$FREE_PLAN" > "$FREE_DIR/scenario-id.txt"
node scripts/pricing.mjs --report-free < "$FREE_PLAN" > "$FREE_DIR/free-report.json"
node scripts/pricing.mjs --check-free < "$FREE_PLAN"
```

Set `FREE_PLAN` to a separate private file outside source control. Keep
unverified inputs out of reports used for release decisions. Fill in the five
UTC review dates for rates, provider inventory, overhead, limits and funded
cash. Dates expire after 30 days. Put the current `--id-free` value in
`reviewedScenario` after review. Any change to the assumptions requires a new
review. This check evaluates the assumptions and reviews. Before rollout,
also run the [deployed exposure check](../BANK_COST_RECONCILIATION.md#check-the-funded-free-rollout)
against the same plan, an itemized provider budget and a fresh private database
snapshot. Include charges for already removed Items, other projects on the
same contract and any overlap between billing windows and UTC limits. Verify
provider capacity and cash separately. Keep live Balance off for this free
release even if the reserve covers earlier calls.

| Free-launch input | Meaning |
|---|---|
| `households`, `freeServiceUsd`, `fixedUsd` | Upper planned household count, monthly service cost per free household and fixed monthly overhead. Include inactive households with ongoing costs. Both costs are required. |
| `legacyItems`, `pendingItems`, `newItemsCap` | Already billable connections, unresolved connections that can still become billable and the largest number of additional Items that could be billed in any month of the runway. Include replacements charged in the same month even if an earlier Item was disconnected. A monthly creation cap can accumulate Items across months. |
| `monthlyCallCap` | Maximum monthly billable calls across legacy activity, unresolved attempts, retry behavior and extra calls the launch enables. Count upstream attempts, including a lost response that may still be billed. |
| `itemUsd`, `callUsd`, `minimumUsd`, `itemMinimumUsd`, `callMinimumUsd`, `otherProviderUsd` | Confirm rates for counted Items and calls. Choose shared or separate minimums as above. Include additional provider commitments. |
| `pendingCostsUsd`, `reserveBudgetUsd` | Unpaid invoices, setup and other one-time cash expenses outside the monthly model, and cash committed for free launch. Count every liability once. |
| `extraBankInvoices`, `otherProviderAdvanceUsd` | Count additional bank invoices and the dollar total of additional payments due to other providers in the three months. Check both against the dated provider budget. |

Spend at the entered limits must fit within three months of funded service
plus unpaid one-time expenses and additional provider payments. Funded months
deduct both amounts first. While operating costs or applicable rates are
missing, the calculator and `--report-free` withhold the cost and funding
estimates, and the launch check holds. Review the payment calendar again
beyond month three.

### How many extra bank logins can a fixed free cohort fund?

Expand the bank login estimate in **Fund the free launch**, or use the private
report with the same household count, Item inventory, call limit and costs.

```sh
node scripts/pricing.mjs --example-free-bank-capacity > "$FREE_DIR/bank-capacity-template.json"
node scripts/pricing.mjs --report-free-bank-capacity < "$FREE_BANK_PLAN" > "$FREE_DIR/bank-capacity-report.json"
```

Copy the scenario from the free plan into the private `FREE_BANK_PLAN` file.
The report replaces the entered `newItemsCap` in its estimates. `financial`
is the largest additional billable Item count that fits the three-month
reserve, including existing and pending Items, bank minimums, advances and
unpaid bills. It shows the recurring monthly cost separately. A zero count
means the baseline fits without room for another Item. A missing estimate
means the baseline is unfunded or inputs are incomplete.

In the fictional example, 1,000 households, 10 legacy Items, 5 pending
Items and one extra bank invoice require $2,024 for 50 new Items. Recurring
costs are $666 per month at that cap. A 51st Item raises the cash need to
$2,025.60. This uses the template rates and no unpaid bills or monthly calls.

Enter `remainingItemCapacity` from the provider budget and `dispatchUnitsCap`
as the higher of the planned and enabled remaining lifetime dispatch units.
`withinEnteredLimits` takes the lower of the financial estimate and those
two limits. `dispatchUnitsAboveCap` shows how many entered dispatch units
exceed that bound. Leave unverified values as `null`. Each dispatch can
create billable exposure, and all enabled units must fit the reviewed budget.
`maxFreshPairs` counts how many new two-request setups would fit at most.
For example, funding 50 potential charges with room for 50 provider Items
and 50 dispatches covers up to 25 new Link-and-exchange pairs. Pending
starts, cancellations, household limits and failed attempts can reduce
the number of successful connections.
Use the [deployed exposure check](../BANK_COST_RECONCILIATION.md#compare-the-deployed-limits)
to verify actual limits before enabling links. Keep live Balance off.

### How many free households can we support?

Use the [private signup capacity report](../BANK_COST_RECONCILIATION.md#size-signup-from-available-cash)
before increasing the registration limit. At the example $600 monthly overhead
and $0.04 per free household per month, with no bank charges, advance payments
or unpaid costs, cash covers these totals for three months.

| Cash on hand | Total free households funded | Signups available after 1,000 existing households, 150 possible Family separations and 50 commitments |
|---:|---:|---:|
| $1,800 | 0 | 0, with $144 still needed for existing obligations |
| $2,100 | 2,500 | 1,300 |
| $3,000 | 10,000 | 8,800 |

The last column assumes a reviewed limit at least as high as the funded
household count. Live and planned signup slots already use part of this
allowance. If 1,000 slots are open and the plan calls for 1,100, the
$2,100 example leaves room for 200 beyond the plan. Test the new total
against actual storage, support and provider capacity before increasing it.
Recheck costs at the next hosting or provider tier.

Include [future households](../BANK_COST_RECONCILIATION.md#budget-for-new-households)
in that reserve. Each signup starts a household. Eligible non-owners may move
to an individual household after [separation review](P6-family-accounts.md#self-service-eligibility).
Budget for all potential separations, outstanding commitments and permitted
registrations before increasing the pilot. The [funded
pilot procedure](../BANK_COST_RECONCILIATION.md#activate-a-funded-pilot)
sets an optional lifetime limit on new accounts. The inventory verifies
the active policy and counts its remaining capacity. A default installation
keeps signup open and cannot pass this bounded launch check.

Fund [new receipt attachments](../BANK_COST_RECONCILIATION.md#budget-for-receipts)
from verified spare storage. Count every existing file and pending upload,
objects outside the ledger and the full planned byte allowance. Verify
download costs separately. The [server allowance](../RECEIPT_CAPACITY.md#limit-new-attachments)
can pause new uploads while keeping prior files accessible. Manual entry
and on-device scanning remain free. Check that neither new registrations
nor uploads can exhaust shared capacity before increasing either limit.
Choose zero usage only after reconciling dormant, broken, pending and
legacy connections and disabling any uncapped billable action. Any extra
paid provider operation available to free households needs an enforced cap
and a place in this budget. For new bank connections, budget the maximum
number of billable Items over the full runway. For uncertain provider fees or quotas, keep
the corresponding paid operations closed until reviewed.

## Release criteria

The free rollout uses the [funded free-launch check](#fund-the-free-launch).
The following thresholds apply to introducing or expanding paid services.
Start with `node scripts/pricing.mjs --example-connect` for the two-attempt
bundle and run `node scripts/pricing.mjs --check-connect < "$PLAN"` after
private review. Require this in addition to release and deployment checks.

1. Confirm current contracts, cohorts, total costs, [sales mix](#combine-web-and-store-subscriptions), comparative
   prices, support at full use, funding, [connection costs](#fund-new-bank-connections)
   and active limits. Keep the evidence private. Record the ten UTC
   review dates in `evidence` as `YYYY-MM-DD` and put the current `--id` value
   in `reviewedScenario` after review. Dates expire after 30 days. A change
   to any scenario field invalidates the previous review. These fields record
   operator review and cannot establish that evidence independently.
2. Require at least **20% expected margin** and **5% in the heavy-use case**
   with 28 days of revenue, full expenses and up to 12 paid months. Require a real annual saving, a monthly price below $7
   and an annual price below $60. If the limits fail, first reduce expensive
   calls, negotiate provider rates or simplify the paid offer.
3. Examine half the expected conversion at full use with up to 12 paid
   months. Fund the higher of zero sales and full-use costs until payouts
   arrive, for at least three months. Include acquisition for the modeled
   cohort and unpaid costs. Review refunds and continuing provider charges.
   Stop expansion if a measured downside would exhaust the funded runway.
4. Test the concurrent and provider-month login limits and the household
   and service call limits. Include competing links, interrupted replies,
   quota resets, replacement, repair and disconnection. Reconcile
   every billable Item and invoice before allowing more live connections.
   Verify free use, consent, receipt validation, restore, refund, downgrade,
   revocation and deletion on web and signed store clients. Block enrollment
   first during a cost incident. Preserve cleanup, recovery and free work.
5. For the first sale, follow the [initial budget procedure](../CONNECT_BILLING.md#approve-the-first-cohort).
   Check the exact provider windows, household cap and both paid attempts.
   Fund late approvals separately within available cash. Recheck
   [renewal funding](../CONNECT_RENEWALS.md) daily, including possible
   switches to annual terms. Match the original private budget and verify
   cash for every invoice month through the longest commitment plus lead
   time. Include old syncing households and every overlapping UTC quota
   month. Price [support, acquisition, response and advance costs](../OPERATING_COSTS.md#costs-that-can-change-the-decision)
   before launch. Reconcile every pending payment by source. Confirm the
   departure and bank retirement reviews remain current before accepting
   another purchase.
6. Before wider release, run the [combined forecast and closed-month check](../PRICING_ACTUALS.md#match-the-forecast-before-expansion)
   with `node scripts/pricing-actuals.mjs --check-rollout`.
   Match the price, concurrent and monthly login limits, replacement
   policy and live request limits to the offer being expanded. Start a
   new two-month window if any term changes. Keep distinct cohorts separate.
   Require 20% operating margin before credits in each. Also require both
   forecast margins to hold at each month's observed adoption and earned
   service time, with full connection costs for partial subscribers. Fund
   existing obligations. Match acquisition expense to observed paid starts.
   Check replacements against the prior paid headcount for each month.
   Compare each cohort's direct service costs with its reviewed rate. A
   cap on paid subscriptions can change the mix as free households join.
   Compare invoices, cadence mix,
   realized revenue and gross deductions to the forecast. Compare household
   retention, conversion, support time, store proceeds,
   API costs and cash spending to the model. Reconcile operating cash for both
   months. Fund the higher of the modeled reserve and the
   [largest draw between payouts](../PRICING_ACTUALS.md#compare-reconciled-cash-draw).
   Use dated daily totals to distinguish early bills from later payouts.
   Match monthly and annual revenue
   to the service delivered in each month. Keep cash from annual prepayments
   separate from earned revenue. Check annual renewals separately
   when due. Recheck after any provider, price, feature
   or commission change. Check [the first provider month](#check-the-first-provider-month)
   before offering a simultaneous start. Keep [billing infrastructure](P12-subscriptions.md)
   and [customer experience](P13-subscription-experience.md) disabled until
   their separate purchase and disclosure requirements pass.
