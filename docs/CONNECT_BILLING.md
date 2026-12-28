# Connect billing and operations

**Release decision · Hold sales.** Mintea Free needs no card. The proposed
US price is **$4.99 monthly or $49.99 annually per household**, before tax.
The offer `connect-us-499-4999-2-logins-1-check-v1` covers two eligible US
bank logins per provider month, incremental updates, cached balances and
one saved current balance check on a selected bank per UTC month. A
household has at most two confirmed provider attempts to get that check.
A failed attempt can cost Mintea money. There are no overages.

Use the [economic review](CONNECT_STRATEGY.md), [release criteria](roadmap/P14-pricing.md#release-criteria),
[store checks](STORE_SUBMISSION.md#connect-paid-review) and [deployment procedure](RELEASE.md)
together. Local rehearsals use fictional people and payment responses.
They do not demonstrate authorization to sell or successful store settlement.

## Prepare the deployment with sales off

1. Confirm the publisher, US market, commercial hosting, provider agreements,
   support coverage, privacy, terms, refunds, tax and payout accounts. Verify
   the exact production bank products, signed Link results, billable starts,
   removal process, affected institutions and [inventory](BANK_COST_RECONCILIATION.md).
   Record approvals privately. Keep the free service funded independently.
2. Apply the ordered migrations through at least `20261228062000` on the
   intended release. The store retirement check follows the credit login
   migration `20261228061000`. Deploy the complete matching worker set, including
   `connect-billing`, `connect-billing-webhook` and `connect-balance`. Verify
   the backend revision, schema, authenticated reads and rejection of
   unauthorized calls. A webhook needs the provider's authentication.
   A customer API needs the current Mintea session and household.
3. Start with the flags in [the server example](../supabase/.env.example)
   off. Use separate server secrets for each system. Keep them out of app
   bundles, Git, analytics, screenshots, URLs and operator reports. Use
   restricted credentials where supported. Test key rotation and webhook
   redelivery before admitting purchases.
4. Build the reviewed clients from [the public settings](../apps/mintea/.env.example).
   Set `EXPO_PUBLIC_MINTEA_CONNECT=true` in the custom site's Vercel project
   under **Settings → Environment Variables → Production**, then rebuild.
   For reviewed native store releases, set it separately in the EAS
   `production` environment. Vercel preview and development demo exports
   clear this setting. The Connect interface is off by default. Leave it on
   after the first sale for plan status, recovery and management while the
   server sales switches stay off during a pause. The native RevenueCat
   public SDK key is for purchases and restores in the original store. Web
   builds and native plan status for purchases made on another platform need
   no SDK key. Inspect the web return path, both signed packages, support links
   and sign-out on the intended builds. Verify Free with no purchase settings.

## Web checkout

Use a dedicated Stripe account configuration and the approved web origin
[https://mintea-ai.app](https://mintea-ai.app). Stripe returns to
`/settings?section=profile&task=household-plan` for payment, cancellation
and portal exit. The return URL cannot grant access.

If the checkout creation reply was lost, a plan check searches only the
original one-hour issuance window. It reads up to five pages of 100
sessions and fetches the one exact match again. A duplicate, missing page,
broken cursor or unfinished search keeps the reservation open. Check the
merchant records privately before resolving that hold. A retry of the
original creation uses the same checkout ID and Stripe idempotency key.
During a sales pause, verification remains available and new handoffs stop.

| Setting | Required evidence |
|---|---|
| `MINTEA_STRIPE_SECRET_KEY` | Live server key. Verify read access to the catalog, portal configuration, sessions, subscriptions, invoices, payments, charges, refunds, disputes and Payment Method Configurations. Verify creation of Checkout and portal sessions. Use separate restricted operator access for expiring sessions and cancelling departed payers' subscriptions. |
| `MINTEA_STRIPE_MONTHLY_PRICE`, `MINTEA_STRIPE_ANNUAL_PRICE` | Two distinct active, fixed, recurring USD prices at 499 cents per month and 4,999 cents per year. Set `tax_behavior=exclusive` explicitly on each. Create a replacement for an incompatible price. One unit, no trial, adjustable quantity, promotion or adaptive pricing. |
| `MINTEA_STRIPE_PORTAL_CONFIGURATION` | Active dedicated portal. Disable standalone login and plan updates. Enable cancellation at the end of the paid period with no proration. Enable invoice history and payment updates. Use an explicit live, active merchant `pmc_` configuration with only cards enabled. Verify support and the separate cancellation path if payment settings change. |
| `MINTEA_STRIPE_WEBHOOK_SECRET` | Signing secret for the exact live endpoint. Deliver the original body and Stripe signature directly. Keep clocks synchronized. Do not add an Authorization header to Stripe requests. |

Use hosted subscription checkout with cards, automatic tax, billing address
and US shipping address collection. The US shipping address determines
eligibility. Billing can be in a different country. Verify that each
captured payment equals its base price plus tax, including renewals.
Verify registration and remittance with
the publisher. Check tax previews, receipt and cancellation disclosures,
including why Stripe requests both addresses. Test the approved
`checkout.stripe.com` and `billing.stripe.com` destinations.

Route these account events to the project's
`/functions/v1/connect-billing-webhook` using the API contract reviewed in
[the adapter](../supabase/functions/connect-billing/stripe.ts).

- `checkout.session.completed`, `checkout.session.expired`,
  `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- `customer.subscription.created`, `customer.subscription.updated`,
  `customer.subscription.deleted`, `customer.subscription.paused`,
  `customer.subscription.resumed`
- `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`,
  `invoice.voided`, `invoice.marked_uncollectible`
- `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.refund.updated`,
  `charge.dispute.created`, `charge.dispute.closed`

## App Store and Google Play

Configure one RevenueCat project, one app per store and one subscription
group or subscription with the following US base products. Match each
store price to the web price. Verify purchase eligibility, approval status
and subscription management on signed test installs.

| Client | Monthly | Annual | Public SDK key |
|---|---|---|---|
| iOS | `com.mintea.app.connect.monthly` | `com.mintea.app.connect.annual` | `EXPO_PUBLIC_REVENUECAT_IOS_KEY` |
| Android | `mintea_connect:monthly` | `mintea_connect:annual` | `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` |

- Configure `MINTEA_RC_PROJECT`, `MINTEA_RC_APPLE_APP`,
  `MINTEA_RC_GOOGLE_APP` and each
  `MINTEA_RC_{APPLE,GOOGLE}_{MONTHLY,ANNUAL}_PRODUCT` with **RevenueCat**
  project, app and product IDs. The store identifiers above are distinct.
  Set `MINTEA_RC_READ_KEY` for API v2 customer subscriptions and
  subscription transactions. Confirm rate limits and transaction fields.
- Configure the Apple and Play server notifications in RevenueCat. Deliver
  production lifecycle notifications for both apps to the same webhook
  path as Stripe, with `Authorization: Bearer <secret>` and no Stripe
  signature. Use a separate random `MINTEA_RC_WEBHOOK_SECRET` of 32–256
  printable non-space ASCII characters. Confirm delivery and freshness.
- Keep purchase ownership with the original pseudonymous Mintea purchaser.
  Disable receipt transfers, store family sharing, trials and discounted
  offers. Test both monthly-to-annual and annual-to-monthly changes,
  including [scheduled store changes](#scheduled-store-changes).
  If the store can issue overlapping, prorated or unrelated replacement
  subscriptions, hold that channel until supported. Test a late approval,
  account switch, restore, grace, pending payment, cancellation, refund and
  Apple refund reversal.
- Verify the actual store, product, environment, term, country, ownership
  and USD transaction amount from the provider. RevenueCat's billing country
  can be missing. Reject an explicit non-US country. Require independently
  verified US-only app and product distribution even when the field is absent.
  A webhook or SDK reply is
  a signal to check. An alias, test transaction or store transfer cannot be
  used to claim another household's subscription.

An expired subscription does not clear the household for another purchase
if a different matching subscription is pending, paused or retrying. Check
all outstanding orders with that store. A duplicate transaction or a newer
purchase in the transaction history can indicate an inconsistent provider
read. Retry verification after the records agree. Do not retry payment.

### Scheduled store changes

Show the payer the verified current term and paid-through date. A store
can have a different next term, a pause or a price awaiting consent.
Direct the payer to Apple or Google Play to check renewal details. Never
quote the old term as the next store charge or infer cancellation from an
ambiguous store state. For Stripe, check the plan price and the confirmed
cancellation date separately. Other household members see coverage
without the payment source, payer or price.

A new period on the same store subscription must be full price and
non-overlapping. A different RevenueCat subscription ID requires a previously
verified schedule, the same storefront, app, purchaser and membership,
the exact change of cadence at the old period boundary and one unambiguous
predecessor. Verify both periods and check for any overlap with grace.
Mintea keeps the original checkout, retires the old subscription identifier
and waits for the store before allowing another purchase or retiring a bank.

When the replacement ends, RevenueCat may still list an expired
`will_change_product` predecessor. The billing worker checks every such
identifier against Mintea's recorded retirements for the same original
checkout, payer, app, store and current subscription. The service-only
`connect_store_retirements_confirmed` read cannot close a subscription.
An unrecorded switch, overlap or pending charge keeps the hold in place.
Retry the provider check after reconciling any missing transition. Never
close a purchase based solely on consecutive dates.

Check plan status to retry a missed successor notification. Escalate
unobserved, same-cadence replacement, prorated or ambiguous changes for
provider reconciliation. A closed predecessor alone leaves the funding hold
in place. Once the boundary has passed, the billing owner may clear an
attached hold with
`mintea_billing.resolve_reviewed_store_transition(p_checkout, p_cadence, p_boundary, p_review_digest)`
only after confirming that the scheduled replacement cannot charge or renew.
Use the exact prior checkout, scheduled cadence, prior period end and private
evidence digest. Verify the result and repeat the renewal review. Detached
purchases use the [departure queue](#approve-the-first-cohort).

For an Apple `REFUND_REVERSED` notice, verify a later authenticated event
for the identical refunded transaction and a fresh, current paid term.
Reconcile missing original evidence or any competing purchase before
changing coverage. Preserve the original refund on stale or ambiguous signals.

## Reconcile collections and payouts

**All three channels remain closed.** The local rehearsals exercise
Mintea's code with fictional provider responses. No provider sandbox,
signed purchase or live deposit is established by those tests. Each
channel needs its own evidence.

Include the [required notice review](FINANCIAL_NOTICES.md#connect-receipt-reconciliation)
for every seller. Run `--check-with-notices` to compare the original payer,
payment, sale or refund entry and single delivery receipt. A balanced
payout alone leaves customer communication unverified.

| Channel | Before commissioning | Before inviting paying households |
|---|---|---|
| Web | Verify Stripe merchant and payout eligibility, tax registration, both prices, card-only checkout and cancellation portal. Rehearse signed notifications, support, renewal, lapse, refund and dispute recovery in a separate test environment. | Match captured cards to paid invoices, balance transactions, fees, refunds, tax liability and the bank payout. Confirm the live endpoint and management path. |
| iOS | Verify publisher enrollment, paid agreements, banking, tax forms, approved products and RevenueCat mapping. On a signed build test Ask to Buy, Restore, store management, refunds and reversals. | Match Apple order receipts and renewed terms to App Store financial reports, commission, withholding, adjustments and deposits. Verify production notifications. |
| Android | Verify organization review, payments profile, banking, tax forms, subscriptions, base plans and RevenueCat mapping. Test pending approvals, Restore, grace, pause and refund on a signed Play build. | Match Play orders and renewals to earnings, reversals, service fees, taxes and payouts received. Verify production notifications. |

Keep receipts, approved operator sign-off and the mapping between real
references and anonymous numbers in restricted storage. A provider
dashboard or RevenueCat entitlement alone cannot prove cash was received.
Verify a complete sample for **one channel, one merchant and one evidence
stage** at a time. Use Node 22 outside shared folders and CI. The example
contains synthetic values only and intentionally returns a hold.

```sh
node --experimental-strip-types scripts/connect-settlement.mjs --example
node --experimental-strip-types scripts/connect-settlement.mjs --check < private-sample.json
```

1. Set `channel` to `stripe`, `apple` or `google`, `currency` to `USD`, and
   `stage` to `fixture`, `sandbox`, `signed-test` or `live` from the original
   evidence. Use an inclusive UTC `asOf` date. Copy the independent counts
   of sales, successful refunds and payouts from the provider statement.
   Include each complete related batch, even for a later refund.
2. Use positive local integer references for every invoice or store order,
   charge, balance entry and payout. Use a consistent mapping across files.
   Never supply raw identifiers, account details or free text. Match each
   verified Mintea paid term to its original invoice or receipt. Record its
   cadence, base price, tax charged and cumulative successful refunds in
   `invoices`. A renewal has its own invoice and charge.
3. Copy each provider sale and refund to `entries` in whole USD cents.
   Use positive gross amounts including tax. For each refund, record the
   original charge and a unique `adjustment` alias for the seller's exact
   successful refund. Copy `customerTaxCents` from the seller refund record.
   It includes all customer tax returned, including any share funded by
   the merchant. Use zero when the source confirms no tax was refunded.
   Use null while either seller fact is unverified. Older sample rows
   without these fields also hold until the evidence is supplied.
   Fees are costs, with negative values for fee credits. `withheldTaxCents`
   is tax retained by the provider on a sale or returned from that
   withholding on a refund, expressed as a positive amount or zero. Tax
   retained by Mintea for later remittance stays in cash. Compare signed
   net proceeds with gross less withheld tax, reversing that difference
   on refunds, then subtracting fees.
4. Independently copy each payout's sales gross, refunds, signed fees,
   signed net tax withheld and net proceeds into `payouts`. Enter the
   corresponding signed bank posting in `deposits`. Assign a separate
   `posting` number per bank statement entry, independently of payout IDs.
   A refund with residual withholding exceeding the unrefunded amount
   needs separate tax review. Use UTC dates. This
   check supports exact identification of one posting per payout. Hold
   unallocated store aggregates, disputes, reserves, currency conversions,
   batched deposits without a verified split and other adjustments for
   separate review. Never invent order links to balance a report.

Exit 2 indicates invalid input. Exit 1 lists missing evidence or discrepancies.
Exit 0 means the supplied live sample matches arithmetically. Review any
`untested` scenarios separately, including an absent cadence or refund.
The tool cannot authenticate documents, detect an omitted batch when the
independent counts are also wrong, certify tax compliance or enable sales.
Keep commissioning separately authorized. Never create a charge just to
make this check pass. Keep the [renewal funding review](CONNECT_RENEWALS.md)
and [closed-month accounting](PRICING_ACTUALS.md) separate.

## Approve the first cohort

Use a private owner console and reviewed inputs outside the checkout. Each
step depends on a successful previous step. Never paste customer identifiers,
provider invoices or real rate cards into a PR. Keep a dated record of the
release, reviewers, gates, evidence references and the decision.

1. Run the [free rollout checks](roadmap/P14-pricing.md#fund-the-free-launch)
   and `node scripts/pricing.mjs --check-connect < private-scenario.json`.
   Model both attempts, provider minimums, early invoices, lost replies,
   actual channel costs, payout timing, support, acquisition and the worst
   opening month. The fictional example intentionally fails.
2. With all sales off, identify only consenting production pilot households.
   Review each [bank window and pilot limit](PLAID_PILOT_BUDGET.md).
   Fund both Link and exchange for every possible slot, ongoing bank service,
   the household and service balance limits and all overlapping UTC months.
   Before opting in a household with an existing connection, reconcile its
   current Production Items and outstanding Link or exchange work. Enable its
   bank policy and record the active provider window with the verified carried
   slots. Include the entire pre-payment transition in the funded legacy work.
   In the private owner schema, insert `mintea_billing.policy` with
   `checkout_enabled=false` and the verified `funded_through` date. For a
   household with existing active Items, include `legacy_automation_through`
   at opt-in. Choose an approved cutoff within the funded provider window
   that covers the expected first settlement. Leave it unset for households
   without existing connections. Confirm the captured Items match the reviewed
   inventory. The opt-in requires funded carried capacity for existing Items.
   Through that cutoff, existing Items on their original memberships can keep
   syncing transactions and cached balances. New Links and current-balance
   checks require paid access. The first verified paid coverage permanently
   ends the temporary authorization. Check unresolved payments before the
   cutoff and contact affected households if their bank sync will pause.
3. Generate `node scripts/pricing.mjs --sql-connect-snapshot`. Run it
   read-only on the intended deployment. Save `connect_budget_snapshot` in
   the shape from `node scripts/pricing.mjs --example-connect-budget`.
   Independently verify `expectedRelease` as the migration version, an
   `@` and the deployed commit. Supply the approved scenario, opening
   exposure, evidence, service limits, sales deadline and six all-in
   channel and cadence fee bounds. Include fixed per-charge costs as a
   percentage at that price. Use the highest service, support and acquisition
   costs among available channels for the shared inputs. Avoid double-counting
   shared deductions. Include the [itemized operating worksheet](OPERATING_COSTS.md),
   references for `approval.sources.operations` and `approval.sources.loadTest`,
   and the additional amounts in `plan.otherMonthlyUsd` and `plan.otherUnpaidUsd`.
   The opening check reprices shared usage at the approved checkout limit
   plus the modeled legacy Items that may still generate sync traffic,
   capped at the total household count.
4. Allow at least 60 minutes per new checkout and the modeled paid days
   before the earliest provider cutoff. Use a fresh schema 3 snapshot.
   Set `plan.billableUtcBuckets` to at least the snapshot's
   `state.openingUtcBuckets`, the largest number of UTC months intersecting
   any reviewed opening window. A cutoff exactly at the start of a UTC month
   excludes that month. Add any further overlap verified on the provider
   invoice and cover the extra attempts in `scenario.extraCalls`. Fund at
   least 368 full days after the latest allowed checkout expiry. Review
   subsequent windows at their actual billing dates and rates. The daily
   review also includes a potential renewal and the operator's lead time.
   Reserve a separate `lateApprovalReserveUsd` **within** verified cash
   for a full-cohort opening invoice with zero earnings. The remainder must
   cover the normal opening and payout delay. Use `approved-private-evidence` only
   after independent approval with dated source references.
5. Within 15 minutes of capture and in the same UTC month, check
   `node scripts/pricing.mjs --report-connect-budget < private-budget.json`.
   It reports the late approval provision and projected payer count without
   replacements. The `unfunded_monthly_runoff` and `unfunded_annual_runoff`
   holds require a new plan or stronger evidence before opening.
   Generate the current v6 approval digest with
   `node scripts/pricing.mjs --id-connect-budget < private-budget.json`.
   Earlier digests are invalid.
   Review the resulting digest against the approved input. Use
   `node scripts/pricing.mjs --sql-connect-budget APPROVED_DIGEST < private-budget.json`.
   Inspect and rehearse the generated transaction. It rolls back by default.
   Only an approved operator may commit it in the verified project before
   expiry. The transaction rechecks inventory under lock and binds the
   initial cap to the reviewed households and provider windows. Keep the
   original private input for the daily review. If the transaction fails,
   review a new snapshot. Never reset issued places to admit more.
6. Keep all three server sales switches off. Set `MINTEA_CONNECT_COST_MODEL`
   to the approved digest. Enable checkout policies only for the reviewed
   cohort, then run the [renewal funding review](CONNECT_RENEWALS.md).
   Confirm `potentialNewCheckouts` includes the intended opening capacity.
   A snapshot captured before enabling household policies will miss it.
   [Record the passing daily review](CONNECT_RENEWALS.md#record-the-daily-review-for-new-sales).
   Complete the other two operational checks below and verify funding through
   every possible term. The initial budget writer cannot extend an existing
   program. Expansion requires [two reconciled months](PRICING_ACTUALS.md)
   and a separately approved change to the cap and coverage.
7. Only after the eligibility, deployment, payment and lifecycle checks
   pass, enable `MINTEA_PLAID_PAID_CONNECT_ENABLED=true` for the reviewed
   bank rollout. Set only the commissioned `MINTEA_CONNECT_STRIPE_SALES`,
   `MINTEA_CONNECT_APPLE_SALES` or `MINTEA_CONNECT_GOOGLE_SALES` to
   `true`. Verify an unapproved household still cannot buy. Recheck the
   commercial evidence before 30 days or any earlier cutoff.

## Daily operations and incidents

Run the [renewal review](CONNECT_RENEWALS.md) before selling, daily and
before its reported next check. Include possible renewals and late native
approvals during a sales pause. Recheck after every change to pricing,
provider coverage, funding or enrollment. Reconcile store dashboards,
invoices, webhook failures and unresolved purchases with the private
ledger. Alert on missing deliveries, increased failures, ambiguous
charges, duplicate purchases, stale monitors, quota exhaustion and
expiring provider windows. Retain aggregate counts and restricted
references. Exclude card details, receipts, webhook bodies and credentials.

New sales require a [current renewal review](CONNECT_RENEWALS.md#record-the-daily-review-for-new-sales).
Both operational reviews below must also be current within 24 hours. A clean
read-only check alone does not renew either timestamp.

1. **Payer departures.** In the approved operator environment with the
   intended `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, run
   `deno run --allow-env --allow-net scripts/connect-departures.ts --check`.
   Exit 2 reports unresolved work and exit 1 an execution failure.
   `unsettled` counts expired checkouts needing separate intervention.
   Current, funded holds stay visible in the daily renewal report even
   when this queue is empty. If your review finds an empty queue, run
   `deno run --allow-env --allow-net scripts/connect-departures.ts --acknowledge`
   to record it. The command rechecks the queue and works when Stripe is
   unconfigured. Confirm that the reported counts are zero. If work remains,
   inspect the queue and confirm authority for closure. With a restricted
   Stripe operator key in `MINTEA_STRIPE_SECRET_KEY`, `--process` can expire
   or cancel up to ten exact departed Stripe purchases and records the check.
   An interrupted claim or uncertain result needs provider review. Keep
   account deletion available.
2. **Paid bank retirement.** Follow the [sweep and reconciliation procedure](CONNECT_PLAID_RETIREMENT.md).
   Confirm closure before authorizing remote removal. Verify the exact
   sweep and acknowledge its timestamp. Preserve manual history and
   account access. Track older Items independently.

| Symptom | Response |
|---|---|
| Payment page closed, missing response or duplicated event | Check plan status. Resume only the eligible original web checkout. Verify the authoritative store record and retry delivery, keeping a competing checkout blocked. An expired handoff does not establish cancellation. |
| Delayed store approval or restore | Reconcile the original subject, checkout, household and subscription. Use the originating store. Check for a still-pending authorization before any release. Never grant access from a screenshot. |
| Refund, dispute or billing retry | Re-read the exact payment and covered period. Preserve verified grace. A confirmed dispute win or a later valid paid term can restore eligible service. For Stripe, reconcile the exact charge and the complete refund list. Pending, failed and canceled refunds preserve paid time. Successful partial or full refunds end that charge’s coverage. Escalate any reversal of a previously confirmed refund to the billing owner. |
| Payer leaves or deletes their account | Confirm the originating provider's action. Direct native payers to their store to stop renewal. Review any remaining obligation with support. The owner-only `mintea_billing.resolve_reviewed_checkout` takes the exact checkout and a private review digest only after proving no remaining payment or renewal is possible. Never clear an open store purchase by age. |
| Bank service or funding fails | Pause enrollment immediately, preserve paid obligations, investigate provider access, disclose interruptions and arrange assistance or refunds as required. Keep imports, saved history, correction, export, revocation and deletion available. |
| Uncertain current balance request | Read its saved receipt first. Show the last saved date. A fresh attempt requires explicit confirmation and remaining capacity. Never automatically repeat a paid request. |

**Stop new sales** by setting the three server sales flags to false and
pausing household checkout policies. Existing hosted sessions and store
approvals can still complete. Continue verification, webhooks, billing
management, paid bank service, customer support, funding reviews and
removals. Keep all identifiers and credentials necessary for those
obligations. Roll back clients or workers only to a version that honors
the current ledger and access boundaries. Use a forward repair when a
previous release cannot safely read the ledger.

## Rehearsal and sign-off

Run the following with the [local ledger](../CONTRIBUTING.md) tools
configured. The integration cases use disposable PostgreSQL and PostgREST,
Deno workers and synthetic provider responses. The client controller opens
the same hosted checkout twice after double-tap protection and an explicit
resume. The fixture checks that both destinations are identical. Apple and
Play fixtures return a pending purchase, load the provider record through
Restore and verify access for two household members. No live store UI,
billing account, customer records or bank connection are involved.

```sh
deno test --no-lock --node-modules-dir=none supabase/functions
MINTEA_LOCAL_CONNECT_BILLING=1 node --experimental-strip-types scripts/test-local-connect-billing.mjs
MINTEA_LOCAL_CONNECT_BILLING_WORKERS=1 MINTEA_LOCAL_CONNECT_BALANCE_WORKER=1 \
  node --experimental-strip-types --test --test-concurrency=1 \
  tests/connectBillingLocal.test.mjs tests/connectBillingWebLocal.test.mjs \
  tests/connectDeparturesLocal.test.mjs tests/connectPlaidRetirementLocal.test.mjs \
  tests/connectBalanceLocal.test.mjs tests/paidPlaidConnectLocal.test.mjs \
  tests/paidPlaidAutomationLocal.test.mjs tests/connectStripeTermsLocal.test.mjs \
  tests/connectStoreTermsLocal.test.mjs
MINTEA_LOCAL_LEDGER_QA=1 node --experimental-strip-types --test \
  --test-name-pattern='competing PostgREST requests cannot reserve the same Connect seat' \
  tests/connectPilotSeats.test.mjs
```

Repeat with isolated provider test systems and approved signed builds.
Never enable sandbox evidence on the production verifier. Record an
end-to-end receipt, webhook, payment reconciliation, refund, renewal,
management, service expiry, separation and deletion rehearsal on every
channel. Verify two users on separate devices cannot spend a third bank
slot, receive a second check or reveal another payer's details. Check
recovery after lost replies, outages and late approval, plus the
[client state matrix](roadmap/P13-subscription-experience.md). Require
publisher approval for live commissioning and verify settlement and
support before inviting households. Keep any unverified channel closed.
