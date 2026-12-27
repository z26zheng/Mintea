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
provider creation or charge. Starting Link provides no guarantee that an
exchange unit will still be available when Link returns.

Both requests reserve under the same database lock before contacting Plaid. A
reservation must fit under both the pilot's absolute lifetime allowance and
the household lifetime cap. An exchange lease and its unit commit together.
An exact-token retry checks the saved exchange first. A Link retry is a new
request and is subject to the same budget.

Once reserved, a unit stays spent through cancellation, lost replies, invalid
responses, expiration, disconnect, account deletion, and pause or resume.
Local failures after reservation also spend the unit. The ledger keeps a
receipt number, household ID, and action. It stores neither Plaid credentials
nor bank, device, session, or Item identifiers.

## Operate the pilot

1. Keep the Edge enrollment setting `off` while deploying the budget migration
   and both Plaid enrollment workers. Verify the deployed versions and check
   the available trial quota and existing provider inventory before enabling
   either gate. An older Link worker only understands the Edge setting.
2. As the database owner, populate `mintea_plaid_pilot.policy` with the approved
   `reader_id`, Production `household_id`, positive `lifetime_limit`, and
   positive `household_lifetime_limit` no greater than the lifetime limit.
   Set `enabled` to `true`, then set `MINTEA_PLAID_PRODUCTION_PILOT_USER_ID` to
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
