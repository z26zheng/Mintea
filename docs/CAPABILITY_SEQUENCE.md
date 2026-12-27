# Capability Sequence

Updated December 27, 2026 for the [current backend contract](RELEASE.md). **Shipped** refers to the
earlier inventory on main at `f19c439`. **Implemented** describes work in this development
branch. Hosted, provider and store checks are separate.

Numbers are stable references to the August inventory. The [product roadmap](PRODUCT_ROADMAP.md)
sets the current release order. The [product review](PRODUCT_REVIEW.md) records the
evidence for these changes. The [competitive comparison](COMPETITIVE_GAP_ANALYSIS.md)
also includes services that require outside partners.

## Release dependencies

Use the [integration checklist](PRODUCTION_INTEGRATIONS.md) to verify
business approval, server behavior and the customer journey separately.
A Sandbox test qualifies only the tested flow.

| Outcome | Prerequisites |
|---|---|
| Sustainable free access | [Fund the free service](roadmap/P14-pricing.md#fund-the-free-launch) first, including new signups, commitments and early bills. Size the [first group](roadmap/P14-pricing.md#start-with-a-funded-group) and test bank limits, support and short months. Verify free access after a lapse and [two months of paid service, invoices and margins](PRICING_ACTUALS.md) before expanding a paid pilot. |
| Daily access | Keep sign-out and switching visible on Profile and on the native lock screen. Recover a password, return from a link and switch households without carrying over a previous reader’s work. [Session checks](roadmap/P0-data-trust.md#sign-in-and-recovery) |
| Trustworthy numbers | Visible posted activity with transfers excluded, refunds reconciled and full date ranges. Verify the [schema contract and migration counts](RELEASE.md) for the installed history and match the Edge revision before publishing a client. |
| Recover from an interruption | Distinguish Retry from a read-only confirmation. Require the original session, current account access and a live receipt. [Recording checks](roadmap/P1-smart-transactions.md#check-an-interrupted-save) |
| Recover a bank connection | Check status and saved connections in the original login. Confirm one eligible authorization, then refresh to import its accounts and activity. Verify the authorization cutover and cold web return before publication. [Bank recovery](roadmap/P8-connectivity.md#finish-a-saved-authorization) |
| Correct a saved transaction | Keep one confirmation per entry, offer Undo only for reversible edits and verify who can see both sides of a transfer before saving. [Editor checks](roadmap/P1-smart-transactions.md) |
| A useful first visit | Product preview, account setup, working auth return and correct empty/error states |
| Bills and planning | Eligible history for estimates, explicit assumptions for projections, separate posted subscription spending and reviewed controls for matching or removing a payment |
| [Confirmed subscription rates](roadmap/P4-recurring-bills.md#track-a-confirmed-rate) | A provider-confirmed price, a private linked account, an explicitly selected debit and comparable terms for a per-charge difference. Staffed negotiation has separate prerequisites. |
| Statement import | Check the source, account type, currency and destination scope before approval. Keep missing-reply checks tied to the original request. [File and SimpleFIN flows](roadmap/P8-connectivity.md#review-a-bank-statement) |
| Customer email | [Verify recovery before signup and opt-out before optional scheduling](roadmap/P11-notifications.md#customer-email-release-plan). Match [required financial notices](FINANCIAL_NOTICES.md) to the authorized recipient, event and sender before each service opens. |
| Web receipts | Open a private PDF in the signed-in gallery. Verify the versioned reader, text fallback, page controls and account changes before release. [Private receipts](roadmap/P1-smart-transactions.md#private-receipts) |
| Native files | Native pickers, camera, sharing and on-device receipt scanning implemented. Verify physical camera, permissions, file integrity and cleanup. [Android receipt verification](ANDROID_RECEIPTS.md) |
| Store release | Verify signed builds, the website and backend revision, public Help, Privacy and account deletion URLs, publisher contact, provider registration and device flows. [Builds](STORE_BUILDS.md) · [Submission](STORE_SUBMISSION.md) |
| Portfolio analysis | Holdings and price history before allocation, performance and tax lots |

Follow the [Free release order](PRODUCT_ROADMAP.md#engineering-order-for-the-first-public-release)
for web and both stores. Items 47–50 support an optional paid pilot.
Budgeting, planning, manual accounts, file imports and exports remain free.

## Phase 0 — The ledger · 1–16

The rest of the product depends on an accurate ledger.

| # | Capability | Status |
|---|---|---|
| 1 | Bank aggregation | Implemented — paged Plaid sync, stable transfer categories after renames, per-source CSV review, safeguards for pending charges, reviewed OFX, QFX, QBO and CAMT.053 files, optional SimpleFIN previews with private posting receipts, [review of late purchases, deposits, refunds and card payments](roadmap/P8-connectivity.md#review-late-bank-postings) and recovery from bank corrections |
| 2 | Manual accounts | Implemented — private-first creation, review of Family readers, safe retries, exact cents, reviewed confirmation of unchanged cash balances, snapshot history, eligible 30-day recovery and a read-only statement check for manual cash accounts |
| 3 | Search and filters | Implemented — 20 private saved searches, exact amounts by transaction currency, automatic removal of stale results while typing, account-scoped search, split-aware filters, recorded-time paging within transaction dates and separate daily totals by posting state and currency |
| 4 | Custom category tree | Shipped |
| 5 | Net worth tracking | Implemented — current signed balances and an optional all-currency estimate in Accounts |
| 6 | Balance and net-worth history | Implemented — paged readings, per-date balance CSV decisions, custom comparisons and an explanation of changes by source date |
| 7 | Plain-language connection errors | Shipped |
| 8 | In-place reconnect (Link update mode) | Implemented — check the same bank Item before resuming |
| 9 | On-demand balance refresh | Ordinary refresh and repair use cached balances. A gated [current balance check](PLAID_BALANCE_COSTS.md) requires confirmation for one bank, funded coverage and a service-wide budget. [Partial refresh warnings](roadmap/P8-connectivity.md#when-some-balances-stay-the-same) preserve missing balances. |
| 10 | Review queue | Implemented locally — personal and assigned queues, eligible bulk review in mixed selections, unusually high private purchases and a direct route to recover a hidden original |
| 11 | Merchant normalization | Shipped |
| 12 | Category group management | Shipped |
| 13 | Account grouping and visibility | Implemented — search by name, currency, institution, mask or access, group by bank, reveal hidden accounts and reflow the account and currency pickers for larger text |
| 14 | Credit utilization | Implemented — dated balances, manual card limits, coverage and over-limit amounts by currency |
| 15 | Full data export | Implemented — scoped CSV and reviewed JSON archive v2 with owner-only receipt metadata. Download receipt files and private credit history separately |
| 16 | Self-service account deletion | Implemented — public request route, authenticated scope review, service cleanup, resumable deletion and a [private receipt after a lost reply](DELETION_RECEIPTS.md) |

Keep export available to everyone, even if the pricing model changes.

## Phase 1 — Correctness · 17–26

These features need regression coverage whenever the definition of posted activity changes.

| # | Capability | Status |
|---|---|---|
| 17 | Guided duplicate-account merge | Implemented — exact ledger and settings review, optional verified currency for matching dates, pending and investment checks, retryable final disconnect |
| 18 | Transfer detection and pairing | Implemented — reviewed pairing and unlinking, owner approval before a bank removal unlinks a match and eligible restoration on an exact repost. Verify provider behavior in Sandbox |
| 19 | Tags | Shipped |
| 20 | Automatic property valuation | Implemented — manual US values and explicit RentCast consent |
| 21 | Income, spending, net cash flow, savings rate | Implemented — posted entry counts and drilldown, labeled net direction and aligned current and previous amounts |
| 22 | Category breakdown with drilldown | Shipped |
| 23 | Merchant and account breakdowns | Shipped |
| 24 | Monthly trends and multi-period comparison | Implemented — select a period and inspect its matching entries |
| 25 | Web app | Shipped |
| 26 | Partner / household sharing | Implemented — roles, per-account privacy and owner visibility history, opt-in goals, assigned reviews, withdrawable reports, opt-in manual bill schedules and reviewed exit for eligible non-owners with no dependent data |

## Phase 2 — Correctness and delivery · 27–30

| # | Capability | Local status | Next evidence |
|---|---|---|---|
| 27 | Monthly budget accuracy | Implemented — posted spending, exclusions, splits, credits, weekly cap reviews, daily room through month end, exact dates, upcoming target timeline, private funding checks, upcoming expense reminders, private refill calculations and savings previews | Compare filtered breakdowns across month boundaries |
| 28 | Notification delivery | Implemented — common connection checks, signed email feedback and independent push dispatch | Verify scheduled evaluation and delayed delivery on staging |
| 29 | Native release | The iOS simulator and Android 16 emulator switched between fictional users and reopened signed out. [Eleven Android receipt tests](ANDROID_RECEIPTS.md#verification) passed offline on API 36, covering image recognition and PDF previews | The iPhone simulator reopened and rescanned a saved receipt without another upload. Physical devices, hosted provider redirects and store review remain pending |
| 30 | Family joining with existing data | Partial — invitation preview shows whether personal goals, reports and saved searches can move. Caps for deleted tags and open Family goals protect the original household | Review populated moves and ownership |

## Phase 3 — Reach the user · 31–35

Recurring estimates can use existing authorized history. Proactive delivery has additional prerequisites.

| # | Capability | Status | Depends on |
|---|---|---|---|
| 31 | Push notifications | Implemented locally — opt-in native registration, discreet notifications and an independent outbox. Off until configured | 29 |
| 32 | Email digests | Partial — opt-in email opens the authenticated weekly review. Hosted delivery remains unverified | 28 |
| 33 | Recurring stream detection | Implemented — posted recurring estimates | Eligible payment history |
| 34 | Upcoming bills list and calendar | Implemented — 7-, 14- and 30-day windows, estimates, fixed-day and month-end schedules, private statement payments and calendar. Upcoming shows the preview count and subtotals by currency. Weekly review includes currencies of unlinked bills | 33 |
| 35 | Expected-vs-actual matching, amount-change alerts | Partial — [confirm or remove an exact private payment](roadmap/P4-recurring-bills.md#confirm-a-posted-payment), review verified posted subscription spending by month and currency, due and renewal reviews, dated first-year previews and rolling 12-month costs, potential savings, reversible duplicate checks across accounts, cancellation records, dated price reviews and first-year offer comparisons | Proactive delivery needs 28 |

See [P4](roadmap/P4-recurring-bills.md) for matching rules and correction options.

## Phase 4 — Make the plan usable · 36–39

| # | Capability | Status | Depends on |
|---|---|---|---|
| 36 | Budget rollover and exclusion | Implemented — reviewed carry on new and existing limits, history resets and category exclusions | 27 |
| 37 | Per-member transaction attribution | Implemented — shared entries and the current member’s ledger filter | 30 |
| 38 | Multi-factor authentication | Implemented — authenticator enrollment, challenges and assurance gates | Verify hosted enforcement and recovery |
| 39 | Native file access — CSV import and export | Implemented — system picker before destination setup, per-source mapping drafts, masked numbers, explicit review of flagged text and an export share sheet | Verify saved files and cancellation on both operating systems |

A verified session or a second authenticator can recover access after one device is lost. Review all-device loss before rollout.

## Phase 5 — Daily-use polish · 40–46

These improvements simplify the tasks people repeat most often.

| # | Capability | Status |
|---|---|---|
| 40 | Transaction splits — percentages | Implemented — fixed, percentage and reviewed receipt items, including pasted prices, iOS and Android scanning and explicit exclusions |
| 41 | Bulk editing beyond adding a tag | Implemented — review, categorize, change tags and merchants, restore hidden items and undo just the affected rows of a mixed selection |
| 42 | Categorization rules — richer conditions, retroactive runs | Implemented — same-account text, amount, currency and direction with reviewed merchant, category, tag and flag actions |
| 43 | Tag-based reporting | Implemented — personal reports, tagged statements, tag budgets and scoped Family reports |
| 44 | Mobile home-screen widgets | Implemented locally — WidgetKit and Android launcher widgets contain actions only. Verify on both launchers |
| 45 | Customizable dashboard | Implemented — reorder or hide eight Overview cards per reader on this device. Conceal figures, charts and names together. Bills link to the matching 30-day agenda. Weekly review restores focus when you return from a transaction |
| 46 | Saved reports and sharing | Implemented locally — private settings, live views for selected accounts and Family members, and personal PNG summaries with optional amounts |

## Phase 6 — Optional household billing · 47–50

The [Connect implementation](CONNECT_BILLING.md) runs against fictional
providers. Keep purchases off through the Free release. Commission web,
Apple and Google Play independently and verify [renewal funding](CONNECT_RENEWALS.md).

| # | Capability | Status |
|---|---|---|
| 47 | Entitlement boundary | Implemented locally. The server verifies one household's coverage and paid bank allowances. Check concurrent payers and read-only access after lapse. |
| 48 | In-app purchase, both platforms | Native adapters and server verification are implemented. Verify approved products, signed purchase sheets, delayed approvals and restores in each store. |
| 49 | Subscription lifecycle | Rehearse renewal, grace, term changes, refund, revocation, payer departure and bank retirement against actual provider evidence. |
| 50 | Subscribe, cancel and billing flows | Stripe hosted checkout and portal and native management paths are implemented. Verify production merchant approval, tax, receipts, settlement and support before opening sales. |

## Phase 7 — Goals and depth · 51–58

| # | Capability | Status | Depends on |
|---|---|---|---|
| 51 | Savings goals | Implemented — private plans with linked balances, exact deadlines, recovery of interrupted edits, protected due dates and posted-transfer evidence, a personal Budget preview, reviewed Undo of the latest eligible private contribution and separate Family goals | Current membership and participant checks in P6 |
| 52 | Debt payoff planning | Implemented — compare one debt, avalanche and snowball against fixed minimums and check recent balances before adding extra payments alongside regular payments | Fixed APR and monthly payment assumptions |
| 53 | Holdings and securities | Partial — manual positions and reviewed CSV import with duplicate and conflict checks | Automatic import needs provider coverage |
| 54 | Allocation and performance | Partial — allocation, concentration, dated prices and quantities, checked balance and cash-flow counts, Modified Dietz, time-weighted account returns, comparisons between two accounts with the same currency and dates, and a same-period benchmark the reader enters | Verified trades and market benchmark feeds |
| 55 | Flex / non-category budgeting | Implemented — fixed and flexible limits, category purchase previews, repeating irregular targets, a weekly cap planner and independent tag caps | 36 |
| 56 | Sankey cash-flow diagram | Implemented — select a numbered ribbon to reveal posted entries or open them from its breakdown row | Complete scope |
| 57 | Learned auto-categorization | Partial — private corrections can suggest a category. Accepting it edits a draft and requires review | 42 |
| 58 | Receipt capture and attachments | Implemented — multiple private JPEG, PNG or PDF attachments with descriptions and native photos. Split allocations open the original's gallery | Device verification under 29 |

Explicit rules take precedence. A suggestion requires consistent manual
corrections on at least three dates in the same private Plaid account.
**Save** checks the exact purchases, category and account again. An
accepted suggestion or its Undo never counts toward the next suggestion.

## Phase 8 — Extended coverage · 59–67

| # | Capability | Status | Position |
|---|---|---|---|
| 59 | Forecasting and scenario modelling | Implemented — 30/60/90-day forecasts, first shortfall, custom cushion and recovery, purchase alternatives that meet a minimum balance for all later dates, debt strategy previews and five named monthly scenarios | Verify projected shortfalls against bill and paycheck changes |
| 60 | Fund analysis and diversification | Partial — concentration by entered investment, account and class. No look-through to securities inside funds | Requires verified fund data |
| 61 | Gains, losses and tax lots | Partial — annual recorded sales export with known and unknown basis separated, explicit reconciliation with open lots and private receipts | Provider reconciliation and tax adjustments |
| 62 | Business and rental tracking | Partial — tagged personal income and expense statements with monthly detail and reviewed CSV | Monarch Plus |
| 63 | Item-level retail categorization | Partial — manual or pasted prices and reviewed on-device scans of new or saved pictures. An Android emulator saved a split with the original file intact | Physical camera and signed-build file checks. [Android verification](ANDROID_RECEIPTS.md) |
| 64 | Natural-language assistant | Partial — local comparisons, ranked entries, gross movements, net cash flow, spending changes by merchant or category, named merchant frequency, days with no recorded purchases and supporting transactions | Extend deterministic coverage with traceable answers |
| 65 | User-selectable data provider | Partial — existing SimpleFIN Bridge customers can review imports when enabled. The [FinBank check](INSTITUTION_COVERAGE.md#verify-mastercard-testing-access) read a fictional checking account and seven posted credits. | Verify debits and pagination, obtain [MX access](MX_INTEGRATION.md) and compare real account types against verified Plaid gaps. [Provider roadmap](roadmap/P8-connectivity.md#additional-providers) |
| 66 | Multi-currency | Partial — original currencies plus current and two-date estimates with source readings in Accounts | Hosted ECB monitoring, longer history and planning policy |
| 67 | Advisor / professional access | Absent | **Explicit non-goal** in P6 |

### Self-service and restricted services

- **Bills.** Users can find provider guides, compare quotes and record provider-confirmed results. Staff can confirm a publication after a lost response without reopening an old assignment. The advisory concierge desk starts disabled. Live intake requires verified provider channels, trained staff and authorized handoff testing. Confirm any change with the provider. [Assisted bills](ASSISTED_BILLS.md)
- **Credit.** Users can record manual scores by bureau and model and confirm private report-review dates for each bureau. Both are included in the separate credit export. Official U.S. services handle real reports, disputes and freezes. One-time fictional reports use an enrolled simulator or Spinwheel Sandbox session with consent and MFA. Live bureau data requires provider agreements, approval and verified operations. [Credit center](CREDIT_CENTER.md)
- **Savings.** Users can track private or shared goals, record contributions and undo the latest eligible private addition. Automated schedules use verified synthetic accounts in the simulator or separately gated Dwolla Sandbox. Live money movement requires a processor relationship, approval and financial operations. [Automated savings](AUTOMATED_SAVINGS.md)
