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

## Bank connections during the market review

The release holds new Production Link sessions, exchanges, saved
authorization attachment and the first account load for partially saved
connections. It also holds Production repair because an update may grant
access to a different set of accounts. Pilot, paid and country settings
cannot open these paths. This applies to the United States and Canada,
including Québec, and to older clients calling the updated workers.

Sandbox is available in operator-marked test households. Existing saved
history, free file imports, manual accounts and already authorized scoped
refresh remain available. The connection owner can check an unfinished
attempt, disconnect, or request account deletion. A Family member sees
shared accounts through the existing sharing controls. The sharing choice
does not transfer the bank authorization to that member.

New Link requests ask for 90 days of transactions. That covers roughly
three monthly cycles for budget and recurring activity review. The request
is an initial history setting. Existing authorized syncs, saved history,
exports and account deletion follow their existing controls. Import an
older statement separately if more history is useful. Before enabling a
future live connection, confirm that the provider honors the history
request and agree on retention, deletion, and eligible account scopes.
The US institution filter on new Production requests says where the
institution is available. Eligibility also requires independent evidence
about the reader and the approved market.

### Apply the hold to an older deployment

1. Close pilot and paid enrollment in the existing Edge and database
   policies, and keep [SimpleFIN activity closed](SIMPLEFIN_ACTIVITY.md).
   Keep paid sales closed. Old workers may still attach a staged grant
   after the enrollment settings are off.
2. Put `plaid-link-token`, `plaid-exchange`, `plaid-sync` and
   `simplefin-connect` in maintenance across all serving regions. Drain the
   existing requests through the release procedure. Verify the candidate
   versions before restoring traffic. Keep provider withdrawal, disconnect
   and account deletion routes available.
3. Reconcile already-issued Links and staged grants using the
   [interrupted Link procedure](PLAID_PILOT_BUDGET.md#resolve-an-interrupted-link)
   and [bank authorization checks](RELEASE.md#saved-bank-authorization-checks).
   Older provider Links can still expire on Plaid's schedule. Keep pending
   evidence private. Resolve each case through provider evidence of removal,
   a proven existing Item, or confirmation that no grant was issued. The
   cleanup claim protects any Item already in use and an attachable grant
   whose original session is still valid. For an unresolved staged grant,
   route it to the authorized support and provider teams for independent
   verification and safe closure. Leave the hold in place while evidence
   is missing.

Before a future production release, confirm supported residence eligibility
and Québec exclusion, provider and product approvals, institution scope,
the authorized history window, browser and signed-app behavior, and the
owners for withdrawal, deletion, support and incident escalation. Reconcile
[provider exposure](BANK_COST_RECONCILIATION.md) and the
[private pilot budget](PLAID_PILOT_BUDGET.md) before any approved experiment.
Finicity, MX and Teller have no public Mintea enrollment route.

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

With the [local ledger tools](../CONTRIBUTING.md#optional-local-ledger-integration-check)
and cached Deno installed, run the actual handlers against the disposable
ledger and a loopback provider.

```sh
MINTEA_LOCAL_PLAID_PERMISSION_WORKERS=1 node --experimental-strip-types --test \
  --test-concurrency=1 tests/plaidPermissionsLocal.test.mjs
```
