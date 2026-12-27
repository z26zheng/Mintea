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
Starting Link requires two available units under both the pilot lifetime allowance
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
adds an optional second cap to the existing pilot. It creates no participating
households and grants no entitlement. Keep enrollment off pending approval of
provider terms, verified store coverage and funding for Items beyond the two
included logins. Continue to budget the outbound Link and exchange units above.

For a disposable rehearsal, use an owner session to add a paused policy row
for the fictional household. Record a verified provider window with exact
start and end timestamps and the carried login count. Include active or
unsettled Items, provider-only exposure, and all carry-in charges for that
window, including any removed before the snapshot. Review each successor
after its preceding cutoff, using that exact cutoff as its start. There is
no automatic rollover. A record
may increase its carried count, and cannot reduce charges or change its dates.

Link checks that a seat is available without claiming the next exchange's
seat. Each fresh exchange charges one of the two seats in the same transaction
as its funded provider unit and lease. Even a canceled or failed fresh exchange
keeps its charge through that window. Deploy both deadline-aware Edge workers
before opting in and let any earlier enrollment requests finish while enrollment
is off. The workers count claim transit and processing against the
dispatch allowance and stop before the cutoff, with time reserved for the
provider timeout. If a fresh exchange reaches this limit before dispatch, its
lease closes without refunding the provider unit or seat. Exact retries,
saved recovery and disconnect use the existing paths.

Compare the reviewed carry with
`mintea_connect.inventory_slots(household_id, starts_at)` in the owner session.
This is a read-only lower bound that includes unresolved exchange receipts and
durable scoped removal evidence. A confirmed removal remains charged in its
window even after local deletion. It can release carry in a later window while
local disconnect finalization is still pending. Reconcile provider-only exposure
and older removals without scoped timestamps against provider records. Admission
stops if the policy is paused, the window is unavailable, or local exposure
exceeds reviewed carry plus charged exchanges.

Removal evidence is scoped to households enrolled in the seat pilot,
including while paused. At initial enrollment, reconcile all charges
incurred before opt-in against the provider. Earlier disconnects can be
absent locally. A private record can retain the household ID, one-way Item
reference, confirmation status and timestamp after deletion. It stores no
bank credentials, names, balances or transaction history. Verify retention,
access and final disposal before accepting participants.
