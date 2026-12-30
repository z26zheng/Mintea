[← Roadmap index](../PRODUCT_ROADMAP.md)

# P1 — Smart transaction workflow

The development branch supports the first recorded transaction, a weekly
review and correction of existing activity. Activity keeps search, filters and
list position when an entry opens and access stays valid. The editor saves
related changes together. [Editing saved activity and Undo](#editing-saved-activity)

### Find a purchase

On a narrow phone, open **Actions** to refresh, import a statement or
select several transactions. **Add**, Search and Filters stay on the
page. Closing Import returns to Actions. On wider screens the tools
appear directly above the list.

Search for `coffee seattle` to find `COFFEE SHOP #123 SEATTLE`, or a
purchase with Coffee in the merchant name and Seattle in the memo. The
matcher first looks for a literal fragment in the merchant, description,
bank description or note. For two to eight plain words within 160 characters
it also looks for all the words in any order. Digits and punctuation
keep a search literal. Separate split rows cannot contribute words to
each other. The same rules apply when opening a saved search, so existing
saved phrases can return additional matches within the reader’s access.
[Search migration](../../supabase/migrations/20261225060000_find_activity_by_words.sql)

A search for `café` also finds `Café-43` when the imported description
stores the accent separately. Accents still matter. A percent sign or
underscore must appear in the reference to match. The saved search keeps
the original text. [Unicode handling](../../supabase/migrations/20261225180000_normalize_activity_search.sql)

Activity lists the newest transaction date first. Within one date, a newly
recorded purchase appears before earlier entries. A purchase dated yesterday
stays in yesterday’s group. Mintea uses the recorded time, which can differ
from the time a card was used. Equal timestamps have a stable order.
When a household member splits a purchase, category results keep the
original purchase time. Splitting a morning purchase after dinner leaves
it below that afternoon’s purchases.

Regular lists, filtered results and private saved searches use that order
before selecting a page. Within an exact timestamp tie, Activity orders by
the original purchase ID and then the displayed row ID. Allocations stay
with their purchase when it is split between page requests. The next page
uses the last date, full recorded timestamp, purchase ID and row ID.
Preserve the fractional seconds from the server.

On web, activate **Load more** with the keyboard to move focus to the
first newly loaded transaction. The list may need to scroll before that
row appears. For 125 matching entries, two requests should focus entries
51 and 101. Tab should then reach entry 102. If the last request finds
no more transactions, focus moves to the end of the list. If the request
fails, the same control offers a retry. Moving elsewhere while waiting keeps
focus there. The search field and Clear button have separate focus outlines.
On very short screens, **Show results** stays in the web tab order even
after leaving an empty search. Dates scroll with the purchases until
there is enough room to pin one without covering the first entry.
[Release checks](../RELEASE.md#rehearsal-and-verification)

From **Accounts**, open the account and select **Activity** to look through
its transactions without changing the main Activity search. **Back to
account** returns to the original account. Clearing an account search
keeps it scoped to that account.

From a saved purchase, choose **View account** to open its account. For
a transfer that shows both accounts, the button names the sending or
receiving side of the current entry. Finish or discard edits first.
Returning from the account keeps the purchase open and restores focus
to its account button. If access changes, reopen the purchase to check
the current details.

Workspace Search understands phrases such as “add income”, “record refund”
and “record transfer”. Check that the opened form has the expected type
and that the intended account is still eligible before saving.

### Record a transaction

Opening **Add transaction** from a single eligible account in Activity
preselects that account. If the filtered account is hidden or no longer
available, choose an account explicitly before saving. Even a single
remaining account needs a choice. The form keeps the amount while you
decide. A lost response leaves the submitted details
locked in the open form. **Retry recording** reuses the same request ID,
amount, date, account and receipt choice after checking the reader. A
definitive rejection of the first request allows corrections.

If a save or a retry takes longer than 15 seconds, Mintea offers **Retry
recording** and **Close**. The original request may already have reached
the ledger. For entries with a recovery key, **Activity → Check recording**
looks up the receipt without recording another entry. A stalled lookup
also ends after 15 seconds and can be retried.

When recording an entry, Mintea checks that each account is still private
or shared as shown on the form. If the [sharing check](../../supabase/migrations/20261223014000_review_recording_visibility.sql)
fails, neither side of a transfer is saved. The draft stays open. Review
the refreshed notice before recording again, especially if the description,
memo or tags include private details. Rechecking an already saved entry
returns its original receipt if the reader still has access.

On the first account confirmation, **Record activity** opens the verified
account. The same shortcut is available from eligible account details.
A direct save shows the amount, date and account. Transfers show both
accounts. **Done** returns to the previous screen. From Activity, the
result offers a link to the saved entry without changing the current
filters. When a verified save, edit or Undo falls outside those filters,
Activity explains why the entry is missing. A pending search or a partial
page alone cannot establish that a filter excludes the entry.

The first-account path keeps the original Activity search and filters in
memory while access to the new account is verified. For example, record an
expense from **Money in** and choose **Done**. The filter stays selected.
Choose **View transaction** to open the expense. A change of login,
household or unrelated account access ends this handoff.

From a split allocation, **Open split editor** takes you to the original
transaction. Back returns to the part you were reviewing. If the split has
changed, reload the part before saving. **Remove original transaction**
removes all parts. To correct the allocation, use the split editor.

In Overview, Recent activity groups the two sides of a verified transfer
when both are available. Choose **From** or **To** to open the corresponding
entry. Unmatched rows keep their own links.

Before you record an expense, income, refund, or transfer, the selected
manual account explains that recording leaves its balance unchanged. A
transfer leaves both balances unchanged. Update balances in Accounts.
When Activity offers **Review balance**, it opens the account used for the
entry. A transfer can offer **Source balance** and **Destination balance**
separately. Check each balance against the corresponding statement before
changing it. For a connected account, the bank updates the balance and a
manually recorded entry can duplicate a later bank import.

While a search changes, Activity clears the previous matches and pauses
pagination. Returning from a purchase on the web restores focus to its row
or the search field if that row is gone. **Clear filters** keeps the text
query and the selected review scope.

New entries, single edits and bulk categorization explain how a credit
offsets an expense, how a reversal reduces reported income, and when Budget
excludes a category. Categorizing an entry as a transfer leaves the two
accounts unlinked. Use a linked transfer to record both sides.

### Check an interrupted save

Closing a submitted form cannot undo a transaction that already reached
Mintea. Open **Activity → Check recording** to look up the original request.
The same option appears in Add activity. **View transaction** opens the
confirmed entry. **Done** clears its check. If the check cannot confirm a
save, review Activity before recording again. **Start a different entry**
keeps the earlier check available. No check submits a transaction. After a
lost reply Mintea refreshes Activity, spending and reports because the
transaction may have been saved.

The [lookup](../../supabase/migrations/20261222143000_check_manual_recording.sql)
requires the original session, current household membership and access to
both sides of a transfer. Up to eight request keys are kept for at most
24 hours in the original browser tab or the app on this device. They contain
no descriptions, amounts or credentials. A new browser tab, a new login,
cleared storage or an expired check can leave only the Activity list for
review. In the transaction form, choose **Review recent Activity** to
clear the previous filters and check for a saved entry before typing it
again. If you started another draft you can keep editing it or explicitly
discard it before leaving. Absence of a confirmation is inconclusive.

### Correct the account on a purchase

For an eligible manual entry, open **Actions → Move to another account**.
Choose a destination, check both names and confirm **Move transaction**.
Choosing an account opens a ten-minute review. Choosing again from a
refreshed list, even on another device, replaces the previous review.
If two choices use the same list, only the first one the server accepts
takes effect. Refresh before choosing again. If the review expires,
select the destination again before confirming.
The original entry, its tags and its private receipts stay together. Account
balances are recorded separately. If Activity was filtered to the original
account, choose **View moved transaction** to check the destination.
Returning to Activity keeps the original filter. To reverse a move,
review a move back.

Both accounts must be active, private manual accounts belonging to the
same person and household, in the same currency. Property and investment
accounts are excluded. The entry must be posted and recorded in Mintea.
Linked, split, hidden or assigned entries and recorded payment evidence
are ineligible. A matching entry at the destination blocks that choice.
A changed account or transaction requires a fresh review.
If the reply is lost, choose **Check saved transaction**. Closing and
reopening the editor or adding another account leaves the request open.
Mintea keeps the pending request private during a temporary verification
failure. Verifying the same household in the same session restores it.
Mintea refreshes both accounts before it offers **Retry move** for the
original request. A failed check or an unrelated edit, such as a new memo,
keeps the move open. Check again when the connection returns.
If a rename or another change invalidates that request,
the server retires it before allowing a fresh review. A delayed copy of
the old request can no longer move the purchase.

[Move checks](../../supabase/migrations/20261222134000_move_manual_transaction.sql) · [Interrupted moves](../../supabase/migrations/20261225141500_check_manual_transaction_move.sql) · [Expiring confirmations](../../supabase/migrations/20261225143000_bound_manual_transaction_moves.sql) · [Concurrent choices](../../supabase/migrations/20261225143500_guard_manual_move_preparation.sql)

### Remove a recorded transfer

On either entry, open **Actions → Remove transfer**. The review shows both
accounts, the amount and the date. **View other entry** opens the linked entry.
Both entries are removed together when the transfer was recorded in Mintea
and you own both eligible manual accounts. If either account is visible to
Family, anyone who can see it loses that entry. Account balances are recorded
separately.

Save or reset edits before opening the review. Remove attached receipts and
review any linked savings or bill evidence first. If this transfer was
automatically matched to a card statement, the statement may show its payment
as due again. This removal is permanent. A lost response can be checked with
the same review, including after an account is hidden. Owned manual
investment accounts are eligible. Removing their transfer leaves holdings
and the separate cash-flow journal intact. A reader’s private decision to
ignore a match stays private and cannot block removal. A stale schedule
cannot add a new rejection after the payment is removed.
[Payment and retry checks](../../supabase/migrations/20261222161000_reliable_manual_transfer_removal.sql)

Bank matches still support removing one entry or unlinking
the match. [Transfer removal checks](../../supabase/migrations/20261222160000_remove_reviewed_manual_transfer.sql)

### Undo a manual removal

When the confirmation offers Undo, restore the original entry there or
return to **Activity → Recently removed** within ten minutes. The owner
can review the description, account, amount, date and original visibility
before restoring. Only the latest qualifying removal is recoverable.
Closing the confirmation or refreshing the page does not reset the timer.
The server rechecks membership, account, original revision and tags.
A rejected or lost response can be checked using the same removal ID.
[Review after closing](../../supabase/migrations/20261222135000_recent_manual_removal.sql)

This option requires a posted entry recorded directly in Mintea on an
eligible private manual account. It excludes shared or linked accounts,
imports, transfers, splits, attached receipts and assigned or attributed
activity. Other removals use their existing review. It does not add
recovery to past removals. [Eligibility and restore checks](../../supabase/migrations/20261222131000_undo_reviewed_manual_transaction_removal.sql)

### Search and review

Search from Overview or the sidebar can carry a merchant or amount into
Activity. Search text and amount bounds stay out of request URLs, even
when no currency is selected. The same signed-in reader can
finish a slow access check and still receive the search once. A newer search,
a different login or a change in access retires the earlier request.

An empty Review, Assigned or Hidden list offers **View Activity**. This
keeps the search and account filters. For a first purchase made from
Review, use **View transaction** on the receipt or **View Activity**
after Done. Manually entered purchases start outside the review queue.
For a non-USD expense or refund, the preview explains that the monthly
USD budget stays unchanged.

Typing an amount still searches for text until you choose **Find exact
amount**. A leading minus selects money out and a plus selects money in.
Without a sign, the existing direction stays in place. The amount becomes
a filter, leaving the other filters intact. For a split purchase, a category,
tag or merchant filter applies the amount to individual parts. Clear those
filters to find the original amount on a statement.

To find one denomination, paste an amount such as `−CA$24.83` or
`CHF -12.34`. Check the currency on the shortcut before choosing it.
For a symbol such as `$`, `£`, `¥` or `₩`, choosing **Across currencies**
clears the previous currency filter. Enter a three-letter code to search
one currency. An unmarked number keeps a previous currency selection.
Open the amount filter to change or clear the currency. Activity compares
the original transaction currency and performs no exchange-rate conversion.
The [ledger query](../../supabase/migrations/20261223013000_activity_currency_refinement.sql) applies it
before paging, including when several entries share a date.

**Needs review** can find a purchase through the category or tag of an
individual split. **Review original** opens the purchase that owns the review
flag. Ordinary Activity still opens the individual split. A refund, loan
payment, split or shared purchase cannot supply a private category suggestion.
Activity labels **Today** and **Yesterday** using the household's reporting
date. Traveling across time zones keeps already recorded dates in place.

To edit a merchant with a keyboard, type part of the name, press the arrow
keys to move through matching names and press Enter or Space to choose.
**No merchant** clears a selection. Creating a merchant is a separate
choice. Closing the picker returns focus to the merchant field. When a new
transaction fails validation, Record focuses a summary with the first
correction and shows each error by its field.

When recording a transfer, choose the account the money came from and the
account it went to. A new manual account can be added without leaving the
draft. Choose it explicitly on return. Creating the account alone never
records the transfer. At larger text sizes, account choices wrap the name,
last four digits and balance so similar accounts can still be distinguished.
The currency picker reflows its names and codes and exposes the selected
choice. Verify the layout and selection with device text scaling and screen
readers.

Money fields support a decimal comma in the browser and on both phone
keyboards. A French keyboard can enter `12,34` for 12.34. Entering `1,234`
in that locale exceeds money precision, so the form asks for a correction.
In a US locale the same spelling remains a thousands group. You can also
type or paste ungrouped Arabic or Persian digits, such as `١٢٫٣٤` or
`۱۲٫۳۴`, for 12.34. Saved amount filters reopen using the exact cents from
the original search. Importing a statement has its own decimal and column
review.

Scope:

- **Shipped** — merchant editing and consolidation
- **Shipped** — tag creation, assignment, removal, and filtering
- **Implemented locally** — [Family review assignment](P6-family-accounts.md#p64--coordinate-across-shared-accounts).
  An assigned review appears in the responsible member's ledger filter.
  A split transaction has one reviewer across its allocations.
- **Partial** — category-group management; create, rename, retype, reorder and
  delete are shipped, deactivation is not
- **Implemented** — account-scoped description rules with optional direction,
  currency, and amount limits, plus reviewed historical runs from rule management
- **Implemented** — bulk merchant editing with reviewed undo, plus categorizing, adding or
  removing a tag, marking reviewed or unreviewed, and hiding or restoring
  eligible transactions.
- **Implemented** — fixed amounts, percentages and receipt-item calculations with cent reconciliation
- **Planned** — additional rule conditions and actions with explicit previews
- **Implemented** — suggestions from repeated reviewed merchant corrections

### Search, review and suggestions

Search for a merchant, a note or a description on the original or one of
its parts. A text search shows the original once. Filtering by category,
merchant or tag shows the matching allocations instead. A tag on the
original applies to every part. A tag added to a part applies only there.
A $1,000 materials purchase split into $720 of flooring and $280 of plants
should return $280 for the original’s tag and the plants category. Use
Posted and Pending totals by currency and check that a paged day has
finished loading before reading its total.

### Review a suggested category

On a private Plaid account you own, three consistent manual corrections on
distinct dates can suggest a category for another posted purchase. The
merchant, normalized bank text and currency must match. The lookback is
120 days and includes at least one recent correction within 45 days.
A conflicting choice, matching category rule or hidden account can
withhold the suggestion. File imports and manual entries remain eligible
for ordinary category edits.

**Use suggested category** changes the draft. **Save** checks the account,
who can see it, the exact purchases behind the suggestion, and the
category and group. If one correction changes while the count stays the
same, choose a category again. The editor keeps unrelated changes.
Accepting a suggestion or undoing it never counts as another correction.
The [review check](../../supabase/migrations/20261226193000_review_private_purchase_suggestions.sql)
preserves the earlier editor interface. Until deployment the new editor
offers manual category selection without learned suggestions.

### Purchases above the earlier high

From **Activity → Needs review**, open **Weekly review** to check purchases
at least twice the earlier high at the same named merchant, private account
and currency. Comparison history covers the 90 dates before the seven-date
review and needs at least four earlier purchase dates. Equal-amount repeats
on adjacent dates count as one run toward that minimum. The review shows up
to three purchases and opens both the posted purchase and its earlier high
directly in the transaction editor.

The comparison uses existing posted payment history and checks current account
access. Pending holds, credits, transfers and split rows do not supply purchase
evidence. Nearby equal amounts at the same merchant can withhold a comparison
while a pending or repeated charge is unresolved. Pending-only repeats stay
under Pending in Activity. The existing Weekly review duplicate card uses
posted pairs. The purchase comparison is read-only within Weekly review.
If the earlier week cannot load, Weekly review rechecks account access
before showing the current week on its own. Retry the earlier week from
the cash-flow card.

### Search results

Submit text to search immediately or pause while typing. A filtered list
shows the count and posted net by currency, with pending amounts separate.
“Matches loaded” covers only the pages shown. Load more for the rest. The
summary waits for current results. An original and its split rows never
contribute twice. Search net includes the entries shown, so it may differ
from a spending report that excludes transfers. Clear just the search text
or remove unavailable filters after the corresponding lists load. Neither
operation leaves the current review queue.

### Private saved searches

Open **Saved searches** from Activity. Save up to 20 named searches for the
current household. A search remembers the literal text, selected accounts,
categories, merchants and tags, the review or visibility filter, date or
relative period, attribution, direction, currency and the amount range. Relative dates
advance on the household calendar. Manage a saved search to rename, replace
or remove it. Editing committed criteria detaches the search. To use its
saved revision again, reopen it. Activity shows the name while its saved
filters are applied and highlights that search in the picker.

An older version can still display the name of a currency-specific search.
It must ask for an update to open or replace those filters. Renaming it
keeps the currency. Clearing the currency on an updated client makes the
new revision readable on the older version.

The database verifies the owner, current household, saved revision and
referenced filters on open and on every page of results. Losing a filter
blocks the search. Replace its filters explicitly to reopen it. Activity
offers a retry for a failed read or lets you leave the saved search and keep
its current filters as an ordinary search. A concurrent edit returns you to
the saved-search list to review the latest definition before editing again.
A saved search contains no transaction rows. A private
archive includes the owner’s search text and the still-available settings.

Install `20261221015100` with the saved search client. Test a stale edit,
a visibility change between pages, a new household after invitation acceptance
and the saved search count in the archive.

### Rule tags

In a posted bank entry, start a tag rule. In Settings → Tools → Rules,
choose a tag for an existing rule. One exact bank description in one
account can set a merchant, a category, one tag or a combination. Amount
and direction restrictions still apply. Review eligible historical matches
before running a rule against existing activity.

Adding a tag keeps all other tags. If someone removes the tag from an
entry, automation respects that choice on later runs. Manually restoring
the tag clears that exception. Removing the catalog tag retires its action
and pauses a rule that has no remaining action. Install `20261221011700`
and `20261221011730` together and verify the private exception records stay
inaccessible to clients.

### Category and tag changes

Search categories, groups, tags and available merchants across all result
pages. Visible usage counts exclude another member’s private activity.
A stale name, color or category revision requires reopening the editor.

Removing a category can move its entries to a category of the same
reporting type or clear the assignment. The database rejects removal when
a saved plan, irregular target, rule, default merchant category or inaccessible
entry still depends on it. Removing a group requires a destination when
categories remain. The confirmation explains changes to reporting type.

Install migrations `20261221010300` and `20261221010400` before this client.
They provide reviewed removal functions and disable direct category and
group deletion. Upgrade older clients that use direct deletion. Include a
populated household in the migration rehearsal.


---

## Product requirements: Smart transaction workflow

### Free rules for manual accounts

Save a posted purchase or deposit in your private manual bank or card
account. Open it in Activity and select **Set up a rule**. Review the
original description, account, direction and currency. Keep the saved
merchant or category, choose one existing tag or flag the transaction for
review. Select **Create rule**. No bank login is required.

Rules fill missing details on future entries and new rows approved from
CSV, OFX, QFX, CAMT and supported Apple Card files. A category or tag
you choose takes priority. The description must match after normalizing
case and spacing. Transfers, including marked CSV rows and Apple Card
payments, hidden activity, pending entries, splits, linked feeds
and SimpleFIN posting are excluded. New file imports retain the source
transfer marker so these rows cannot be used to create a rule later.
Older imports did not keep this marker. Check the original statement
before creating rules from them. Existing entries keep their classifications,
including after a retry.

For a one-time exception, select **Skip saved rules for this entry** when
recording a purchase, deposit or refund in a private manual bank or card
account you own. Your own category, tags and other details stay as entered.
The next matching entry still uses the saved rule. Changing accounts or
choosing Transfer clears the exception. A retry keeps the original choice.
Older servers reject the exception and leave the draft for review. This
control applies only to individual manual entries.

**Manage saved rule** opens Transaction rules. Adjust conditions, change a tag,
pause, resume or delete. Amount limits on manual rules always use the account
currency. Linked accounts still support foreign-currency conditions.
If the save reply is missing, check Transaction
rules before retrying. If an earlier rule uses this description on the
account, manage it there before creating a rule for manual entries and
file imports. Sharing the account pauses matching while it is
shared. The owner retains the rule and other household members cannot see
or edit it. Already applied details follow their transaction’s visibility.
Accounts with saved rules do not qualify for 30-day removal recovery.
[Database changes](../../supabase/migrations/20261227090000_manual_account_rules.sql)

### First vertical slice: merchant cleanup rules — shipped

The first P1 slice makes a repeated transaction correction reusable without
pretending that Mintea can safely infer a broad rule from one edit.

Users can:

- **Shipped** — choose an existing canonical merchant or create one while
  editing a transaction
- **Shipped** — preview how many active transactions share the exact bank
  description
- **Shipped** — apply the selected merchant and category to those historical
  matches
- **Shipped** — remember the cleanup for future Plaid imports
- **Shipped** — review, pause, resume, and delete saved rules from Settings

The initial matcher normalizes only capitalization, leading/trailing spaces,
and repeated spaces. It does not use substring, similarity or merchant logo matching.
Direction and amount conditions can further restrict the exact matches. `BLUE BOTTLE COFFEE #1842` can match a differently-cased copy of
the same string, but it cannot match `BLUE BOTTLE COFFEE #1843`.

Rule creation and historical application each run atomically in Postgres.
A rule can reference only a merchant from its account and a category from its
household. Existing split allocations and user-selected merchants survive
the Plaid pending-to-post transition.

The December migration scopes each rule and merchant to an account. A rule
without a reliable account match is paused and excluded from the active list.
Prior application counts are reset to avoid exposing another account's activity.
Check the account and preview the matches before applying any new rule.

Deleting a rule does not undo past corrections. It only stops future automatic
cleanup. This makes rule lifecycle behavior predictable and avoids silently
rewriting reviewed history.

In Settings, narrow a rule by money in or money out, by currency, or by
minimum and maximum amounts in that currency. A currency can match without
amount limits. One rule owns each exact
description on an account, so another rule cannot compete for those same
transactions. Repeated, reviewed merchant corrections can suggest opening a
transaction to create a rule.

From a posted bank transaction, use **Set up a rule** to tag future matches
or flag them for review. In rule settings, **Flag matches for review** can
also accompany a merchant, category, or tag action. The flag keeps a matching
transaction in Needs review when it posts, unless someone already made an
explicit review choice. Rules do not re-flag a posted transaction on a bank retry.
Each rule switch is named for its bank description and account. The switch
keeps that name when it is turned on or off and announces its current state.

Review past matches to see how many transactions would change and the actions
for the most recent examples. Select a shorter date range when more than 250
changes match. The preview expires after ten minutes. Applying it requires
the same rule revision, transactions, and proposed changes. A preview with no
changes has no Apply action. Historical runs skip hidden, pending,
transferred, split, removed, amount-corrected, and identifiable manually
entered transactions. They keep merchant overrides, including earlier rule
assignments, and preserve category and review choices, cleared values, and
removed tags.

Apply `20261221021000` and `20261221021010` before using the updated editor.
Older clients can still use existing rules and the posted import path. They
need the updated editor to review rules with the new currency or review settings.

### Second vertical slice: tags — shipped

Tags cut across categories: a transaction has exactly one category but any
number of tags, so "reimbursable", "tax deductible", and a trip name can coexist
on the same row without competing with categorization.

Users can:

- **Shipped** — create, rename, recolour, and delete tags from Settings → Tags,
  with usage counts and a delete confirmation that names how many transactions
  are affected and states that the transactions themselves are kept. Colour
  choices have names, the editor displays the selected colour's name, and
  the web arrow keys select a different colour.
- **Shipped** — create a tag inline while assigning one, so tagging does not
  require a detour into Settings first
- **Shipped** — assign and unassign tags on a transaction
- **Shipped** — see tags on transaction rows
- **Shipped** — filter the transaction list by one or more tags
- **Shipped** — apply a tag to a multi-transaction selection in one action

Tag names are normalized in Postgres (trimmed, internal whitespace collapsed)
and are unique per household case-insensitively, so "Tax Deductible" and "tax
deductible" cannot both exist. The name rules live in a database trigger and a
unique index rather than only in the client, so a second device or a direct API
call cannot create a duplicate.

Assignment and bulk tagging run through SQL functions. Replacing a
transaction's tags is atomic, bulk tagging reports how many rows it actually
changed rather than how many were selected, and neither can reference a tag or
transaction from another household. Deleting a tag removes its assignments and
leaves the transactions intact.

Tag filtering uses a PostgREST inner-joined embed rather than looking up
matching transaction ids and passing them back in an `id=in.(…)` list, so the
request size does not grow with how heavily a tag is used.

### Follow-on slices

- **Planned** — more rule conditions and actions with explicit previews
- **Implemented** — tag filters in Reports
- **Implemented** — [private monthly tag budgets](P3-budgeting.md#personal-tag-plans)

### Transaction review and recovery

Activity, Needs review, and Hidden are available above the transaction ledger.
The review queue opens directly at `/transactions?review=1` and hidden
transactions at `/transactions?visibility=hidden`. Account, merchant, category,
and exact date links remain supported. Clear all resets the query and removes
the linked filters.

Activity searches merchant names, descriptions, original bank text and notes.
It sends the search term in the request body and keeps it out of the URL.
Punctuation matches literally. The ledger shows the canonical merchant when
one is available and keeps the edited description visible when it differs.
Family reports read both a split purchase and its allocations. The client
rejects a request that combines that raw report with text or amount filters before
contacting the server. Check the report and Activity separately during release.

Select opens an explicit multi-select mode with a checkbox on each row. Bulk
actions apply to up to 100 visible transactions at once. Selection stays active
as more rows load and clears when the filter or a previously loaded page
changes. Each action reports how many rows changed and flags stale, unchanged,
or ineligible rows. Bulk hide asks for confirmation and skips pending entries,
split transactions, and matched transfers. Restore has the same eligibility
rules. In a filtered Hidden list, an allocation that inherits its hidden
state opens the original transaction, where its visibility can be edited.
An allocation hidden on its own opens the allocation editor. In **Needs review**
and **Assigned to me**, a mixed selection shows how many originals can be
marked reviewed and how many split allocations will be skipped. **Mark
reviewed** and **Mark unreviewed** act on eligible originals and skip matched
transfers. Open the original to review a split. Review and visibility changes
can be undone while the affected rows still match their saved revisions.
Reports, Budget, the Overview chart and recurring estimates refresh when
an action changes ledger activity.

Install `20261221014800`, `20261221015000` and `20261221015200` together
for the reviewed Undo path. Undo restores the previous treatment of an
automatic tag and the prior Family reviewer if still eligible. It reports a
reviewer who cannot be restored. The latest reversible batch is scoped to
the editor’s membership. Only rows changed by that action are candidates.
A newer edit is preserved. Tag Undo follows the tag’s identity through a rename.
If the tag was deleted before Undo, the app reports it as unavailable even
after a new tag takes the same name. Retrying a completed undo returns its
recorded result, including after its tag is removed. Apply migration
`20261221037000` for this retry behavior.

### Change categories for selected transactions

Select up to 100 loaded transactions, then choose **Actions → Categorize**.
The picker shows the eligible count, skips split originals, allocations and
matched transfers, and explains the category’s effect on Reports and Budget.
Choosing a category updates eligible rows whose category differs. Amounts,
currencies, review status and Family assignments stay intact. If an eligible
row or the reviewed category changes before saving, refresh and review the
selection again.

**Undo** restores each changed row’s original category and override setting.
A newer reversible batch, a changed row, a changed original category, or
withdrawn access can make the entire Undo unavailable. Retrying a completed
Undo returns its recorded result without changing the rows again. After an
interrupted save, **Check update** checks the current receipt without
resending the edit. Opening a saved search or following a link with new
filters keeps the check available in the same Activity session. Dismissing
the notice, switching accounts or losing access retires the control.
An unavailable check can mean there is no current receipt. Refresh the ledger before making another edit.

Apply migration `20261223022000` before publishing these controls. The new
category action preserves review status. The older categorization endpoint
continues to mark changed entries reviewed. Activity clears bulk selections
and confirmations when the sign-in or ledger access changes. The API can
still check a known request or accept a known Undo receipt after the original
editor signs in again with the same household membership and account access.
Check, Undo and a replay of a completed Undo compare the recorded account
visibility while holding the account locks. Moving any affected account
between Private and Family invalidates the receipt while that visibility
differs, including for the owner. A rejected request changes no rows.

A paused first read offers a reconnect state. While Activity reports that
it is offline, bulk actions stay unavailable. Do not replay a pending
bulk edit on reconnection. Refresh current data and review the selection.

Select transactions and choose Change merchant. For a mixed selection,
pick one account and check which rows the change includes. Pick an
account merchant, enter a name for that account, or clear the merchant. Review
the eligible transactions before applying. A changed or unavailable transaction
cancels the reviewed batch, so you can select the latest rows and try again.
The merchant choice survives when a pending transaction posts. Bulk merchant
edits skip hidden transactions, split families, and matched transfers.

Undo restores the original merchant and override flag for each changed row
in the editor’s latest eligible batch. The server checks the editor, access
and row versions again. An intervening edit, lost access or newer batch
blocks the entire undo. Retrying a completed undo returns the restored count
without changing those rows a second time.

### Categorize a receipt

For a posted purchase without a split, open **Actions → Calculate from
receipt**. Enter a price and category for each item. The subtotal includes
valid prices. Check **Difference to allocate** against the original receipt.
If there is a difference, correct missing items first. To share an actual
charge or discount by price, choose **Review allocation**, check the category
totals and select **Apply proportional adjustment**. This confirmation is
required each time the review opens with a difference. When the prices match
the purchase total, go straight to **Save split**. The calculator rounds
the allocations to exact cents. The
ledger saves split totals by category. Individual item prices stay in the
draft. This path requires no receipt upload, scan or outside service.

For example, groceries of $19.99 and $5 plus a $10 health item total
$34.99. For a charge of $37.89, the $2.90 difference allocates $1.66,
$0.41 and $0.83 in that order. Review $27.06 for groceries and $10.83 for
health. Back to items restores the draft. The standard removal confirmation
applies after saving.

### Moving an existing ledger

Choose **Import** in Activity. You can pick the file before adding an
eligible account. Review the [statement sources and optional categories](P8-connectivity.md#keep-matching-categories)
before saving. **Review account in Activity** filters the ledger to that
account’s entries needing review. This can include earlier entries as well
as the new purchases. A repeated preview distinguishes exact matches,
possible matches, pending charges and skipped rows.

### Manual activity and matched transfers

**Add activity** records expenses, income and refunds in an eligible account’s currency.
Overview, Activity and CSV import offer account setup when a verified workspace
has no eligible ledger. An empty workspace, property-only list, hidden account
and unsupported currency get their own guidance. If access or account details
cannot be verified, the editor offers retry.

The form suggests an account when only one is eligible. If the selected
account becomes ineligible while editing, recording requires an explicit
replacement. Enter a description and an amount with up to two decimal places.
The date starts at today in the household’s reporting time zone. Tags
and memo are optional. Expense and Income also allow an empty category.

For a return, choose **Refund**, enter the amount received and select the
original purchase’s expense category. The preview names the category
whose spending will fall. Both the picker and the form check the same
list. If it changes, review the category before saving. Transfers, income
categories and Uncategorized are excluded from this list.

A transfer records equal outgoing and incoming entries in two manual accounts
you own in the same currency. The entries are linked and excluded from cash
flow. A transfer can carry tags and a memo on both entries. Update account
balances and snapshot history separately from Accounts.

Each save records the entries, transfer link, and tags together. Retrying the
same save after an interrupted response returns the existing activity.

### Reviewing bank values

Open an edited purchase in **Transactions → Details → Bank import**.
Save or reset the draft first. Choose **Review bank amount** or
**Review bank date**. Compare the saved value with the latest verified
posting on that account. A $19.25 purchase restored to $17.98 records
$1.27 less money out. Changing a posting date can shift spending into
another month. Cancel keeps both edits.

Confirming restores only the chosen field and resumes bank updates for
it. The same transaction keeps its note, category, tags and other edits.
This action has no one-tap Undo. It does not move money, contact the bank
or dispute a payment. If you do not recognize a charge, contact your issuer.

Only the owner of a private connected account can restore an eligible
posted purchase. Pending or hidden entries, splits, transfers, a change
of currency, unresolved bank reviews and entries used as bill evidence
do not qualify. Older imports may lack a [verified bank value](P8-connectivity.md#posted-purchase-evidence).
Check the statement if no comparison is available.

If the purchase or the bank value changed, reload the purchase. Check the
result after an interrupted update before deciding whether a new review
is needed. Never repeat an uncertain restore automatically.

### Editing saved activity

**Reset form** opens a confirmation. **Keep editing**, Back or Escape
preserves the draft, including staged tags. **Discard edits and reset**
shows saved values in the open editor without writing a transaction.
If the saved record changed, Mintea checks the latest version first.
A failed check leaves the draft available.

Saving an edit updates the transaction, its merchant, tags and any selected
automation change together. A stale transaction, set of tags, split, or rule
requires a fresh review before saving. The review switch and report visibility
save with the other changes.

When the saved transaction changes on another device, choose **Review
latest changes**. The review shows what changed, which independent edits
it can keep, and which fields need a new decision. For example, a saved
category change can coexist with your unsaved memo. Choose **Use latest and
keep edits** or **Use latest saved values**, then review the draft before
choosing **Save**. If account access changed, check who can see the
transaction before re-entering your edits.
[Reviewed audience check](../../supabase/migrations/20261224050000_bind_reviewed_transaction_edit_audience.sql)

If the editor loses the response, **Check saved transaction** reloads
the stored record without repeating the write. **Stop checking** cancels a
pending read and keeps your draft. An interrupted save still needs checking.
Compare the saved values before making another edit. When a corrected
description stops matching the current Activity filters, **View updated
transaction** opens that row without clearing the filters.

For eligible private, posted money in without a category, choose
**Categorize as refund**, review the original expense category and save.
A $5 return on $40 in groceries leaves $35 of spending and the same net
cash movement. The general category chooser stays available for other edits.

The editor can restore the bank description where it is available. An
eligible save offers **Undo last save** in the editor. When you opened the
entry from Activity, the update confirmation can offer **Undo edit** after
you return, including when your filters exclude the entry. Undo checks the
same sign-in, account access and saved version, including related records.
It can restore a changed memo or category. Edits that change tags, review
status, report visibility, rules, merchant names, or transfer links do not
offer this Undo. If Mintea cannot confirm an Undo it sent, open the
transaction to check its saved values.

Changing the amount or date of an owner-recorded manual transfer updates both
entries. Changing the amount, date, or visibility of other linked entries
requires confirming that the pair will be unlinked. Split dates follow the
original transaction. Adjusting existing allocations preserves their saved
tags and annotations. If a partner changes a memo, tag or category,
reopen the split before changing or removing it. Posting a pending
purchase also invalidates an older draft.

Migration `20261221005900` advances the revision of every active split child.
Drafts opened before deployment need reopening. The previous endpoint can
still create a first split. Replacement and removal require the current
editor. Removing a split discards its active parts and their individual
annotations after confirmation. Earlier archived parts stay archived.

### Replace a stored description

Open an eligible manually recorded entry and choose **Actions → Replace
stored description**. Review the replacement and who can see the entry.
This changes both the displayed and original description. The current
account owner can replace an eligible description on ordinary activity
recorded by a Family member. For a recorded transfer, the person who
recorded it must still own both accounts. Review shows each side’s
visibility, and confirming replaces both descriptions on both entries.

A changed entry, account, or Family audience requires a fresh review.
**Check replacement** retries the confirmed request if the reply was
lost. An exact retry of a still-current replacement leaves its revisions
intact. Replacing a description retires older edits and category Undo
that depend on the previous transaction revision. Previously downloaded
files, notes, receipts and backups can still hold the old text.

Apply migration `20261223033000` before publishing the replacement action.
[Local recovery checks](../PRODUCT_REVIEW.md#category-recovery-and-description-replacement-december-23)

### Third vertical slice: category groups — shipped

Categories could be renamed and moved since the first release, but the groups
holding them were fixed: `createCategoryGroup` existed in the data layer and
nothing in the app called it, and there was no way to rename, reorder or remove
one at all.

Users can now create a group, rename it, change what it counts as, move it up
and down the list, and delete it.

Deleting is where the care went. The schema already cascades:

    category_groups --on delete cascade--> categories
    categories      --on delete set null--> transactions.category_id
    categories      --on delete cascade--> transaction_rules

A plain delete would therefore destroy every category in the group, silently
uncategorise every transaction that used them, and remove any cleanup rules
that referenced them. The money survives; years of categorisation do not.

So deletion goes through a SQL function that refuses to run unless the group is
empty or its categories have somewhere to go, and the screen asks where they
should move before offering the button. A group is a container, and removing a
container should not destroy its contents. Verified on a copy of the production
household: deleting a five-category group relocated all five and left all 53
transactions categorised exactly as before.

Reordering is applied in a single statement rather than a write per row, since
partial ordering shows as groups jumping around; the same function renormalises
the gaps that deleting a group leaves behind.

### Verification

- Migration tests execute the full schema and prove exact normalization,
  historical application, household authorization, and safe rejection paths.
- TypeScript checks and the production web build must pass.
- Browser verification covers merchant search/creation, rule preview,
  enable/pause/delete, success/error/loading states, responsive presentation,
  accessibility semantics, and light/dark themes.
- In the browser, returning from a recent Overview
  purchase, Weekly review, the category picker or the tag picker restored
  focus to the originating controls. Check focus return and retained draft or
  list context at 320px, 390px and wider layouts. Native Back, screen readers
  and software keyboards have their own verification paths.
- For tags, migration tests cover name normalization, case-insensitive
  uniqueness per household, usage counts that exclude removed rows and split
  children, atomic set-replacement with rollback, bulk tagging change counts,
  cross-household rejection, and delete cascade. Unit tests cover the shared
  name-validation and display-ordering rules. Browser verification covers
  create/rename/recolour/delete, inline creation, the duplicate-name message,
  assignment, row display, filtering, bulk tagging, and the destructive delete
  confirmation, at phone/tablet/desktop widths in both themes, including the
  empty and error states.


### Transaction navigation and precision

Activity uses the available space beside navigation and the device’s text
size to choose between compact rows and aligned category, account, and amount
columns. Remove a filter using its chip, or choose **Clear filters** to keep
only the current view and search text. The search field clears separately.
Changing the results query returns the list to the top. Loading the next page
and opening then closing a transaction preserve the current position.
Clear the query to return the caret to the search field. If a filter list fails
to load, retry it in the picker. Bulk actions need at least one selected
original transaction. Open a split allocation to edit it individually.

Date and amount filters apply after confirmation. Date filters accept custom
calendar ranges. Amount bounds compare magnitudes in the transaction’s currency,
and direction filters distinguish money in from money out. Rows, complete daily
totals, and edit previews display exact cents and show direction with a sign.
Daily totals are grouped by currency.

Activity keeps the latest reversible batch’s **Undo** available for the same
reader and household while the screen is mounted. It stays available when
switching views, editing filters, or opening a saved search. A network failure
still permits a retry. The database checks the reviewed revisions before
restoring affected rows.

The transaction editor puts account, date, amount, and Save at the top.
Details contains transaction fields and labels. Actions contains review status,
report visibility, rules, transfer matching, splits, and removal. Web users
can save with Ctrl/Cmd+Enter. The close button and Escape ask before discarding
unsaved edits. Eligible edits still offer Undo after saving.

The editor reads the transaction, tag set, rule and counterpart revisions
in one snapshot. A change to that evidence keeps a draft available for
review and requires reloading before saving. A split draft keeps its
reviewed amounts and remains cancellable if the split can no longer refresh.
Rule settings, tags and historical previews open in a dialog and retain
the rule revision you reviewed. Apply migration `20261221030000` before
using the updated editor.

### Reviewed changes across devices

Install `20261221014000` before the updated client. Pairing and unlinking
check both sides of the reviewed transfer. Removal also checks the entries
that would change, including split parts. A change of reviewer advances the
transaction revision. Require a new review when the data changes. Test an
older client and a partner changing one entry while confirmation is open.
Reconnect and reopen the assignment before choosing a reviewer after going
offline.
For a tag selection with a mix of states, Undo affects only the entries
changed by the preceding batch.

### Pasted receipt prices

In the split calculator, open **Paste receipt text**. Select the item
prices to add to the draft, check the excluded lines and assign categories.
Amounts must be unambiguous in the purchase currency. Compare the selected
subtotal with the purchase, review how the difference is allocated, and
save the category totals. The text stays on the device and is discarded
when the form closes. Attaching the original file is a separate action.

### On-device receipt prices

On a supported native build, the owner can open **Receipts** on an eligible
posted purchase before splitting it. Open a saved JPEG or PNG, or choose a
picture under **Add a receipt**. Tap **Read item prices on this device**.
Opening a saved picture requires current access and downloads it once. The
reader reuses the preview bytes and leaves the attachment in place.

Check and edit the suggested names and prices, select items and assign
categories. If the entire charge belongs in one category, use **Details**.
For a split, review the exact amounts after proportional adjustments for
tax or other differences. **Save split** stores category totals. The scan
and draft stay in memory. Choose **Show more prices** until all selected
prices are visible. Choose **Save receipt** before adding items if you
want to attach a new picture. Adding items alone clears the file
selection without uploading it. Retry a failed category check from the
same picture. Scans preserve nonbreaking thousands separators in recognized
prices, including when the name and price arrive in separate regions.
Ambiguous prices stay in the excluded lines for review.

iOS uses Apple Vision. Android includes a bundled English Tesseract scanner.
At `f643d794`, eleven Android instrumentation tests passed offline on an
API 36 emulator, five for image recognition and recovery and six for PDF
previews. A separate emulator run retained three item prices in an unsaved
split draft and one attachment after a simulated HTTP 503 and an explicit
retry. It used a local storage metadata adapter. Verify physical camera
capture, end-to-end storage and the exact release bundle’s permissions
and dependencies before submitting the Play declarations.
[Apple Vision](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) · [Android receipts](../ANDROID_RECEIPTS.md)

### Private receipts

The original posted transaction can hold multiple JPEG, PNG or PDF
receipts of up to 5 MiB each. Only the account owner can add, describe,
download or remove a file. Each description can span up to 80 characters
on one line. Sharing an account keeps the receipts private. The original
filename is omitted. An upload retry checks the request and file contents.
Reusing a removed file’s request cannot bring the attachment back.
The app waits up to 60 seconds for upload confirmation and holds the selected
file for an explicit retry. It starts a fresh request only after the receipt
service confirms the previous request was retired.
Apply `20261221012200` and `20261221012610` with the matching receipt
service and check existing files before rollout. Removing a
receipt permanently deletes it. A receipt remains attached through a soft
transaction removal so it is available after restoring that transaction.
Confirmed account deletion removes the corresponding receipt files before
committing the ledger deletion. The editor opens Receipt beside the
Details and Actions controls. **Record and add receipt** first saves the
activity, then opens its receipt dialog on an eligible account you own.
If you started from Activity, closing the editor returns to its save
confirmation. **View transaction** opens the entry even if you skipped
the attachment or your current filters exclude it. This also works when
you created your first account from Activity. Manual transfers use the
standard two-entry recording flow.

In a split allocation you own, choose **View receipts on original
transaction** to open the original's private gallery. Close it to return to
the allocation with its draft intact. If the original is temporarily
unavailable, retry from the receipt route.

In a browser, preview a PDF one page at a time in the signed-in dialog.
Use **Previous page**, **Next page**, **Zoom in** and **Fit width**. Use
**Show text** when the page contains readable text. Scans may have none.
If the file cannot be rendered, **Download** remains available. On native,
retry a failed PDF page in Receipts or explicitly save or share a copy.
Taking a photo waits for the original receipt’s access check after the
permission prompt. After changing permissions in system settings, choose
**Take a photo** again. Switching users discards the preview. Previously
saved copies remain at their chosen destination.

The [web build step](../../scripts/prepare-receipt-viewer.mjs) copies the
reader, matching worker, fonts and supporting files from the installed
PDF.js package. Serve those files on the same origin as Mintea. Confirm
the worker URL serves JavaScript and the application fallback page never
replaces a missing reader. Test this after changing the hosting rules.

On mobile, choose a document, a photo or a new camera image. Photo and
camera selections produce a JPEG of the selected pixels. Android versions
before API 29 offer the photo and document pickers. The [mobile
plan](../IOS_ANDROID_PLAN.md) covers permission and cleanup checks.
