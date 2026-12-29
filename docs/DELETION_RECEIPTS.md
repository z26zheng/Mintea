# Account deletion receipts

The deletion review can save a private verification capability on the current device or browser tab. If the completion reply is lost, open **Delete account → Check a recent deletion** in the same tab or app. The check uses the saved capability and works after the sign-in has been removed. A successful check confirms deletion. An unconfirmed check can mean the request never reached Mintea, cleanup is pending, or the receipt is unavailable or expired. A person who can still sign in can reopen the deletion review.

The app creates the capability from 32 random bytes and sends it only in POST bodies. A web tab keeps it in session storage. On Android and iOS it uses device-only secure storage. Check before signing in again. A different login retires the receipt, even for the same email address. Retrying a saved request does not restart the device's seven-day clock. If the device cannot save a receipt, the reviewed deletion can still proceed.

## Device cleanup after sign-out

On iOS and Android, the secure record holds the reviewed user's ID and, when available, the household ID needed to clear older device plans. Neither ID goes to the status endpoint. After a successful status check the app checks the login and the saved receipt again before clearing that owner's goals, scenarios and saving pause. It never chooses another signed-in profile or clears all users’ files. If the household is unavailable, the app warns that older copies can remain.

When cleanup fails, the account is still deleted. **Retry device cleanup** checks the receipt again and retries only local removal. A confirmed cleanup retires the receipt. If the page closes, use **Check deletion status** again within the original seven days. A browser check does not perform native cleanup.

The receipt needs a matching random marker. A browser tab keeps it in session storage. Native apps keep only the marker in AsyncStorage. It contains no account ID, login, household or capability. A login change invalidates the marker before reading secure storage and tries both removals if either store fails. Missing or mismatched markers block signed-out recovery. An older unmarked receipt requires the original active login. Test locked storage, a restart and a new sign-in separately on signed devices. If both stores refuse writes, the running app still isolates the login but cannot guarantee durable cleanup.

## What establishes deletion

The existing worker verifies the sign-in and review before binding a token digest to the authenticated deletion request. The prepare RPC receives the digest. A digest can belong to only one request at a time. The same request can retry with the same digest. Each request keeps up to 16 active digests. If a new one would exceed that limit, Mintea retires the oldest. Older clients can still confirm deletion without requesting a receipt.

Existing Plaid and Storage cleanup must succeed before the database sets `database_completed_at`. Completion requires both database cleanup and removal of the Auth identity. When GoTrue hard-deletes the Auth row, its existing foreign key cascades to the deletion request. A trigger on the request confirms its bound receipts only when the old request has completed its database cleanup and that exact Auth row is absent. The proof commits with identity removal. Only a committed hard delete of the exact Auth identity can create proof.

After a request ends, its private receipt retains only a SHA-256 digest, expiration and whether it was confirmed. The anonymous PostgREST function looks up only by token, accepts it in a POST body, and returns a boolean with `Cache-Control: no-store`. Keep request body logging disabled for the status and deletion endpoints.

Confirmed receipts expire seven days after identity removal. Digests retired after eviction, incomplete removal or an ambiguous older binding stay unavailable for seven days. Retired digests return the same result as unconfirmed receipts and cannot be bound to another request during that time. Each receipt-aware, authorized prepare prunes up to 200 expired digests. If deletion traffic is sparse, expired rows can remain in the private table until another authorized prepare or a [reviewed maintenance cleanup](ACCOUNT_ELIGIBILITY.md#quiet-periods-and-restored-records). The expiry check applies even before physical cleanup. People receive the outcome in the app when they ask to check the receipt.

## Local verification

With the PostgreSQL 17 and PostgREST tools described in `CONTRIBUTING.md`, run the disposable receipt test from the root.

```sh
MINTEA_LOCAL_DELETION_RECEIPT_QA=1 node --experimental-strip-types scripts/test-local-deletion-receipts.mjs
```

It applies the release migrations, checks permissions and anonymous POST behavior, and exercises the actual `auth.users` foreign-key cascade with fictional users. It tests an unacknowledged commit, transaction rollback, identity deletion without completed data cleanup, direct request removal, multiple devices, oldest-receipt retirement, retries, reuse across requests, expiry, and pruning. It simulates GoTrue’s hard delete in PostgreSQL through a loopback-only fixture.

### Real GoTrue rehearsal

Use the official Supabase Auth v2.200.0 release for your platform. Verify the archive against the SHA-256 digest in the GitHub release API and extract the binary and its `migrations` directory together. Install Deno and cache the worker dependencies before starting the offline rehearsal. [Release archive](https://github.com/supabase/auth/releases/tag/v2.200.0)

```sh
deno cache --no-lock --node-modules-dir=none supabase/functions/delete-account/index.ts
MINTEA_LOCAL_DELETION_GOTRUE_QA=1 \
MINTEA_LOCAL_DELETION_GOTRUE="$LOCAL_GOTRUE_EXE" \
node --experimental-strip-types scripts/test-local-deletion-gotrue.mjs
```

Use the same PostgreSQL and PostgREST binary settings as the simulated check. Set `MINTEA_LOCAL_DELETION_AUTH_MIGRATIONS` to the extracted migrations directory if it is separate from the executable. The harness starts and removes a new database and all services. Auth and the Deno worker listen on ephemeral loopback ports. The run creates its own fictional users and signing key and needs no hosted credentials, mail, bank connections, or storage objects.

The real delete-account worker rejects a stale review, finishes database cleanup before hard-deleting the Auth identity, and leaves the receipt unconfirmed when Auth deletion initially fails. A second account cannot register that receipt while the original deletion is pending.

The harness drops GoTrue's successful DELETE reply. It checks the receipt through anonymous PostgREST, verifies that the old identity and sessions are gone, creates a fresh identity with the same fictional email, and rejects both replay of the old review and registration of the old receipt. It discards the worker's successful response to a fresh deletion and checks its separate receipt. A real soft delete after database cleanup leaves the receipt unconfirmed.
