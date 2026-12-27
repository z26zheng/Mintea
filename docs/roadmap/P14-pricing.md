[Roadmap](../PRODUCT_ROADMAP.md) · [Competitor review](../COMPETITIVE_GAP_ANALYSIS.md) · [Production access](../PRODUCTION_INTEGRATIONS.md)

# P14 · Pricing and profitability

**Release decision on December 27, 2026. Keep Mintea free.** Before a public
rollout, fund the free service, set limits on provider spend and prove which
capabilities can sustain a paid plan. Prices below are a US proposal. The app
collects no card, starts no trial and charges no household.

## What a household gets

| | Free · $0 | Connect · proposed $4.99 monthly or $44.99 annually |
|---|---|---|
| Household | One shared plan with separate logins, private accounts and selective sharing | Same household, one subscription and no per-person fees |
| Money management | Manual balances and activity, reviewed statement imports, categories and rules, splits, tags, custom budgets and rollover, reports, net worth, recurring bills, goals and payoff scenarios | All free tools |
| Self-service | Credit score journal, report and dispute guidance, cancellation and bill negotiation guides, on-device receipt recognition where available | All free tools |
| Automation | File updates and on-device insights. Preserve existing connections during the pilot. | Propose up to **three bank logins** with automatic transaction updates, cached balances and **two live balance requests per household per UTC month** |
| Control | Export, correction, recovery, sign-out, revocation and deletion | Same controls, plus clear renewal, cancellation and restore options |

One bank login can cover several checking, card and savings accounts. Count
provider connections across the household. Show the cost of a connection
before starting a link. A refresh across two logins can consume both live
requests. Confirm the bank and available allowance first. Cache hits, ordinary
transaction sync and reconnecting the same login do not buy another refresh.
An uncertain paid request can consume an allowance. Show the date of the
last balance and fall back to cached data when needed. No overage charges.

Charging **$44.99 once per year** saves **$14.89** against twelve monthly
payments of $4.99. Show the full renewal amount and date alongside the
roughly $3.75 monthly equivalent. Keep the permanent free tier as the way
to try Mintea. Exclude a card-required trial, pay-per-click upsells, data
sales and advertising from this proposal.

**A lapse preserves the free product.** Keep adding entries, editing budgets,
importing files and exporting history. Explain which automatic updates
will end and when. Honor paid time, obtain any needed authority to end a
provider connection, verify remote removal and keep a retry path. Freezing
the UI or a scheduler can leave billable connections open. Review older
connections with their owners and budget for them separately. Never convert
a current reader into a subscriber without a deliberate purchase.

