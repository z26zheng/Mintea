# Statement text and payment card numbers

**Scope** · Prospective safeguards in this candidate. Verify the deployed
revision and the provider terms independently. A successful match check
does not establish PCI compliance or approval to store cardholder data.

## What a reader can do

1. Export only the transactions needed. Remove full payment card numbers
   from a copy before selecting it. Keep the original private.
2. Select the account and verify both the shown description and the bank's
   original text. If the warning lists line numbers, choose **Skip rows
   with possible card numbers** or **Choose corrected file**. A correction
   starts a new review. On Apple Card, deselect the affected purchases.
   For a flagged unassigned Rocket Money row, use a corrected file.
3. For other long references, **Skip flagged rows** leaves those rows
   out. **Keep full text** includes their original text in matching.
   A mask on screen does not change the underlying text. This choice
   cannot include a row blocked by the payment card check.
4. Rename a destination containing a likely card number or select a
   different one. Use a short suffix to distinguish accounts. If a
   matching category or group has a flagged name, correct it or import
   without that assignment.
5. Review the remaining rows, signed amounts, dates and audience. A row
   omitted before preview stays out of the request. If every row was
   omitted, choose a corrected file. Keep card details out of support
   email, screenshots, names and notes.

## Which data crosses each boundary

| Step | What the candidate does |
|---|---|
| File selection and mapping | The file reader parses the statement locally. The matcher uses the mapped fields, including narration assembled from multiple fields. It does not upload a raw file, filename or account-number column. Mapping a field into a description includes it in that description. |
| Preview, approval and retry | [The shared client](../packages/core/src/db/import.ts) checks **every included row** and the names it must send before starting the matcher. Both descriptions are checked separately. The API receives included dates, amounts, descriptions, line and classification flags, currency and account details. Structured requests carry binding fields and request IDs. A categorized CSV approval can include destination, category and group names. |
| Uncertain save | **Check for imported rows** repeats the included details without approval to add rows. Opening Activity avoids that transmission. A SimpleFIN receipt lookup uses household and request IDs only. Skipping an entry after Preview cannot withdraw its earlier transmission. |
| Saved entries | [The migration](../supabase/migrations/20261230020000_minimize_statement_card_numbers.sql) checks changed description, original description and notes on ledger writes. The first refused row rolls back the transaction, including any new import receipt. A matching preview, an unchanged field or a no-op replay need not write a row. Older clients can still transmit text and invoke matching before a storage refusal. |
| Other saved text | The same prospective database check covers account names, official names, masks and subtypes, institution names, merchant names and logo URLs, category and group names, tags, rule names and match descriptions, and saved Activity names and queries. Current app writes check user-entered labels and transaction edits. Typed Activity searches use the local check. An existing saved search can run by its ID and revision. |
| Automatic updates | New Plaid accounts retain their IDs and balances. Suspect account and official names are masked. Suspect mask, subtype and institution metadata are withheld. For transactions, a suspect original or merchant name is omitted independently. A safe label remains usable. When both are missing the ledger supplies a display label after merchant and rule lookup. The original remains null. SimpleFIN applies its own label masking before staging a review. The provider may already have processed the unmasked data. |

## Limits and follow-up

The [shared detector](../supabase/functions/_shared/paymentCardNumber.mjs)
and private SQL function look for complete groups of 12–19 decimal digits
with a valid Luhn checksum. They cover ASCII, a pinned set of Unicode
decimal alphabets, spaces, common dash marks, dots, slashes and selected
invisible separators. They ignore repeated placeholders, avoid slicing a
longer continuous ID and treat three adjacent four-digit groups inside a
four-by-four reference as part of that reference. A pair consisting of a
date-shaped value and a second date, short suffix or short decimal amount
is treated separately. No issuer check or external lookup runs.

Some ordinary references also pass a checksum. Some real numbers use
unrecognized formatting, include an intervening word, span separate
fields, have no conventional check digit or are visible only in an image.
The check is deliberately limited. It does not classify security codes,
expiration dates, bank credentials or every type of identifier.

There is no historical scan, field rewrite or purge. An unchanged older
value can remain visible in Activity, a saved reference, an export or a
download. Existing entries can still be hidden, corrected or removed.
Copying old text into a **new** record, including a split or rule, can
require correction first. A legacy note copied between two postings can
also cause a bank page to fail atomically. Review affected workflows and
the provider's retry behavior before rollout. Never print request bodies,
failed labels, screenshots with financial data or unfiltered errors.

Review the following separately before opening the service.

- Inspect [receipt handling](RECEIPT_LAUNCH_PRIVACY.md) with fictional
  records. New files stay paused. Existing images and PDFs can contain
  card details. An [edit to a receipt caption](../packages/core/src/db/receipts.ts)
  includes its previous text for conflict detection. Neither the caption
  nor the contents of an attachment are statement rows.
- Check [recurring plan names](../packages/core/src/db/recurring.ts),
  [goal names](../packages/core/src/db/savingsGoals.ts), household
  names, shared report titles and property address fields. Those
  independent fields do not have these new ledger checks. The
  property account name does.
- Include previous statements and approval records, fingerprints,
  imported account metadata, local caches, logs, support messages,
  failed request handling and backup copies in the retention review.
  A refusal at the ledger cannot remove a provider's copy.

Verify the applicable signed storage terms and any required
written approval. Establish correction, retention, incident and deletion
procedures before opening the service. No real records are required for
this rehearsal.

## Verification and release

Use fictional data only. These checks require Node 22 and the project dependencies.

```sh
node --experimental-strip-types --test --test-concurrency=1 \
  tests/statementText.test.mjs tests/statementStorageGuard.test.mjs \
  tests/accountDisambiguation.test.mjs tests/csvImportWorkflow.test.mjs \
  tests/guideTopics.test.mjs tests/backendRelease.test.mjs

MINTEA_LOCAL_STATEMENT_TEXT=1 MINTEA_LOCAL_PLAID_PERMISSION_WORKERS=1 \
  node --experimental-strip-types --test --test-concurrency=1 \
  tests/statementPrivacyLocal.test.mjs tests/plaidPermissionsLocal.test.mjs
```

Provide the [disposable database and worker tools](RELEASE.md#stage-the-exact-backend-before-merging)
for the second command. Compare the number of user actions, requests,
received approvals, added entries and receipts independently. In each
client, cover ordinary references, an original-only warning, omission,
an all-omitted file, a corrected replacement, a destination switch, an
interrupted approval, recheck and cancellation. Verify public Help and
Privacy with and without JavaScript. Repeat on the signed artifacts.

The [deployer](../scripts/deploy-backend.mjs) combines applicable worker
pauses in one maintenance interval. Before contract `20261230020000`,
pause exchange, transaction sync, the Plaid webhook and any installed
SimpleFIN bridge. Confirm the old workers have drained. Apply the new
migration after `20261229012000`. Verify function bodies, permissions,
trigger columns, table policies and the cleared revision, then deploy the
matching workers and recheck the holds. Verify automatic updates preserve
posting counts, review choices and cursor progress. Check webhook retries
and owner disconnection independently. If verification fails, keep
publication stopped and follow the [recovery procedure](RELEASE.md#recovery).
Do not unconditionally replay a transaction or remove a trigger to clear
a failed page.
