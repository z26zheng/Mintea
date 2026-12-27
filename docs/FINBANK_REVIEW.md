# FinBank reviewed import rehearsal

The rehearsal lets a fictional Mintea reader choose posted activity returned
by the [Finicity Sandbox reader](../scripts/bank-feed/finicity-sandbox.ts) and
confirm it for one private, manual USD deposit account. The test runs the real
reader against synthetic responses and writes to a disposable in-memory
PostgreSQL database. It requires no credentials.

Run it from the repository root with Node 22 and the workspace dependencies
installed.

```sh
node --experimental-strip-types --test tests/finBankReviewedImport.test.mjs
```

## Review and recovery

1. A fixture grant binds one fictional FinBank customer, institution, login
   and checking account to the reader's private manual USD deposit account.
   The reader checks the testing customer and account, then observes up to
   31 completed UTC transaction dates. A purchase can settle after that
   window. The choices omit pending, shadow and zero-value entries.
2. Choose rows from the masked descriptions, posted dates and signed cents.
   The staged review shows the destination and exact selection and expires
   after ten minutes or when the local grant expires, whichever comes first.
   A new review supersedes the earlier one. Selection and staging leave the
   ledger untouched.
3. Confirm with the review ID in the same session. The database rechecks the
   reader, destination, consent and possible ledger overlaps. A selected
   posting that could match an existing transaction or pending hold blocks
   the save. Changed details for a saved posting call for manual
   reconciliation. Ledger rows, posting identities and the receipt commit
   together. The import preserves the recorded balance and its history.
4. If the confirmation reply is lost, check the receipt by review ID from
   a current authorized session for the same reader. It returns the original
   number of rows saved. A retry returns the original result. Re-observing
   the same posting preserves ledger edits and deletions.

The rehearsal treats pages as observed activity. Coverage checkpoints,
provider-driven deletions and automatic refresh are outside its scope.
The test exercises injected failures and repeated requests in one database.
Independent database clients, hosted authorization and real FinBank coverage
require separate verification. The reader checks provider authorization when
reading. Confirmation checks the local fixture grant.

See the [P8 connectivity roadmap](roadmap/P8-connectivity.md#mastercard-open-finance-us)
for the separate Sandbox read and the evidence needed before evaluating real
bank coverage.
