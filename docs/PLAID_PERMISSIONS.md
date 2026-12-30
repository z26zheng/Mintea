# Bank permission changes

Migration `20261228072000` and the Plaid workers handle changes to an
existing bank connection. A bank login is a Plaid Item. An Item can contain
several accounts with different permissions. Saved accounts, transactions,
manual edits, balance history and applied correction receipts survive an
access change. Removing a connection and deleting an account remain separate
actions with their own provider evidence and retention requirements.

## What closes and restores access

| Verified signal | What Mintea does |
| --- | --- |
| `ITEM / USER_ACCOUNT_REVOKED` | Pause the Item before reading Plaid. Exclude the named account immediately if present, even when a snapshot still lists it. Use the current authorized list to reconcile notices without an account ID. |
| `ITEM / CONSENT_UPDATED` | Check the current Item and account snapshot. Reconcile account access, transaction permission, balance permission and expiry. Ignore the dates and account lists in the notice as evidence of renewal. |
| `ITEM / LOGIN_REPAIRED` | Only review a connection awaiting sign-in. Check that the same Item is healthy and still authorized before clearing the error. Preserve any earlier known expiry. |
| `PENDING_EXPIRATION` or `PENDING_DISCONNECT` | Preserve stronger login failures and revocations. A warning can shorten a deadline. Only current consent evidence can extend one. |
| Full withdrawal or verified Item loss | Clear the account grant, invalidate in-flight work and retire outstanding bank corrections. Keep an empty scope so an old status write cannot re-enable refresh. |
| Owner returns from Link update | Require the current owner, household, Item revision and active repair reservation. Only this path can expand a stored account or product grant after new provider evidence. A deferred check leaves the repair incomplete. |

The webhook verifies the signed body, age and environment before changing
data. A claim replaces the preceding claim for that Item under a database
lock. No lock spans a network call. The worker checks `/item/get` and, if
still allowed, `/accounts/get`. It uses only the Item identity, expiry,
consent scopes and account IDs for reconciliation. It discards balances,
names and other snapshot fields. The private permission row cascades on
Item deletion. It contains no access token, notification body or account
balance. API roles cannot read or edit that table. Only the service role
can invoke the review and dispatch functions.

A missing or malformed required response, mismatched identity, changed
revision or interrupted read keeps refresh paused. Retry the signed
delivery or review access through the owner's reconnect flow. A duplicate
can perform a new read, but cannot add a withdrawn account back. A later
claim supersedes a slower one. A new account withdrawal or consent change
during repair of a fully revoked Item or a closed Production grant
invalidates the pending snapshot. If the repair already completed, Mintea
reviews the active permissions again.
The code never orders events by JWT issue time. Empty snapshots pause
updates without asserting a complete bank disconnect. A paid coverage
lapse cannot authorize a snapshot. The owner can still remove the connection.

## Reconnect an existing Production bank after the upgrade

