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
   window. A pending marker on an active entry stops an inconsistent
   posted-only read. Shadow and zero-value entries can still count toward
   the page without becoming choices. Amounts, numeric identifiers and page
   counts are checked against their original JSON digits. Duplicate JSON
   fields stop the read.
2. Choose rows from the masked descriptions, posted dates and signed cents.
   The staged review shows the destination and exact selection and expires
   after ten minutes or when the local grant expires, whichever comes first.
   A new review supersedes the earlier one. Selection and staging leave the
   ledger untouched.
3. Confirm with the review ID in the same session. The database rechecks the
   reader, destination, consent and possible ledger overlaps. A selected
   posting that could match an existing transaction or pending hold blocks
   the save. Pending-hold comparisons use both the purchase and posted dates
   when available, including settlements whose amount changed. Changed
   details for a saved posting ID call for manual reconciliation. If two
   selected IDs have identical observed facts, or a new ID repeats the
   facts of a saved posting, the review stops. This applies after the saved
   ledger row is edited or deleted. A live same-payee, same-amount entry
   from the same connection can also block a reissued ID with a nearby
   posting date. Ledger rows, posting identities and the receipt commit
   together. The import preserves the recorded balance and its history.
4. If the confirmation reply is lost, check the receipt by review ID from
   a current authorized session for the same reader. It returns the original
   number of rows saved. A retry returns the original result. Re-observing
   the same posting preserves ledger edits and deletions.

The reader rechecks one overlapping row at each page boundary. It then
reads every page again in reverse order for a multi-page observation.
Counts, row order, account identity, status, signed cents, dates and
descriptions must agree. The second pass catches changes inside a page
that preserve the total and its boundaries. The final account read checks
the reported aggregation and authorization again. All requests share the
same deadline and response-size budget. The result describes activity
observed in those reads. Coverage checkpoints, provider-driven deletions
and automatic refresh are outside the rehearsal's scope.
The test exercises injected failures and repeated requests in one database.
Independent database clients, hosted authorization and real FinBank coverage
require separate verification. The reader checks provider authorization when
reading. Confirmation checks the local fixture grant.

See the [P8 connectivity roadmap](roadmap/P8-connectivity.md#mastercard-open-finance-us)
for the separate Sandbox read and the evidence needed before evaluating real
bank coverage.