Do not include bureau reports, automated transfers, staffed cancellation,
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
| [Monarch Core](https://www.monarch.com/pricing) | $14.99 monthly or $99.99 annually | Mintea's proposal saves $10 per month or $55 per year at those list prices. Monarch also lists Plus at $199.99 annually. |
| [Rocket Money](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost) | Free, Premium typically $7–$14 monthly, Premium+ $15 monthly | The proposal is $2.01 below the low end of the stated typical monthly Premium range. Actual offers vary. |
| [YNAB](https://www.ynab.com/pricing) | $14.99 monthly or $109 annually | Compare budgeting workflows and household sharing. |
| [Lunch Money](https://lunchmoney.app/pricing) | $10 monthly, annual choices from $60 | Sets a second annual comparison point. |
| [Quicken Simplifi](https://www.quicken.com/products/simplifi/) | Listed $6.99 per month billed annually, with a $3.99 first-year offer displayed | Check the checkout total. A first-year discount can differ from both the renewal rate and twelve times the displayed figure. |

Rocket Money specifically lists [rules, splits, export, net worth and
unlimited custom budgets](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost)
in Premium. Mintea should let a free household complete each of these tasks.
Its free offer is stronger for people who want control over their files.
Rocket Money also lists free account linking. Our proposal does **not**
promise that advantage. Do not advertise broader bank coverage or blanket
feature parity. Verify a full week of free use on all three platforms and
publish a dated, feature-by-feature comparison only when those checks pass.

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

```sh
umask 077
mkdir -p .artifacts
node scripts/pricing.mjs --html > .artifacts/household-pricing.html
node --test tests/householdPricing.test.mjs
```

For real assumptions, set `PLAN` to a private file **outside** source
control, shared folders and CI. Start from `node scripts/pricing.mjs --example`
and replace all illustrative inputs. No account identifiers or credentials
belong in the scenario. Store provider agreements separately. A custom HTML
file embeds its starting assumptions. Keep the file and reports private.

```sh
node scripts/pricing.mjs --html-input < "$PLAN" > .artifacts/private-pricing.html
node scripts/pricing.mjs --id < "$PLAN"
node scripts/pricing.mjs --report < "$PLAN"
node scripts/pricing.mjs --check < "$PLAN"
```

The report includes modeled amounts. Thresholds use exact arithmetic before
formatting the results. The check prints a decision and blocker names only.
Both return 0 for passing economics, 1 for a hold, and 2 for invalid input.
A pass never enables billing or provider access.

| Input | Meaning |
|---|---|
| `households`, `paying` | All households with costs and the subset paying. Count each once. Include dormant households carrying ongoing expense. |
| `monthlyUsd`, `annualUsd`, `annualPct` | US ticket prices and the percentage of subscribers billed annually. |
| `iosMonthlyPct`, `iosAnnualPct` | iOS percentage **within each billing period**. Android receives the remaining share in that group. Web checkout needs its own model. |
| `iosFeePct`, `androidFeePct`, `lossesPct` | Store commissions and additional gross revenue deductions. Use realized statements for taxes, refunds, billing fees and reserves. |
| `includedItems`, `includedCalls`, `avgItems`, `avgCalls` | Enforced caps and actual monthly averages per paying household. Model provider attempts, including lost responses. |
| `itemUsd`, `callUsd` | Price per Item-month and live call. Read the current price sheet privately. The public example is unsuitable for contracting or forecasting. |
| `legacyItems`, `extraCalls` | Additional billable connections and calls outside those averages, including grandfathered activity. Reconcile the inventory first. Avoid double counting existing subscribers. |
| `minimumUsd`, `otherProviderUsd` | The first is a monthly floor creditable against **both** modeled usage charges. Put additive fees or independently computed commitments in the second. Rerun separate provider and volume scenarios if usage buckets have different minimums. |
| `freeServiceUsd`, `paidServiceUsd`, `fixedUsd` | Monthly operating cost per household of each kind and fixed overhead for the entire business. Exclude amounts counted elsewhere. |
| `acquisitionUsd`, `retainedMonths` | Cost to acquire one paying household and expected paid lifetime. Amortize for operating results. Recheck after churn changes. |
| `minimumMarginPct`, `reserveBudgetUsd` | Proposed minimum operating margin and separately committed cash reserve. A reserve is funding, never revenue. |

### What the numbers mean

Monthly revenue combines monthly prices and one twelfth of annual prices.
Deduct store fees on the matching revenue, reserves, household service,
amortized acquisition, provider spend and fixed costs. Divide the remaining
operating result by gross recognized revenue for the margin. The break-even
calculation fixes the total household count and finds the first whole number
of subscribers covering both the usage and minimum obligations. It reports
an unreachable target explicitly. At zero revenue the margin is undefined.

**Example only.** At 10,000 households, 1,000 paying, the public example
earns about $859 per month at expected use. Filling every allowance at the
lowest yield and highest store fee loses about $158. The example fails the
release check. Giving every free household a provider connection is a separate
sensitivity test. Never fund that benefit out of unused trial slots.

## Fund the free launch

Use the [recurring inventory](../BANK_COST_RECONCILIATION.md) alongside
invoices and provider records. Check the [new connection pilot](../PLAID_PILOT_BUDGET.md)
and [balance request caps](../PLAID_BALANCE_COSTS.md) on the deployed
workers. These controls start disabled. Pilot units count outbound attempts
and cannot substitute for the provider’s billable Item count. Compare
[hosting capacity](../STATIC_HOSTING.md#estimate-the-monthly-traffic-budget)
with expected traffic separately. An exhausted free service can interrupt
access even with a fully funded cash budget.

Run the free-launch check on its own private scenario before public rollout.
It uses no subscription prices, forecast revenue, or store fees. The
calculator’s **Fund the free launch** panel uses the shared household, cost
and reserve assumptions and the separate free-launch limits from its controls.

```sh
node scripts/pricing.mjs --example-free
node scripts/pricing.mjs --id-free < "$FREE_PLAN"
node scripts/pricing.mjs --report-free < "$FREE_PLAN"
node scripts/pricing.mjs --check-free < "$FREE_PLAN"
```

Set `FREE_PLAN` to a separate private file outside source control. Keep
unverified inputs out of reports used for release decisions. Fill in the five
UTC review dates for rates, provider inventory, overhead, limits and funded
cash. Dates expire after 30 days. Put the current `--id-free` value in
`reviewedScenario` after review. Any change to the assumptions requires a new
review. A pass records an operator decision based on these inputs. Verify the
actual provider inventory, available cash and server caps separately.

| Free-launch input | Meaning |
|---|---|
| `households`, `freeServiceUsd`, `fixedUsd` | Upper planned household count, monthly service cost per free household and fixed monthly overhead. Include inactive households with ongoing costs. Both costs are required. |
| `legacyItems`, `pendingItems`, `newItemsCap` | Already billable connections, unresolved connections that can still become billable and the largest number of additional Items that could be billed in any month of the runway. Include replacements charged in the same month even if an earlier Item was disconnected. A monthly creation cap can accumulate Items across months. |
| `monthlyCallCap` | Maximum monthly billable calls across legacy activity, unresolved attempts, retry behavior and extra calls the launch enables. Count upstream attempts, including a lost response that may still be billed. |
| `itemUsd`, `callUsd`, `minimumUsd`, `otherProviderUsd` | Confirm rates for any counted Items and calls. Use the minimum only if both usage charges count toward it. Budget separate commitments and other provider costs in addition. |
| `pendingCostsUsd`, `reserveBudgetUsd` | Unpaid invoices, setup and other one-time cash expenses outside the monthly model, and cash committed for free launch. Count every liability once. |

Spend at the entered limits must fit within three months of funded service
plus unpaid one-time expenses. Funded months deduct those unpaid expenses
first and remain unknown while operating costs or applicable rates are missing.
Choose zero usage only after reconciling dormant, broken, pending and
legacy connections and disabling any uncapped billable action. Any extra
paid provider operation available to free households needs an enforced cap
and a place in this budget. For new bank connections, budget the maximum
number of billable Items over the full runway. For uncertain provider fees or quotas, keep
the corresponding paid operations closed until reviewed.

## Release criteria

The free rollout uses the [funded free-launch check](#fund-the-free-launch).
The following thresholds apply to introducing or expanding paid services.

1. Confirm current contracts, cohorts, total costs, store mix, comparative
   prices and active limits. Keep the evidence private. Record the six UTC
   review dates in `evidence` as `YYYY-MM-DD` and put the current `--id` value
   in `reviewedScenario` after review. Dates expire after 30 days. A change
   to any scenario field invalidates the previous review. These fields record
   operator review and cannot establish that evidence independently.
2. Require at least **20% modeled operating margin** and no loss if all paying
   households use the full allowance at the lowest revenue per month and
   highest store fee. Require a real annual saving, a monthly price below $7
   and an annual price below $60. If the limits fail, first reduce expensive
   calls, negotiate provider rates or simplify the paid offer.
3. Examine half the expected conversion at full use. Fund at least three
   months at zero sales plus initial acquisition spend for the modeled cohort.
   Budget additional cash for setup, vendor commitments, cancellation delays
   and refunds. The check covers only the stated minimum. Stop expansion if
   a measured downside would exhaust the funded runway.
4. Test both server caps under concurrent use and a lost response. Reconcile
   every billable Item and invoice before allowing more live connections.
   Verify free use, consent, receipt validation, restore, refund, downgrade,
   revocation and deletion on web and signed store clients. Block enrollment
   first during a cost incident. Preserve cleanup, recovery and free work.
5. Before wider release, compare actual household retention, conversion,
   support time, store proceeds, API costs and cash spending against the
   model for two billing cycles. Recheck after any provider, price, feature
   or commission change. Keep [billing infrastructure](P12-subscriptions.md)
   and [customer experience](P13-subscription-experience.md) disabled until
   their separate purchase and disclosure requirements pass.
