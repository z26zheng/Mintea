[Roadmap index](../PRODUCT_ROADMAP.md) · [Pricing and release criteria](P14-pricing.md) · [Subscription experience](P13-subscription-experience.md)

# P12 — Subscription infrastructure

**December 27, 2026 decision. Keep purchases off.** P14 defines the free
product, proposed Connect offer and release criteria. Use the funded
free-launch review for the free release. Connect remains an optional
household proposal. The permanent free tier is how people try Mintea.
Keep live bureau reports, staffed cancellation and negotiation, and
automated money movement outside Connect.

## P12.1 — The entitlement boundary

Keep one subscription per household with no per-person fees. A verified
entitlement governs purchased bank automation only. Existing membership
and account visibility determine who can see data. Manual accounts and
activity, statement imports, rules, reporting, planning, family sharing,
self-service tools and data controls remain available in every billing
state.

Record the billing owner, purchase source, store product and offer
version, verified status, renewal terms, and paid or grace period end.
Bind the exact purchased allowance to the verified product and preserve
those terms through renewal, restore and approved household changes.
The two proposed US offers cost $4.99 monthly or $49.99 annually and cover
different numbers of logins. Keep the offers distinct in the server record
and in financial reporting. P14 tests two logins first under its example
costs. Choose the allowance using current rates and demand evidence.

Resolve household entitlement and remaining allowances on the server
before billable work. Map each verified store purchase to one authorized
household. Prevent a second checkout when coverage already exists or an
earlier attempt is unresolved, including across stores.

## P12.2 — In-app purchase on both platforms

The proposed paid pilot uses StoreKit and Google Play Billing. RevenueCat
is an option for receipt verification and lifecycle events. Compare its
fees and operating costs with direct store integration under P14. Use the
current platform requirements for each intended region. Keep the free
release purchase-free and keep trials and external checkout links out of
the pilot.

Verify purchase evidence and authenticate provider events according to the
chosen integration. Reconcile with the store on renewal, interrupted
checkout, restore, refund and revocation. Make replays and retries
idempotent and use current verified state for late or out-of-order events.
Keep test entitlements and store sandbox purchases outside production
entitlement and provider access.

| Platform | Review and test before a paid pilot |
|---|---|
| iOS | In App Store Connect, check product IDs, subscription group, terms, localization and territories. Exercise purchase, restore, interrupted confirmation, renewal and refund or revocation on a signed build with StoreKit sandbox. Open Apple’s subscription management and purchase history from the app. |
| Android | In Play Console, check the subscription and monthly and annual base plans, territories, localized terms and current Billing Library requirements. Install the signed internal-track build with a license test account. Exercise pending and completed purchases, renewal, interruption, cancellation, restore and revocation. Open Play’s subscription management and order history from the app. |
| Web | Confirm the same household can see verified store coverage and find billing management for its purchase source. Verify that the free site and current release have no checkout or paid gate. |

Check the publisher, console agreements, actual commissions and localized
price and renewal disclosures before enabling products. Follow the
[store submission guide](../STORE_SUBMISSION.md) for the signed release.

## P12.3 — Web billing, deferred

Web shows verified store coverage. Evaluate a separate web checkout under
its own channel economics, seller, tax, invoice, support and platform
review. A future payment provider can feed the same household entitlement
model.

## P12.4 — Lifecycle mechanics

Honor verified paid time after cancellation and any grace period reported
by the store. Apply a verified refund or revocation at its effective time.
At lapse, end purchased automation and preserve the free product and its
history. Preserve earlier connections during the pilot, review them with
their owners and budget for them separately. Obtain any needed authority
before ending a connection, verify provider-side removal and retain a
retry path. Pausing sync alone can leave billable connections open.

Keep the store subscription with its payer's store account. Coordinate
payer departure, account deletion and merges with the existing Family
and deletion reviews. Resolve competing active subscriptions with the
payers and their stores before combining coverage. Explain the effect of
each action before confirmation. Avoid automatic rebinding, credit or
renewal assumptions.

## Acceptance tests

- With purchases off, exercise new and returning free households on web,
  iOS and Android, with no bank login or payment method. Confirm free work,
  support, account controls and export remain reachable.
- Race two members attempting to subscribe. Drop a checkout reply and
  replay authenticated events in reverse order. Reopen or restore from
  another device. Verify the same household receives one entitlement
  and events for another household, a test product or an unverified
  purchase grant nothing. Keep private account visibility unchanged.
- For the chosen offer, test simultaneous and provider-month billed login
  limits and the household and service live-request caps. Cover concurrent
  links, a charged replacement, a repair of the same login, an uncertain
  reply, and overlap between the provider month and UTC call reset. Confirm
  fallback to cached balances and access to disconnect and retry.
- Simulate cancellation, verified grace ending and refund or revocation.
  Verify the cutoffs, remote removal and retry where authorized. Exercise
  payer departure and deletion with an active subscription. Reconcile
  billed Items and confirm the free tier and signed-out support paths
  remain accessible.

## Sequencing

Before a paid pilot, apply [P14’s release criteria](P14-pricing.md#release-criteria)
to the exact proposed offer. Verify purchase, disclosure and recovery on
the intended channels. Before wider rollout, require the combined forecast
and two closed months for the same offer. Changes to the offer restart
that evidence window.
