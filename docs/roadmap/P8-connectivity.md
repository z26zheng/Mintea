[← Roadmap index](../PRODUCT_ROADMAP.md)

# P8 — Connectivity and specialty integrations

The current integration uses Plaid. Its transaction sync stages a full set of
changes before committing the cursor. Newly discovered accounts start private.
A pending charge that posts retains applicable user edits. Local fixtures
exercise interrupted pages, retries and concurrent refreshes. Validate provider
behavior and Link return paths against Sandbox separately.

When reviewing a CSV, keep the posting status and currency in the
statement. A pending row with a transaction date but no posted date is
skipped at its original line number. A separate **Pending** section or a
statement-wide currency notice needs a corrected export before review.
A purchase with a memo such as “Pending” still goes through normal row
review. [Review a bank statement](#review-a-bank-statement)

## Start without a bank

Creating a Mintea household does not create a Plaid developer account.
Start with a file, a manual account or a budget. On first setup the
client checks saved bank connections when the user opens bank options.
Only the separate **Connect a bank with Plaid** action starts Link.
One approved Mintea integration serves people identified by their
individual Mintea IDs. Each person authorizes their own connection.

After a successful exchange, the new client can leave the first import
running on the server. The app confirms the saved connection separately
from accounts and transactions. It rechecks saved rows for up to one
minute and offers **Retry sync** if setup remains incomplete. Switching
sessions stops the observation. A late retry of the same exchange does
not launch another provider job. An older worker can still finish in
the foreground. If a worker stops, use [refresh recovery](../PLAID_BALANCE_COSTS.md#separate-reading-data-from-contacting-a-bank)
on the existing connection.

## Choose a Plaid profile

After switching Mintea accounts on a shared device, Plaid may remember
a different profile. During first-bank setup on Home or Accounts, choose
**Use a different Plaid profile**. Enter the phone number associated
with that profile and choose **Continue with this number**. Mintea
keeps the number with the connection to identify the profile.

This option appears once Mintea verifies that you have no bank
connections of your own and no pending connection to review. Changing
the Plaid profile leaves your Mintea sign-in and household unchanged.
If the initial lookup takes more than 15 seconds, choose **Retry bank
connections**. You can still enter an account or import a statement while
the bank list is unavailable.

## Returning from bank sign-in

In a configured web Sandbox build, a bank can return to the same tab
to finish the original connection. A duplicate return, another sign-in
or an expired attempt leads to **Review bank connections**. The user
can check for a saved connection before opening Link again. Browser
history is cleared of return parameters before the app router starts.

The cold and expired web return in PR #126 checks connection status in
the current login and household. While it checks, **Review bank
connections** is disabled. A current `none` result offers **Import
statements** and opens plain `/import` with no account selected. Pending,
uncertain, legacy or unavailable results lead to **Review bank
connections**. A stale reply from a different login, household or Link
attempt cannot enable import. Verify this flow together with saved
authorization recovery after integrating the return change.
[Scoped web return](https://github.com/z26zheng/Mintea/pull/126)

If sign-in stops or its result is unclear, choose **Check bank connections**
under **Settings → Banks → Bank connections**. Check both the latest
attempt and the saved list. A bank can appear later. A clear check means
Mintea found no outstanding evidence at that moment. It cannot rule out
a late reply. **Continue to connect a different bank** permits a single
new attempt for a different institution. A new attempt or a change of
sign-in invalidates the earlier review.

**Can’t find your bank?** also works before opening Plaid. Statement
import is free. Reuse an account in the statement’s currency and check
possible duplicates before approving rows. [SimpleFIN Bridge](#preview-through-simplefin-bridge)
is available only to readers with access to that separate service and an
enabled Mintea integration. Institution and account-type availability can
vary between services.

If a new connection fails and there is no exchange to review, open
**Other ways to add activity**. Use the existing statement import or
check access to SimpleFIN where offered. After an interrupted browser
return, a verified clear status also offers **Record activity** for a
purchase you can enter yourself. An unresolved connection still needs
review before adding the same account.

On web, iOS and Android, known Plaid exit errors distinguish a rejected bank
sign-in or verification, a temporary outage and an unsupported connection.
Check credentials directly with your bank, then retry inside Plaid. An exit
without an explicit error returns to the previous screen. Use **Can’t find
your bank?** when you could not find a match in Link.

During **Reconnect**, an outage keeps **Reconnect** first and offers free
statement import as another way to keep Activity current. An unsupported
connection offers statement import first. From a verified bank or card
account, Mintea suggests that account for the statement. From **Bank
connections**, choose the matching account yourself.

If a saved connection has no bank name, expand its row in **Bank
connections**. The owner can see the linked accounts Mintea can verify,
including their type and last four digits when available. Open an
account from that list to check it before reconnecting or disconnecting.
If the account list is unavailable, check it again before relying on it.

In **Settings → Banks → Bank connections**, the general **Import statements**
shortcut can open an unselected importer if the saved list is unavailable,
the current household is verified and Mintea has no outstanding exchange to
review. An interrupted exchange still calls for checking the latest status
and the saved list before importing the same account.

When a saved connection is marked unsupported with `ITEM_NOT_SUPPORTED` or
`INSTITUTION_NO_LONGER_SUPPORTED`, its owner can reach import from the account
or the bank in Settings. From account details, the importer offers that
account once by name. Check the name and currency before choosing it. A
mismatch with the file hides the suggestion. An expired session or changed
access clears it. Starting from the general bank list leaves the destination
open for selection. Confirm the destination and review the proposed transactions.
Mintea keeps the connection and its history. A Family member can see when
updates stop on a shared account. Only the connection owner sees the diagnostic
and can manage the connection.

**Account setup pending** means Mintea has the bank connection and is
waiting for one or more accounts. Open **Settings → Banks → Refresh banks**.
This can happen when a balance is missing. It is separate from waiting
for transaction history. A request to renew access takes priority when
the bank requires one.

A permanent rejection during initial account setup or a reconnect can
also lead to this option. Mintea checks the owner and saved connection
version before recording the rejection. A reconnect response for a
different bank cannot establish the cause. When consent is revoked, a
delayed error or a sign-in webhook cannot restore access. Mintea must
verify the reconnected bank. Before importing any account, setup checks
that the saved connection still matches the version read before asking
the bank. If it changed, refresh again. A new, complete response clears
only a setup-specific rejection. Review any other problem separately.

Transaction and balance refreshes can have different results. With
[balance coverage protection](../../supabase/migrations/20261225134000_retain_plaid_balance_coverage_loss.sql),
a successful transaction download leaves any outstanding balance warning
in place. Check the latest balance with your bank. Statement imports can
fill gaps in activity but leave balances unchanged. A complete, current
balance update clears only the warning for
the endpoint that supplied the update. An older response, an empty or
partial observation, or a replay cannot clear a newer warning.
A rejected balance request never changes a balance or creates a snapshot.

When Plaid’s cached data omits a balance, Bank connections shows
**Some balances may be out of date** for the owner even after reloading.
A Family reader sees a generic bank update warning. Mintea keeps the last
amount for the missing balance and continues to update activity as available.
A complete current cached observation clears the warning. Check balances at
your bank while the warning is present.

Repairing access also retires every outstanding balance request. An
earlier reply cannot write to the ledger after a new refresh begins.
Open **Review bank connection** from the account for the affected bank.
If consent is expiring or expired, use **Reconnect** for transaction
access. Continue checking balances at your bank until a complete update.

An account missing from an incoming transaction can require another
account lookup. If that lookup fails, Mintea leaves the transaction
cursor unchanged and shows both the missed activity and the balance
limitation. The next refresh can retry the same activity.

The iOS build can claim a separate bank return path. A fresh launch
after the system terminated the app opens connection review. Android
uses its registered app package. Keep release checks open for hosted
association, Plaid registration, real Sandbox handoff and signed devices.
Production web OAuth remains outside this test flow.
[Setup and test matrix](../RELEASE.md#bank-connection-returns)

## Finish a saved authorization

1. Open **Bank connections** and choose **Check bank connections**. Check
   the saved list before opening Link again.
2. After a pending result and a verified saved list, choose **Review saved
   authorization** if it appears. Mintea shows when the authorization was
   staged and explains that it could not verify which bank it was. The
   preview expires shortly. Continue only if you recognize the attempt
   and the saved list has no matching connection.
3. Choose **Finish saved authorization**. Verify the connection in the
   list, then use **Refresh banks** to import available accounts and
   activity. If the confirmation reply is lost, choose **Check bank
   connections** to find the saved Item before trying again.

Recovery requires one eligible authorization staged within the last 24
hours and the original live login, household, membership and Plaid
environment. The current role must allow account changes, and the session
must satisfy the household's MFA policy.
An active exchange, ambiguous attempt, held grant, removal fence or
stale review can block attachment. Confirmation saves the local connection.
Only the separate refresh imports accounts and activity.

An older request can remain uncertain even if it was marked closed. If
Mintea has no record of the bank's decision, the request stays under
review. Waiting or signing out cannot clear it. An authorized operator
can reconcile the outcome with provider evidence, including when the
original login has expired. This review never reconnects the bank.
[Release checks](../RELEASE.md#saved-bank-authorization-checks)

## Posted purchase evidence

A committed bank sync can keep one latest observation for each posting,
linked to its item, account and original bank identifiers. Mintea stores
this evidence separately from the editable ledger. Existing transactions
receive no guessed observations during the upgrade. A replayed add cannot
replace a confirmed value. Ambiguous evidence blocks comparison.

A private owner can [review and restore one field](P1-smart-transactions.md#reviewing-bank-values).
The server checks the saved revision and observation revision again after
locking the relevant records. A different posting or a competing restore
invalidates the review. Verify both fields separately, then run a later
bank update to check that restored fields follow the bank again.

## Pending and posted activity

When an older pending charge has a revision later than its creation time, the
upgrade preserves its saved category and review state when the charge posts.
Both a bank refresh and a person could have advanced that revision. If the
category matters, check it against the final posting. Category suggestions
use separate evidence from explicit corrections on posted purchases. A
populated upgrade fixture checks that three matching bank-updated charges keep
their earlier categories without creating a suggestion. Three new owner
corrections on those purchases then produce a suggestion.

Plaid transfers and credit card payments use stable system category keys
when present, including after someone renames the category. Ordinary name
matches must be unique. The transaction writer preserves applicable user
category choices and explicit clears during pending-to-posted updates.

## Choose how to add an account

**Accounts → Add account** puts manual entry, statement import and a bank
connection together. The bank review opens the selected connection.
Verify the institution and account before reconnecting or removing it.
Starting from a manual account does not require a bank login. On phones,
the import, export and archive headers stay visible over long reviews.

## Review a bank statement

Open **Import transactions** from Activity, then choose **Choose
statement file** on web, iOS or Android. On narrow phones the import
action is under **Actions**.
Mintea’s file import is free. Choose a CSV export, an OFX, QFX or
QuickBooks Web Connect (`.qbo`) bank or card statement, or a CAMT.053
bank statement. The account picker shows only destinations that match
the file’s account type and currency. If the list is empty, choose
**Add manual account** or select another file.

When the file identifies a supported account type and currency, the
account form starts with those details. Select **Review type and currency**
to check them. **Use statement details** corrects an incompatible choice
and keeps the name and balance you entered. Use the amount owed for
a card debt or select **Credit balance** for a card in credit. The
suggestion stays in memory for the current sign-in, household and
access level. The account form URL contains no statement details. If the
form is reopened without a current suggestion, reopen the statement in
Import before adding the account.

After saving, choose the new account in Import. A changed account needs
a fresh selection. Confirm the source and destination, then choose
**Preview import**. Confirmation includes every row
marked new. For each possible match, decide whether it represents a separate
purchase. A pending match must wait. Cancel and choose a smaller export to
leave out a new transaction. Importing adds activity and leaves balances as
recorded.

The receipt offers **Update balance** for a confirmed import into an
eligible manual account you own. Check the current amount with the bank
or card issuer, then review and save it separately. The shortcut opens
the account you imported into. Closing it returns to the receipt and
preserves any other accounts still to import. Linked bank accounts and
SimpleFIN reviews keep their own balance workflows.

After an eligible single-account bank or card file import completes,
**Plan next import** offers a date one month ahead, using the last day
when that month is shorter. It defaults to one check-in. For regular
imports, choose **Monthly for 6 months** and review all six dates. If you
choose January 31, the next check-in is on February 28 in a non-leap year,
then March 31. Save one `.ics` file with all the reviewed dates. Each
all-day event is titled **Personal check-in** and contains no statement or
account details. Import one calendar file for those dates to avoid duplicate
events. Saving again from the same review gives you the same file. Mintea
needs no calendar permission. You still download and import each statement
yourself. The check-in is available
for supported bank statement formats and clean CSVs you confirm as one
account. CSVs that group rows by an account column can still be imported.

The OFX reader skips well-formed XML comments. Text resembling a bank
transaction inside a comment never becomes an entry.
QBO uses the same OFX reader and duplicate checks as QFX. Opening the same
statement again with a different extension still checks for matches.
These files read posted debits and credits, validate transaction identifiers
within the file and mask account identifiers. Use CSV or a corrected export
if the file contains multiple accounts, unsupported records, malformed data
or ambiguous corrections. Keep the same review open after an interrupted
submission and choose **Check for imported rows**. The reviewed destination,
reader and request ID bind the preview to the confirmation. A renamed
account, changed readers or a different file calls for a fresh review.

OFX, QFX and QBO entries marked `XFER` are listed under **Skipped**.
An explicit bank or credit card destination (`BANKACCTTO` or `CCACCTTO`)
also identifies a transfer, even on a row labeled as a credit or payment.
They stay out of matching, preview totals and import. A file containing
only transfers has nothing to post. Choose **Review activity** to check
both accounts. If neither entry is recorded and you own both manual
accounts in the same currency, use **Add activity → Transfer** to enter
the transfer.

A statement and a provider can disagree on the posting day. On a manual
account, Mintea offers a review when the dates are one day apart, the
signed amount and currency match, and the payee words agree even if the
punctuation differs. Check the reference number before keeping both.

For manual OFX, QFX and QBO imports, one posted purchase can explain only
one line. Mintea checks matching amounts on the same day first. If a bank
file has two identical coffee purchases on the next day and Activity has
one matching purchase, only one line is a possible match. Check the other
line under new purchases. Preview again if a prior review has changed.
A confirmed receipt still identifies rows you already imported.

If two stores charged you the same amount on Monday and one of those
charges appears on Tuesday’s statement, the Monday match can move to
an equally good alternative. This keeps both charges available for review.
Mintea keeps the stronger same-day match when the two differ in quality.
[Statement import contract](../../supabase/migrations/20261224120000_bind_reviewed_bank_statement_imports.sql) · [Matching rules](../../supabase/migrations/20261225161000_reassign_manual_statement_matches.sql)

### Review a Wallet selection on iPhone

An optional iPhone build offers **Review Wallet activity** at the start
of **Import transactions**. Choose up to 100 entries from one Wallet
account. Mintea shows posted USD debits and credits separately. It uses
the household time zone and shows the transaction date if it differs
from the posting date. Pending and unsupported entries have separate counts.

This is a temporary review. Mintea receives only the entries you choose.
**Clear review**, leaving the screen, locking the app or putting it in the
background clears the list. Mintea never sends this selection to a server,
adds it to Activity or uses a generic Wallet credit to infer a refund.
For a permanent Apple Card import, use the monthly file below.

The [picker](https://developer.apple.com/documentation/financekitui/transactionpicker)
is off by default. It requires an [opted-in iPhone build](../STORE_BUILDS.md#optional-wallet-transaction-picker)
and validation with an eligible signed device. The separate
[FinanceKit data access program](https://developer.apple.com/financekit/)
requires Apple's approval before direct account access. Neither a local
review nor a CSV import keeps a balance in sync.

### Apple Card monthly CSV

The development build accepts a monthly export from Wallet. On iPhone,
open Apple Card, tap **Card Balance**, choose a statement and select
**Export Transactions → CSV**. In Mintea, open **Import transactions**
and choose the file. Repeat for each month you want to add. Automatic
Wallet sync is still open.

- Choose your own USD credit card, manual or linked. If you need to create
  one, choose **Add manual account**. Check whether family members can
  see that card. Changing the account or its visibility needs a fresh review.
- Compare the purchase, refund and payment totals for the whole file.
  Mintea posts on the clearing date. Purchases appear as money out.
  Refunds and credits reduce spending. You can change their category in
  Activity to match the original purchase. Payments count as transfers
  even without a matching bank withdrawal. The account balance stays unchanged.
- Under **Choose rows to preview**, uncheck entries you want to leave out.
  Compare **Kept** and **Skipped** before previewing. A skipped entry stays
  out of both matching and import. After a save attempt, the selection
  and destination are locked to that request. If the reply is missing,
  choose **Check for imported rows** and review Activity before starting
  a new import.
- Preview the rows and check possible duplicates. The data sent for
  matching includes the transaction and clearing dates, description
  and signed amount, plus a marker for payments. A Friday purchase that clears Monday can match
  a Friday entry or bank authorization. The unused
  merchant, category and optional **Purchased By** columns stay out of
  Mintea. Check descriptions for any names or numbers you want to omit.
- Refresh linked cards first. Skip rows the bank can still send, including
  refunds and payments. A later sync can add a second copy. Use this
  option for history outside the dates your bank supplies.
- If a withdrawal also appears in Activity, link it to the payment to
  keep both sides out of spending and income. Mintea leaves the choice
  of withdrawal to you.
- If you moved the Credit Card Payment category out of a transfer group
  or Refunds & credits out of an expense group, return it to the right
  type in Categories. You can also reopen the file and skip those rows.
  A failed category check leaves the entire import unsaved.

The [Wallet import](../../supabase/migrations/20261226002000_classify_wallet_card_payments.sql)
uses the statement type to classify each credit. The description alone
cannot make a refund into a payment. Check the bank category before
hiding a duplicate. Reports use the category of the entry that stays visible.

The [reader](../../packages/core/src/domain/appleCardStatement.ts)
checks both dates, the USD amount, the type and its sign. Unexpected
types and invalid amounts stop the review. The
[database](../../supabase/migrations/20261225231000_review_apple_card_statements.sql)
checks the owner, card type and currency again. It checks nearby posting
dates when the amount and payee agree. One bank posting can explain
one occurrence, and pending holds stay out of the approved set. Repeating
a saved request reuses the original receipt. A newly selected file starts
its own review.

### CAMT.053 bank files

Choose a UTF-8 `.xml` or `.camt` export in version `camt.053.001.08`
or `camt.053.001.10`. Use one complete page of booked transactions
from a single bank account. Choose a checking or savings account in the
statement currency. Export CSV instead for batch payments, reversals,
unposted entries, multiple currencies or labels available only in
remittance notes. Mintea checks supplied entry counts, sums and a
single pair of opening and closing booked balances.

Parsing stays on the device. Check each description before you preview.
Mintea prefers the counterparty name and can fall back to the bank’s
transaction or entry text. Preview sends the displayed label, date and
signed amount to Mintea. Other notes, the file and its name, structured
account identifiers and bank reference fields stay out of the request.

For both linked and manual accounts, check **Possible matches** before
including a second purchase with the same payee, amount and date. A
single existing posting can explain only one statement row. Mintea can
also suggest a match when posting dates differ by a day. Only a receipt
from this review confirms a row was already saved. Importing activity
leaves recorded balances unchanged.
[CAMT parser](../../packages/core/src/domain/camtStatement.ts) · [Review rules](../../supabase/migrations/20261225080000_review_camt_bank_statement_imports.sql)

## Preview through SimpleFIN Bridge

SimpleFIN Bridge is a separate service for existing subscribers. SimpleFIN
handles its subscription and institution coverage. Mintea starts with Bridge
disabled. An approved pilot allows one Mintea reader. Access for all eligible
household owners and members requires a separate rollout setting.
[Operator setup and rollback](../RELEASE.md#simplefin-rollout-and-rollback)

During a [service pause](../SIMPLEFIN_ACTIVITY.md), an unsaved preview
expires. Check an interrupted save with **Check import receipt** before
trying again. When access resumes, refresh and review the activity again.
You can still forget an existing connection or import a bank file.

The default iOS and Android builds offer **Import → Manage SimpleFIN connection**
to check or forget saved access. Setup and new previews require platform
review, `MINTEA_NATIVE_SIMPLEFIN=true` in that build, and server approval.
After the server confirms availability, existing subscribers can sign in to the
same Mintea account in a browser and choose **Import → Open SimpleFIN** for
setup or previews. Free statement imports remain available on all three platforms.

When Plaid finds no eligible accounts or cannot support the requested
products, the recovery panel offers **Import statements** first. Check for
an existing account before adding another. New users can choose **Add
manual account**. People reconnecting an account can choose **Record
activity**. These actions leave the saved bank connection unchanged.
An unconfirmed bank setup still needs to be checked first.

Where setup is supported, **Settings → Banks → Can’t find your bank?**
and the help below Plaid Link explain the separate paid Bridge subscription.
Choose **Check SimpleFIN access** to check availability for your Mintea
household. Setup and transaction previews still require separate actions.
On native builds with setup disabled, the bank settings offer **Manage
SimpleFIN connection** for existing access. Free file imports work on both
builds. Close Import to return to the bank setup screen.

If Plaid needs a connection review, **Manage SimpleFIN connection** still
lets the verified owner check a saved Bridge connection or forget it.
This panel leaves the Plaid review open. It cannot start a new Bridge
setup, request a preview or open Import while that review is unresolved.

With approved test access, open **Import → Open SimpleFIN**. Wait for Mintea
to check your household’s account list. If you have no accounts yet, you can
connect, preview the source and add your first manual bank or credit card
account in the currency shown. You can also choose **Add manual destination
account** before requesting a preview. An unavailable account list needs
a retry. Setup and previews require a current session, household membership
and server approval.

Before saving rows, review the destination. It must be an active, visible
manual bank or credit card account you own in the current household. Use a
compatible statement file for an existing linked account.

Enter the one-time Bridge setup token and choose **Connect SimpleFIN**. Mintea keeps
the resulting read-only access encrypted on the server for the connection owner.

Choose **Preview transactions** to see balances and posted activity from
today and the prior 29 dates in your household’s reporting time zone. A
reserved attempt uses the hourly refresh even if interrupted. The preview
does not write transactions or balances. Pending transactions and unsupported
currencies are skipped, and provider warnings may indicate incomplete history.
Choose one source with posted rows and select its existing manual account in
the same supported currency. If that bank or card account is missing from
Mintea, choose **Add a manual account** from its preview card. Enter the
account type, name, opening balance and who can see it. The currency comes from
the preview. Cancel to return to the same preview, or save and continue to
transaction review with the new destination. This uses the preview you already
requested. If the account list refreshes before the save finishes,
Mintea checks the original request and the details you entered before
showing the preview again. The account change must be limited to that
one addition. Switching tabs, leaving Import or changing sign-ins clears
the preview. Check Accounts for an interrupted save before creating a
second account.

For a source with more than 20,000 posted rows,
use a shorter statement file or choose another eligible account from the same
preview. Only confirmed rows are imported. Recorded balances stay as entered,
and Family members with access to a shared destination can see its saved rows.

Each saved posting gets a private import receipt for the importing reader in
that household. If SimpleFIN returns the same posting, Mintea skips it even
after you edit, move, split or delete the saved transaction, or choose another
destination. If the bank changes the posting time, amount, currency or
displayed description, Mintea flags the change and skips the posting.
Compare it with Activity and make any confirmed correction manually.
Changing your reporting time zone can shift the date in a new preview.
That alone leaves the saved posting and its original date intact.

Earlier imports without a receipt still depend on transaction comparison.
If SimpleFIN changes a posting’s identifier, a saved entry may show up as a
possible match. Check the destination’s **Possible matches** before including
one of those rows. Each posted entry in the destination can explain
one incoming row. Mintea checks the same amount and payee on the same
day, then looks one day earlier or later. It considers a same-day
amount alone last. For example, when a coffee purchase posts a day
late and a bakery charges the same price, the saved coffee purchase
can match the coffee on the statement while the bakery stays new.

Mintea also compares the selected rows with posted activity in your other
active, visible bank and credit card accounts. A possible match
has the same currency, signed amount and bank description after masking long
numeric references on both entries. Mintea matches occurrences on the same
posting date first, then checks one calendar day on either side. Separate
transactions can share these details. Open an account under **Possible matches
in your other accounts** to see the line number, masked description, and signed
amount. Nearby matches show both the SimpleFIN and other-account posting dates.
Use **Next** to review additional rows or accounts. You can change the destination
or confirm that you want to import the selected rows there. Changing your selection
or a match requires another review before import. If the check fails, retry it
before importing.

This comparison uses the accounts you own and checks up to 10,000 entries
from one day before to one day after the selected date span. It runs again
just before saving. Activity in another account can change during the save.
The destination’s own duplicate checks still apply when Mintea writes the rows.

SimpleFIN defers possible matches to pending Plaid holds on your own
accounts of the same type. A card hold leaves a checking import available.
Mintea uses the hold amount and date received from the
bank, so changes you make in Activity leave the overlap check intact. For
an older edited hold with no bank amount saved, a matching bank payee and
exact bank day can still defer the row. For an older hold with an edited
date, Mintea can still use its authorization date if the bank supplied one.
A zero-amount authorization replaces the earlier hold amount. If a hold
settles while you save, review the updated list before approving it.
Mintea checks posted matches across cards and deposit accounts. An
edited amount on an older posted entry without a saved bank amount cannot
establish a duplicate. If the evidence behind a possible match changes
again, refresh the preview.

After submitting one account, selecting another source from the same
preview for that destination requires an extra confirmation before review.
Check Activity if the first submission lost its reply. Returning to the
first source alone does not trigger a conflict. The warning uses only the
open preview and clears with it.

Mintea waits up to 15 seconds for each connection request. Use **Check
connection** after an interrupted setup or an uncertain Forget result. If
setup is still pending, wait a minute and check again. If setup remains
unconfirmed, check access in SimpleFIN and revoke any authorization from
that attempt. Another status check cannot settle an expired request.
On builds that support setup, confirm that you checked the provider before
entering a new one-time token. The default mobile builds show the recovery
instructions and keep file import available.

After an interrupted preview, check the connection for the remaining
wait. Leaving Import, switching browser windows, hiding the tab, changing
reader or household, or sending the app to the background clears the preview.
An account access check that covers the review also clears it.

If the preview disappears during a save, return to the open Import screen
and choose **Check import receipt**. The original session can confirm how
many transactions Mintea saved, even if an entry later changed. The check
adds no rows and makes no request to SimpleFIN. A missing receipt can mean
the save is still finishing. Review Activity before trying again if the
save stays unconfirmed. Closing Import, switching users or changing
households clears the request ID from memory.

The server authorizes new imports from a preview for up to two hours. A newer
successful preview replaces the previous authorization and its comparison
references. Expired references can remain on the server until a successful
refresh or until the connection is removed.

Mintea’s server derives comparison references from SimpleFIN’s connection,
account and transaction identifiers. The app preview and the import receipt
omit the raw provider identifiers and posting timestamp. The receipt
keeps derived references for
the source, posting and reported details, plus Mintea IDs for the destination
and the saved transaction while it exists. The [save record](../../supabase/migrations/20261226130500_check_simplefin_import_receipt.sql)
also records the destination’s visibility. A receipt check requires the same
session and membership, a currently accessible destination and unchanged
visibility. The [replay and preview checks](../../supabase/migrations/20261226145500_reverify_simplefin_after_lock.sql)
verify the original session again after waiting for the destination lock.
When you approve a new import, the [ledger check](../../supabase/migrations/20261226160000_serialize_simplefin_ledger_review.sql)
also waits for edits to the destination’s existing transactions. A changed
amount or date can turn an apparently new purchase into a possible match.
Mintea asks you to review that match before importing. Switching readers,
households, sessions or Import screens clears the pending receipt check.

Choose **Forget SimpleFIN connection**, then **Forget connection**, to remove
Mintea’s saved credential and server preview references. This is available to
the verified connection owner while the feature is disabled or no destination
qualifies. Revoke access separately in SimpleFIN. Imported transactions and
private import receipts stay in Mintea. Mintea removes the receipts when the
importing reader’s membership in that household ends.
Refresh and import each require action in Mintea.
[Bridge developer guide](https://beta-bridge.simplefin.org/info/developers) · [SimpleFIN protocol](https://www.simplefin.org/protocol.html) · [Private posting reviews and receipts](../../supabase/migrations/20261226113000_review_simplefin_posting_receipts.sql)

Verify setup, timeouts, interrupted requests, the hourly wait and revocation
with a simulated Bridge and fictional accounts before enabling the integration.
Check the exact signed builds and test file-picker retries on physical devices.
[Operator checks](../RELEASE.md#simplefin-operator-checks) · [Candidate evidence](../PRODUCT_REVIEW.md#current-release-candidate)

## Multi-account statement import

Choose a UTF-8 file with a header row, up to 10 MiB. Web, iOS and Android
reject unreadable text before showing the preview. Android also accepts a
CSV offered by its file provider as generic data and checks the filename,
size and decoded text before use. Re-export the file as UTF-8 if the
original uses a different encoding. Comma, semicolon and tab separators
work with statements, holdings and dated balances.

For transaction CSVs, **Check the header row** can recognize a short
statement heading before the column names. Check the proposed line in
your file. Continue only when the skipped lines contain no transactions.
Canceling leaves your previous file and review intact. The preview keeps
the original file line numbers, including gaps and multiline descriptions.

This option looks for a single header in the first 16 lines and 16,384
characters. It requires a consistent number of fields and a date on each
transaction. Mintea recognizes simple titles, date ranges, standard account
labels, masked account numbers and plain opening or closing balances.
Mintea stops before column mapping when it detects a statement-wide
pending or currency warning, even above unfamiliar column names or
between purchases. This includes a currency written out in words, such
as “Statement currency: Swiss francs”, even beside a date or a numeric
reference. A pending or authorized section can split its status
across fields with a reference in between. A numeric reference beside
an account currency declaration can look like a charge. Mintea stops
the import in both cases.
A second recognized table after a purchase also stops the import, even
when its header includes an extra date. Export
each table separately so purchases keep their own currency and status.
A purchase memo can contain header words and commas in a semicolon-delimited
file. With column names on the first line, a missing amount stays in
row review even when the description mentions a status or currency.
Export posted activity for one account at a time and include the currency
and other identifying fields in the table. You can map custom column
names on the first line by hand.
If you go back while replacing a draft, choose whether to keep or discard
the earlier edits.

Amounts can use spaces to group thousands, including nonbreaking and
narrow nonbreaking spaces. Keep the same spacing throughout each amount
and use groups of three digits, as in `1 234 567,89`. Review the decimal
convention before importing. Mintea skips inconsistent groups.

An unused zero debit or credit does not choose the decimal format. Use
whole cents for statement transactions. A two-digit year that would put a
charge in a future year is skipped until you supply all four digits.

Choose **Import statements** during first-account setup or **Import**
in Activity. On a narrow phone, use **Import transactions** in an empty
ledger or find it under **Actions** when you have transactions.
The public Free plan links to the import guide. File imports work without a
bank connection, including transaction CSVs from Monarch Money and Rocket
Money. Searching for Monarch Money, Rocket Money or Mint CSV also opens
the importer. Once Activity verifies the account list, you can choose a
file before adding an eligible ledger, including when the existing list
contains only properties, hidden ledgers or unsupported currencies.
Use **Add manual account** in the destination card. Canceling the editor
keeps the current destination.

Saving one new manual account refreshes access. If the reader, household,
membership and existing account permissions still match, the same screen
recovers the file, format choices, source and checklist from memory. Choose
a destination and preview again. No prior posting approval is reused. Leaving
Import or switching readers clears the file.

Inspect the detected source accounts one at a time. Map each to its destination. Confirm
the delimiter, decimal convention, dates and debit or credit direction.
Preview again for each source. The review leaves the other accounts out
and flags currency mismatches. After a confirmed import, the receipt shows when other
accounts in the file still need review and puts **Choose another account
from this file** first. You can close the importer with **Done**. Repeat
an import to check duplicate handling before accepting any additional entries.

Choose **View period in Reports** on a confirmed file receipt to see activity
in that currency across your accessible accounts. The dates span the saved
rows visible in Activity. Skipped rows and possible matches left out of the
import do not extend the range. If another source has an unfinished mapping,
choose whether to keep editing before leaving for Reports.

The review masks recognized account and card numbers. An account identifier
or name takes priority over an optional card column. A row without a card
can still belong to an identified account. If a name points to conflicting
cards and there is no reliable account ID, choose a distinguishing source
column or separate the file. Card endings, credit limits and available
balances must never supply transaction amounts.

Check **Possible full payment card numbers** first. If either description
is flagged, choose **Skip rows with possible card numbers** or remove the
number from both descriptions in a copy and select **Choose corrected file**.
Rows omitted here stay out of matching, saving and a later comparison.
**Keep full text** cannot override this check. The detector can miss a
number or flag a reference by mistake. [Limits and rollout](../STATEMENT_TEXT.md)

Check **Numbers in descriptions** before previewing. Mintea looks for
possible account and reference numbers in both displayed and original
bank text. **Skip flagged rows** omits those entries from the duplicate
check and import. **Keep full text** sends their original descriptions to
Mintea during Preview. Anyone with access to the account can see those
numbers after import. To remove a number and keep the transaction, edit
a copy of the file first. Review a changed source or destination again.

For a Mintea transaction export, keep the original ledger columns. The
preview skips split allocations and checks the signed `Ledger amount`
against the source amount. A missing parent reference cannot make a blank
ledger amount count as a new purchase. Conflicting amounts, contradictory
split labels and repeated transaction IDs within the selected account need
review. A `Linked transfer` hint prompts a manual check. The CSV cannot
reconstruct the private side of a transfer or restore the original links.

A file with one fully identified source selects that source automatically.
Use the account and date controls to review Mint-style debit/credit exports
and signed exports. A currency named in an amount header, such as Apple Card’s
`Amount (USD)`, must agree with the destination and any row currency. If a CSV
includes an original bank description, such as Monarch’s `Original Statement`,
Mintea uses it to recognize a charge when its display name changed. Rows that
use an amount column with an unrecognized currency label are skipped.
If several columns are labeled as the row currency, keep the verified one
in the source file before importing. Date and decimal suggestions use only
otherwise readable transactions that match the selected destination currency.
An out-of-currency transaction or a statement subtotal can leave the date
order ambiguous, in which case choose the order before previewing.
If a file provides both transaction and clearing dates, check the mapped
date against the dates in the destination account before importing. CSV
posting timestamps can separate `YYYY-MM-DD` and `HH:mm:ss` with a `T` or
a space. Fractional seconds and a time-zone offset are optional. Mintea
uses the calendar date written in the statement, including when the time
falls on a different day in UTC.

For Monarch-style exports, a blank merchant can fall back to the original
statement text. Detailed Rocket Money-style headers can preserve the custom
or regular merchant name alongside the bank description and use the mapped
`Date`. Confirm the amount signs against a purchase and a refund before
previewing. Money in, money out and net totals are available once the format
is confirmed. Identical source names or account endings at different
institutions require a distinguishing source column or separate files.

In a detailed Rocket Money export, Mintea first checks the account number,
name and institution together. A row missing one of these starts excluded.
Choose the source, destination and amount format, then open **Review
unassigned rows** if the other two fields identify one source. Check each
line against the original statement. Selecting a line still requires the
usual currency, posting and duplicate checks.

If complete rows share all three fields but disagree on account type or
card number, Mintea blocks that source. Other unambiguous accounts in
the same file remain available. For example, two accounts named Daily
at one bank can share a masked ending. Use an export with distinct
account IDs or a separate statement for each account.

Mintea skips explicitly pending, voided, and unfamiliar posting statuses.
The importer recognizes Status, Transaction Status, Posting Status, Pending
and Is Pending. Duplicate status or pending columns require review in the
source file before importing.
These rows stay out of date and decimal format detection. Notes, tags and report exclusions stay in
the source file. Importing a statement does not recalculate a manual balance.

### Review transfer labels from a CSV

A label such as **Credit Card Payment** in a regular CSV can describe a
transfer or an expense. Check the warning in the preview and the receipt.
Visible entries still count toward income or spending until classified.
For example, a $100 payment imported on both sides can add $100 to both
income and spending, even when the net total looks right.

Choose **Review account in Activity** and open the entry. If only one side
is available, check the statement and choose a category in a transfer group
for a confirmed transfer. If both sides are present, verify the amount, dates
and accounts before choosing **Match transfer** under **Actions**. If the
label was wrong, categorize the purchase or income normally. No entry is
hidden or paired from the CSV label alone.

[Apple Card payments](#apple-card-monthly-csv) and
[bank-marked transfers](#review-a-bank-statement) in structured files have
their own checks.

An amount header such as `Amount CAD`, `EUR Amount` or `Amount (€)` must
agree with the destination, row currency and cell symbol. A dollar sign alone
cannot distinguish USD from CAD. Mintea checks the active debit or credit
column and rejects incompatible currencies without converting amounts.
`Is Hidden` and `Hidden` both preserve the flag. Conflicting duplicate columns
for identity, visibility, split or transfer evidence need correction first.

### Keep matching categories

After previewing, select the matching labels to keep on newly imported
rows. A label must identify one eligible income or expense category in the
current household. Transfer candidates, split parents, special categories
and ambiguous labels receive no suggestion. A purchase and its refund
can share a category. Skipping a match leaves that row uncategorized.
All new entries still need review. Existing entries are left as they were.

[Reviewed category assignments](../../supabase/migrations/20261221051000_review_csv_import_categories.sql)
use the existing matcher and commit with the selected rows. A stale category
or destination requires another review. The [active household check](../../supabase/migrations/20261221052000_scope_csv_imports_to_active_household.sql)
also covers older clients. A retained membership cannot authorize an import
after the reader has switched households.

Close, Escape and Back offer to keep or discard a mapping or unfinished
review. The prompt also appears when another mapped source has an
unfinished review. **Change source account** also asks before clearing
the current source’s row, category, or description choices. **Keep editing**
returns to that review. **Discard changes** opens the new source for a
fresh preview. Mintea keeps each source’s format and destination, and the
checklist keeps completed results. Picking a file or source alone leaves
the draft clean. A completed receipt with no other unfinished source can
close directly. Mintea holds the file and draft in memory.

### Reconcile the result

Local synthetic export fixtures cover a purchase and refund, missing
merchant names, duplicate source labels across different institutions, and
pending rows with a different date format. The import database tests verify
that an original bank description still finds an existing charge after its
merchant name changed.

For a file with multiple sources, the migration checklist keeps the destination
and result of each review visible until you close Import or open another file.
A source with only exact matches can be complete without writing transactions.
Skipped lines and unresolved possible matches stay visible for review. Preview
and commit each source separately. After importing, use **Preview again** to
recheck unresolved possible matches or unconfirmed results. If two sources
map to one destination, confirm that choice before previewing the second
source. Mintea rechecks the account and household before preview and import.

The **Awaiting bank posting** tab shows CSV rows that could correspond to
pending bank activity. Import the other rows while those holds are pending,
then preview the same source again after the bank posts them. On a linked
account, a hold removed by the bank stays eligible for matching for seven days
after the removal, since the posted charge can arrive in a later update.
Mintea shows when to preview again. A user-deleted hold does not start a wait,
and disconnecting releases the wait on accounts you keep. A posted exact
match counts as covered. If the bank changed the ledger since the preview,
review the updated result before accepting any rows. Apply migrations
`20261221020400` and `20261221020500` before deploying these clients.

The preview also flags a same-day, same-amount entry from a manual or
statement source when the description differs. Include the CSV line only
after checking that it is another purchase. Exact matches still count
occurrences so a file can contain legitimate repeated purchases.

For a CSV going into a manual account you own, Mintea also [checks the
previous and next day](../../supabase/migrations/20261227160000_review_adjacent_csv_postings.sql).
For example, if you entered a $24 purchase on Friday and the CSV shows
the same payee and amount on Saturday, that line waits under **Possible
matches**. The amount and direction must agree, along with the memo or
payee. An existing posting can explain only one line. Same-day matches
take priority. Linked accounts and structured bank statements keep
their own checks.

In a file preview, choose **Check account activity** under **Possible
matches**. Compare dates, descriptions and amounts, then use **Back to
import** to return to the file, mapping and row choices. Opening Activity
does not import anything. Only include a second charge after confirming
it is separate. Keep the app open because the file stays in memory.
This shortcut is unavailable during a live SimpleFIN preview.

When you include a possible match in an ordinary CSV, Mintea rechecks the
matching postings before saving. If the evidence changed, review the
refreshed rows and choose which ones to include again. This also applies
when keeping categories from the file.

With the [purchase date check](../../supabase/migrations/20261224040000_match_posted_csv_authorizations.sql),
a posted bank charge can also appear in **Possible matches** when the
statement uses the bank’s authorization date. The original description
and signed amount must match. The posting date may fall outside the file.
Exact matches and pending holds take priority. A bank entry can account
for only one row in a preview. A possible match stays out unless the
reader chooses **Include as a separate transaction**.

If an import reply is missing, choose **Check for imported rows**.
This previews the same file and reports how many selected rows have an
exact match now. Another client may have recorded those purchases.
Inspect Activity before including anything again. A stalled preview or
destination check offers **Retry preview**. Either check preserves the
original column mapping and number format while the form is open. Review
categories and possible matches again before approving a new import.

### Review late bank postings

Refresh a linked account before importing a statement. Mintea flags the
risk of a later bank posting when you choose a linked destination. Check
Activity after the next sync even if the review finds no matches.

If a bank posts an entry after you import a file, open **Import
transactions → Review transaction overlaps** and select **Review
overlaps**. Choose an account you own and a date range of up to 93
days. Mintea compares posted debits with the same original description and
amount. It looks for the same day, a matching bank authorization date, or a
bank posting within seven days. A matching authorization can fall outside the
selected range. A competing purchase outside the range can also make the
pair ambiguous and keep it out of review. Older imports without recorded
provenance appear as other ledger entries.

For a linked credit card, the review also checks positive credits and
refunds. It needs one bank posting and one nonbank entry with the same
currency, amount and a specific matching original description. A card
payment needs a bank classification for a credit card payment and a
recognized memo on each side. For example, Wallet’s **PAYMENT** can
match a bank’s **CARD PAYMENT**. The two dates must be within one day or
the bank authorization must match the date of the other entry. Mintea
leaves linked transfers, pending transactions and split entries alone.
Two plausible matches can prevent a suggestion even when one lies
outside the chosen dates.

For linked checking and savings accounts, Mintea can flag a deposit
or refund when the file entry and bank posting have the same amount,
currency and specific original description. The dates must match, or the
bank must report an authorization date equal to the other entry’s date
within seven days of posting. A generic label such as **ACH DEPOSIT**
or **MOBILE CHECK DEPOSIT**, a transfer, a payment or a competing
posting can rule out a match. A matching pending bank credit can also
block an earlier suggestion before you confirm it. The check recognizes
labels such as **ONLINE_TRANSFER_SAVINGS** even when the bank supplies
no category. If separate statement entries match the
bank’s posting date and authorization date, Mintea leaves both for
manual review, even when only one date is in the selected range.
The review leaves the ledger unchanged until the owner confirms a hide.

Compare the source, dates and details before choosing an extra entry to hide.
A bank posting stays visible. The hidden entry keeps its edits and
attachments and can be restored from Activity → Hidden. Undo is also
available in the review after a confirmed hide. The server rechecks both
entries, the candidate pair and who can see the account at confirmation.
If sharing or Family membership changes, review the entries again.
Both Hide and Undo check who can see the account. Apply migrations
`20261221026000`, `20261221026010` and `20261221038010` for debit review.
Apply the [card review](../../supabase/migrations/20261226000500_review_late_card_credits.sql)
then the [checking and savings review](../../supabase/migrations/20261226212000_review_late_depository_credits.sql)
and [transfer and pending checks](../../supabase/migrations/20261226225000_review_depository_transfer_evidence.sql)
in migration order before testing credits. Installed clients that use
the purchase-only review keep their original behavior.

A local database test found a December 3 authorization from a December 18–21
posting review. Hiding and undoing the extra entry preserved the bank posting
and restored the review pair. After a competing charge appeared, the server
withheld the pair and rejected a stale hide confirmation.

## Cancel an export during verification

Choose **Cancel CSV export** or **Cancel archive export** while Mintea checks
the preview one last time. Canceling keeps the preview for another attempt.
The control is available until the browser download starts or the system
share sheet opens. After handoff, use the browser or system controls.
[CSV export](P2-reports.md#csv-export) · [Portable JSON archive](P2-reports.md#portable-json-archive)

## Review a bank correction

An incomplete or failed batch leaves the previous cursor available for
retry. An ordinary bank removal takes the posted entry out of Activity.
A repost can recover the original transaction, notes, tags and splits.
A user deletion stays in effect.

A currency correction on a split or a bank change that breaks a transfer
match pauses the batch. In **Settings → Banks → Bank activity reviews**,
the connection owner sees when the review opened and can compare the
saved amount and date with the bank's correction or removal. Approval
covers the reviewed revision and can be withdrawn before refresh.
A split's old allocations stay in their original currency outside
current spending. If the earlier amount and currency return, the owner
can restore the original split.

If the bank removes one side of a matched transfer, the next refresh after
approval unlinks the pair and flags any remaining entry for review. That
leg can count as income or spending. The original bank entry can restore the
match automatically when it reposts with the same provider ID, date,
amount and currency and both original rows and accounts still qualify.
**Open current transaction** opens the returned entry when available.
The review shows **Transfer restored** for an automatically restored pair
and **Entry returned** when the original is back separately and needs review.

The paged review API is in `20261221012600`. Apply the budget correction
before the current bank transfer removal contract.
[Budget correction](../../supabase/migrations/20261221056000_reconcile_budget_split_adjustments.sql) ·
[Transfer removal](../../supabase/migrations/20261221057000_review_removed_bank_transfers.sql)

Local database fixtures cover stale approvals, retries and returned entries
that need review. Verify the removal and repost sequence with the provider
in Sandbox before rollout.

Link update mode verifies that the same Item returned. If disconnection
stops partway through, **Finish disconnection** continues the original choice
to keep or archive the accounts. A refresh without a usable balance keeps
the prior observation. Apply `20261221011800`, `20261221011900` and
`20261221011930` with the matching Edge functions. Repeat these cases
with the Sandbox provider, including a webhook racing a manual refresh.
When reconnect verification succeeds and history is still preparing, the
next retry continues the import without repeating consent verification.

## When some balances stay the same

**Refresh accounts** and **Refresh banks** read the latest available
Production balances from Plaid’s cache. Check the bank for a current
amount. Reconnecting verifies access and refreshes transactions. Neither
action spends a live Production request. Sandbox supports a live balance
read once per connection per hour.

Transaction history can update independently. Mintea records a zero balance when the bank returns zero
in the account currency. Missing amounts, omitted accounts and mismatched
currencies keep their previous amounts and observation dates.

A live balance warning distinguishes a partial update from a response with no usable
balances. If a retry only encounters the hourly limit, the warning stays
visible and the immediate retry action goes away. A later complete refresh
clears it. The real-time date in Settings indicates when at least one balance on
that connection refreshed in real time. Check the individual account’s balance history
before relying on a specific amount.

[Release checks](../RELEASE.md#partial-balance-refreshes)

## Additional providers

Plaid is the only automatic bank feed. A missing institution can still
use free [statement files](#review-a-bank-statement), including
[Apple Card monthly CSV](#apple-card-monthly-csv). The gated
[SimpleFIN Bridge preview](#preview-through-simplefin-bridge) lets an
existing Bridge subscriber review posted activity and choose what to import.
Bridge charges separately and Mintea does not refresh it automatically.

With a configured public support address, choose **Prepare bank coverage
email** under **Can’t find your bank?** in bank setup or Settings → Banks.
The same option appears after an unsupported bank response once Mintea has
ruled out an unfinished connection. Free statement import comes first.
The draft opens in your email app with a general subject and a blank template.
Add the institution’s public name, market or country, and the type of account
you want to connect. Leave out account numbers, statements and credentials.
You decide whether to send the message to Mintea support. If your email app
doesn’t open, copy the address to start a draft yourself.

Test Mastercard Open Finance US (Finicity) and MX against verified gaps
in the accounts readers need. Direct Wallet sync, vehicle valuation
and bill sync are separate plans.

## P8.1 — A second aggregation provider

Use the [institution reliability snapshot](../INSTITUTION_RELIABILITY.md)
to identify where another provider could help. It reports bands for
recorded failures, including both permanent Plaid coverage errors,
reconnect eligibility, pending setup and transaction sync freshness. The
operator query uses saved production connections.
Each institution needs at least 20 owners and 20 households. A disclosed
measure needs 10 owners and 10 households on each side. A hidden value
leaves the result unknown. Local tests use fictional connections.

The snapshot cannot count failed attempts before a connection was saved,
prompt delivery or failures repaired since the last observation. Pair it
with the coverage requests readers choose to email and verify that a
candidate can connect the affected account types. Compare actual freshness,
required permissions, duplicate handling and the price at expected volume
before enabling automatic aggregation. Verify current developer access
and commercial terms directly with [MX](https://docs.mx.com/).
The December 26 dashboard offered a login and a
[demo request](https://www.mx.com/request-demo/). An access inquiry is
outstanding. An approved MX tenant remains unverified.

The [MX Integration check](../MX_INTEGRATION.md) verifies an exact
institution against its catalog detail and reports available products,
OAuth support and operational status. An unnamed entry cannot confirm a
match. A separate [fictional member check](../MX_INTEGRATION.md#check-an-authorized-fictional-member)
counts the account types returned by one connected MX test institution.
It requires a second opt-in and reports no names, balances or identifiers.
For a reviewed checking account, the [transaction check](../MX_INTEGRATION.md#check-transactions-on-one-approved-fictional-checking-account)
verifies USD and the member and account details before and after the read.
It counts posted, pending and unsupported activity over up to 31 transaction
dates. A posting outside those dates is counted separately. The checks
have used simulated responses only. Verify individual account
types and coverage separately before recommending a route. The Integration
catalog can omit institutions that appear in production.

### Mastercard Open Finance US

Start with the [Quick Start Guide](https://developer.mastercard.com/open-finance-us/documentation/quick-start-guide/).
It describes a Sandbox project, testing customer and FinBank profiles.
Use only an approved Sandbox project and fictional identity. On December 27,
Mintea [verified testing access](../INSTITUTION_COVERAGE.md#verify-mastercard-testing-access)
and linked one fictional USD checking account in FinBank. After the initial
refresh, the previous 30 completed UTC days contained seven posted credits
and no debits. No entries were imported. We still need a known debit, a
page boundary and evidence for each real institution and account type.

Mastercard accepted the company details for onboarding. The submitted due
diligence application awaits Mastercard review. Production product access
has yet to be requested. Keep the testing reader separate
from the [production plan](../PRODUCTION_INTEGRATIONS.md#mastercard-and-other-bank-connections).
The [selected-row rehearsal](../FINBANK_REVIEW.md) verifies one-time review,
atomic saving and recovery after a missing reply in a disposable ledger.

The [read-only check](../../scripts/check-finicity-sandbox.mjs) uses a
short-lived application token. For the [account type check](../INSTITUTION_COVERAGE.md#observe-account-types-for-a-fictional-finbank-login),
pass `--accounts` and omit the account ID and date range. For transaction
history include all fields below. Inject the settings privately for one
invocation. Keep them out of client builds, shell history and logs.

| Settings | What they identify |
|---|---|
| `MINTEA_FINICITY_SANDBOX_QA=1` | Explicit opt-in to the FinBank read |
| `MINTEA_FINICITY_SANDBOX_APP_KEY` and `MINTEA_FINICITY_SANDBOX_APP_TOKEN` | The same Sandbox application |
| `MINTEA_FINICITY_TEST_USERNAME` | The exact fictional testing username, 6–255 letters, digits, hyphens or underscores |
| `MINTEA_FINICITY_TEST_CUSTOMER` and `MINTEA_FINICITY_TEST_ACCOUNT` | The testing customer and reviewed account |
| `MINTEA_FINICITY_TEST_INSTITUTION` and `MINTEA_FINICITY_TEST_LOGIN` | The institution and institution login IDs for that account |
| `MINTEA_FINICITY_FIRST_DATE` and `MINTEA_FINICITY_THROUGH_DATE` | Up to 31 completed UTC days, inclusive, in YYYY-MM-DD format |

Run `node --experimental-strip-types scripts/check-finicity-sandbox.mjs`
on Node 22. The [reader](../../scripts/bank-feed/finicity-sandbox.ts)
requests a testing-only lookup for that username and checks the ID and
type before reading the account. The last successful aggregation must
reach the end of the requested window. The reader rejects expired or
changed authorization. The provider shares one API host across
environments. Its [OpenAPI specification](https://github.com/Mastercard/open-banking-us-openapi/blob/d154f8fd597f80751badb1aaca716b0a9b4b7740/openbanking-us.yaml)
limits testing customers to mock institutions.

The command requests account transactions without pending entries. It
prints only counts for observed credits and debits, zero-value entries, [shadow transactions](https://developer.mastercard.com/open-finance-us/documentation/products/manage/transaction-data/understanding-transaction-data/#transaction-status)
and how many of the posted rows settled outside the requested window.
A shadow means the bank no longer reports a transaction. The check
never removes entries from Mintea. Zero-value entries still participate in
pagination and duplicate checks. Missing date evidence stops the check.
Failures return a fixed error code without provider responses or identifiers.
The provider orders by transaction date where available. A posted date can
differ. A February purchase that settled in March stays in the February
transaction count and contributes to the outside-window count. Offsets
can shift between pages, even when totals stay the same.
Verify known purchases, credits and a page boundary before relying on this
result. The check writes no data and starts no automatic feed.

The internal reader keeps exact signed cents, a masked description and the
UTC posting day. It also keeps the transaction day when Mastercard supplies
it. When that day is absent, the posting day still determines whether the
row belongs in the requested cohort. The command prints counts only.

The [fictional replay test](../../tests/observedBankFeedReplay.test.mjs)
uses mock MX and Finicity responses and separately specified expected
postings. It requires matching provider, account, date and amount evidence
before opening the private ledger preview. The tested fixture checkpoint
comes from the expected posting window. The provider's transaction window,
including an apparently complete offset read, supplies no checkpoint.

### Teller access

[Teller](https://teller.io/) advertises a developer tier. On December 26
we could not find an active signup path and the dashboard returned 404.
Its [quickstart](https://teller.io/docs/guides/quickstart/) requires an
application ID. Keep the rehearsal in Sandbox and exclude Teller from
launch plans until enrollment, permitted use, terms and coverage are
confirmed directly.

Teller’s [institution directory](https://teller.io/docs/api/institutions/)
lists provider IDs and products. On December 26 the public endpoint timed
out from the test network. An unavailable list leaves coverage unknown.
Even a matching institution name and a transactions product require a
separate check of the specific account type and consent on the approved
tenant. Keep unverified listings out of the [coverage comparison](../INSTITUTION_COVERAGE.md).

### Provider-neutral schema, done first

Any new aggregator must preserve the provider and environment of each
existing connection. Rehearse the change with populated accounts, budgets,
Family visibility, notifications and an older installed client.

- **Planned** — `plaid_items` becomes a `connections` table carrying an explicit
  provider, and `plaid_item_secrets` becomes its provider-agnostic peer
- **Planned** — `accounts.plaid_account_id` and
  `transactions.plaid_transaction_id` become provider-scoped identifiers, with
  uniqueness per provider rather than global
- **Planned** — preserve the distinction between the household default for new
  links and the environment already saved on each connection
- **Planned** — one provider interface behind the Edge Functions — link token,
  exchange, sync, webhook, remove — with Plaid and MX implementations. MX models
  a connection as a *member* belonging to a *user*, which does not map onto a
  Plaid Item one-to-one

### A canonical institution registry

- **Planned** — a canonical institution record mapping one institution to each
  provider's identifier for it, with a single name and logo
- **Planned** — one search result per institution, whichever providers reach it
- **Planned** — a routing policy stored as data rather than code: preferred
  provider per institution, changeable without a deploy as coverage and
  reliability move

Use fictional institution lists to design and test the registry. Plaid’s
`/institutions/get` requires provider credentials. Before seeding the registry
from Plaid or the MX Platform API, confirm current API access, pricing and
terms for using each provider’s institution list. Check coverage for the
markets and account types readers need.

The [offline coverage comparison](../INSTITUTION_COVERAGE.md) models verified
institution mappings, account-type coverage and consent terms from approved
local lists. Use it to distinguish confirmed coverage gaps from missing
evidence and rehearse the routing and reconnect rules with fictional data.
Plaid remains the automatic feed and the SimpleFIN review flow remains separate.

### Local transaction-only rehearsal

The [PostgreSQL test](../../tests/bankFeedPilotMigration.test.mjs) installs
the [private feed fixture](../../tests/fixtures/bank-feed/pilot.sql) in a
disposable database after loading the application schema. The fixture
accepts only a manually provisioned fictional Sandbox source. The
[fixture runner](../../tests/fixtures/bank-feed/runner.ts) has no network
client, public setup flow, scheduled runner or provider credentials. The
service-only database calls require the current owner’s
session, MFA when required, active Sandbox membership and an eligible
private manual deposit account in the explicitly recorded currency.
Sharing, moving, archiving or changing the destination’s financial type or
currency retires the grant. Changing the household’s bank environment also
retires it. The owner can revoke it while retaining the
transactions already recorded.

The runner collects at most 20 pages, 500 posted entries and 1 MiB of
fixture responses within 15 seconds by default. Page cursors last only for
that fetch. The final page supplies the observed date range and checkpoint.
The fixture checks the range against the household’s reporting day even
when a window contains no postings. An empty read at the current checkpoint
requires no write.

The service stages a private review with the exact destination, masked rows
and dates. A review authorizes confirmation for up to ten minutes and ends
earlier if consent expires. A newly staged review replaces the previous one
for that connection. Confirmation accepts only the review ID and rechecks
the session, membership, consent, source, checkpoint and destination before
writing. The review writes no ledger rows. The database saves the confirmed
checkpoint, posting identities, result and ledger rows together.

After a lost confirmation reply, the same owner can check the result by its
review ID from a current authorized session, even after locally stopping
the feed or after consent expires. The receipt returns a saved row count.
Checking it requires neither provider access nor a second confirmation.

An existing posting ID with different retained details or a possible match
in the reader’s eligible accounts pauses the review or confirmation. A same-day
match uses the signed amount and currency. An adjacent-day match also
requires the same normalized, masked description. Pending transactions
can change when they settle. A $10 restaurant hold and $12 charge on the
same purchase or authorization date with the same masked payee pause the
batch. For a matching amount and payee, check seven days on either side
of both dates. A hold removed by the bank still counts for 168 hours after
removal. A user deletion does not count. A possible duplicate leaves the
checkpoint unchanged. A similar memo can describe a distinct payment. The fixture
leaves that decision unresolved until the operator can reconcile the
source history. The review marks postings already recorded by the same feed.
Those postings are excluded from the overlap check, so separately identified
equal transactions can both be recorded. Missing pages leave the checkpoint
unchanged. Existing ledger edits, removals and the manual balance stay in effect.

The [server-side Teller reader](../../scripts/bank-feed/teller.ts) verifies
the reviewed enrollment, institution and open USD checking account before
reading transactions. Each refresh re-reads the full explicitly approved
window of up to 31 inclusive calendar dates, bounded by a trusted reporting
day supplied by the caller. A delayed or backdated posting inside that window
can be found on a later read. The reader follows Teller’s exclusive `from_id`
after each nonempty page and stops at an empty page within the 20-page limit.
An empty page ends the cursor traversal. A posting can arrive ahead of a
cursor that has already moved past it, so each result describes the postings
observed during that read. Closing a reporting range requires separate
reconciliation. The reader returns posted entries with exact integer cents
and masks long numeric references in their descriptions. The caller verifies
the sign convention against a known debit and credit.

The [Teller rehearsal](../../tests/tellerBankFeedMigration.test.mjs) feeds
mocked responses through the disposable fixture to exercise preview and
confirmation, late postings, pending-to-posted changes, failed continuations,
provider corrections and revocation before confirmation. The reader uses an
injected server transport and returns its observations in memory.
Verify the enrollment environment independently of the API host. Use
[Teller Sandbox](https://teller.io/docs/guides/sandbox/) for fictional tests.
Teller’s [environment guide](https://teller.io/docs/guides/environments/)
distinguishes development from Sandbox. Development connects to real banks
and permits up to 100 total enrollments. Deleting one does not restore a
slot. Production requires separate business verification and new enrollments.
Live reads require mutual TLS and an approved provider tenant. The local
test uses fictional data and mocked transport.

The Sandbox enrollment handoff issues a five-minute nonce tied to the
authenticated owner and session. A callback can omit `environment`, as in
the documented Connect example. The signed message always includes
`sandbox`, and an explicit conflicting environment is rejected. The
server verifies the signature against its provisioned key and atomically
consumes the nonce before checking only the reviewed checking account’s
metadata. The handoff returns a boolean and leaves transaction and balance
reads to their own workflows.
[Connect guide](https://teller.io/docs/guides/connect/) · [Handoff library](../../scripts/bank-feed/teller-enrollment.ts)

The standalone PostgreSQL store keeps one active challenge per owner and
session. It stores the nonce digest and a keyed digest of the owner/session
binding. Consumption deletes the matching row and checks expiry in the same
database operation. Run the setup as an operator in a dedicated Sandbox
rehearsal database. Grant `mintea_teller_challenge_store` only to the
authenticated server runtime, and supply one private binding key of at least
32 bytes to all its instances. Issuance clears expired records in batches of
up to 128. Invoke `pruneExpired()` periodically on idle installations to
clear expired rows between enrollments.
[Challenge store](../../scripts/bank-feed/teller-challenge-store.ts) · [Operator SQL](../../scripts/bank-feed/teller-challenge-store.sql)

The [opt-in account check](../../scripts/bank-feed/teller-sandbox.ts) sends a
single authenticated GET to the reviewed account path after signature
verification and challenge consumption. It refuses redirects and supplies
no client certificate. [Teller’s authentication guide](https://teller.io/docs/api/authentication/)
makes client certificates optional in Sandbox and requires them for
Development and Production. The same API hostname serves all three.
Tests replace the network with fictional responses.

The [Sandbox route](../../scripts/bank-feed/teller-sandbox-route.ts)
accepts same-origin JSON requests to begin or complete a check. Its host
must resolve the signed-in owner, session, workspace eligibility and
approved account on each request. Give every new approval a fresh review
ID. The route binds each challenge to that review and expires it at the
earlier of five minutes or the authorization deadline. A revoked approval
cannot return success. The response contains a challenge, a check result
or a generic error. Exclude request bodies from logs and traces.

No app build mounts this route. A hosted check still needs the live review
resolver, deployment of the private store and its cleanup schedule,
confirmed conversion from Teller’s wire signature to raw Ed25519 bytes, a
verified Sandbox application with its signing key and a browser Connect
check. The [route tests](../../tests/tellerSandboxRoute.test.mjs) use a
fictional signature encoding and simulated account responses.
[Enrollment fixture](../../tests/tellerEnrollment.test.mjs)

```sh
node --experimental-strip-types --test tests/tellerChallengeStore.test.mjs
```

The [fictional Teller evidence check](../../tests/fixtures/bank-feed/teller-evidence.ts)
takes an injected mock transport and independently specified withdrawal and
deposit IDs, dates and absolute cent amounts. It requests one row per page
and checks the sign convention against both observed postings after the
reader reaches the empty final page. It returns the convention or a fixed
failure reason.
Run the focused fixture check with Node 22.

```sh
node --experimental-strip-types --test tests/tellerFictionalEvidence.test.mjs
```

A live pilot needs an approved provider tenant, verified account-type
coverage and consent, a reviewed account binding and history overlap check,
and a provider-specific authorization, correction and remote-revocation
workflow. Balance observations and pending transactions need their own
verification. The fictional consent and local revocation exercise the
write boundary without authorizing access to any provider.

### Cross-provider duplicate detection, before MX goes live

[Account matching](../../packages/core/src/domain/dataTrust.ts) currently
requires two distinct Plaid connections. Within one environment,
`sameInstitution` compares provider IDs when both are present. Otherwise
it checks the normalized institution names. A shared name or the same
last four digits alone cannot prove that two accounts are the same.

Before routing a bank through a second aggregator, map provider-specific
institution IDs to a verified institution record. Test both directions of
a relink with overlapping history, a missing ID, a different currency and
two legitimate accounts ending in the same digits. Apply the same
eligibility rules to suggestions and the server’s reviewed merge. Show
the user which account and postings would be kept before any change.

For Plaid, duplicate suggestions and merge review require the same
verified environment on both saved connections. Changing the household
default applies to future links. Existing Sandbox and Production
connections keep their original environment and cannot be merged with
each other.

### The connect experience

[Bank settings](../../apps/mintea/components/settings/BankSettings.tsx)
shows the connection owner **Plaid Sandbox** or **Plaid live** after
checking the saved connection. A shared connection or an earlier server
that omits the environment gets no label. Expand any connection you own
to see the linked accounts and their last four digits when available.
The account links open the selected account even when names match.
If a saved environment changes during authorization review, check the
connections again before finishing.

- **Planned** — institution-first connection: the user searches for their bank,
  and the provider is resolved behind it
- **Planned** — an alternate provider available through progressive disclosure,
  surfaced prominently only after a connection has actually failed
- **Planned** — the provider pinned to the connection at creation and used by
  every later sync, refresh, reconnect and disconnect, exactly as
  `plaid_environment` already is
- **Planned** — reconnect that never reroutes to the other provider; repairing a
  connection through a different provider does not repair it, it creates a
  second one and leaves the first broken
- **Planned** — a failed attempt offering one retry by another route, never
  switching silently mid-flow
- **Planned** — show the provider for additional connections in the same
  place in Settings so support can identify the service to contact

The provider must never be a *required* decision and should always be an
*available* one. Monarch — which routes through Plaid, Finicity and MX — defaults
to a recommended provider and hides the alternates behind a `…` icon beside the
institution name. That escape hatch exists because when a bank will not connect,
*try another way* is the only self-service answer there is.

### Finish linking a bank

Mintea saves a linked bank before importing account balances. The
first balances and their dated snapshots save together. Refresh resumes
setup for a saved connection. If no connection appears after an
interrupted sign-in, review the latest attempt before trying again. If some accounts are still missing values, Refresh in
Accounts resumes setup using cached bank balances. New accounts are private
until their owner shares them.

### Balance freshness

Cached and real-time reads receive distinct, ordered start times under the
connection lock. The database recognizes retries of the same request type.
A late cached response cannot claim credit for an earlier real-time write.
A local test simulated equal and slightly reversed clock readings, then
verified the latest account balance and the paid-read cooldown.

### Disconnect a bank

The member who connected the bank can disconnect it and keep its accounts
as manual accounts, with their last recorded balances, history, visibility,
and reporting settings. Pending bank activity stays pending. Choose Remove
from reports to archive those accounts and exclude their activity from Mintea
lists, reports, and exports.

Disconnect stops new refreshes and asks Plaid to revoke the connection. It
uses the balances Mintea already has. After Plaid confirms, Mintea applies
the chosen disposition and removes the connection and credential together.
Retry with the original account choice if the request is interrupted.

Individual linked accounts can be removed while the connection still has
another active account. Removing the last account opens the disconnection
choice. Mintea checks the current account list before sending the request to
Plaid, so a newly added account requires a fresh review.

### What happens after a switch

- **Planned** — automatic detection of the duplicate a provider switch creates,
  with the existing dry-run merge offered directly from the connection that was
  replaced

This is where Mintea can be plainly better than the competition rather than at
parity. Monarch leaves the aftermath manual: connecting through a new provider
produces a duplicate, and the user is expected to notice, run a Transfer Tool to
move balance and transaction history across, then delete the leftover account.
Mintea already detects duplicates and merges them in one transaction with an
impact summary. Switching provider should end with an offer to merge, not with
homework.

### Operational cost

- **Planned** — per-provider webhook verification; Plaid's ES256
  `Plaid-Verification` JWT check does not generalize
- **Planned** — per-provider error translation in `connectionHealth.ts`, which
  today maps Plaid codes to plain language
- **Planned** — per-provider secrets, environments and sandbox fixtures, and a
  second set of failure modes to monitor

### Non-goals

- Exposing the provider as a required choice at connection time.
- Migrating existing connections to a new provider automatically. Moving one is
  disconnect, reconnect and merge, and only on explicit user action.
- Rerouting a connection to another provider during reconnect.
- A third provider. Two is already two vendor relationships.

### Success measures

- Connection failures at the institutions the reliability report identified drop
  measurably, and that report is the reason the provider was added.
- No user is asked to choose a provider in order to connect successfully.
- The same account reached through both providers is detected as a duplicate and
  offered a merge, with no manual history transfer.
- A repaired connection stays on the provider it was created with.
