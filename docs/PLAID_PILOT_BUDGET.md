# Plaid Production connection pilot budget

New Production enrollment starts paused. It requires both the Edge pilot
settings and a matching enabled database policy for the verified reader and
household. Sandbox, owner-verified update-mode repairs, saved authorization
recovery, refresh, and disconnect operate outside this enrollment budget.

## How units are spent

The budget measures outbound requests that might create a Production Item. A
new Link token request spends one unit. A fresh public-token exchange spends
another. A normal Link and exchange can use two units because Mintea cannot
establish from the client's public token that the two requests share one
provider creation or charge.

Both requests reserve under the same database lock before contacting Plaid.
Outside the private Connect guard, starting Link requires two available
units under both the pilot lifetime allowance
and the household cap. It spends one unit. A fresh exchange can use the final
unit. Another eligible exchange can spend the available unit before Link
returns. An exchange lease and its unit commit together. An exact-token retry
checks the saved exchange first. A Link retry is a new request and needs two
units available again.

Once reserved, a unit stays spent through cancellation, lost replies, invalid
responses, expiration, disconnect, account deletion, and pause or resume.
Local failures after reservation also spend the unit. The ledger keeps a
receipt number, household ID, and action. It stores neither Plaid credentials
nor bank, device, session, or Item identifiers.

### Proposed paid allowance

