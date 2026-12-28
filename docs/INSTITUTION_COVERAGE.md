# Offline institution coverage comparison

Compare two locally saved, approved catalog samples to find institutions and account
types worth testing with another provider. Use the [Plaid reliability snapshot](INSTITUTION_RELIABILITY.md)
or consented feedback to choose the shortlist. If an institution has a public Plaid
ID in the snapshot, look it up in the matching market and environment in the baseline
list. Verify the mapping before using it to compare coverage. The tool reads two
local JSON files and prints a report to standard output. It uses no account data,
credentials or provider access.

```sh
node --experimental-strip-types scripts/compare-institution-coverage.mjs \
  --market US --environment sandbox --as-of 2026-12-26 \
  tests/fixtures/institution-coverage/baseline.json \
  tests/fixtures/institution-coverage/candidate.json
```

The fictional example reports that both providers reach Harbor Lantern checking,
the candidate reaches Harbor Lantern savings where the baseline explicitly lacks
support, and only the candidate has verified evidence for Harbor Lantern credit
cards. The separate Canadian fixture falls outside this report. `--as-of` defaults
to today in UTC. An empty report means the lists supplied no comparable account
entries for that market.

## Prepare the lists

Keep the source lists and verification records in the approved operator workspace.
Record the authorization to use each list for comparison, the provider IDs and
account types you verified, the market and environment you tested, and the provider's
actual consent terms for the tested access. Evidence references are opaque IDs
pointing to those records. The CLI checks the format and dates supplied in a list.
The operator confirms that each reference resolves to evidence and that the provider
permits this use. Keep customer identifiers, account numbers, responses, tokens,
private URLs and free-text notes out of these files. Commit fictional examples only.

| Field | What to record |
| --- | --- |
| `version`, `provider`, `environment`, `delivery` | Schema `1`, a lowercase provider slug, `sandbox` or `production`, and `automatic` or `reviewed-import`. |
| `authorization` | Reference and verification window for approved use of the provider's list. Both lists must be authorized on the comparison day. |
| `institutions[]` | Canonical `institutionId`, canonical display `name`, two-letter uppercase country `market`, the provider's exact `providerInstitutionId`, and independent `mapping` evidence. Assign the same canonical ID to two routes only after verifying that they reach the same institution in that market and environment. |
| `accounts[]` | One entry per verified account type. Record `type`, observed `supported`, and `coverage` evidence. Omit an untested type. Use `supported: false` only for verified unavailability. |
| `consent` | Disclosure `revision`, required `scopes` and their verification window. Use `null` when unsupported or when consent terms haven't been verified. Available scopes are `accounts`, `balances`, `transactions`, `investments`, `liabilities` and `identity`. A verified activity route needs transaction permission. |

Every evidence window has `reference`, `checkedOn` and `expiresOn`. Dates use UTC
`YYYY-MM-DD`, with an inclusive check day and exclusive expiry day. Use the provider's
verified account type rather than deriving it from a display name. Types are
`checking`, `savings`, `other-depository`, `credit-card`, `line-of-credit`, `loan`,
`investment` and `other`. The catalog rejects duplicate or conflicting provider mappings.
Inputs are limited to 2 MiB and 5,000 institutions per list, enough for a shortlist
without importing a provider's full catalog.

Use `candidate-covers-verified-gap` for a fresh, consent-verified automatic candidate
where current baseline evidence explicitly says the account type is unsupported.
`candidate-only-verified` means the candidate is verified and the baseline lacks a
current automatic route in the supplied evidence. A missing, expired or future-dated
observation leaves coverage unverified. `overlap` indicates verified automatic
coverage on both routes. A `reviewed-import` row identifies a manual review option.
The report includes permission scopes and evidence dates and omits private references.

## Observe account types for a fictional FinBank login

