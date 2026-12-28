# What does it cost to run Mintea?

[Pricing plan](CONNECT_STRATEGY.md) · [Release checklist](roadmap/P14-pricing.md) · [Approval procedure](CONNECT_BILLING.md#approve-the-first-cohort)

The December 27, 2026 US illustration budgets **$1,067.06 a month in shared
expenses** for 10,000 households. That includes **$322.14 for infrastructure
and tools**, $500 for ten hours of maintenance, $235 for business expenses
and $9.92 for annual fees. Bank connections, support, acquisition, payment
processing and losses are additional. This worksheet uses public list prices
and synthetic workloads. Replace the inputs with measured usage and private
contract terms before making any commitment.

## The household calculation

One household pays for everyone in it. At 1,000 paying households, 70%
annual billing and a 60% Apple share, the example recognizes $4,413.08
monthly before fees. Annual revenue is earned over the service period.

| Monthly line | USD | Calculation |
|---|---:|---|
| Gross subscriptions | 4,413.08 | 300 monthly at $4.99 and 700 annual at $49.99 divided by 12 |
| Store commissions | −1,059.14 | 30% Apple and 15% Play, weighted 60/40 |
| Losses and billing services | −176.52 | 4% placeholder including the RevenueCat proxy |
| Bank bill | −840.00 | Two $0.40 logins and half of one $0.08 call per payer |
| Household support and other direct costs | −510.00 | 9,000 at $0.04 and 1,000 at $0.15 |
| Acquisition | −200.00 | $4 over 20 months for each payer |
| Shared costs at the busy allowance | −1,067.06 | Itemized below |
| **Operating profit** | **560.36** | **12.70% before corporate income tax** |

The modeled typical invoice would leave another $121.73, for $682.09
operating profit. The main forecast sets that difference aside. During a
short month with heavy use, profit becomes **−$610.03**. At the indicated
prices, charging $0 per login while keeping $0.08 per live call leaves a
4.9946% stressed margin at 1,000 payers, just short of 5%. Setting both
rates to zero would give 9.20% under stress. Break-even at average usage
with the original bank rates is 724. Clearing the 20%
expected and 5% stress thresholds requires 2,200 paying households at the
same total population. That still leaves the higher cost of opening many
connections at once, renewal runway and the separate launch checks.

**Free has its own bill.** With no automatic connections, use zero bank
traffic and keep commercial service costs. With 10,000 households the busy
shared bill is $1,018.81. Add $400 of direct costs for $1,418.81 per month.
Three months plus $114.24 upfront require $4,370.67. The calculator reprices
each candidate volume before reporting affordable enrollment. A sales cap
or a cash estimate cannot certify database performance.

## Where the amounts come from

These are the public pricing sources reviewed on December 27. Verify the
actual region, invoice currency, taxes, billing increments, organization
limits, credits and renewal terms. The example uses decimal KB, MB and GB.
For each metered line, round required capacity up, subtract the included
allowance once, then round resulting charges up to cents.

| Expense | Typical | Busy | Source and assumption |
|---|---:|---:|---|
| Vercel | $25.00 | $45.00 | [Pro platform](https://vercel.com/docs/plans/pro-plan) at $20 including one deploying seat and $20 eligible usage credit. [Pricing](https://vercel.com/pricing) showed a $25 regular bundle. Keep the extra $5 only if billed. Extra deploying seats are $20 each. No introductory discount. |
| Supabase organization, DB compute and disk | $91.41 | $144.75 | [Pro](https://supabase.com/pricing) at $25 with one $10 organization compute credit. [Compute](https://supabase.com/docs/guides/platform/compute-add-ons) for 744 hours at $0.0822 Medium or $0.1517 Large, plus one $0.01344 Micro for staging. Production disk is 50 or 63 GB including indexes, $0.125 per GB above 8 GB per project. |
| Auth and Edge | $0.00 | $10.00 | [Supabase quotas](https://supabase.com/pricing) include 100,000 active users and 2 million Edge calls. Budget $0.00325 per extra person and $2 per additional million calls. Count people across Family accounts. |
| Other file storage and traffic | $0.00 | $33.75 | The organization includes 100 GB of files, 250 GB egress and a separate 250 GB cached pool. Additional GB cost $0.0213, $0.09 and $0.03 respectively. |
| Receipt overage | $0.00 | $4.64 | Increment above the same organization quotas after ordinary usage. The example reserves up to two charged legs per read. Verify the actual route. |
| Transactional email | $20.00 | $20.00 | [Resend](https://resend.com/pricing) Pro includes 50,000 emails. The worksheet prices additional sends at $0.90 per started thousand. Verify overages are approved and enabled before relying on them. [Reserve sign-in and recovery capacity](roadmap/P11-notifications.md#protect-sign-in-and-recovery-capacity) before optional alerts. |
| Mobile builds | $19.00 | $19.00 | [Expo](https://expo.dev/pricing) Starter with $45 in build credits. The example uses $35 before headroom. Update usage and separate delivery or update costs if enabled. |
| Monitoring, mailbox, CI and tools | $45.00 | $45.00 | $30 observability and $15 other tools. Working assumptions, including any CI beyond included allowances. |
| Store membership and domain | $9.92 | $9.92 | [Apple](https://developer.apple.com/support/enrollment/) $99 yearly plus an assumed $20 domain renewal divided by 12. [Google Play](https://support.google.com/googleplay/android-developer/answer/6112435) $25 once goes to opening cash only if unpaid. |
| Labor | $500.00 | $500.00 | Ten maintenance hours at $50 loaded. Add full wages, benefits and on-call coverage if needed. Front-line customer support is in the household rates. |
| Other business expenses | $235.00 | $235.00 | $100 security and compliance, $100 insurance and legal, $35 accounting and administration. These are placeholders. |
| **Monthly shared total** | **$945.33** | **$1,067.06** | Reconcile invoice credits, service periods and receipts before replacing the forecast. |

The [Vercel Flat Rate CDN](https://vercel.com/docs/pricing/flat-rate-cdn)
tiers cover up to 1 million requests and 1 TB with Pro, 10 million and 50 TB
at $20 more, 50 million and 50 TB at $100 more, or 150 million and 50 TB at
$300 more. A tier increase can apply next cycle. The worksheet reserves
that higher tier now. Above the final tier, get on-demand prices. Do not
treat the $20 platform credit as another reduction of the base fee, seats
or flat CDN price. Standard builds assume $0.014 per minute. The Vercel
project serves static Expo assets. Supabase hosts the application API.
Do not add a Vercel application-server charge for every Supabase request.

## Measure the bill before opening sales

1. **Traffic.** The example uses 600 browser loads per 100 households,
   20,000 public and bot visits and 12 CDN requests totaling 1,200 KB per
   load. At 10,000 households that is 960,000 requests and 96 GB. The 25%
   allowance makes it 1.2 million and 120 GB. Measure cold and returning
   visits, lazy-loaded assets, bots and downloads. Include CDN hits served
   to browsers. Count static deploys once and verify which builder runs.
2. **Database.** Record allocated disk, data, indexes, retention, history
   imports, exports, peak concurrent queries, connection saturation and
   slow queries. The example uses 5 MB per household and a 32 GB floor.
   Use a production-sized load test for the selected tier. A cohort comparison
   holds hourly compute rates and staffing constant. A larger deployment may
   require both to change. Account for staging, preview branches and other
   projects sharing the plan. Backups and recovery add-ons are separate.
   Supabase lists point-in-time recovery from $100 monthly for seven days.
   No add-on is assumed or enabled by the calculation.
3. **API and receipts.** The example uses 140 active people per 100
   households, 100 calls per household, 400 incremental calls per bank
   household and 100,000 other invocations. Count failed attempts, preflights,
   bank and billing webhooks, scheduled work, replay and retention jobs.
   Count API egress independently of function calls. Measure retained files
   and repeated reads using the [receipt budget](RECEIPT_CAPACITY.md).
   The offline model reserves 8 MB stored and 2 MB downloaded per household
   with two billable copies per read. Reconcile Edge and Storage invoices.
4. **Operations.** Replace placeholders for help-desk tickets and handling
   time, engineering hours, product security, regulatory review, insurance,
   bookkeeping, service taxes and contingency. Add separate product minimums
   for credit, transfer, live property estimates, alternate bank connectors
   and staffed bill services only when applicable. Add marginal AI costs
   only for a paid remote service. Local OCR and local insights incur no
   modeled third-party per-call fee. For web sales, include incremental
   processor and support charges only once. Remove overlapping processor or
   tracked revenue assumptions before modeling a real quote.
5. **Cash.** Upfront cash covers the part of annual invoices beyond monthly
   reserves, plus unpaid launch fees. For three months the annual top-up is
   $119 minus three times $9.92, or $89.24. Add $25 if Play enrollment is
   still due. Replace estimates with the actual payment schedule. Do not
   include a paid fee again. A charge due before a payout needs funding even
   if it will be earned or reimbursed later.

## Costs that can change the decision

The following examples change one assumption at a time. Replace them with
observed volumes and provider invoices. Keep a cash provision separate
from the recurring cost that affects operating margin.

| Sensitivity | Effect on the 10,000-household case |
|---|---|
| 100 support requests a month, 15 minutes each at $50 per hour | $1,250. Replacing the entire $510 direct-service allowance puts profit at **−$179.64**. Retain any other direct costs separately. |
| 20 monthly maintenance hours in place of ten | An extra $500 leaves **$60.36** profit. Include incident response, vendor reviews, store submissions and time spent fixing imports. |
| $100 a month for point-in-time recovery | Profit drops to **$460.36**. Opening cash rises by $400 including the separate provision for late native approvals. Price storage recovery and test restores separately. |
| A 40-hour incident at $50 per hour | Keep **$2,000** in response cash, plus the deductible and any outside specialists. Exclude those earmarked funds from available launch cash. |
| Tracked-revenue fees invoiced before store payout | 700 yearly starts and 300 monthly starts generate $36,490 in receipts. A 1% invoice would require **$364.90** in cash. All 1,000 annual starts would require **$499.90**, raising the three-month opening and late provision from $18,795.82 to **$19,295.72**. |
| Sales tax | At an illustrative 10% on top of $49.99, rounded per purchase, 1,000 annual web payments collect **$5,000** for remittance. Keep that cash separate. Confirm jurisdiction, collection, filing, processor fees on tax and liability with the publisher. |

For the tracked-revenue example, put the additional cash due above the
ordinary bill in `otherProviderAdvanceUsd`. The monthly 4% deductions
already include a 1% fee proxy. Use actual tracked volumes, threshold,
invoices and due dates for the [billing provider](https://www.revenuecat.com/pricing).
Reconcile refunds, disputed charges, lost processing fees, withholding,
reserves and payout delays against settlement reports.

Divide total acquisition spend by **paying starts**, including the cost
of trials and households that never convert. At 10% conversion, $1 of
acquisition per new household becomes $10 per payer. At the
[negotiating target](CONNECT_STRATEGY.md#model-decisions), changing that
input from $4 to $10 moves the stressed opening from +$674.30 to −$75.70.
The combined opening provision rises from $20,402.48 to $30,152.48.

## Reproduce and review privately

```sh
node scripts/pricing.mjs --example-operations | node scripts/pricing.mjs --report-operations
node scripts/pricing.mjs --example-connect
node scripts/pricing.mjs --html-connect > "$HOME/mintea-pricing.html"
```

The default Connect comparison reserves incremental traffic for every
household so the whole conversion curve uses the same budget. The CLI
report can instead use a smaller verified `checkoutLimit`. Set
`households`, `paying`, `checkoutLimit` and `payoutLagMonths` to the
reviewed values. For the private budget's busy envelope, set the worksheet
`checkoutLimit` to the smaller of total households and the sum of reviewed
checkout places and legacy Items. The approval process reserves traffic for
a separate household per potentially syncing legacy login. In the approval
itself, keep `plan.checkoutLimit` at the actual checkout cap.
The calculator uses paid traffic for the Free case
only where a possible legacy or pilot bank login requires it.

Copy the numeric `operations` object into the private budget. Set
`scenario.fixedUsd` at least to `busy.fixedUsd`. Set
`scenario.otherProviderUsd` to cover `busy.receiptUsd` **plus** all
other commitments in `plan.otherMonthlyUsd`. Set
`scenario.pendingCostsUsd` to cover `busy.pendingCostsUsd` **plus**
other outstanding invoices in `plan.otherUnpaidUsd`. Include dated, opaque
references to the verified allocation and load test in
`approval.sources.operations` and `approval.sources.loadTest`.
Use only non-sensitive references and keep reports and invoices private.
Changes to prices, traffic, headroom, obligations or coverage require a new
review. [Opening approval](CONNECT_BILLING.md#approve-the-first-cohort)
is separate from the [daily renewal review](CONNECT_RENEWALS.md) and
[two closed months](PRICING_ACTUALS.md) required to expand.
