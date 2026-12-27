# Retire unpaid Connect bank connections

Plaid can bill for a connected Item even after Mintea stops fetching data.
The retirement queue tracks Items created by a verified paid exchange.
An existing pilot or legacy Item stays out of the queue when a paid exchange
returns that same Item. Inventory created before retirement tracking needs a
separate provider review.

Run the sweep from an operator environment configured for the intended Supabase
project. The sweep and monitor commands use the Supabase service credential.
Only the removal command calls Plaid. Pass the production Plaid credentials to
that command through the approved secret environment.

```sh
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs sweep
```

The sweep lists outstanding Item IDs and their state.

- `ready` means the most recent verified store record explicitly closes
  the subscription. The verification is less than 15 minutes old, or an
  operator rechecked that closure within the last five minutes. The removal
  claim still checks for a current paid term, grace, an unresolved checkout,
  account deletion, and changed Item or membership ownership.
- `review` means the term ended on the clock, the checkout remains unresolved,
  or the last closure evidence is too old. Clock expiry, a bare lapse, a
  refund alone, and billing retry do not establish provider closure. Verify
  the current subscription and let the billing worker record confirmed
  closure before removing the Item.
- `dispatching` means the original provider call may still be in progress.
  Wait for its result. A verified payment received in this brief window
  retries before granting access.
- `uncertain` means an earlier call could already have removed the provider
  grant. Verify the provider inventory before continuing. The sweep never
  automatically resends this request.

For an Item in review with an older verified closure, recheck the current
store record and approve that Item. Approval cannot supply missing closure
evidence. Remove only a ready Item whose household and ownership are in scope.

```sh
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs approve ITEM_UUID --verified-store-ended
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs remove ITEM_UUID --confirm
```

The removal uses the existing Keep accounts disposition. After Plaid confirms
removal, the same account IDs, transactions and balances remain available as
manual ledger records. Confirmation and ledger conversion share one database
transaction. Existing provider-period accounting still preserves the charge for
the window that contained the Item.

For an uncertain attempt, reconcile the exact Item and attempt only after
checking the provider. A confirmed removal completes the ledger conversion.
If the grant still exists, confirm that the prior request can no longer
remove it before retaining the connection. Retention requires the original
scope and an expired lease. It clears the disconnect fence and sends the job
back for review.

```sh
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs reconcile ITEM_UUID ATTEMPT_UUID --verified-plaid-detached
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs retain ITEM_UUID ATTEMPT_UUID --verified-plaid-connected
```

After reconciling the queue and comparing the provider inventory, affirm the
exact `sweptAt` from a clean sweep. The readiness check expires after 24 hours
and fails while any retirement remains unresolved. Existing paid coverage and
manual ledger access remain available while sales are paused.

```sh
deno run --allow-env --allow-net scripts/retire-connect-plaid.mjs confirm-monitor SWEPT_AT --reviewed
```

Retirement RPCs require the service role. The queue and monitoring records
are private, and only a newly granted removal claim yields the exact Item
credential. The deployment probe verifies table privacy, function bodies and
execution grants, and the attachment and billing triggers.

Run the disposable PostgreSQL and PostgREST test with the local ledger
fixture binaries configured. The operator test substitutes a fictional
provider and exercises paid attachment, legacy protection, verified and
clock-only expiry, reactivation, failed replies, ledger preservation and
operator monitoring.

```sh
node --test tests/connectPlaidRetirementLocal.test.mjs
```
