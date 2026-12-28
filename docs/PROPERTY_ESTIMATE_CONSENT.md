# Consent for monthly property estimates

Monthly RentCast estimates require an explicit, versioned confirmation for
one saved U.S. property. The confirmation covers the saved address and
any saved property type, bedroom count, bathroom count and square footage
used to estimate its value. Address search uses a separate provider path.
[Property estimate spending limits](PROPERTY_ESTIMATE_COSTS.md)

## Property lookups during the market review

The release holds address lookups through both Photon and the U.S. Census
Geocoder, and one-time and recurring estimates through RentCast. Provider
settings, a legacy client request and an earlier grant cannot open those
paths on the updated workers. The app accepts the existing manual U.S.
address and USD value, keeps saved values and history visible, and keeps
the owner's independent **Turn off monthly estimates** action available.
Family sharing covers the saved Mintea record. Provider use requires
separate authorization.

To transition older workers, turn off their Photon, Census and RentCast
settings and close [the RentCast budget](PROPERTY_ESTIMATE_COSTS.md#two-controls).
Put `address-search` and `property-value` in maintenance across all serving
regions, drain older requests and verify the new workers. Verify that address
typing, search submission, one-time previews, individual refresh, legacy
bulk refresh and new monthly opt-in send no provider request. Check existing
manual values and owner withdrawal separately. An already-dispatched
request may have reached its provider before the hold.

Before a future reviewed release, verify each provider's terms, purpose,
permitted data, intended market, processor retention and deletion, and
owner consent and withdrawal on supported web and signed apps. A reviewed
address search may send the submitted query to Photon and, if Photon has
no usable match or is disabled, to Census. A reviewed RentCast request
sends the property address and any selected property type or measurements.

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
clients can still create or edit properties manually and turn off monthly
estimates. A future monthly opt-in needs a client that can show the exact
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
and cached Deno dependencies, run the shared clients against the actual
release handlers, an approved-mode fixture and disposable PostgreSQL.
The held routes reject both address searches and all estimates with provider
settings and an active grant present. The synthetic approved mode checks
the legacy monthly flag, stale reviews and a response that loses a race
with withdrawal. Manual entry and an exact withdrawal retry still succeed
during the hold.

```sh
MINTEA_LOCAL_PROPERTY_CONSENT_WORKER=1 \
  node --experimental-strip-types --test --test-concurrency=1 tests/propertyConsentLocal.test.mjs
```
