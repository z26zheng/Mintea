[Roadmap index](../PRODUCT_ROADMAP.md) · [Billing infrastructure](P12-subscriptions.md) · [Pricing proposal](P14-pricing.md)

# P13 — Subscription experience

**December 27, 2026 decision. Keep purchases off.** The free release has
no checkout, card collection, trial or paid feature gates. P14 sets the
free features, proposed Connect terms and evidence required for a paid
pilot. Keep live bureau reports, staffed cancellation and negotiation,
and automated money movement outside the offer.

**Current free experience.** Open **Settings → Profile → Mintea Free** to
see included features, the free import route and third-party costs. Search
for “Mintea billing” or “Cancel my Mintea subscription” to see the same
answer. A search for “Cancel a subscription” still goes to bill support.
When purchases launch, replace the free-only label and answer together
with the household's verified coverage and source-specific controls.

## The state model

Household billing controls purchased bank automation. Separate logins
and existing account visibility continue to govern access to records.
The complete free tier remains available in every state.

| State | What to show |
|---|---|
| Free | Direct access to manual balances and activity, reviewed imports, rules, budgets, reporting, bills, goals, family sharing, self-service tools and exports. Explain the status of earlier connections where applicable. |
| Active | Verified coverage, billing owner, remaining allowances, and the next renewal date and amount. |
| Cancelling | Paid access through the verified end date, the automatic updates that will end and how to manage renewal with the store. |
| Past due | The store's recovery action and the end of any verified grace period. Free work continues. |
| Lapsed or refunded | When purchased updates stopped, date of the last cached balance, and direct access to file import, manual updates and exports. |
| Checking purchase | An unresolved purchase or store check in progress. Offer verification or restore and keep checkout unavailable while the outcome is unclear. |

## P13.1 — What paid buys, and the paywall

For a future approved pilot, show Free first. One optional Connect
subscription covers the household. The US proposal is $4.99 monthly or
$49.99 annually, a $9.89 annual saving against twelve monthly payments.
Show the full annual charge and renewal date alongside any monthly
equivalent. Use the store’s local currency, price and applicable tax
disclosure. Keep the free tier available for evaluation.

Describe the approved allowance, which may cover two or three bank
logins. One login can include several accounts. Before a link, show the
remaining concurrent and billed login allowances and how the new link
would count. Before disconnection, show the exact provider reset date and
explain that a billed login still counts until then. Keep disconnect
available and offer repair when the same login can be retained.

Show the selected banks and remaining allowance before a live balance
request. The first proposal includes one request per household per UTC
month. Let the user choose one bank. Under a two-request offer, tell the
user a refresh across two banks can use both. Ordinary sync and same-login
repair use cached balances without spending a live request. An uncertain
request can consume the allowance. When the allowance is exhausted, show
the last cached balance date and continue ordinary sync. There are no
overage charges.

## P13.2 — Subscribing

After server verification of household eligibility, show one checkout
path through the selected store. Put the charge, period, auto-renewal and
cancellation details beside the purchase action. Verify the purchase
before confirming coverage and showing the benefits to the household.
For a decline, pending payment, store account mismatch or lost reply,
give the relevant store or recovery action. Offer purchase verification
or restore before another attempt.

## P13.3 — Managing the subscription

Show the billing owner, store, purchased terms, verified status and
renewal or end date. Link to the appropriate store for payment details,
plan changes, purchase history, receipts and refunds. Show verified
timing and terms when the store offers a change. Web shows status and these
management links. Web checkout and invoicing remain deferred.

## P13.4 — Cancelling, lapsing and returning

Make store subscription management easy to reach from billing. Before
sending the payer there, show the verified end date when known, the
automation that will end, and the free tools they keep. Present the
same information to covered members. Preserve paid time or verified
grace. Give owners a clear account-level path to review provider removal
and retry it when authorized. Keep statement imports, edits and exports
working after lapse or refund.

In account deletion review, show any active store subscription, its
amount and where to manage it. Explain that the store can continue to
bill after Mintea account deletion. Keep the existing deletion path
available. Use store restore and reconcile existing coverage before
offering a deliberate new purchase.

## P13.5 — Family flows

Owners see the billing owner and coverage. Other members see their
household status and the benefits available to them. Keep purchase
controls out of already-covered households. Before a payer leaves or a
merge changes coverage, explain which subscription applies and which
store actions the payers need to take. Preserve account visibility,
history and free work for both households.

## P13.6 — Cross-platform continuity

After a verified App Store or Play purchase, show the same coverage on
web and in both apps for the authorized household. Restore the purchase
on a new device or after reinstallation through the originating store.
When store management is needed, name the platform and open the correct
destination.

## Acceptance tests

- On the free web build and signed iOS and Android builds, create a
  fictional household without a bank login or payment method. Import a
  statement, record a manual entry, apply a saved rule, share selectively
  and export. Verify checkout and trial controls are absent.
- In Apple sandbox and Play internal testing, compare the Mintea offer
  against the actual store sheet for both periods. Verify localized
  totals, full annual renewal, billing dates, terms and cancellation
  links. Interrupt confirmation and restore on another device. Confirm
  the correct coverage appears on web and a second member sees no
  purchase prompt.
- Exhaust the billed login allowance and live request allowance. Check
  that the screen explains both reset dates, preserves disconnect and
  repair, displays the last cached balance and offers file import. Repeat
  after an uncertain reply. Confirm that ordinary sync and same-login
  repair leave the live request count alone.
- Cancel with paid time left, let grace or paid coverage end, and repeat
  with a verified refund. On web and both signed apps, check the displayed
  dates, store links and access to add, edit, import and export. Exercise
  deletion review and payer departure and check that the explanation and
  access match each reader’s role and verified purchase state.

Use [P14’s release criteria](P14-pricing.md#release-criteria) before
enabling a paid pilot or expanding it.
