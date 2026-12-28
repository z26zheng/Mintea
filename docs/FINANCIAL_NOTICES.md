# Required financial notices

**Hold all six channels.** This [customer email review](roadmap/P11-notifications.md#customer-email-release-plan)
runs offline. It sends no mail, contacts no providers and changes no release
settings. The checks compare independently obtained evidence. They cannot
authenticate an export, certify compliance or authorize a sale, transfer,
credit inquiry or service request. Keep each affected service closed until
its actual delivery arrangements and all other release requirements pass.

## Decide who sends

Assign one sender and one support owner for each required event. Obtain the
sender's written coverage, delivery timing, disclosures and support process.
Record a gap when that provider cannot cover a required purpose. Mintea can
take that purpose only with documented approval, a working delivery path
and proof the other sender will not send it too. A delayed or uncertain
provider response never authorizes a second message.

For a web purchase, **Mintea via Stripe** means that Stripe processes
the payment and may deliver a receipt on Mintea's behalf. Confirm the
merchant identity and receipt settings privately. Apple and Google have
their own store records. Check each purchase channel independently.

| Channel | Proposed provider | Sole recipient | Evidence still needed |
| --- | --- | --- | --- |
| `stripe` | `stripe` | `payer` | Merchant receipt settings, tax, retry and cancellation behavior, refunds, dispute resolution and delivery records for both terms |
| `apple` | `apple` | `payer` | Signed App Store approvals, store receipt and change notices, refunds and exact reversals, delivery and settlement |
| `google` | `google` | `payer` | Signed Play approvals, pending orders, grace, store changes, cancellations, refunds, delivery and settlement |
| `transfers` | `dwolla` | `authorized_saver` | Approved debit authority, advance windows, required terms and disclosures, both transfer legs, returns and support |
| `credit` | `credit_provider` | `credit_owner` | Named licensed provider, consent and dispute terms, refusal and revocation paths, cleanup confirmation and private delivery |
| `assistance` | `service_desk` | `case_owner` | Named desk, approved mandate, staffing and escalation coverage, limitations, withdrawals, outcomes and delivery |

The last two names stand for the exact approved organization in the private
review. None of these entries establishes that the provider sends the message.
For each channel run the following commands with Node 22 from the repository
root. Substitute the channel name and keep private files outside source
control, shared folders and CI. The example deliberately returns a hold.

```sh
node scripts/check-financial-notices.mjs --policy transfers
node scripts/check-financial-notices.mjs --example transfers | node scripts/check-financial-notices.mjs --check
node scripts/check-financial-notices.mjs --check < "$PRIVATE_REVIEW/transfers.json"
```

The policy shows candidate subject, preview, body and one signed-in action.
Use provider-approved wording and include every mandated detail in the
appropriate secure channel. Check the actual receipt, effective dates,
amounts, taxes, remedy, support path and accessibility. Keep financial
details, score, merchant, account identifiers and access links out of
previews and logs. Require sign-in and recheck access to the specific
record on open. Keep tracking off. Required notices work independently of
optional topics, unsubscribe choices and volume limits.

## Build one private review

1. Select one service, provider account, environment and closed period.
   Keep source evidence and the crosswalk in approved restricted storage
   under the applicable retention policy. Use positive local integer
   aliases up to one billion. Never include raw provider identifiers,
   addresses, tokens, names, screenshots, message bodies or free text.
   A household member, staff assignee or current household owner cannot
   replace the person who gave the authority or paid.
2. Start from the example **shape**. Rebuild it from independent sources.
   Set `stage` to `fixture`, `sandbox`, `signed-test` or `live`. Use UTC
   timestamps with milliseconds and a trailing `Z`. Set `asOf` to the
   inclusive cutoff. Copy `counts.records`, `counts.events` and
   `counts.receipts` from separate source inventories of unique records,
   verified transitions and delivery references. Keep all failed, uncertain
   or extra deliveries visible. The input limit is 8 MiB and 10,000 rows
   per list, including 10,000 event rows across histories.
3. In `rules`, include every policy kind once. Use the listed sender with
   `authority` set to `provider_confirmed`, or `mintea` with
   `documented_gap`. Record the private approval alias in `evidence` and
   the accountable operator in `supportOwner`. Use the approved positive
   `maxDelaySeconds` from the event to delivery. Set `leadSeconds` to the
   required positive minimum before scheduled or changed debits and zero
   for other events. Use `unverified` and null references or deadlines for
   unknowns. Obtain timing from the provider and compliance review.
4. In `records`, assign a unique `record`, its original `owner` and the
   channel's `role`. Include each complete history from inception. Map each
   authoritative event to one file-wide `event` alias, contiguous record
   `version` from 1, the same `owner`, `at` for the verified transition
   time and the minimal `state` below. For advance notices use `effectiveAt`
   for earliest authorized execution, otherwise use null. Mark `verified`
   true only after reconciling the trusted record, provider facts, scope and
   ordering. An identical repeated event is counted once. Conflicting IDs,
   missing revisions and reversed times require investigation.
5. Independently collect `receipts` from all potential senders. Each
   `receipt` identifies one actual handoff with its final outcome. Include
   `record`, `event`, `kind`, `sender`, `role`, `recipient` and delivery
   `at`. Verify the original person's current verified destination and
   permission at handoff before setting `authorized`. Set `verified` for
   confirmed evidence and `contentChecked` after reviewing the actual
   communication. Use `delivered`, `pending`, `failed`, `suppressed` or
   `unknown` for `outcome`. An acknowledgment alone leaves delivery open.
   Consolidate retries of one dispatch under its original delivery ID.
   Preserve separate sends as separate rows.

Use the provider account, authoritative record, transition, purpose and
intended recipient to reserve a single approved sender and dispatch key.
Recheck the latest state before handoff. Retain the same key on retries.
Reconcile any uncertain handoff through the original provider first.
A later decision can make an old action unsafe. Preserve the historical
obligation for support review and stop any stale message.

## Map verified transitions

### Connect billing

Use one original checkout, its subject and payer, source, application,
membership and verified term history. Reconcile with
[Stripe evidence](../supabase/functions/connect-billing/stripeEvidence.ts),
[native evidence](../supabase/functions/connect-billing/revenuecat.ts)
and the [committed ledger](../supabase/migrations/20261228010000_connect_billing_boundary.sql).
A webhook, SDK reply, dashboard status or successful RPC alone cannot
establish a new payment. Replays can be acknowledged without changing
the saved record. Current subscription rows and event digests alone
cannot reconstruct the full history. Obtain durable private transition
evidence before enabling notices.

Each billing state contains `status`, `cadence` (monthly or annual),
`closed` from provider closure evidence, `charge` for the exact verified
payment or null before payment, `fact` from the corroborating source, and
`adjustment` for the exact refund or dispute, otherwise null. Each new
term and adjustment needs its own alias across the file. A reversal uses
the original adjustment alias.

For a scheduled store switch, record a positive integer `change` identifying
that specific schedule within the checkout. Carry it through any pending
state and withdrawal. A later schedule on the same charge needs a new
identifier. Historical switches without that identifier can establish a
verified successor only. A fresh read of the old plan cannot establish
that a pending change was withdrawn.

| Verified facts | Required evidence |
| --- | --- |
| Pending with `none`, including delayed approval | No purchase receipt. A restore or repeated read of an existing payment adds none. |
| Active with `paid` | One purchase or renewal receipt per new verified charge. During recovery the single recovery receipt also covers payment details. |
| Past due or lapsed with `payment_failed` | One failure notice per unresolved episode, including retries and grace. Recovery requires a new confirmed payment. A repeated read of the prior term is insufficient. |
| Cancelling with `renewal_stopped`, or closed lapse with `cancelled` | Confirm cancellation once. The earlier cancellation covers the scheduled expiry. A verified `renewal_resumed` confirms the return to automatic renewal. |
| Closed lapse with `ended` | Confirm final expiry when no cancellation already covered it. Verify pending approvals and scheduled replacements first. |
| Native active with `change_scheduled` | Confirm the store's recorded change to the other term. A closed predecessor with `change_pending` keeps the switch open. A verified successor gets one renewal receipt. |
| Native `change_withdrawn` | Require explicit evidence matching the scheduled change, current charge and paid term. If the original renewal continues, confirm the correction once. If renewal stopped, issue one cancellation. A verified closed lapse with no possible successor gets one expiry notice. A closed predecessor cannot resume on the same charge. |
| Refunded with `refund` | One per successful adjustment, including partial refunds. Match the original charge. Pending, failed and cancelled refund requests do not count. |
| Stripe revoked with `dispute`, then active with `dispute_won` | One review notice and one restoration after the exact charge wins and coverage returns. |
| Apple `refund_reversed` | Require a newer authenticated signal and a fresh restored term for the identical transaction, period and app. Preserve the earlier refund on ambiguity. |

Verify the reason independently. Native `cancelling` can indicate a pause
or a price consent request. A lapse can represent retry or incomplete
verification. Keep unsupported events, unclear changes and conflicting
evidence on hold. Trials, price increases and additional legally required
reminders need their own approved notice coverage before offering them.

### Transfers, credit and assistance

- [Savings](AUTOMATED_SAVINGS.md#customer-notices) uses verified mandates,
  schedule revisions and occurrences. Give each mandate and debit a unique
  file-wide alias. Project advance dates in the rule's time zone before the
  worker stages a debit. Recheck consent, pause, replacement and withdrawal.
  A submitted debit cannot prove settlement. Preserve both legs and the
  operator evidence for a later reversal. Mutable occurrence rows need
  durable transition history.
- [Credit](CREDIT_CENTER.md#transactional-notices) uses one consent per
  record. Confirm the login, committed claim and provider result before a
  ready or action notice. Recheck revocation, expiry, cleanup and dispute
  handling. An inconclusive read stops delivery of an older status.
- [Assistance](ASSISTED_BILLS.md#required-customer-notices) uses the
  committed case journal and owner decisions. A quote or cancellation
  handoff invites review. An owner-reported outcome confirms only the
  report. Withdrawal stops earlier instructions. Keep actual merchant
  outcomes and terms in the signed-in case.

## Connect receipt reconciliation

Run this additional check separately for each seller. Use the complete
[settlement sample](CONNECT_BILLING.md#reconcile-collections-and-payouts)
as `settlement`, the matching private history as `notices` and an
independently reconciled `bindings` array. Match the channel, evidence
stage and UTC day through `23:59:59.999Z`. The fictional example omits
several lifecycle cases so the result lists them explicitly.

```sh
node --experimental-strip-types scripts/connect-settlement.mjs --example-with-notices |
  node --experimental-strip-types scripts/connect-settlement.mjs --check-with-notices
node --experimental-strip-types scripts/connect-settlement.mjs --check-with-notices < "$PRIVATE_REVIEW/stripe-bundle.json"
```

For each balance entry, bind its `entry` and `invoice` aliases to the
seller's `payer`, original checkout `record`, verified `event` and one
`receipt`. Use `adjustment` for a successful refund and null for a sale.
Copy `occurredAt` from the authoritative transaction, equal to the verified
event time. Record the receipt's positive or zero `baseCents` and `taxCents`
for that sale or refund. The checker compares the verified refund adjustment
and receipt tax with `adjustment` and `customerTaxCents` from the independent
seller settlement record. Use the same adjustment alias across all sources
after resolving the seller's exact refund. Matching gross amounts and dates
alone leave the refund identity unresolved.
Across refunds on one invoice, the merchant's share of returned tax can
use only the tax the merchant retained on the sale. Verify the original
amount, tax, cadence, refund allocation and settlement. Separately reconcile
disputes, reversals, chargebacks or other adjustments outside the sale and
refund statement format. Include every payout discrepancy in the review.

## Interpret the result

Exit 0 means the supplied live evidence matched. Exit 1 means hold. Exit 2
means invalid input. Output is limited to channel, stage, decision, aggregate
counts where applicable, issue codes and missing scenarios. Examples always
hold. A missing, duplicate, late, misdirected, unverified or suppressed
notice blocks the affected channel. Keep monitoring and support available.
Escalate to the named owner, compare the private records and repeat the
review after correction. Never trigger a real purchase, refund, dispute,
transfer or credit pull merely to fill a test case.

Follow the [sign-off process](roadmap/P11-notifications.md#how-to-sign-off)
for controlled inbox checks, accessible rendering, approved retention and
post-launch monitoring. Document any provider limitations and required
exceptions privately. Recheck on changes to the sender, store, contract,
service scope, timing, customer action or delivery path.
