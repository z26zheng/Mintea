[Roadmap index](../PRODUCT_ROADMAP.md) · [Billing infrastructure](P12-subscriptions.md) · [Connect billing](../CONNECT_BILLING.md) · [Pricing proposal](P14-pricing.md)

# P13 — Subscription experience

**December 27, 2026 decision. Keep purchases off.** Open **Settings → Profile
→ Household plan** to see Mintea Free, import and manual account links, and
Connect availability. The free release has no Mintea checkout, trial or
required card. The settings surface also supports verified household coverage
and gated checkout. The [paid release criteria](P14-pricing.md#release-criteria)
apply before the first sale. Live bureau reports, staffed cancellation
and negotiation, and automated money movement are outside the offer.

## The state model

Household billing governs purchased bank automation. Separate logins and
account visibility govern access to records. The Free tools continue in
every billing state.

| State | What to show |
|---|---|
| Free | The $0 plan, manual accounts and activity, reviewed imports, rules, budgets, reporting, bills, goals, family sharing, self-service tools and exports. |
| Active | Verified household coverage and available balance checks. The payer can see the verified term and date plus the U.S. base plan price before tax. The billing provider confirms the actual next charge. |
| Cancelling | Access through the verified end date, the automation that will end and instructions for the payer to manage renewal with the originating provider. |
| Past due | The verified grace end date and the payer's provider recovery action. |
| Lapsed, refunded or revoked | Purchased updates ended. Saved history, manual updates, imports and exports remain available to eligible readers. |
| Checking purchase | An unresolved attempt or verification in progress. Offer a status check, eligible Stripe resume or native restore as appropriate. Checkout stays unavailable while the purchase is unresolved. |

## P13.1 — The offer

One Connect subscription covers the household. The U.S. candidate is $4.99
monthly or $49.99 annually before applicable tax. Annual saves $9.89
against twelve monthly payments. Show the full annual charge alongside the
monthly equivalent, plus the billing interval and automatic renewal before
purchase. The provider's checkout confirms the total charge and applicable
tax. The receipt or billing provider confirms the next charge and timing.

Connect includes two eligible U.S. bank logins. One login can include
several accounts. Before linking, show remaining concurrent and billed
login capacity. Explain at disconnection that a billed login can count
through the bank provider's window. Keep disconnect accessible and offer
same-login repair when available.

The household gets one completed current balance check for one selected
bank per UTC calendar month with up to two confirmed provider attempts.
Ordinary sync and same-login repair use cached balances. An uncertain
request can use an attempt. Check status before asking the user to confirm
a fresh attempt. A saved complete result uses the monthly benefit once.
When either limit is reached, show the last cached balance date and
continue ordinary sync. There are no overage charges.
[Launch bundle](../CONNECT_STRATEGY.md)

## P13.2 — Subscribing and recovering

Offer the current platform's checkout when the server confirms eligibility
and the exact offer is available. Web opens Stripe hosted checkout, iOS
opens the App Store purchase sheet and Android opens Google Play. Show the
charge, term, auto-renewal, terms and cancellation details before opening
checkout. Confirm coverage after provider verification. A lost reply or
pending payment calls for a status check. Resume an eligible Stripe checkout
or restore a native purchase through the originating store before a new
purchase attempt.

## P13.3 — Managing the subscription

Show verified coverage across web and both apps. The payer sees purchase
source, term and applicable controls. The other household members see
coverage and the shared benefit. Start management on the matching platform.
Web purchases open the Stripe billing portal, and native purchases open
the originating store's subscription management. Direct the payer to that
provider for payment details, renewal, receipts and refunds.

## P13.4 — Cancelling, lapsing and leaving

Show the verified coverage end date when known, the automation that will
end and the Free tools the household keeps. At lapse or revocation, stop
purchased bank automation and preserve saved records. Make disconnect,
recovery and export reachable.

Before payer departure or account deletion, explain the coverage cutoff and
how to manage the original purchase. Mintea requests Stripe closure for web
purchases and verifies the outcome separately. The payer cancels an App
Store or Google Play subscription with that store. Those subscriptions can
continue to bill after Mintea account deletion or app uninstall. Allow the
account and household actions to proceed under the existing ownership and
bank cleanup checks while billing reconciliation continues.

## P13.5 — Family and cross-platform continuity

Covered households have a single verified plan. Keep personal billing
details visible only to the payer and continue sharing records according to
each account's access settings. Review competing coverage before combining
households. Keep the payer's original subscription binding. After a move
to a new device or reinstallation, reconcile the existing purchase and use
native restore on its originating platform when applicable.

## Acceptance tests

- On web and the exact signed store builds, create a fictional free
  household without a bank login or payment method. Import a statement,
  add a manual entry, apply a rule, share selectively and export. Verify
  checkout and trial controls are absent when purchases are off.
- Compare both terms in Household plan with Stripe hosted checkout and the
  signed Apple and Play purchase sheets in isolated testing. Verify totals,
  tax, full annual renewal, billing dates, terms and cancellation links.
  Interrupt checkout and recover on the matching platform. Confirm the
  household sees verified coverage across platforms and other members see
  neither private billing details nor a second purchase prompt.
- Exhaust both allowances. Verify separate reset dates, same-login repair,
  cached balance fallback, file import and disconnection. Repeat after an
  uncertain reply.
- Cancel with paid time left, let verified grace expire, and repeat with a
  verified refund. Check the dates, provider links and Free tools. Exercise
  payer departure and deletion. Verify disclosure, access, ongoing native
  billing and Stripe reconciliation using the intended provider configuration.

Record signed-device checkout and lifecycle evidence separately from local
fictional-provider tests. Apply the [store submission checks](../STORE_SUBMISSION.md#connect-paid-review)
and [paid release criteria](P14-pricing.md#release-criteria) before enabling
or expanding Connect.