Use the [Mastercard Sandbox settings](roadmap/P8-connectivity.md#mastercard-open-finance-us)
for an approved, already linked fictional FinBank customer. In the private operator
environment, set the Sandbox opt-in, application key and short-lived token, exact
testing username and customer ID, and the verified institution and institution login IDs.
The account ID and date settings are only required for the transaction check.

```sh
node --experimental-strip-types scripts/check-finicity-sandbox.mjs --accounts
```

The command verifies the exact testing customer before listing accounts for that
institution login. It verifies each returned account's customer, institution and
login and rejects duplicate account IDs. It makes two bounded GET requests with
a shared 15-second deadline and 1 MiB limit and reads at most 100 account records.
The output contains counts only.
[Mastercard Open Finance US API specification](https://github.com/Mastercard/open-banking-us-openapi/blob/d154f8fd597f80751badb1aaca716b0a9b4b7740/openbanking-us.yaml)

`observedAccounts` counts all verified account records returned by that login.
`accountTypes` counts recognized types, such as checking, savings and credit cards,
for active USD accounts with a successful aggregation and no reported authorization
date blocking access. `nonUsd` counts non-USD accounts. `notReady` counts the remaining
USD accounts without verified active aggregation or with a future or expired
authorization. `unclassified` counts otherwise eligible accounts without a recognized
type. Missing types and empty results leave coverage unverified. Use the separate
transaction check to observe activity on a reviewed checking account. Production
coverage and permission to add a provider route require separate verification.

Run the synthetic checks without credentials or networking with
`node --experimental-strip-types --test tests/finicitySandbox.test.mjs`.

## Rehearse selection and reconnect

The [catalog and routing functions](../packages/core/src/domain/institutionCoverage.ts)
offer only current automatic routes in the requested market, environment and account
type. A preference selects the recommendation among eligible providers. The reader
must confirm the chosen provider and displayed consent terms. The confirmation is
scoped to that reader and the current review. Recheck it if the terms, coverage or
existing connections change. The provider still handles the actual consent step.

Treat another owned connection to that institution as possible overlap. A provider
can expose several account types during authorization. Treat a potentially
overlapping connection with unknown or stale identity as unverified. Either case
requires the reader to review the choice before adding a connection. Use verified
institution IDs in the same environment and review saved account and posting
evidence before making any changes to duplicates. A reconnect uses the saved connection's
original provider and environment even if the recommendation for a new link changed
or the original consent expired. Record consent expiry as a UTC timestamp ending
in `Z`. Missing, invalid or ambiguous values leave the consent status unverified.

Use the [MX Integration catalog](MX_INTEGRATION.md) to check an exact
institution and its reported products. The separate
[member check](MX_INTEGRATION.md#check-an-authorized-fictional-member)
counts observed account types for a connected fictional test member.
The [checking account test](MX_INTEGRATION.md#check-transactions-on-one-approved-fictional-checking-account)
reports posting and pending counts for one fictional USD account, with
separate counts for unsupported rows and postings outside the selected dates.
The [Finicity Sandbox reader](roadmap/P8-connectivity.md#mastercard-open-finance-us)
checks posted activity for a previously authorized fictional FinBank account.
It overlaps adjacent pages and repeats the page reads for longer histories.
Changing counts, row facts or order, or an account authorization change, stop
the observation. The check allows up to 20 transaction pages per pass and 500
rows per window. Both passes share the 15-second deadline and 1 MiB response
budget. Use a shorter window if the check reaches a limit.
The offline replay compares signed cents, a transaction date and a
separate UTC posting date against independent fictional evidence. An
unrelated account, an incomplete read or an ambiguous posting cannot
establish a match. The operator sees counts. These tests leave production
account types and coverage unverified.

The catalog comparison and replay fixtures run offline. The provider checks
use approved test accounts when explicitly enabled. The app still uses Plaid
for automatic connectivity and offers gated SimpleFIN review. A live second feed
needs approved provider access, coverage and consent checks on the approved tenant,
and the storage and reviewed duplicate handling described in the
[connectivity roadmap](roadmap/P8-connectivity.md#p81--a-second-aggregation-provider).

## Verify Mastercard testing access

On December 27, the Mintea US Sandbox project authenticated and found the
exact fictional testing customer. A separate account check after the initial
refresh returned one active USD checking account. From November 27 through
December 26, 2026 UTC, the transaction check saw seven posted credits,
no debits, no shadows, no zero amounts and no postings outside the window.
It wrote nothing to Mintea. This verifies the reader against FinBank.
Synthetic tests exercise withdrawal signs, multi-page changes and reissued
posting IDs. Debit signs and page boundaries still need independent checks
with provider data. Verify each real institution and account type separately.

The [reviewed import rehearsal](FINBANK_REVIEW.md) uses fictional postings
and a disposable database. Follow the [production plan](PRODUCTION_INTEGRATIONS.md#mastercard-and-other-bank-connections)
before implementing customer access.

Use the [access check](../scripts/check-finicity-access.mjs) only from an operator
workspace with an approved Mastercard Open Finance US Sandbox project and an
existing, approved fictional testing customer. Confirm the project and customer
privately before running it. Inject these settings for one invocation through
your private credential tooling. Keep the values out of shell history, logs and
client builds.

| Settings | What they identify |
| --- | --- |
| `MINTEA_FINICITY_ACCESS_QA=1` | Explicit opt-in to the credential and customer check |
| `MINTEA_FINICITY_SANDBOX_APP_KEY`, `MINTEA_FINICITY_SANDBOX_PARTNER_ID`, `MINTEA_FINICITY_SANDBOX_PARTNER_SECRET` | App key and partner credentials for the same approved Sandbox project |
| `MINTEA_FINICITY_TEST_CUSTOMER`, `MINTEA_FINICITY_TEST_USERNAME` | Exact testing customer ID and fictional username (6–255 ASCII letters, digits, hyphens or underscores) |

Run `node scripts/check-finicity-access.mjs` with Node 22. Finicity uses a shared
API host. The check authenticates once and uses the temporary token in memory for
one exact username lookup filtered to `testing`. It requires a single matching
ID, username and customer type with no further pages. It creates no customer,
reads no linked accounts and prints only a fixed status. Review your settings
before another invocation after an authentication failure. Mastercard locks the
partner account after five failed attempts. A `testing_customer_verified` result
confirms access to that testing customer only. Coverage and consent still need
their own evidence.