Keep this lifetime budget separate from the proposed household allowance.
Even a successful Link and exchange can use both units and prevent a
second login. The [Connect cost exercise](roadmap/P14-pricing.md#fund-new-bank-connections)
tracks household slots and possible provider charges separately. It
models competing attempts, exact retries, confirmed removals, unresolved
responses, and verified pairing within an invoice window. The deployed
pilot has no monthly paid entitlement or automatic settlement based on
that exercise.

## Operate the pilot

1. Keep the Edge enrollment setting `off` while deploying the budget migration,
   the [Link capacity check](../supabase/migrations/20261227120000_require_plaid_link_headroom.sql),
   and both Plaid enrollment workers. Verify the deployed versions and wait
   for workers that predate the budget to drain. Older Link workers only
   check the Edge setting. Check existing provider inventory and
   compare the planned remaining units with the trial quota and the
   [funded free rollout](BANK_COST_RECONCILIATION.md#check-the-funded-free-rollout)
   before enabling either setting.
2. As the database owner, populate `mintea_plaid_pilot.policy` with the approved
   `reader_id`, Production `household_id`, positive `lifetime_limit`, and
   positive `household_lifetime_limit` no greater than the lifetime limit.
   Set `enabled` to `true` and repeat the funded rollout check on the actual
   cap while Edge enrollment remains off. After a pass, set `MINTEA_PLAID_PRODUCTION_PILOT_USER_ID` to
   the same reader and `MINTEA_PLAID_PRODUCTION_ENROLLMENT` to `pilot` in the
   private Edge settings.
3. To pause, set the database policy's `enabled` to `false` and set Edge
   enrollment to `off`. Keep the singleton policy, its `spent` count, and the
   private receipts when restarting or changing the approved household. The
   pilot allowance remains cumulative. A request with a committed reservation
   can finish, and previously issued Link tokens remain valid until Plaid's
   expiration. Requests denied by the new workers show the existing enrollment
   pause in the client.

The budget caps Mintea's new Production dispatches through the updated workers.
Use provider evidence for provider-side quota, already-issued tokens, recurring
subscriptions, repair charges, and activity from another project or credential
holder. The local [recurring exposure snapshot](BANK_COST_RECONCILIATION.md) can
help reconcile those counts with the provider.

## Rehearse the private Connect seat guard

The [seat migration](../supabase/migrations/20261227170000_guard_connect_pilot_seats.sql)
adds a second limit for a household that opts into a private test. It
enrolls no households. It grants no paid access. Keep enrollment off during
deployment and while verifying the agreement, supported banks, signed
events, expiration rules, storage and funding.

Verify [Plaid’s Link events](https://plaid.com/docs/api/link/#session_finished)
for the exact account and flow. Mintea uses standard, single-bank Link.
Plaid requires separate enablement for session results on this flow.
Confirm that event delivery, including retries, is covered by the
agreement and operating budget. Verify signed Production callbacks
reach the intended project. Never copy the payload, tokens or signature
to logs or the support inbox.

Check the [webhook verification service](https://plaid.com/docs/api/webhooks/webhook-verification/)
separately. Each running worker keeps independent Sandbox and Production
key caches. In each environment it can start four lookups in a burst,
replenishing one every five seconds, with two in flight at a time and a
five-second timeout. Concurrent requests for the same key share a lookup.
A worker remembers up to 16 successful keys for one hour and 32 definitive
rejections for 15 seconds. An explicitly expired key cannot verify a request.
A cache hit still requires a fresh signed body. Verify provider rotation and
revocation timing against the cache lifetime. Temporary failures return 503
with a retry delay. These limits restart in each new worker. Verify aggregate
traffic, account-wide quotas and pricing before accepting Production events.

### Check the first window

1. Keep the Edge and lifetime pilot switches off. Deploy Link, exchange
   and webhook together. Drain earlier workers. Let previous tokens expire
   and verify all old Items and charges with the provider. Confirm the
   signed callback arrives for the tested product. Costs and retention
   need separate approval.
2. In a disposable fixture, have the database owner create a paused
   `mintea_connect.policy` for one fictional household. Set up its
   `provider_windows` row with exact dates and the verified
   `carried_slots`. Include active Items, unresolved attempts, charges
   incurred before joining the pilot and billed removals in this window.
   Compare it with `mintea_connect.inventory_slots(household_id, starts_at)`.
   That is a lower bound. It cannot see external activity or every older
   removal.
3. Exercise the private guard only after confirming the household, scope,
   lifetime limits and remaining provider funds. Test the fixture with a
   single carried login, no carry and two carried logins. A window can
   consume at most two bank slots including carry. Neither a new start
   nor its exchange can proceed when the reviewed carry and admitted
   exchanges fail to cover local inventory.

### Check availability without spending a slot

Choose **Check availability** before starting a new bank login or after a
lost setup response. The check reads the current policy through Mintea.
It does not contact Plaid, create a Link token or reserve a slot. It
cannot confirm whether a particular institution supports an account.
Use **Check bank connections** separately to review interrupted setup.
When an explicit availability check finds capacity after a pause, setup
can reopen in the same sign-in. Any unfinished setup still needs its own review.

Only the approved reader can see an active Connect period end. The same
date appears in the disconnection review when available. A period ending
does not guarantee an opening. Previously billed logins can still count
and the next window requires reconciliation. Disconnecting and repairing
an existing connection remain separate from admission.

For a release rehearsal, use `availability-v1` on `plaid-exchange` with
the current session. Older workers reject this action before any exchange.
Never probe `plaid-link-token` for availability. Test an active window
with one carried login, admit a new start without registering its token,
then check again. The second check must show no new capacity even if
there is no pending authorization. Verify the check cannot spend a
dispatch unit, create a receipt or expose another reader’s connections.
Reject stale replies after switching households or signing out. A failed
check leaves the actual admission and recovery controls in place.

### Complete one login

A new Link reserves one of the household's two slots. It spends one
lifetime dispatch unit and needs room for a later exchange plus every
other pending start. Keep the single pilot reader and household and their
funded limits unchanged until outstanding requests are reconciled. An
interrupted, expired or canceled attempt can hold its slot through the
end of the window. A restart requires fresh capacity.

The issuing worker validates the returned expiry, verifies the current
reader, membership and session again and binds a one-way token reference
before returning the token. The webhook verifies the
signed body and accepts one successful Production `SESSION_FINISHED`
result with exactly one public token. Only the matching public token,
reader, session, membership and window can consume that reservation.
Another public token cannot complete the login. When the database reports that confirmation is pending and no lease
was granted, the worker waits a total of up to 6.75 seconds between
checks. It never repeats a claim after an ambiguous database response.

After bank sign-in, a pending, busy, paused or lost exchange reply can offer
**Retry this bank connection** under **Bank connections**. Mintea keeps
the same public token and optional phone label in memory for at most two
minutes from bank sign-in completion. The user can choose at most two
retries, one at a time. The original login, household and access must still
match. Each retry checks the exact receipt first. If there is no receipt,
only matching signed proof, an active window and available funding can
authorize the first exchange. A pause still blocks new exchanges.

A successful retry saves the authorization locally. Use **Refresh banks**
to import available accounts and activity. If the retry expires or the
outcome needs review, use **Check bank connections** and, where available,
**Finish saved authorization**.

If the Link token reply was lost before bank sign-in, there is no public
token to retry. Mintea asks the reader to check Bank connections before
starting again. A result with no pending authorization cannot clear an
unregistered reservation. It only describes available authorization
evidence. Acknowledging that review allows a new request, which can spend
another slot. Inspect unresolved attempts first. A verified Sandbox
household can restart without spending any live allowance.

A fresh exchange marks its own start used, spends another dispatch
unit and records a recovery lease in the same transaction. Exact retries
can resume a saved authorization. A receipt with an unknown outcome
needs reconciliation. A matched session establishes which login the
exchange belongs to. Keep both provider units spent until the actual
billing terms and invoice have been reviewed. The lifetime ledger has
no refund path. Recovery, repair and disconnect remain available when
new work is paused.

Mintea stops new starts in the last 4 hours, 31 minutes and 30 seconds
of a window. This allows for a standard four-hour Link token, the
public-token window and transport time. Verify the actual expiry and
billing boundaries before testing with a provider. A fresh exchange must
also leave at least 30 seconds before both the cutoff and the end of the
90-second lease. Transit time counts. If either deadline is missed the
worker stops before dispatch. These checks cannot establish when a
provider will finish processing a request.

### Resolve an interrupted Link

Once a token can reach a reader, the bank can authorize access even when
Mintea never receives an exchange request. Keep the associated reader's
account deletion and Family departure on hold until that authorization is
resolved. A different member cannot see the pending result. A new session
for the same reader still sees the hold. An issued Link with no exchange
remains pending for the Link lifetime plus 30 minutes. Expiration alone
leaves the result uncertain.

1. Pause new enrollment. Locate the private reservation by household and
   provider period. Verify the original attempt against provider evidence.
   A missing exchange, an empty invoice or an interrupted browser session
   cannot establish that the bank authorization is gone.
2. Resolve any active exchange, staged grant or known Item using the
   [bank authorization review](RELEASE.md#saved-bank-authorization-checks)
   and the existing removal procedure first. Closing an exchange as
   `not_dispatched`, `provider_rejected` or `operator_no_grant` still
   requires a separate Link review. Keep the hold when evidence is missing.
3. For an incomplete Link, wait until at least 31 minutes after its recorded
   expiry. Obtain explicit provider confirmation that no Item was created
   or that the provider removed it. As database owner, call
   `mintea_connect.settle_incomplete_link(reservation_id, outcome, evidence_reference)`
   with `no_item` or `provider_removed` and a private case reference of
   6–96 letters, digits, periods, underscores or hyphens. Keep the proof
   separately. Never use a token, account number, user name or raw reply.
   Only a one-way reference to this decision stays on the reservation.
4. Require a true result and recheck the reader's remaining authorizations
   and deletion review. An identical call can confirm the same decision.
   A false result requires investigation. No operator closure refunds a
   dispatch or bank slot. Reconcile the actual provider charge separately.

### Reconcile a window and dispose of records

Keep new work off while closing a window. After its exact end, reconcile
**every** Link start, including timeouts and starts with no exchange,
against provider inventory and statements. A removal still counts in the
period in which it was billed. Set the ended row's `reviewed_carry` once,
using the confirmed amount of exposure to carry forward. Count uncertain
charges conservatively. Leave it unset if the amount cannot be established.
The database blocks review while an incomplete Link still needs evidence.
Once accepted, the review freezes the row and deletes temporary reader,
session, token and settlement references for the window. It never resets
the lifetime counters.

Use the previous end as the next start. A successor is blocked until the
previous row is reviewed. Its carried count must cover both the owner's
review and current local evidence. Increase an active carried count if a
new liability appears. No clock reset restores an allowance automatically.

Only participating households have these additional records. After
household deletion, pause both policies and verify final settlement with
the provider. Retain any required billing records for the approved term.
Once disposal is due, the database owner can delete that household's
`mintea_connect.policy` row. The database requires the household to be
gone, every window closed and reviewed, the final carry zero and no
remaining local exposure. The deletion also removes the household's
window counts and removal evidence. Other households, the separate
lifetime receipts and the shared provider removal fence remain intact.
Verify the allowed retention periods and this procedure before opt-in.
