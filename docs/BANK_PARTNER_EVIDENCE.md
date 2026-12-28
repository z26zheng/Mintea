# Review a proposed bank connection beyond Plaid

Plaid remains Mintea’s only automatic bank feed. The
[catalog comparison](INSTITUTION_COVERAGE.md) can identify an account type worth testing.
Even a report labeled `production` describes supplied lists only. The offline check below
reviews one proposed automatic route for an explicitly documented Plaid gap. It cannot
authenticate a receipt, grant access, enroll a customer or enable a feed.

| Route | What the current evidence establishes | What still needs independent review |
| --- | --- | --- |
| Mastercard Open Finance US (`finicity`) | A Sandbox testing customer had a fictional FinBank checking account with seven credits and no debits. An active account under a testing customer still belongs to Sandbox. | At the last recorded check, company review was pending and production access had not been requested. Confirm approval for the business, purpose, US project, Connect and data products, then an active customer at the actual institution. The shared host and a working token establish none of these. |
| `mx` | The [Integration reader](MX_INTEGRATION.md) has simulated catalog and test-member results. Access to an approved Integration tenant remains unconfirmed. | Verify a separate production tenant, approved aggregation and data products, and a production member at the named institution in the reviewed market. An inquiry, Integration catalog or test institution is insufficient. |
| SimpleFIN Bridge | A separate subscription supports [gated, reviewed imports](SIMPLEFIN_ACTIVITY.md). Beta can involve real data. | Use `reviewed-import`. Forgetting a connection in Mintea leaves provider revocation to the reader. This route cannot count as an automatic feed. |
| Teller | Fictional rehearsals only. Development may involve real banks. | Enrollment, approval and coverage remain unverified. This checker rejects Teller and other unsupported providers. |

## Run offline with Node 22

Keep the two [authorized catalog files](INSTITUTION_COVERAGE.md#prepare-the-lists), completed
review and all source records outside Git and CI. A template starts unverified. Use a new
private file for each review. Replace `finicity` with `mx` for MX. Omit `--balances` when
the route requests accounts and transactions only.

```sh
node --experimental-strip-types scripts/check-bank-partner-evidence.mjs \
  --template finicity --balances
node --experimental-strip-types scripts/check-bank-partner-evidence.mjs \
  --check "$PLAID_LIST" "$PARTNER_LIST" "$PRIVATE_REVIEW"
```

Each input must be a local regular UTF-8 JSON file up to 2 MiB. The commands reject
symlink files, repeated keys and unexpected fields. The review check uses today in UTC.
It prints a fixed decision and reason without identities, references, paths or costs.
Exit 1 means blocked. Exit 2 means invalid input or invocation. Exit 0 on `--check`
means `evidence-consistent` only. Both `productionAccessVerified` and
`activationAllowed` remain false. The [synthetic tests](../tests/bankPartnerEvidence.test.mjs)
show how even invented records can be structurally consistent.

## Assemble the private review

1. Verify each source independently. Retain the original approval, consent, observations,
   cleanup receipts and invoice in the approved private workspace. Use separate opaque
   references for each finding, including sections of one document. Use `ref-` followed
   by 3–60 lowercase letters, digits or hyphens. Keep names of customers, account IDs,
   access tokens, vendor payloads, links and notes out of the review.
2. Both version 1 catalogs must cover the pilot day and today with `production` and
   `automatic` delivery. The `plaid` baseline must explicitly show unsupported coverage
   at the same institution, market and account type. Missing evidence or an overlap
   cannot establish this claim. Keep the candidate consent current on both dates.
3. Independently record the same `scope` in each group. Use the provider, environment,
   market (Finicity US, MX US or CA), canonical `institutionId`, provider’s numeric
   institution ID string or MX `INS-` GUID in `providerInstitutionId`, account type,
   exact `consentRevision` and sorted scopes. Use the candidate catalog authorization
   reference in `catalog` and distinct aliases for the approved `tenant`, `pilot` and
   contracted `billingUnit`. Keep catalog and receipt references distinct.
   Separate countries, institutions, account types and tenants require separate checks.
4. Record `checkedOn` and exclusive `expiresOn` in UTC `YYYY-MM-DD` from the evidence
   window for each group. Approval must precede or coincide with activity, followed
   by withdrawal and deletion. Verify the sequence privately for same-day events.
   Leave unknowns blank. Only set `kind` to `private-review` after the operator checks
   every source. Never relabel a test account, fixture or Sandbox project.

Use the following normalized outcomes for the corresponding receipt fields. Each
receipt also needs its own `reference`. These labels describe observations rather than
vendor product names.

| Group | Required outcomes |
| --- | --- |
| `approval` | `company`, `accounts`, `transactions` and any `balances` are `approved`. `purpose` is `personal-finance-approved` and `terms` is `contracted`. Finicity requires `production-project` for `tenant` and `connect-approved` for `link`. MX requires `production-tenant` and `aggregation-approved`. |
| `activity` | `institution` is `production-institution`. `subject` is `active-customer` for Finicity or `production-member` for MX. `consent` is `owner-household-bound` and `accounts` is `read`. Check `debit`, `credit`, `dates`, `pendingToPosted`, `correction` and any `balances` against independent records for `matched`. Verify `complete` pagination and `recovered` interrupted refresh. |
| `withdrawal` | `consent` is `withdrawn`, `futureReads` is `blocked`, `remoteAccess` is `revoked` and `localAccess` is `removed`. Check queued and in-flight work. Disconnect preserves saved history. |
| `deletion` | Separately exercise account deletion. Verify `deleted` local data, `deletion-confirmed` provider data and `reviewed` retention. Keep outstanding requests and unresolved retention obligations blocked. |
| `costs` | Verify `metered` usage, a `final` invoice and `matched` reconciliation. A quote or free test response cannot supply these receipts. |

For one reconciled product bundle, derive `expected` from contract terms and actual
usage, including minimums, retries, overlap and setup charges. Read `invoiced`
independently from the final bill. Both must agree on the inclusive closed period
(`from` and `through`) covering the activity day, the contracted `unit` alias, `units`, `currency`
(USD or CAD) and `totalMinor`. Use decimal digit strings up to 15 digits, without
leading zeros, for positive units and nonnegative total cents. Verify any zero cost on
the actual invoice. Reconcile complex bills privately before entering totals.

Complete the separate [production integration review](PRODUCTION_INTEGRATIONS.md#mastercard-and-other-bank-connections)
and [cost review](CONNECT_STRATEGY.md). A production adapter, owner-bound connection
storage, safe synchronization, duplicate review, release controls and separate
authorization for any pilot remain necessary. This check performs no network requests.
