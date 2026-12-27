# Competitive Gap Analysis: Monarch and Rocket Money

Updated December 27, 2026. The local checks include the populated
backend at `3715deb3`, iOS simulator recovery at `2d326438`,
Android emulator recovery at `e211f9bb`, mobile Release builds at `1448b110`,
browser account switching at `da9ce506`, and local Supabase Auth at
`a39557c8`.
The [release roadmap](PRODUCT_ROADMAP.md) tracks remaining validation.
The [integration review](PRODUCTION_INTEGRATIONS.md) records what each
developer account can do and what must happen before customers get access.

## Method and findings

We checked routes, query functions, migrations and a local synthetic household.
[Monarch](https://www.monarch.com/) and [Rocket Money](https://www.rocketmoney.com/)
were checked for their current feature claims. The [December 27 pricing review](roadmap/P14-pricing.md#competitive-check)
supersedes earlier prices and lists the specific Rocket Money free and paid
features checked again. Other tier details below come from August research.
Tier names do not imply that we tested a paid
plan. A missing competitor feature here means it was absent from the reviewed
evidence. The [product review](PRODUCT_REVIEW.md) lists concrete test cases.

Three new developer checks separate access from customer availability.
The [credit check](CREDIT_CENTER.md#check-spinwheel-setup-without-sending-a-text)
reads setup and enrollment status without sending an SMS. The [Dwolla
check](AUTOMATED_SAVINGS.md#verify-open-banking-access) verified a fictional
customer. Open Banking access is disabled for both listed partners tested.
No money moved. The [FinBank checks](INSTITUTION_COVERAGE.md#verify-mastercard-testing-access)
found one fictional USD checking account and seven posted credits in
30 days. Live credit, transfers and additional bank coverage remain open.

- **Everyday tasks come first.** In the development build a reader can
  switch from Profile, find the sign-out review for another device,
  recover a failed email confirmation, start a budget
  before connecting a bank, correct a refund, review uncategorized money in,
  confirm a paused savings balance and check an interrupted save. Search
  opens the specific Income, Refund or Transfer form on an explicit request.
  A synced goal retains a receipt for a new, unacknowledged contribution.
  The statement preview checks posted bank purchase dates as well as
  posting dates. A reader can check a delayed import or payment update
  before trying to save again. Detailed Rocket Money CSV imports allow
  individual verification when two account fields identify one source.
  Conflicting types or card details block that source. A bank or card statement
  with no matching account can start a [manual account](roadmap/P8-connectivity.md#review-a-bank-statement)
  in the file’s currency. Creating it still requires a separate destination
  review before any charge posts.
  The [everyday checks](PRODUCT_REVIEW.md#everyday-checks-december-24)
  cover where to find the controls and what should survive a switch.
  [WebKit checks](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25)
  verified Profile access across the main tabs and transaction controls
  at 320 and 390 pixels with double-size text.
- **The ledger is broad.** Manual and linked accounts, real estate, transfer
  pairing, duplicate review, tags, category groups and report breakdowns
  provide a foundation. Verify posted totals, visibility and recovery before
  widening automated delivery.
- **Planning now spans several time horizons.** Recurring bills have a
  calendar and payment evidence. Weekly review compares posted spending with the prior week, checks unusually large purchases against private history and shows upcoming bills. Monthly spending limits, savings goals and debt payoff scenarios are also free. Daily forecasts show
  when projected cash could dip below zero. Keep the schedule inspectable
  and make omissions clear when the history is incomplete.
- **Self-service is in the candidate.** Signed-out users can read the free
  U.S. credit report guidance and prepare a cancellation or negotiation
  request. Either bill guide can export an optional generic calendar
  check-in for manual import. Account holders can compare documented offers,
  record private credit scores and track savings. Search and Help distinguish
  a credit score from an official report and a disputed charge from a credit
  report error. Accepted quotes can be compared with a tracked schedule.
  A cancellation check reads the saved date after an interrupted update.
  Concierge intake starts disabled. Provider credit reports and automated
  transfers are restricted to enrolled test households. Live services require
  separate authorization and verification. [Release roadmap](PRODUCT_ROADMAP.md)
- **The current Mintea product is free.** The [December pricing review](roadmap/P14-pricing.md#competitive-check)
  compares Monarch Core at $99.99 annually and Rocket Money Premium typically
  at $7–$14 monthly with a proposed $49.99 annual or $4.99 monthly household
  plan. Monarch's direct 50% introductory offer brings the first year close
  to Mintea's proposed annual renewal. Preserve manual entry, rules, tags,
  notes, splits, custom budgets, net worth, Family and exports for free.
  Rocket Money also offers free bank linking. Verify each claim
  separately and keep the proposed prices out of purchase flows.

## The matrix

**Shipped** refers to earlier versions on main at `f19c439`. **Implemented**
indicates working code in this development branch. **Partial** names the available
subset. The comparison does not certify equivalent coverage or a public release.

### A · Connectivity and data foundation

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Bank aggregation | Implemented — Plaid with separate Sandbox and Production merge checks, owner review for split corrections, removed transfer entries and [restoring an edited date or amount](roadmap/P1-smart-transactions.md#reviewing-bank-values) | Core — Plaid, Finicity and MX | Free |
| User-selectable data provider | Partial — Plaid is the only automatic aggregator. Free statement import and gated [SimpleFIN Bridge review](roadmap/P8-connectivity.md#preview-through-simplefin-bridge) remain alternatives. The [Finicity reader](roadmap/P8-connectivity.md#mastercard-open-finance-us) reached FinBank in Sandbox. [MX](MX_INTEGRATION.md) and Teller rehearsals use simulated responses. Confirm [institution and account coverage](INSTITUTION_COVERAGE.md) before offering a second automatic provider. | Core — recommended default, alternates behind a `…` | Absent |
| Plain-language connection errors | Shipped. Candidate distinguishes pending bank setup, sign-in recovery, unsupported banks and balance-only warnings. Statement imports stay available. [Bank checks](roadmap/P8-connectivity.md) | Core | Free |
| In-place reconnect (Link update mode) | Shipped | Core | Free |
| On-demand balance refresh | [Production uses cached balances](roadmap/P8-connectivity.md#when-some-balances-stay-the-same). Sandbox allows one live read per connection per hour. A paid live allowance remains a proposal. | Core | Premium |
| Guided duplicate-account merge | Implemented — owner review tied to records and settings, optional currency recovery on matching dates, pending-charge checks, retryable disconnect and private merge history | No equivalent | No equivalent |
| CSV import | Choose a file before adding an account, review each source and choose matching categories. Check [similar postings](roadmap/P8-connectivity.md#reconcile-the-result) in Activity without losing row choices. Review [transfer labels](roadmap/P8-connectivity.md#review-transfer-labels-from-a-csv), pending holds and [late purchases, deposits, refunds and card payments](roadmap/P8-connectivity.md#review-late-bank-postings). Import dated balances and investment positions. | Core | Absent |
| OFX, QFX and QuickBooks Web Connect (QBO) import | Implemented — one bank or card statement, posted rows, matching type and currency, destination review and retry protection. Explicit transfers appear under Skipped for manual review in Activity. [Statement review](roadmap/P8-connectivity.md#review-a-bank-statement) | Format coverage unverified | Format coverage unverified |
| Apple Card monthly statements | Implemented for [reviewed Wallet CSVs](roadmap/P8-connectivity.md#apple-card-monthly-csv) with owner, credit type and USD checks. Payments count as transfers, and refunds reduce spending. An optional [local Wallet review](roadmap/P8-connectivity.md#review-a-wallet-selection-on-iphone) awaits signed iPhone testing. Automatic Wallet sync remains open. | File coverage unverified | File coverage unverified |
| CAMT.053 bank files | Implemented for single-account UTF-8 versions .001.08 and .001.10. Review similar postings and wait for pending holds. [Supported files](roadmap/P8-connectivity.md#camt053-bank-files) | Format coverage unverified | Format coverage unverified |
| CSV export | Implemented — scoped downloads or native sharing, signed ledger and split columns, transfer hints, import consistency checks and [dated balances for one account](roadmap/P2-reports.md#account-balance-history) | Core | Premium |

### B · Accounts and net worth

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Manual accounts | Implemented — creation receipts for lost replies, dated balances, confirmation of an unchanged manual cash balance, statement comparison and 30-day recovery for eligible removals | Core | Premium |
| Net worth tracking | Implemented — original balances plus an optional current estimate in 25 currencies using dated ECB rates | Core | Premium |
| Balance and net-worth history | Implemented — recorded and carried dates, changes by account, two-date currency comparisons and links to source balances | Core | Premium |
| Account grouping and visibility | Shipped | Core | Premium |
| Credit utilization | Implemented — dated usage by currency, manual limits, credits, over-limit warnings and [payment estimates](CREDIT_CENTER.md#estimate-a-card-payment) from recorded or entered amounts. No bureau data | Core | Free |
| Automatic property valuation | Implemented — optional RentCast with consent | Core | Absent |

### C · Transactions

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Search and filters | Implemented — private saved searches, separate account search, and recorded-time order within each date across filtered and paged results | Core | Free |
| Custom category tree | Shipped | Core | Premium — 2 free |
| Category group management | Shipped | Core | Premium |
| Tags | Shipped | Core | Premium |
| Manual entry and removal | Implemented — single-account prefill, positive refund entry with an expense preview, session-bound lookup after an interrupted save, reviewed moves between eligible private manual accounts and ten-minute Undo for the latest eligible removal from Activity | Undo scope unverified | Undo scope unverified |
| Transaction splits | Implemented — fixed, percentage and receipt items with revision checks. Allocations stay at the original purchase’s recorded time | Core | Premium |
| Categorization rules | Implemented — merchant, category, tag and review actions. [Free private account rules](roadmap/P1-smart-transactions.md#free-rules-for-manual-accounts) cover new manual entries and reviewed files. Eligible linked history has a separate preview. | Core | Premium |
| Merchant normalization | Shipped | Core | Premium |
| Transfer detection and pairing | Implemented — reviewed pairing, revision checks and recovery after an eligible exact bank repost | Core | Premium |
| Bulk editing | Implemented — reviewed batches and selective undo, including tag behavior and eligible review assignments | Core | Premium |
| Review queue | Implemented — personal and assigned Family reviews, plus unusually high private purchases with earlier posted evidence | Core | Absent |
| Receipt capture and attachments | Implemented — private files and photos, plus reviewed on-device price extraction from new and saved pictures on iOS and Android. [Android receipts](ANDROID_RECEIPTS.md) | Core — AI scan | Absent |
| Item-level retail categorization | Partial — manual, pasted or scanned prices, category review, proportional tax and discount allocation | Core | Absent |
| Learned auto-categorization | Partial — suggests categories after consistent private corrections. The reader decides whether to save | Core | Free |

### D · Reports and insight

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Income, spending, net cash flow, savings rate | Implemented — linked cash-flow evidence, a review when uncategorized inflows determine the savings rate, and paired period comparisons | Core | Free |
| Category breakdown with drilldown | Shipped | Core | Premium |
| Merchant and account breakdowns | Shipped | Core | Premium |
| Tag-based reporting | Implemented — filters, private tag caps and tagged statements | Core | Absent |
| Monthly trends and multi-period comparison | Implemented — linked chart and entry selection, date comparisons and a spending calendar | Core | Premium |
| Sankey cash-flow diagram | Implemented — numbered inflows and outflows with transaction drilldowns on web and phones | Core — web | Absent |
| Saved reports and sharing | Implemented locally — private views, withdrawable Family reports and locally rendered PNGs with optional amounts | Core | Absent |
| Customizable dashboard | Implemented. Each reader can arrange cards and hide amounts, names and charts on this device. Wide layouts let each column follow the height of its own cards. | Core | Premium |

### E · Planning — budgets, bills, goals

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Category budgets | Implemented — first limits on Overview before account setup, grouped limits, reviewed resets, weekly pacing, posted credits and purchase previews | Core | Premium |
| Flex / non-category budgeting | Implemented — flexible pool, fixed reserves, repeating targets, upcoming expenses by month, exact dates, private funding checks and refill estimates, opt-in in-app reminders, weekly plan, daily room through month end and independent tag caps | Core | Absent |
| Budget rollover and exclusion | Implemented — exclusions and [reviewed carry for new and existing limits](roadmap/P3-budgeting.md#apply-carry-to-an-existing-limit) after the month closes | Core | Premium |
| Recurring stream detection | Implemented — estimates from posted history, with separate totals by currency and evidence for possible duplicate subscriptions across accounts | Core | Free — signature feature |
| Upcoming bills list and calendar | Implemented — a preview count, subtotals by currency, search across managed bill groups, estimates, month-end schedules, optional read-only Family schedules and private credit card payment plans | Core | Free |
| Expected-vs-actual matching, amount-change alerts | Partial. Reviewed private matching covers manual bills and a single eligible renewal for a detected subscription. The candidate includes past-due and renewal checks, a first-year cost preview, a rolling 12-month calendar, and cancellation and price records. Read-only reviews link eligible post-cancellation debits and charges above twice the scheduled price to posted evidence. [Subscription review](roadmap/P4-recurring-bills.md#subscription-review) | Core | Free |
| Posted subscription spending | Implemented — linked posted payments by month and currency with a ledger drilldown. History can be partial. [History](roadmap/P4-recurring-bills.md#posted-subscription-spending) | Equivalent historical drilldown unverified | Equivalent historical drilldown unverified |
| Savings goals | Implemented — private goals, deadline pacing, budget preview, linked balances, interrupted goal recovery, protected recurring dates, retry-safe contributions, reviewed Undo for the latest eligible private manual or planned contribution, transfer receipts and opt-in Family contributions | Core | Premium |
| Debt payoff planning | Implemented — single and multi-debt strategies, estimated time and interest saved against fixed minimums, and dated extra payments in daily cash flow | Core | Absent |
| Automated savings transfers | Test-only schedules using synthetic accounts in the simulator or separately gated Dwolla Sandbox. [Test scope](AUTOMATED_SAVINGS.md) | Absent | Premium |
| Forecasting and scenario modelling | Implemented — pooled and single-account forecasts, paycheck checks that distinguish categorized refunds, a test cushion on the first shortfall, a purchase test with spending history checks, daily shortfalls, alternative amounts and dates against a cash minimum, and dated scenario comparisons | Plus | Absent |

### F · Investments

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Holdings and securities | Partial — recorded investment account values before positions are entered, manual positions and reviewed holdings CSV import | Core | Premium |
| Allocation and performance | Partial — allocation, price and quantity changes, recorded values, Modified Dietz, time-weighted account returns, two-account comparison over the same completed dates and currency, and comparison to a user-entered benchmark | Core | Absent |
| Fund analysis and diversification | Partial — combined exposure across accounts and class targets with a hypothetical deposit. No fund constituent data | Plus — Morningstar | Absent |
| Gains, losses and tax lots | Partial — private journals reconcile recorded sales to selected whole or partial lots. Annual statement CSV and gains using recorded basis. Tax adjustments remain manual | Plus | Absent |

### G · Collaboration

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Partner / household sharing | Implemented — reviewed invitations, roles, private defaults for manual accounts and property, Family reader confirmation, owner-only sharing history and reviewed exit for eligible members without dependent records | Core — unlimited | Premium |
| Per-member transaction attribution | Implemented — explicit attribution and personal filtering on shared accounts | Core | Absent |
| Advisor / professional access | **Absent** — explicit P6 non-goal | Core — portal | Premium |
| Business and rental tracking | Partial — income, expenses, uncategorized items and CSV for selected tags and currency | Plus | Absent |

### H · Engagement and platform

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Web app | Earlier build shipped. Candidate adds compact phone Overview, tab and filter return paths, configurable publisher contact and custom-domain support. Hosted promotion pending | Core | Premium |
| Switching and recovery | Implemented — visible Profile actions, device-only sign-out, cross-tab session changes, replacement confirmation links and signed-in email recovery. Native social sign-in requires configuration | Session behavior unverified | Session behavior unverified |
| iOS and Android apps | Partial — iOS 27 simulator verified a signed-in synthetic ledger and Android 16 emulator verified local sign-in, Activity, Bills and launcher widgets in a test Release build. Physical device and store checks remain | Core | Free |
| Mobile home-screen widgets | Implemented locally — static action widgets and shortcuts. Android emulator exercised all three widget destinations. Hardware checks pending | Core | Premium |
| Push notifications | Implemented locally — device enrollment, per-topic preferences, generic alerts and receipt handling. Disabled by default | Core | Free |
| Email digests | Partial — a generic opt-in reminder opens the private weekly review. Hosted dispatch pending | Core — weekly recap | Free |
| Balance and spending alerts | Partial — owner thresholds, recipient budget alerts and a dispatch endpoint. Hosted schedule pending | Core | Free alerts for low balance and high credit spend |
| Natural-language assistant | Partial — local questions, money in and out, daily and weekly rates, weekend comparisons, days without recorded purchases, spending changes within a category or merchant, named merchant purchase counts and prior merchant highs with linked entries on web and mobile | Core | Rowan advertised, availability varies |

### I · Money-saving services

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Subscription cancellation concierge | Self-service provider guides, plain-text requests, cancellation records, and an optional generic calendar follow-up on web and phones. Users import the file themselves and confirm changes with providers. Advisory concierge starts disabled. [Assisted bills](ASSISTED_BILLS.md) | Absent | Premium — signature feature |
| Planning the last charge | In development, [record a final payment as a one-time bill](roadmap/P4-recurring-bills.md#record-a-cancellation) after a confirmed cancellation | Not assessed | Not assessed |
| Bill negotiation | Self-service price and fee comparison, downloadable request, optional calendar follow-up and [first charge review](roadmap/P4-recurring-bills.md#track-a-confirmed-rate) for an agreed rate. Staffed negotiation remains disabled pending provider and operator approval. | Absent | Free to start, 35–60% success fee |
| Credit score | Official score-finding guidance, private manual histories grouped by bureau and model, comparisons to any earlier entry, score age and a separate export. Bureau-supplied scores and ongoing monitoring remain unavailable. [Credit center](CREDIT_CENTER.md) | Absent | Free |
| Full credit report | Official consumer report, dispute, freeze and fraud resources with private review dates and an optional calendar file for a future check-in. In-app reports are fictional and test-only. Live bureau access pending | Absent | Premium — FICO 2, Experian |

### J · Account security and portability

The daily access review covers the whole switch. The current email, **Switch
account** and **Sign out** are together on Profile. Cancel keeps the current
login. A late provider return cannot replace a newer browser session.
The release check now covers an interrupted password request, a delayed
security check, a blocked sign-out and access while changing households.
A user who removes the last eligible manual account can restore it privately
from Accounts. Net worth supports corrections after first-day setup. The
[device checks](IOS_ANDROID_PLAN.md#daily-tasks-to-verify-on-both-platforms)
use unrelated households and an app restart. Competitor session behavior
was not independently verified.

| Capability | Mintea | Monarch | Rocket Money |
|---|---|---|---|
| Multi-factor authentication | Implemented — TOTP, pending hosted checks | Core | Free |
| Self-service account deletion | Implemented — public web entry, authenticated scope review, service cleanup checks and retry | Core | Free |
| Full data export | Implemented — scoped CSV and reviewed JSON, receipt files excluded | Core | Premium |

## The wider field

Use [YNAB](https://www.ynab.com/) to compare planning habits and envelope
workflows, [Copilot Money](https://copilot.money/) for transaction review,
[Quicken Simplifi](https://www.quicken.com/products/simplifi/) for spending
plans, [Lunch Money](https://lunchmoney.app/) for multi-currency and APIs, and
[Actual Budget](https://actualbudget.org/) for local ownership and portability.
Pricing and bank coverage vary over time and by country.

Mintea already has useful points of comparison. Duplicate merges expose a
preview and preserve unique history. CSV imports ask about ambiguous dates.
Manual property valuations can include reconstructed history. Keep these
features easy to find and distinguish derived values from observed snapshots.

## Product implications

- Check changed prices, cancellation dates and late charges against the payment evidence.
- Reconcile flexible room, cap and fixed commitments as charges and refunds arrive.
- Measure whether a new user can complete a first check-in from the demo or a manual account.
- Verify statement review across web and signed mobile builds, including wrong account types and a dropped import reply. Keep SimpleFIN gated until an approved provider test covers setup and revocation.
- Give each member a reliable view of their own permitted data.
- Keep purchase flows deferred. The previous
  [August pricing and positioning notes](https://github.com/z26zheng/Mintea/blob/f19c439/docs/COMPETITIVE_GAP_ANALYSIS.md)
  are historical research.

## Sources

- [December comparison and profitability review](roadmap/P14-pricing.md)
- [Monarch prices](https://www.monarch.com/pricing)

- [Monarch features](https://www.monarch.com/)
- [Rocket Money free and premium comparison](https://www.rocketmoney.com/)
- [Rocket Money Rowan](https://www.rocketmoney.com/rowan)
- [Monarch Plus announcement](https://www.monarch.com/blog/monarch-plus)
- [Monarch Plus launch release](https://www.prnewswire.com/news-releases/monarch-launches-premium-tier-monarch-plus-302748653.html)
- [Rocket Money premium membership features](https://help.rocketmoney.com/en/articles/2677184-premium-membership-features)
- [Rocket Money pricing](https://www.rocketmoney.com/learn/personal-finance/how-much-does-rocket-money-cost)
- [Monarch Money review 2026](https://www.thepennyhoarder.com/budgeting/monarch-money-review/)
- [Best budgeting apps 2026 — NerdWallet](https://www.nerdwallet.com/finance/learn/best-budget-apps)
- [Copilot Money pricing 2026](https://getfinny.app/blog/copilot-money-pricing-2026)
- [Monarch vs YNAB vs Simplifi 2026](https://getfinny.app/blog/monarch-vs-ynab-vs-simplifi-2026)
- [Actual Budget](https://github.com/actual-budget)
