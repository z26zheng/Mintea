# What should a Mintea household pay for?

US launch recommendation · December 27, 2026 · [Release criteria](roadmap/P14-pricing.md#release-criteria) · [Integrations](PRODUCTION_INTEGRATIONS.md)

**Keep financial planning free. Test $4.99 a month or $49.99 a year for a household that wants two banks kept up to date.** A couple can automate their everyday bank and card, import the occasional statement from another institution and review a shared budget together. Each person chooses what to share. No one needs a card to get started. Keep sales closed until the financial and technical checks below pass.

## The offer

| Household choice | Included | What it costs |
|---|---|---|
| Mintea Free | Manual accounts, reviewed statement imports, rules, categories, tags, splits, budgets and rollover, reports, recurring bills, net worth, goals, payoff planning, household sharing, self-service guides and exports | $0. No card, trial countdown, per-seat charge or paid unlock for history. |
| Mintea Connect | Everything in Free, two eligible US bank logins shared across the household, automatic transaction updates, cached balances and one completed current balance check on a selected bank each UTC month | $4.99 monthly or $49.99 billed annually before applicable tax. Annual saves $9.89, about 16.5%. No overage charges. |

One login can cover several accounts. Count a billable login for the entire provider month, even if removed. Repairs retaining a connection use its existing slot. Show the next available date before someone disconnects. A failed setup can leave a provider charge to reconcile. Preserve older connections separately. Show **last updated** and make refreshing saved data free. A new balance check requires a bank choice and confirmation. A failed or uncertain request may cost Mintea money. Only a complete saved result spends the household's benefit. Allow at most two provider attempts per UTC month, no automatic retry. After an interrupted reply, look up the receipt before offering another check. Explain any temporary hold or exhausted attempt budget honestly.

On cancellation, honor verified paid time. Keep manual work, exports, deletion, consent repair and recovery available. Reconcile remote billable connections at lapse. Staffed bill service, credit files and money movement each need their own contracts, compliance review, demand test and economics. Exclude them from Connect. Never sell transaction data or count advertising, unredeemed credits, trial allowances or future cross-sales as operating income.

## Where Mintea can win

These are US public pages reviewed December 27, 2026. Offers, tax and channels vary. Compare like-for-like renewal prices and the actual bank coverage before publishing any claim.

| Service | Published US price | Decision for Mintea |
|---|---|---|
| [Monarch](https://www.monarch.com/pricing) | Core $14.99 monthly or $99.99 yearly. Plus $199.99 yearly. Eligible direct customers saw 50% off Core for year one. | At list price, Connect saves $10 a month or $50 a year. The first-year promotion is effectively tied with our annual proposal. Monarch supports [manual refresh](https://help.monarch.com/hc/en-us/articles/360054839131-Refreshing-Your-Accounts). Distinguish freshness from a guarantee of instant postings. |
| [Rocket Money](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost) | Free includes linked accounts. Premium typically $7–$14 monthly. Premium+ $15 monthly includes negotiation. | Connect is $2.01 below the typical Premium floor. Their free linking is a genuine advantage. Highlight free partner sharing, splits, tags, rules, manual entries and exports. Compare [automatic updates and manual sync](https://help.rocketmoney.com/en/articles/1315287-wrong-account-balance) separately. |
| [YNAB](https://www.ynab.com/pricing) | $14.99 monthly or $109 annually, 34-day trial | Let households try a full budgeting cycle for free without an end date. |
| [Copilot Money](https://copilot.money/#pricing) | $18 monthly or $119 annually, limited $109 offer | Keep routine insights local and understandable. Avoid separate AI credits. |
| [Lunch Money](https://lunchmoney.app/pricing) | $10 monthly, annual from $60, 30 days without a card | Our annual renewal is $10.01 below that starting point. |
| [EveryDollar](https://www.ramseysolutions.com/money/everydollar) | Free manual budgeting. Premium $17.99 monthly or $79.99 annually, 14-day trial | A useful manual tier and paid automation are established. Demonstrate a shared import-to-report workflow. |
| [Quicken Simplifi](https://www.quicken.com/products/simplifi/) | $6.99 monthly equivalent billed annually, $50.33 first-year offer | A $0.34 introductory difference is too small to lead with. |
| [Tiller](https://tiller.com/pricing/) | $99 annually, 30-day trial | Make it easy to export and switch without paying. |

Lead with a task people can complete today. **Bring a statement, fix a category once and see what you can spend together.** Offer automatic updates only after the household sees value and only for banks that work. Measure repeated use in the next week, completion of a second import, household invitations accepted, time to first balanced report, supported bank pairs, successful first sync, paid starts, 30/90-day retention and refunds. Use aggregated counts. Avoid merchant names, balances and account identifiers in analytics.

## What drives the bill

| Source | Cost unit or public reference | Cost control |
|---|---|---|
| [Plaid billing](https://plaid.com/docs/account/billing/#trial-plans), [Transactions](https://plaid.com/docs/transactions/), [Balance](https://plaid.com/docs/balance/) | Transactions generally bills per connected Item per month. Ordinary scheduled checks usually occur 1–4 times daily. On-demand Transactions Refresh and live balance calls are distinct paid products. Ten trial Items are finite. | One approved business integration. Webhook-driven incremental sync, deduplicate across devices, show cached balances, no paid transaction refresh in routine use. Get exact SKU, billable start, replacement, removal, failed-call and minimum terms privately. Fewer screen refreshes alone cannot remove the subscription cost. |
| [Teller](https://teller.io/) | Public Transactions $0.30 per enrollment per month, Balance $0.10 per API call, Identity $1.75 per call and Verify $1.50 per account. Prototype allowance of 100 connections. | Check institution success, product approval, account fan-out and whether verifying one bank needs several calls. Exclude prototype credits. No Teller service is assumed available in Mintea. |
| [SimpleFIN Bridge](https://bridge.simplefin.org/) | Consumer subscription $1.50 monthly or $15 annually plus tax, up to 25 institutions and 25 apps | A possible option for households with many banks. Disclose the separate charge. Mintea's reviewed import remains gated. Confirm commercial use separately. |
| [Mastercard](https://developer.mastercard.com/), [MX](https://www.mx.com/) and other vendors | Production quotes and access remain unconfirmed. | Compare total commitments at observed volumes, including parallel links, callbacks, account and transaction add-ons, setup fees, support and deletion. Route only an authorized bank to its chosen provider. |
| [Apple](https://developer.apple.com/app-store/small-business-program/), [Google Play](https://support.google.com/googleplay/android-developer/answer/112622) | Use 30% ordinary Apple until eligible and approved for 15%. Model 15% for auto-renewing Play subscriptions including billing. | Verify actual contracts, territories, taxes, proceeds, fees after refunds, annual renewals and settlement dates. |
| [RevenueCat](https://www.revenuecat.com/pricing) | At $2,500 monthly tracked revenue the public 1% price is $25 on the entire tracked total. | Test threshold months and annual purchase spikes using tracked volume. Keep its fee separate from store commission. |
| [Stripe](https://stripe.com/pricing), [Billing](https://stripe.com/billing/pricing), [Tax](https://stripe.com/tax/pricing) | Example standard domestic card fees 2.9% + $0.30, Billing 0.7%, no-code Tax Basic 0.5% if applicable | Rounding each component up to cents gives $0.52 per $4.99 charge and $2.35 per $49.99 charge before sales tax, disputes, international cards and support. Confirm actual fee rounding and remittance. Use a web-only hosted checkout. |

The [operating worksheet](OPERATING_COSTS.md) prices commercial hosting, database compute, file storage, egress, receipt uploads, email, observability, insurance, compliance, labor and business overhead. Model customer support, chargebacks and acquisition separately. A free or personal infrastructure tier is a temporary allowance. Obtain separate private quotes for credit, transfer and staffed services. No single quoted API price represents all of Mintea.

## Model decisions

The following numbers are **fictional scenarios**, before corporate income tax. They are neither a Plaid quote nor an estimate based on Mintea's private invoices. Reproduce them with the repository calculator. A positive month alone does not establish profitability.

Start with 10,000 households, 1,000 subscribers, 70% annual, 60% Apple in each cadence and 40% Play. Assume $0.40 per login per month, $0.08 per provider call, two logins and half a call on average, $0.04 free or $0.15 paid incremental service cost per household per month, $1,067.06 in shared operating expenses and $4 acquisition per subscriber spread over 20 months. The shared budget covers Vercel, Supabase, delivery, maintenance labor and the [business costs](OPERATING_COSTS.md#where-the-amounts-come-from) of serving the whole cohort. Stress uses 28 days of earned revenue against up to 33 monthly or 368 annual days, the highest commission, full bills and at most 12 retained months. Annual revenue is earned over the term.

The historical one-attempt comparison used $600 flat overhead, calendar billing terms and 3% deductions. It yields $1,071.55 monthly, 24.28% expected margin and $238.70 under stress. The proposed benefit needs room for a second billed attempt. Add one percentage point to deductions as a conservative proxy for the tracking fee and $0.25 of extra support per payer under stress. Replace both assumptions with actuals before launch.

| Change to this two-attempt scenario | Expected monthly profit | Heavy-use profit | Minimum payers for both margins at 10,000 households | Heavy use if all logins open together |
|---|---:|---:|---:|---:|
| $4.99 / $49.99 with ordinary Apple commission | $560.36 | −$610.03 | 2,200 | −$1,410.03 |
| If Apple verifies 15% commission | $957.54 | −$39.49 | 1,186 | −$839.49 |
| $0.30 per login and $0.10 per call, one call per selected bank per attempt | $750.36 | −$450.03 | 1,775 | −$1,050.03 |
| Both 15% Apple and the lower login cost above | $1,147.54 | $120.51 | 1,050 | −$479.49 |
| Alternative $5.99 / $59.99, original costs and commission | $1,196.36 | −$107.85 | 1,298 | −$907.85 |

The last column assumes each new Link and exchange could count separately and all earn 28 days. That is a conservative exposure bound until reconciled. A short first month is worse. At 1,000 subscribers and ordinary commissions, even zero monthly login fees cannot meet both margin targets at the assumed call cost. With verified 15% Apple fees, the maximum is **$0.2851 per monthly login**, or **$0.1425** with the opening exposure. For the original $0.40 login rate, ordinary full-use funding requires $12,475.42 including acquisition and unpaid bills over three months. The opening requires $14,875.42 plus a separate $3,920.40 provision for one full opening window with zero earned days. Budget $18,795.82 in total at this size. These examples assume no extra advance invoices or earlier unresolved charges. **None of these opening examples clears the required safety margins.** A verified lower commission and a contract clarifying billable starts have greater value than selling extra refreshes.

At the same $4.99 / $49.99 prices and 50% web adoption in each billing period, the example earns $943.39 monthly at expected use and loses $128.89 under stress before incremental web service and acquisition costs. The full cohort through stores alone loses $610.03 under stress. Using the calculator's discounted web example at $4.49 / $44.99 lowers the modeled stress margin to −8.42%. Fund the costliest feasible allocation of whole households across channels.

A budget that assumes we can replace every lost subscriber can overstate
profit after the first cohort closes. At 10% monthly attrition with no new
sales, 2,200 payers become 621 after 12 months. The initial budget tests
both payment cadences at the reduced count. Keep support, acquisition and
bank costs in the scenario. [Test retention and replacement costs](roadmap/P14-pricing.md#run-the-model-privately).

**A negotiating target.** Test 1,500 payers, both store rates at 15%, $0.20 per login and $0.08 per balance call. Keep the full $1,067.06 operating allowance. After reconciling all duplicate charges, steady service earns $2,769.84 in an expected month and $1,274.30 under stress. Opening approval must reserve 3,000 possible additional charges at $0.20 each. With that $600 held in the cost model, expected profit is **$2,169.84** and 28-day stressed profit is **$674.30**.

| UTC quota months within a provider bill | Attempts budgeted | 28-day stressed result | Three-month opening cash plus late approvals | Result at 1% monthly attrition with no replacements |
|---|---:|---:|---:|---|
| One, aligned | 3,000 | $674.30 · 11.82% | $20,402.48 | Passes with $20,522.48 cash including replacement funding |
| Two | 6,000 | $434.30 · 7.61% | $21,362.48 | Fails the 12-month retention test |
| Three | 9,000 | $194.30 · 3.41% | $22,322.48 | Fails the opening margin even without attrition |

The cash column assumes zero turnover and no other advances. One aligned
window needs at least 26 earned days, with 6.50% opening margin. At 25
days it falls to 3.52%. One percent monthly attrition leaves 1,329
subscribers after 12 months. Two percent leaves 1,177 and fails both
cadences at these costs. For the two-month overlap, 2,200 subscribers at
the same rates and 2% attrition clear both cadence checks in the example.
Use actual invoice periods and verified retention before committing.

**Cash through renewal.** The short opening reserve is only the first
test. In a separate illustration, start January 2 with a one-day sales
window, up to two 368-day terms and five days of operator lead time.
This touches 25 calendar months. At the 1,500-payer aligned target with
no earlier bank exposures, the [daily funding check](CONNECT_RENEWALS.md)
computes a $71,285.50 ordinary service floor and $840 of incremental
late-approval exposure. It retains the higher initial $3,947.06 late
provision for all 1,500 slots, bringing the minimum to **$75,232.56**
before other outstanding costs. Reconcile acquisition, unpaid fees,
invoices already covered, payout timing and other earmarks separately.
The two tests share service costs. Adding their totals would count many
of the same bills twice. These are conservative obligations before credit
for future collections. Verify a real quote, funding and actual demand.

**Decision order.** First verify unit definitions, negotiate billable starts and secure the appropriate store commission. Test a funded, capped cohort using one price per household. Measure demand without taking payment through consented research. If the lower price fails, test the $5.99 / $59.99 option separately with the same acceptance criteria. A higher price changes conversion. Keep its figures out of the launch catalog until revalidated. Never silently shrink an existing purchase.

### Why skip refresh bundles?

At 30% commission plus 3% losses, a $0.99 five-check pack nets $0.6633. Five selected-bank calls at $0.08 leave $0.2633. One additional billable attempt and $0.25 in support turn that into a **$0.0667 loss**. Checking two banks per tap loses $0.4667. The single-bank pack needs $1.09 to break even or $1.56 for a 20% contribution margin before fixed overhead. A $1.99 ten-check pack leaves $0.2033 for one bank, or loses $0.5967 for two. Paid credits also create refund, restore and outstanding redemption obligations. [Apple's in-app purchase rules](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase) prohibit expiring purchased credits. Budget every redemption. Future demand research can test extra bank capacity at renewal once per-login cost is known.

### When does a second connector help?

In the original illustrative case, moving 40% of both logins and calls to a provider charging $0.34 and $0.10 with a $140 monthly minimum plus $25 additional nonbank expense cuts expected provider costs from $840 to $821. The conservative full-use routing bound reaches $1,045. Check the worst mix as well as each vendor's own minimum. A second connector is worthwhile if it fixes a measured coverage gap or improves retention enough to cover the extra cost. Verify eligible institutions with consented production pilots and weigh first-sync success, missing transactions, duplicate rate, freshness, revocations and support tickets. Never silently send the same credentials or duplicate connections to a second vendor.

## Reproduce and release

Use Node 22. Generate the [offline calculator](roadmap/P14-pricing.md#run-the-model-privately) with `--html-connect` to start with the same fictional two-login, one-check, two-attempt offer as the CLI. Its combined cash illustration assumes one possible checkout for each projected paying household. Use the full approved checkout limit in the operator budget. Keep private quotes, usage, review dates and reports outside Git and CI. Do not place identifiers or secrets in the inputs.

```sh
node scripts/pricing.mjs --example-refresh-pack | node scripts/pricing.mjs --report-refresh-pack
node scripts/pricing.mjs --example-providers | node scripts/pricing.mjs --report-providers
node scripts/pricing.mjs --example-connect | node scripts/pricing.mjs --report
node scripts/pricing.mjs --example-connect | node scripts/pricing.mjs --check-connect
```

The last two commands intentionally exit nonzero for unfunded examples. Use the [P14 private workflow](roadmap/P14-pricing.md#release-criteria) to replace the defaults, including carry-in, earned days, commissions, failed attempts, additional invoices and evidence. Run `--check-connect` with the completed input. A green cost check is a necessary financial review only. It cannot authorize payment, sign a provider agreement or turn on an integration.

1. Fund free access and already-billable inventory independently. Verify a commercially eligible host and support coverage.
2. Require 20% expected and 5% stressed margin, enough cash for at least three months and through first payout, and a passing opening at the reviewed paid and free caps. Reconcile account fan-out and fund every overlapping provider window. Review the actual channel mix and individual downside, including a store-only mix.
3. Rehearse web, iOS, Android and server with provider test purchases, delayed confirmation, restores, refunds, cancellations, account deletion, lapse and a complete no-card workflow. Verify opt-in limits, account visibility and removal against the intended deployment.
4. Before widening access, require [two recent closed months](PRICING_ACTUALS.md) for `connect-us-499-4999-2-logins-1-check-v1`. Stop new sales and enrollment if funding, data quality or reconciliation fails. Preserve paid time, management, repairs and free work.

Follow the [billing runbook](CONNECT_BILLING.md) for payment verification,
the initial spending limit and the [recurring funding review](CONNECT_RENEWALS.md).
Sales stay closed until each intended channel has passed a purchase and
recovery rehearsal and the operator can reconcile payments and bank costs.

For the first paid cohort, capture the owner-only `--sql-connect-snapshot` and
run `--id-connect-budget` on the completed private budget. Choose
`salesThrough` so every reviewed provider window retains the modeled minimum
earned service days after the last checkout can complete. A new checkout
requires a full hour before that deadline. The approved SQL records the exact
households and provider windows. Another household or a replacement window
requires review before selling access there.

Set `lateApprovalReserveUsd` aside from the verified cash total to cover a
full-cohort opening window with zero earned days if native purchase approvals
arrive late. The ordinary launch and payout reserve must fit the remaining
cash.
