# Consent for monthly property estimates

Monthly RentCast estimates require an explicit, versioned confirmation for
one saved U.S. property. The confirmation covers the saved address and
any saved property type, bedroom count, bathroom count and square footage
used to estimate its value. One-time property estimates and manual values
use their existing flows. Address search uses a separate provider path.
[Property estimate spending limits](PROPERTY_ESTIMATE_COSTS.md)

## Service behavior

- The signed-in owner requests `review-monthly-estimates` from
  `property-value` with an account ID. The service verifies the current
  household membership, sign-in and ownership. The response provides the
  exact disclosure, property revision and current grant reference.
- After showing that disclosure and receiving an affirmative choice, the
  client sends `allow-monthly-estimates` with the account ID, disclosure
  version, reviewed revision and a random UUID request ID. The server binds
  the receipt to the account, owner and membership. An exact retry reads
  the original outcome. A withdrawn request cannot renew itself.
- The owner can send `stop-monthly-estimates` with the account ID and
  exact grant reference. Retrying a completed withdrawal leaves a newer
  grant intact. The existing **Turn off monthly estimates** control stops
  the current grant. Saving a manual value or changing the data sent to
  RentCast also stops the grant.
- A bulk refresh checks the current receipt as part of its budget
  reservation. A late estimate cannot save against a withdrawn or changed
  property revision. A request already authorized before withdrawal may
  have reached RentCast. Stopping future sharing leaves prior disclosures
  and saved valuations subject to their applicable retention terms.

The [migration](../supabase/migrations/20261228074000_version_rentcast_monthly_consent.sql)
clears legacy monthly timestamps and preserves saved valuations. Older
clients can request one-time estimates and create or edit properties.
Their unversioned monthly option cannot create a grant. The current web,
iOS and Android screens offer manual values and one-time estimates. They
do not offer a new monthly opt-in. When an existing grant is shown, the
owner can keep it during a refresh or stop it without requesting a new
estimate. Keep new opt-in unavailable until the client can show the exact
disclosure and confirm a successful grant from the owner’s response.

## Evidence and release dependencies

The private receipt stores pseudonymous owner and property references,
the verified household membership, reviewed property revision, disclosure
version, and grant and withdrawal timestamps. The disclosure version
identifies the exact text, provider, permitted purpose, market and entry
point. The receipt carries no address, measurements, estimate, provider
key or request payload. Deleting the property or the Auth identity removes
its receipt through the database references. A soft-deleted property cannot
reserve a request. Verify processor records and backup expiry separately.

Before enabling monthly estimates, approve the disclosure, consent
duration, provider terms and retention schedule. Verify the signed-in
review and refusal controls on each supported client, and confirm that
withdrawal and deletion work with the deployed schema and worker. For a
new disclosure version, preserve the prior terms and require a fresh
decision. The current version remains in effect while the property and
membership remain eligible, until withdrawal or replacement of the
disclosure. Existing provider and budget settings govern dispatch.

The focused local tests use fictional properties. They cover the migration
from legacy timestamps, stale grants and revisions, cross-reader access,
exact retries, a late save, withdrawal, and property deletion. They require
no provider access.

```sh
node --experimental-strip-types --test --test-concurrency=1 \
  tests/propertyMigration.test.mjs tests/propertyConsentRoutes.test.mjs \
  tests/propertyCardRecovery.test.mjs tests/propertyCreationRecovery.test.mjs
```

With the [local ledger tools](../CONTRIBUTING.md#optional-local-ledger-integration-check)
and cached Deno dependencies, run the shared clients against a loopback-only
property worker and disposable PostgreSQL database. A fictional RentCast
response waits while the owner presses **Turn off monthly estimates**.
The test checks that the delayed value cannot save, the next bulk refresh
sends nothing, and a new one-time estimate still works. It also checks
the legacy monthly flag, stale reviews and stopping while spending is paused.

```sh
MINTEA_LOCAL_PROPERTY_CONSENT_WORKER=1 \
  node --experimental-strip-types --test --test-concurrency=1 tests/propertyConsentLocal.test.mjs
```
