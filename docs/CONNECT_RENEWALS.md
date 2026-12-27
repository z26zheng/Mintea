# Connect renewal funding review

Run the review before opening sales, daily while a production commitment
exists, and after a provider renewal, funding change, store-policy change or
provider window rollover. Run sooner if a known charge or window cutoff falls
inside the operator lead time. A sales pause leaves existing provider
subscriptions and pending approvals in the review.

Before counting receipts as available cash, [match provider transactions
to bank deposits](CONNECT_BILLING.md#reconcile-collections-and-payouts).
Unsettled proceeds and missing or disputed payouts stay outside available
cash. Record outstanding obligations, including refunds and taxes retained
for remittance. Recheck funding after an adjustment.

## Capture and check

1. In the intended project's owner SQL console, run the SQL from
   `node scripts/pricing.mjs --sql-connect-renewals`. Save its
   `connect_renewal_snapshot` result privately. The query runs in a read-only
   transaction, requires access to the private billing and provider ledgers,
   and returns aggregate counts and dates. It emits no household, payer,
   provider or checkout identifiers.
2. Run `node scripts/pricing.mjs --example-connect-renewals` to get the input
   shape. Paste the snapshot into `snapshot` and enter the independently
   verified deployment version and revision in `expectedRelease`. Copy the
   complete, previously approved **private** opening input into
   `initialBudget` while exposure remains. The check reproduces its approval
   at the original review date and compares its digest to `budgetModel`.
   Retain the original operating worksheet and rates. A missing or changed
   model prevents new sales. Fill the evidence fields below using UTC to
   the second and whole USD cents. Keep all inputs and outputs outside Git
   and CI. The SQL receives no vendor prices or private evidence references.
3. Run `node scripts/pricing.mjs --check-connect-renewals < private-review.json`
   within 15 minutes of capture. Exit 0 means the reviewed runway is covered
   for that snapshot. Exit 1 means the review is on hold. Resolve its blockers
   and collect a fresh snapshot. A malformed CLI invocation exits 2. This
   command is read-only. A passing result for a paused cohort cannot authorize
   checkout. Collect a fresh schema 5 snapshot after changes to the release,
   provider window, limits or approved cohort.

### Record the daily review for new sales

1. For a new pilot, keep the three server sales switches off. After
   [the initial budget review](CONNECT_BILLING.md#approve-the-first-cohort),
   set only the approved households' checkout policies. Verify the new
   snapshot includes the approved capacity in `potentialNewCheckouts`.
   Reconcile unresolved handoffs independently. A snapshot with no enabled
   policies or no remaining or held authorization has no sales review ID.
   Include pending store orders even if they already have a subscription row.
2. Compare the passing command's `reviewId` and `salesReviewValidUntil`
   to the approved private record. Run
   `node scripts/pricing.mjs --sql-review-connect-renewals APPROVED_REVIEW_ID < private-review.json`
   with that approved digest and the same private inputs. Changing even one
   cash assumption requires another approval. The generated SQL contains
   aggregate counts, dates and digests. Keep it private.
3. Rehearse the SQL on the intended deployment. It rolls back by default.
   Only an approved operator may replace the final rollback with a commit.
   The transaction rechecks the aggregate against the captured time
   under lock, within 15 minutes of capture. An intervening change,
   permission failure or lock conflict requires rechecking the live state.
   The transaction records the review in the private billing monitor and
   its digest on each eligible open checkout. The separate
   `holdScope` digest binds the exact set of holds and their lease dates.
   Substituting a different authorization at the same count fails. Recording
   review cannot create purchases, change access or turn on a sales switch.
4. Verify a new checkout requires the recorded review and the independent
   departure and bank retirement checks. The earlier of the snapshot and
   private review goes stale after 24 hours. The review also expires at the
   next UTC month or provider rollover lead time if sooner. A different
   deployment revision, checkout cap, bank or balance policy, household
   funding date or provider window requires rechecking. Consumption within
   the approved policy keeps the same limit. Reconcile usage daily.
5. If a review expires, pause sales, collect a new snapshot and investigate
   the shortfall. Existing payment verifications and customer access
   continue. During a pause, keep running the read-only check to cover
   renewals, pending approvals and provider liabilities.

### Private evidence

| Field | What the operator verifies |
| --- | --- |
| `reference`, `reviewedAt` | Opaque identifier for the signed-off private reconciliation of provider accounts, bank inventory, contracts and cash. Verify Stripe, App Store and Play at the storefront, including pending purchases, off-ledger discrepancies, refunds, delayed events and cancellations. Use a review less than 24 hours old. |
| `reviewedNativeAuthorizations`, `reviewedStripeAuthorizations` | Independently reconcile every unresolved Apple and Play authorization and each Stripe authorization, respectively. Check for missed transactions, session creation failures and expired handoffs. Reconcile the totals to `nativeAuthorizations` and `stripeAuthorizations`. Count pending subscriptions with no verified paid term once. |
| `billableUtcBuckets` | Largest number of UTC quota months touched by one provider invoice through the runway, from one to three. Check upcoming cycles. The cost floor uses the highest of this count, the initial approval and observed windows. A lower declaration than the live window prevents approval. |
| `operatorLeadDays` | Whole days needed to secure funding, roll a provider window, or carry out a storefront-specific wind-down. Include support and the approved [customer notice lead time](FINANCIAL_NOTICES.md). |
| `providerCommittedThrough`, `providerItemsBudgeted` | Latest date through which provider contract and operational capacity have been secured, and the reconciled maximum existing or held billable Item exposure included in that budget. Count saved Items, pending removals, unresolved exchanges, live Link holds and external invoice evidence. Fund maximum new Items and repair costs for the covered cohort. |
| `balanceAttemptsBudgetedPerUtcMonth` | Number of billable Plaid balance attempts funded in each UTC quota month. Budget at least the enabled service cap and recorded reservations, including failed or still-in-flight attempts. Fund every UTC quota month that overlaps a provider invoice, with any outside-project requests documented in the cash forecast. |
| `commitmentsBudgeted`, `cashBudgetThrough` | Number of commitments included in the signed-off cost forecast and the last date it funds. Cover the whole reported runway, including the projected next renewal term and lead time. Budget potential checkout capacity still open under reviewed policy. |
| `ordinaryServiceCents`, `unpaidAndRetirementCents` | Cash required for the full service and provider forecast, plus distinct outstanding bills and retirement, refund or wind-down costs that are outside the forecast. Include any fixed overhead and cash timing through payout. Base the budget on committed cash and exclude prospective renewal proceeds. |
| `lateNativePerCheckoutCents`, `lateNativeReservedCents` | Full separate cash provision per possibly late native checkout and the total amount set aside. Price a zero-earned provider opening window at full exposure. Use a conservative per-checkout share covering both storefronts and the most expensive allowed term. The provision is added to ordinary obligations before comparing against available cash. |
| `cashAvailableCents` | Cash actually available for these obligations after other earmarks. Count only cash the operator can draw during the reviewed horizon. |

## Cash required for the remaining terms

The check computes `minimumServiceCents` through the last possible service
date plus the operator lead time. Use the higher of this floor and the
verified recurring forecast in `ordinaryServiceCents`. Each UTC invoice
month touched counts once, including partial months. An exclusive end at
the first instant of the next month excludes that month. Keep financing
available before any payout. The [three-month opening check](CONNECT_STRATEGY.md#model-decisions)
and the remaining-terms check cover overlapping bills. Reconcile them by
line item before adding separate cash requirements.

- The floor holds the whole paid or potential cohort through the latest
  obligation. It includes direct Free and paid service, stressed support,
  the higher of the original and recomputed busy infrastructure budgets,
  maintenance and business costs. Repricing includes larger household and
  legacy bank populations. It funds annual invoices above the monthly
  accrual. Do not count that top-up again among unpaid bills.
- It funds bank minimums, the higher of the reviewed or recorded inventory
  with possible new logins and overlapping attempt quotas. It includes one
  possible second opening charge per login. For a late native approval,
  `minimumLateNativePerCheckoutCents` funds incremental logins and calls
  separately. The check also retains the pro-rata share of the original
  approved opening provision for all remaining native holds and possible
  sales. Fund the higher amount. Round the portfolio share up to cents.
- Budget actual setup and acquisition, extra invoices, refunds, outstanding
  debts, tax payments, wind-down and incident reserves separately wherever
  they are still due. Verify [costs and cash timing](OPERATING_COSTS.md#costs-that-can-change-the-decision).
  The floor cannot infer off-ledger expenses. When only provider exposure
  remains, ordinary cash still covers ongoing bank bills. The separate Free
  approval covers continuing shared service.

## What the check covers

- The verified paid and grace periods remain obligations. Any provider-open
  production subscription may still bill, including cancelling and past-due
  subscriptions. Stripe renewals use the verified cadence. Apple and Play
  may switch from monthly to annual at renewal, so allow up to 368 days for
  either native cadence. Begin the renewal forecast after the latest current
  paid or grace period. When a native provider remains open after expiry or
  refund evidence, retain the latest verified term and service ends for
  funding. A scheduled switch still counts as an open subscription after
  the store closes its old subscription. The next charge can be due at
  the original paid boundary. A missing or overdue boundary, or a lapsed
  predecessor still awaiting the next purchase, blocks approval. Keep
  funding the longer native term until the [replacement or closure is
  verified](CONNECT_BILLING.md#scheduled-store-changes).
  Renewals may be due immediately when a verified renewal date is missing or
  overdue.
- An unresolved checkout may still require a first paid term plus a renewal
  term. Use the checkout cadence for the first term, up to 33 days for monthly
  or 368 days for annual, and the longest permitted cadence for its renewal.
  Use the later of lease expiry and the end of the next 24 hours as the
  planning start. An approval can arrive before the next daily review.
  The same two-term bound applies to available sales through the reviewed
  checkout deadline. Fund possible late native approvals while the provider
  can still charge and no paid term has been verified, even if a pending
  status has changed. Count possible new sales as native because the checkout
  cap is shared across channels. The total required cash includes at least the
  full required late provision even when less has been allocated.
- `overdueAuthorizations` counts expired unresolved leases. A canceled
  store sheet or an ambiguous Stripe response keeps the household locked
  against a competing purchase. The place stays spent. A current funded
  review can carry an unpaid authorization while other households buy.
  A missing review, mismatched payer, conflicting paid evidence or unresolved
  departure still pauses sales. Never release a checkout solely because it
  expired, a device reported cancellation or no payment was found. Review
  each provider until it confirms the outcome.
- The owner ledger must show household funding through the modeled terms plus
  lead time. Each relevant household needs a current usable provider window.
  Pay particular attention to `nextProviderWindowClose`. Fund the longer
  contractual runway separately because an operational window is only recorded
  once the previous window reaches its verified cutoff. Review each rollover
  with the inventory and carried charges before recording the next window.
- The current paid window must satisfy the same lifetime dispatch funding
  check that admits a Plaid Link or exchange. Unresolved grandfathered
  exchanges also need room in both their household's allowance and the
  shared lifetime budget. Existing carried seats can stay funded after all
  dispatch credits are used when no new dispatch or exchange is owed.
  The balance ledger must reconcile and leave room for both funded attempts
  for each paid household. Attempts already charged in the current UTC month
  count once, including unsettled attempts and non-Connect usage.
- `requiredRunwayThrough` is the conservative aggregate funding date.
  `nextCheckBy` is the earliest possible collection, paid/grace expiry or
  provider rollover less the operator lead time, clamped to the snapshot time
  if action is due.
  If there are provider liabilities after all subscriptions end, the review
  still budgets cleanup and disposal during the lead time.

Use the same provider inventory, cost categories and assumptions as the
[first-sale budget](CONNECT_STRATEGY.md#reproduce-and-release) and reconciled
[closed-month actuals](PRICING_ACTUALS.md). Opening prices both a Link and
exchange as possible charges until reconciliation. Carry the same exposure
into renewal for late approvals, replacement logins and unresolved calls.
Apply actual free and paid service costs to their own cohorts, and include
the higher bound where current rates, invoice timing or live limits have
changed. A closed-month cash draw describes past payouts and does not cover
the coming obligations by itself.

## If coverage is short

Keep new sales paused using the product's Stripe, Apple and Google sales
switches and household checkout policies. Identify the next possible
collection and provider cutoff from the private ledger and close the funding
gap or agree a wind-down with the billing owner. Carry forward all sold
coverage, provider minimums, pending checkout and approval exposure,
benefits due, possible refunds and unpaid bills until verified settlement.
Continue existing paid service and payment management while reconciling.

- **Stripe:** Verify the exact subscription and latest invoice before
  arranging renewal stop at the end of the paid period through the billing
  owner or approved Stripe workflow. Confirm the effective stop with Stripe.
  Reconcile any open Checkout Session separately and verify that it cannot
  complete before releasing its commitment. Use the existing departure
  process for detached payers with verified operator evidence.
- **Apple:** Direct subscribers to Apple subscription management to cancel
  renewal. Verify the renewal and paid-through state in Apple evidence.
  Coordinate catalog availability, customer notice and any refund path with
  App Store Connect and Apple support. Keep budgeting open and pending
  subscriptions until Apple confirms the outcome.
- **Google Play:** Direct subscribers to Play subscription management. Where
  an authorized operator needs to stop renewal, use the supported Play
  cancellation flow for the exact purchase while preserving the paid period.
  Verify the effective stop and reconcile pending or delayed approvals in
  Play before releasing the provision.
- **Plaid:** Continue carrying every potentially billed Item until provider
  removal is confirmed. Use the existing retirement review after paid time
  ends and keep the household's imported ledger and free workflows available.
  [Connect Plaid retirement](CONNECT_PLAID_RETIREMENT.md)

Re-run the review using a fresh snapshot and verified storefront evidence
after each intervention. If a provider cannot confirm closure or an already
sold term remains outstanding, retain its funding and continue monitoring.
