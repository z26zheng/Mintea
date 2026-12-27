[Roadmap index](../PRODUCT_ROADMAP.md) · [Connect billing](../CONNECT_BILLING.md) · [Pricing and release criteria](P14-pricing.md) · [Subscription experience](P13-subscription-experience.md)

# P12 — Subscription infrastructure

**December 27, 2026 decision. Keep purchases off.** The release candidate
implements gated Stripe hosted checkout on the web and App Store and Google
Play purchases through RevenueCat. Public enrollment stays closed while
the [paid release criteria](P14-pricing.md#release-criteria) and
[store submission checks](../STORE_SUBMISSION.md#connect-paid-review) remain
open. Apply the funded free-launch review to the free release. The free
tier has no trial or required payment card. Live bureau reports, staffed
cancellation and negotiation, and automated money movement have separate
release decisions.

## P12.1 — The entitlement boundary

One verified purchase covers the household. It governs purchased bank
automation. Membership and account visibility still determine who can see
records. Manual accounts and activity, statement imports, rules, reporting,
planning, family sharing, self-service tools and data controls continue
throughout the billing lifecycle.

The [U.S. launch candidate](../CONNECT_STRATEGY.md) is $4.99 monthly or
$49.99 annually per household before applicable tax. The offer
`connect-us-499-4999-2-logins-1-check-v1` covers two eligible bank logins
and one completed current balance check with up to two provider attempts
per UTC month. Login capacity includes separate concurrent and billed
limits. The bank provider's window resets billed login capacity, and the
UTC calendar month resets the balance check allowance.

The server binds the payer, household, purchase source, product and term
to the original checkout or verified restore. It resolves coverage and
remaining allowances before paid provider work. Active coverage or an
unresolved checkout blocks competing checkout across channels. Verified
lifecycle events update the original purchase. A provider return, app
receipt or SDK callback prompts verification.

## P12.2 — In-app purchase on both platforms

iOS uses the App Store with StoreKit 2. Android uses Google Play Billing.
The RevenueCat SDK opens the store purchase flow and identifies the
purchaser with a pseudonymous billing identifier. The server verifies
product, store, environment and subscription state through RevenueCat.
Keep store sandbox evidence in isolated testing. The production verifier
requires production evidence.

| Platform | Review and test before a paid pilot |
|---|---|
| iOS | Verify `com.mintea.app.connect.monthly` and `com.mintea.app.connect.annual`, subscription group, U.S. availability, agreements, disclosures and the signed purchase sheet. Exercise purchase, interruption, restore, renewal, cancellation, grace, refund and revocation with isolated test services. Open Apple subscription management from the app. |
| Android | Verify subscription `mintea_connect`, its `monthly` and `annual` base plans, U.S. availability, disclosures and Billing Library requirements. Exercise completed and pending purchases, interruption, restore, renewal, cancellation, grace and revocation on a Play-signed test install with isolated test services. Open Google Play subscription management from the app. |
| Both | Confirm verified coverage on both apps and web, with purchase details and channel-specific controls limited to the payer. Record the exact builds and backend. Repeat verification of enrollment off for the free release. |

Confirm publisher agreements, commission and fees, taxes, localized
disclosures and platform rules for each intended channel. Follow the
[store submission guide](../STORE_SUBMISSION.md#connect-paid-review).

## P12.3 — Web billing

Mintea's publisher sells the web plan through Stripe hosted checkout
on the approved Mintea web origin. Stripe collects payment, billing and
US shipping addresses, calculates applicable tax and provides the billing
portal.
The server checks the approved USD price and interval before offering
checkout and verifies the exact paid checkout or subscription before
granting coverage. The payer can resume an eligible open checkout or
check plan status after an interrupted return. Verify the full charge,
tax, renewal, receipt, portal and authenticated lifecycle events with
the intended Stripe configuration before accepting payment.

## P12.4 — Lifecycle mechanics

Cancellation preserves verified paid time. Past-due coverage lasts through
verified grace. Refund or revocation can end coverage earlier. When coverage
ends, Connect automation stops and the household retains its Free tools and
saved history. A [scheduled store change](../CONNECT_BILLING.md#scheduled-store-changes)
keeps the original payer and checkout. Include that obligation in renewal
funding until the new term or closure is verified. Rehearse both storefronts,
including a switch after the old subscription ID closes, a missed callback,
a mismatched predecessor and a reversed Apple refund.
Tracked paid Plaid Items can still incur charges. Retire them
after confirmed provider closure and scope checks. Verified removal converts
kept accounts to manual records. Review earlier pilot and legacy Items
separately. [Paid Plaid Item retirement](../CONNECT_PLAID_RETIREMENT.md)

When the payer leaves or deletes their Mintea account, the household loses
that purchase's coverage. Billing cleanup is recorded for reconciliation.
For a web purchase, confirm closure of the exact Stripe checkout or
subscription. For a native purchase, the payer manages their subscription
with the originating store. Mintea keeps the account deletion and departure
paths available while billing closure is reconciled. Existing ownership and
bank cleanup checks still apply. Review competing subscriptions before a
household merge and preserve each purchase's original binding.

## Acceptance tests

- With purchases off, exercise new and returning free households on web,
  iOS and Android. Verify account creation without a card or bank login,
  free tools, support, account controls and export.
- Race two checkout attempts. Interrupt the reply, replay authenticated
  events in reverse order and restore on another device. Verify a single
  entitlement and reject evidence for another household, a mismatched
  product or a test purchase in production.
- Test simultaneous and provider-window billed login limits and UTC
  household and service balance limits. Cover concurrent links, charged
  replacement, same-login repair, uncertain replies and separate resets.
  Check the cached balance fallback and disconnection.
- Test cancellation, grace expiry, refund, revocation, payer departure and
  account deletion. Verify the cutoffs, source-specific actions, exact Stripe
  closure or operator review, and paid Plaid Item reconciliation. Confirm
  Free history remains accessible to eligible household members and
  signed-out support remains reachable.

## Sequencing

Local tests with fictional provider responses cover billing transitions
against a disposable database. Check the exact signed clients and provider
configurations before a paid pilot. The candidate source and local tests
cannot establish live payment, storefront approval or deployed readiness.
Before expansion, require the combined forecast and two closed months for
the same offer. Changes to the offer restart that evidence window.
[Connect billing](../CONNECT_BILLING.md) · [Paid release criteria](P14-pricing.md#release-criteria)
