# Plaid transport checks

See [Bank permission changes](PLAID_PERMISSIONS.md) for signed account
withdrawals, renewed consent, scoped refresh and owner repairs.

The Edge worker chooses the Plaid host from the household or stored Item
environment. It sends credentials only to approved Plaid API routes and rejects
redirects. The transport allows 256 KiB of request JSON, 8 MiB of successful
response JSON and 64 KiB of error JSON. Each call has up to 25 seconds for the
headers and body together. A caller can cancel sooner.

The worker keeps the HTTP status and normalized Plaid error type and code when
it needs them for a retry or recovery decision. It discards provider messages,
request IDs and other returned fields from error objects. A timeout, invalid
reply or transport failure leaves an in-progress exchange or bank disconnection
available for recovery. An Item removal can also complete when Plaid returns
`ITEM_NOT_FOUND` with HTTP 400 or 404. Account deletion waits for that evidence
or a successful removal receipt before removing local data and sign-in.

## Control live enrollment

Mintea's Plaid account has trial access. Plaid limits trials to ten total
Production Items. Removing an Item leaves the slot used. A paid upgrade can
start subscription charges for existing Items. Mintea restricts trial
enrollment to expressly approved pilot use. [Plaid trial billing](https://plaid.com/docs/account/billing/#trial-plans)

New live connections start paused. First verify [recurring exposure](BANK_COST_RECONCILIATION.md)
against provider records. After approving one pilot household, check the
available Item quota and configure the [private pilot budget](PLAID_PILOT_BUDGET.md).
Each new Production Link and fresh exchange spends one unit. Link starts only
when both caps have two units available. A fresh exchange can use the final unit.
Only then set `MINTEA_PLAID_PRODUCTION_ENROLLMENT=pilot`
and set `MINTEA_PLAID_PRODUCTION_PILOT_USER_ID` to that reader's exact lowercase
Mintea UUID in the private Edge settings. Production Link issuance and fresh
token exchange both check that reader. To pause enrollment, set
`MINTEA_PLAID_PRODUCTION_ENROLLMENT=off`. An unset, unrecognized or incomplete
configuration also closes enrollment. Check the updated Link and exchange
workers before relying on a pause.

Sandbox, existing transaction sync and repairs, disconnection and account
deletion continue independently. [Paid balance requests](PLAID_BALANCE_COSTS.md)
have a separate policy. A pending exchange stays available for
status and recovery. A saved result can be recovered by its original token or
through the existing saved-authorization review when eligible. Verify the
[private Link review procedure](PLAID_PILOT_BUDGET.md#resolve-an-interrupted-link)
for a pilot household when the exchange has no saved grant.

Already-issued Link tokens retain Plaid's own expiration, and previously
dispatched exchanges can finish. An earlier Link session may already have
used a trial slot. The pause stops fresh exchanges at the updated worker.
Check Bank connections and reconcile any unresolved authorization before
starting a replacement. A clear Mintea status reports the evidence Mintea
has at that moment. Free statement import remains available.

Run these tests with cached Deno dependencies. The tests inject fictional
responses and require no bank access.

```sh
deno test --cached-only --no-lock --node-modules-dir=none \
  supabase/functions/_shared/plaid_test.ts \
  supabase/functions/plaid-exchange/exchange_test.ts \
  supabase/functions/plaid-webhook/ \
  supabase/functions/plaid-sync/health_test.ts
```

The Edge route checks also run from the repository root with Node 22 and the
workspace dependencies installed.

```sh
node --experimental-strip-types --test tests/plaidProductionEnrollment.test.mjs
```
