# Account deletion receipts

The deletion review can save a private verification capability on the current device or browser tab. If the completion reply is lost, open **Delete account → Check a recent deletion** in the same tab or app. The check uses the saved capability and works after the sign-in has been removed. A successful check confirms deletion. An unconfirmed check can mean the request never reached Mintea, cleanup is pending, or the receipt is unavailable or expired. A person who can still sign in can reopen the deletion review.

The app creates the capability from 32 random bytes and sends it only in POST bodies. A web tab keeps it in session storage. On Android and iOS it uses device-only secure storage. A different sign-in retires the previous sign-in’s capability. The device removes it after a confirmed response or when it next encounters it after seven days. If the device cannot save a receipt, the reviewed deletion can still proceed.

## What establishes deletion

The existing worker verifies the sign-in and review before binding a token digest to the authenticated deletion request. The prepare RPC receives the digest. A request remembers up to 16 distinct recent digests so a retry from another device can still leave the first device's receipt. Older clients can still confirm deletion without requesting a receipt.

Existing Plaid and Storage cleanup must succeed before the database sets `database_completed_at`. Completion requires both database cleanup and removal of the Auth identity. When GoTrue hard-deletes the Auth row, its existing foreign key cascades to the deletion request. A trigger on the request inserts a receipt only when the old request has completed its database cleanup and that exact Auth row is absent. The proof commits with identity removal. Only a committed hard delete of the exact Auth identity can create proof.

The private receipt contains only a SHA-256 digest and expiration. The anonymous PostgREST function looks up only by token, accepts it in a POST body, and returns a boolean with `Cache-Control: no-store`. Keep request body logging disabled for the status and deletion endpoints.

The server stops accepting a receipt seven days after identity removal. Each receipt-aware, authorized prepare prunes up to 200 expired digests. If deletion traffic is sparse, expired rows can remain in the private table until another authorized prepare or a maintenance cleanup. The expiry check applies even before physical cleanup. People receive the outcome in the app when they ask to check the receipt.

## Local verification

With the PostgreSQL 17 and PostgREST tools described in `CONTRIBUTING.md`, run the disposable receipt test from the root.

```sh
MINTEA_LOCAL_DELETION_RECEIPT_QA=1 node --experimental-strip-types scripts/test-local-deletion-receipts.mjs
```

It applies the release migrations, checks permissions and anonymous POST behavior, and exercises the actual `auth.users` foreign-key cascade with fictional users. It tests an unacknowledged commit, transaction rollback, identity deletion without completed data cleanup, direct request removal, multiple devices, retries, expiry, and pruning. It simulates GoTrue’s hard delete in PostgreSQL through a loopback-only fixture.

### Real GoTrue rehearsal

Use the official Supabase Auth v2.200.0 release for your platform. Verify the archive against the SHA-256 digest in the GitHub release API and extract the binary and its `migrations` directory together. Install Deno and cache the worker dependencies before starting the offline rehearsal. [Release archive](https://github.com/supabase/auth/releases/tag/v2.200.0)

```sh
deno cache --no-lock --node-modules-dir=none supabase/functions/delete-account/index.ts
MINTEA_LOCAL_DELETION_GOTRUE_QA=1 \
MINTEA_LOCAL_DELETION_GOTRUE="$LOCAL_GOTRUE_EXE" \
node --experimental-strip-types scripts/test-local-deletion-gotrue.mjs
```

Use the same PostgreSQL and PostgREST binary settings as the simulated check. Set `MINTEA_LOCAL_DELETION_AUTH_MIGRATIONS` to the extracted migrations directory if it is separate from the executable. The harness starts and removes a new database and all services. Auth and the Deno worker listen on ephemeral loopback ports. The run creates its own fictional users and signing key and needs no hosted credentials, mail, bank connections, or storage objects.

The real delete-account worker rejects a stale review, finishes database cleanup before hard-deleting the Auth identity, and leaves the receipt unconfirmed when Auth deletion initially fails. The harness then drops GoTrue's real successful DELETE reply. It checks the receipt through anonymous PostgREST, verifies that the old identity and sessions are gone, creates a fresh identity with the same fictional email, and rejects replay of the old review. It also discards the worker's successful response to a fresh deletion and checks its separate receipt. A real soft delete after database cleanup leaves the receipt unconfirmed. Separately rehearse the same-device receipt flow on signed physical devices to verify secure storage.