Production repair is paused for the market review. The owner can still
review the connection, keep its history, disconnect or use a statement
file. Use the repair sequence below after the
[bank launch hold](PLAID_TRANSPORT.md#bank-connections-during-the-market-review)
is cleared in a later reviewed release.

The [cutover migration](../supabase/migrations/20261228078000_hold_legacy_plaid_permissions.sql)
pauses existing Production connections that lack a recorded permission
scope and whose disconnection hasn’t started. Earlier workers could acknowledge a withdrawal
before Mintea recorded the affected accounts or products. The migration
preserves saved activity, balances, the sync cursor and applied corrections.
It retires pending corrections for the paused connections. Sandbox Items and
recorded scopes keep their existing permissions.

1. The person who connected the bank opens **Settings → Banks → Connections**
   and expands the affected bank. A permission hold normally shows **Bank
   updates paused**. A bank with a stronger warning keeps its own status and
   available actions.
2. Choose **Reconnect** and finish Plaid Link for the existing connection.
   Mintea checks the owner, household, bank revision and active repair
   reservation, then verifies the current Item and authorized account list.
   Updates stay paused until that check succeeds. A signed permission notice
   alone cannot reopen a closed grant or request its account snapshot.

For a billing-managed household, the account check requires an enabled bank
policy and current paid coverage or an applicable, still-active funded legacy
window. Plaid Link can finish while the account check remains paused. Verify
coverage for affected households before the cutover. If the household has no
other eligible bank or funded new connection slot, Connect checkout can also
be unavailable. The reconnect notice links to **Mintea Help** for the
configured support contact and offers **Import a statement** for the existing
account. Keep the connection paused while support verifies an approved
recovery path.

## Sync and historical data

Every transaction page, account discovery, setup and balance request
checks the active scope and deadline before dispatch. Account endpoints
receive an account filter where applicable. The transaction cursor remains
Item-wide. The worker discards excluded changes before discovery and the
database rechecks the scope revision and filters changes, account metadata
and ID-only removals under the Item lock. A stale result cannot advance the
cursor or overwrite saved history. A balance observation loses authority
on withdrawal. Its paid cooldown remains in effect. Coverage counts only
eligible accounts. An account that lost access may have a gap in history
if later reauthorized. Never infer a backfill from a successful repair.

The connection owner can review a partial change. Other household members
see a generic warning only for visible affected data or a connection-wide
pause. A saved valuation or transaction can be older than the last refresh
of the other accounts at the same bank.

## Bank category details

The sync worker uses a spending category from the provider to choose a matching
household category. For medical purchases, only a specific mapping with a
unique match applies. A missing Pets category, a duplicate Pharmacy label or
a generic medical purchase no longer defaults to Doctor. An account rule or
a saved user choice can still apply.

For new and updated rows, the worker passes only the provider category fields
used in later checks. It keeps the transfer direction or loan payment group
where relevant. For a credit card payment, it also keeps the payment type and
the confidence used during comparison. Unrecognized confidence must not
qualify a payment as a strong match. This restriction applies to the raw
provider category field. Local categories, merchant names, original text
and user choices can still reveal sensitive information.

The worker also omits merchant image URLs from added and modified payments.
The ledger matches a merchant by account and name. This leaves earlier
merchant records and the separate bank institution logo unchanged.

There is no historical cleanup. Older rows may still have the full provider
category or merchant URL. Review prior records, allowed purposes, retention
and provider terms separately. The worker still receives those fields.
Do not treat this change as permission to open enrollment or expand sharing.

## Local verification and rollout

Run the tests from a dedicated worktree with the existing local ledger
prerequisites. They use fictional Items and locally signed webhook bodies.

```sh
node --experimental-strip-types --test --test-concurrency=1 \
  tests/plaidPermissions.test.mjs tests/legacyPlaidPermissionCutover.test.mjs tests/connectionHealth.test.mjs
deno test --no-lock --cached-only --node-modules-dir=none --allow-env \
  supabase/functions/plaid-webhook/ supabase/functions/plaid-sync/ \
  supabase/functions/_shared/sync_test.ts supabase/functions/_shared/categorySync_test.ts
MINTEA_LOCAL_LEDGER_QA=1 MINTEA_LOCAL_PLAID_PERMISSION_WORKERS=1 \
  node --experimental-strip-types --test tests/plaidPermissionsLocal.test.mjs
```

Keep [enrollment](PLAID_TRANSPORT.md), [paid balances](PLAID_BALANCE_COSTS.md)
and billing disabled unless separately approved. Follow the backend write
fence and deploy the schema, webhook, exchange, refresh and Connect balance
workers together. Drain older workers before allowing bank reads. Confirm
the release guard, then verify the actual provider event shape, optional
scope fields, account filtering, country and institution coverage, retry
behavior and revocation timing on authorized test connections. Some
institutions omit granular scope fields. The worker checks explicit
restrictions when provided and uses the existing Transactions Link grant
and current account snapshot otherwise. A delayed notice can narrow a
repaired grant again. Require another verified repair in that case.

An already-dispatched request can reach the provider before a withdrawal.
The commit check protects the local ledger. Validate provider-side handling
and any deletion obligations separately before enabling real traffic.
