[← Roadmap index](../PRODUCT_ROADMAP.md)

# P2 — History and reports

Reports use a common set of filters across cash flow, trends and the
spending calendar. Save a personal view or publish a reviewed copy of
its settings within a Family. Exports remain a separate decision.

Reports distinguish accounts with the same name in filters, breakdowns
and account-level cash flow. Shared views derive their labels from the
published account set without bank connection or account number hints.
A numbered label identifies an account within its visible set. Saved
selections continue to use the underlying account IDs.

### Check money counted as income

When a posted, visible credit has no category, it can increase reported
income. Use **Review uncategorized inflows** in Overview, Reports or the
recent-income estimate to check the exact entries for the displayed period
and currency. A small unclassified credit can make net income positive and
produce an extreme percentage. When those credits are the only reason net
income is positive, choose **Review inflows and savings rate**. The review
shows net cash flow divided by net income and the entries to check. When
net income is zero or negative, the rate is unavailable.

For a return, choose the original expense
category to reduce spending. A transfer category excludes the entry from
Reports and Budget. [Activity corrections](P1-smart-transactions.md)

### Coverage and comparisons

**Report period** opens at the current selection. On the web use arrows
to move through the choices, Return to apply and Escape to keep the current
period. The phone sheet honors reduced motion. When a calendar check fails
during custom date entry, a successful retry restores the draft for the
same reader and Family. Sharing a restored report requires a fresh review.

If a saved account becomes unavailable, the report pauses. Choose to keep
the remaining accounts or use all currently available accounts before viewing
the new total. A currency that appears only in the comparison period is still
selectable. It cannot change the default for the current period.

The net cash-flow card shows the posted entry count and labels net inflow,
net outflow or a balanced period. Open net cash flow, income or spending to
see its contributing entries. **Compare periods** aligns each metric with the
current and previous amounts, date ranges and entry counts. The comparison
stacks labeled amounts on narrow screens or at larger text sizes. A change
uses currency amounts, with a percentage when the baseline makes it
meaningful. Screen readers receive status updates when Reports checks
dates or loads the personal cash-flow view.

In your personal Cash flow or Trends report, choose **Explain spending
change** to see which categories raised or lowered net spending. Check the
posted entries from either period, including refunds. The explanation
uses the selected dates, currency, accounts and filters. If all the
activity was in the earlier period, you can still inspect the drop.
Both periods need complete data. Changing the selection or losing
access closes the explanation. Family and business reports keep their
own views.

For a split corrected by the bank, check the posted total against the
allocations and the adjustment. A $1 credit on $10 of purchases leaves $9
spent. A $1 reduction on a $10 deposit leaves $9 of income. Gross inflow
and outflow still show the directions of the individual movements.

In Trends, tap or click the chart, step between buckets, or choose a date.
The highlight and supporting transactions follow the same selection.
The spending breakdown shows its reconciled total and can isolate net-credit
groups. Each row shows the available share of positive spending and opens
the posted entries behind its amount. Search longer breakdowns by name.

In Calendar, browse months or move between dates with the arrow keys. Press
Enter or Space on a date to open its posted entries. The day and week steps
move the selected period and stay within the report dates. Household dates
stay fixed when the device time zone changes. A quiet Family period still
lets the reader switch analysis views. Save and Share hold the
reviewed settings through verification.

In **Posted cash movements**, match the numbered ends of the bands to the
inflow and outflow rows. Selecting a band scrolls its entry list into view
below the diagram on web and native. Open the matching breakdown row with a
keyboard or screen reader to see the same entries. Verify scrolling and
reading order on devices with larger text.

The Sankey explains gross movements. For $100 income, $20 of reversed income,
$50 spending and a $10 refund, gross inflows are $110 and outflows are $70.
The summary has $80 net income, $40 net spending and $40 net cash flow.
Select a ribbon to see its entries below the diagram, or open a row in the
inflow or outflow list. A balancing surplus or shortfall has no posted
transactions of its own.

### Scope

- **Shipped** — income, spending, net cash flow, and savings rate
- **Shipped** — drilldown from a breakdown row to the transactions behind it
- **Implemented** — duplicate-aware CSV import for transactions and manual
  balance snapshots on web and mobile
- **Implemented** — CSV export on web and mobile, with all-account or single-account scope
  and inclusive transaction date ranges
- **Shipped** — breakdowns; category, group, merchant, and account are sorted
  largest first with share bars and an in-report list of contributing entries
- **Shipped** — period comparison; the matching earlier period is
  supplemented by monthly trend charts and a multi-period comparison
- **Implemented** — date presets and a custom range, with account, category, merchant,
  tag, and currency filters shared by summary, comparison, chart, and drilldown
- **Implemented** — private named saved views scoped to the signed-in owner and
  current household. Views save filter IDs and display settings. Each open
  uses current authorization when loading transactions.
- **Implemented** — an interactive cash-flow Sankey with exact transaction drilldowns
- **Implemented locally** — the spending calendar shows net spending by day.
  Open a day or a Monday–Sunday week to reconcile purchases, credits and
  category splits against the contributing entries. The selected report
  dates bound the weeks. Arrow keys navigate the grid on web. The calendar
  opens directly under the view selector. Net credits have a blue marker
  and a positive sign. A $25.23 charge and a $4.99 refund give $20.24 in
  net spending. The refund on its own reads **Net credit +$4.99**.
- **Implemented locally** — find saved views by name. Family copies require
  explicit shared accounts. Merchant filters and merchant grouping stay
  private. See [Family reports](P6-family-accounts.md#family-reports).
- **Implemented** — Ask Mintea answers common questions from the selected report on all three platforms.
- **Implemented locally** — ask “How many no-spend days did I have?” and
  follow up with “What was my longest no-spend streak?” A date with one
  or more posted purchases counts once, even after a refund. A bank
  correction to a split cannot create a purchase day. A filter that
  matches only adjustments needs a wider selection. The answer shows
  the earliest tied stretch and the supporting purchases.
  The current report filters, currency and household dates apply. Today
  and future dates are excluded. A period with no posted activity cannot
  establish a streak. Missing cash or bank purchases can still leave gaps.
- **Implemented locally** — compare purchase counts by merchant or find purchases
  above a merchant’s earlier high. Both show the supporting entries from each period.
- **Implemented locally** — apply account and currency scope before
  enforcing the report row limit. A large unrelated ledger cannot hide
  a smaller selected account. Incomplete results still withhold totals.
- **Implemented locally** — preview a personal cash-flow or trends summary as
  an image, download a PNG on web, or pass it to the native share sheet.


---

## Product requirements: Reports Lite

### First vertical slice: period reporting — shipped

Users can see income, spending, net cash flow, and the share of income kept
for this month, last month, the last three or twelve months, or the year so far. Users can also choose a custom range. An
in-progress period compares through the matching calendar day in the earlier
period, or through its last day when it has fewer days. Reports keep each
currency separate.

The ledger counts posted activity. It excludes hidden, pending, and deleted
transactions, paired transfers and entries in transfer categories, and split
parents. A split child counts when its parent is eligible for the period.
Incomplete reports disclose the row limit and omit period comparisons.
A custom range compares with the immediately preceding range of equal duration.
Charts use daily values for short windows and monthly values for longer periods.

Expense-category credits reduce spending and income-category debits reverse
income. Entries in Uncategorized follow their sign. The spending breakdown
includes net-credit and fully refunded rows so it reconciles with net spending.
Share bars compare the groups with positive net spending.

Tapping a breakdown row shows the exact entries that contributed, including
credits and split children. Savings rate is shown when net income is positive.

Cash flow shows gross posted inflows and outflows for the selected dates,
filters, and currency. Expense credits are inflows and income reversals are
outflows. The difference matches the report’s net cash flow and appears as a
surplus or deficit. The diagram combines activity for the period, so the center
represents the whole report and links have no transaction-level attribution.

Group the diagram by category, group, merchant, or account. Select a band or
its row to see its exact amount and contributing transactions. Smaller groups
share an Other lane that includes their transactions. The surplus or deficit
row explains the difference. Incomplete periods withhold the diagram and
prompt the user to narrow the dates. Switch to Trends for activity over time.

### Dates, coverage and precision

Weekly review and the Overview cash-flow trend open Reports for the
displayed dates and currency. The previous period is available from a
quiet report when its verified filters match activity. Monetary summaries
accumulate whole cents. An unsupported subtotal can be unavailable while
the exact net remains visible. Paginated reads recheck account access.
The rows can still change between pages during concurrent ledger edits.

### Ask Mintea

Open Ask Mintea from Reports to ask about posted spending, income, refunds,
cash flow, or savings rate. Suggestions use the dates and activity already
loaded, including a category or account when it can be named unambiguously.
Try “How much did I spend in account ‘Everyday Checking’?” or “How does my
income compare?” An account name narrows the report’s existing filters.
Put a name in quotes if it contains words that could be a date or currency.

“How much money came in and went out?” shows gross posted movement and its net.
Money in includes expense credits. Money out includes income reversals.
“What were my three largest purchases?” ranks posted expense debits, with
split allocations listed separately. Ask excludes automatic bank corrections
from purchases, charge rankings and merchant purchase counts. To inspect a
correction alongside other debits, ask for “Largest expense entries.” The
correction stays in cash flow and net spending. Transfers remain outside
these totals.
Open the supporting entries to see amounts, dates, categories, and accounts.
A comparison without named dates uses the previous period from Reports.

Try “How much do I spend on average per day?” or “How much do I spend at
Café Market per week?” Spending averages include refunds and expense credits.
They count every completed calendar day in the selected dates, including days
without expenses. A weekly figure is seven days at the daily rate. “Where
does most of my money go on weekends vs weekdays?” compares spending per
Saturday or Sunday with spending per Monday through Friday. It shows the
largest net spending category for each group. Open the supporting entries to
see what counted. These averages exclude today’s partial day and future dates.

Try **What changed my spending?** when both periods are loaded. Ask shows
net spending for each date range in the report currency. Category increases
and decreases add up to the difference after refunds and expense credits,
including uncategorized spending. Expand any category to see its entries in
both periods. If more than three categories move in one direction, the
remaining categories have a combined amount and can be opened separately.

Try “Why did my restaurant spending go up this month?” for a breakdown by
merchant, or “Why did I spend more at Café Market?” for a breakdown by
category. Ask shows the actual direction of the change and the matching
posted entries from both periods. The breakdown explains how the totals
changed. It uses your report’s category and merchant names and asks for a
more specific name when multiple entries match.

Try “Which merchants increased the most?” or “How did my net cash flow
change?” The first ranks changes in net spending. The second explains the
difference through income and spending. A question about a complete prior
month requires that entire interval. If only matching elapsed days are
available, review the offered dates before using the shorter comparison.

Try “Which merchants did I buy from more often?” or “Where did I shop less
often?” Ask compares counts of posted purchases at named merchants and ranks
them by the largest increase or decrease. A purchase split across several
matching categories counts once for the merchant. Open a result to see what
counted in each period, including an empty list when no purchases matched.
To inspect a single merchant, try “Did I shop at Café Market more often this
month?” Both counts and their matching purchases are shown even if they are equal
or the count moved in the other direction.

“Which purchases were larger than usual?” compares each purchase with the
largest amount recorded at that merchant in the earlier period. A merchant
needs at least three earlier purchases to qualify. For example, a $45 purchase
is $10 above an earlier high of $35. These questions use posted expense debits
after report filters. Split amounts include only matching allocations. Refunds
stay in net spending comparisons. Purchase patterns compare equal-length
periods, and Ask can offer the exact shortened dates if their lengths differ.

Ask about a day, an inclusive range or a calendar week. For example,
“How much did I spend on groceries from December 10 to December 11?”
includes both dates and any posted grocery credits. An ISO date works too.
“Last week” means the previous Monday through Sunday. Weekly review uses
the latest seven calendar dates through today. Include the year if the day
is ambiguous. A range that crosses a gap in the loaded periods prompts
another date selection.

The question is matched against supported report queries on the device.
Closing the panel or losing report access clears the draft and answer. An
answer is shown only while its report snapshot still matches. Ask Mintea is
available after Reports loads a complete view. Change the date or currency
filters in Reports to ask about another scope.

### CSV import

Open **Import** in Transactions. Choose the source when a statement
contains multiple accounts. For a walkthrough of Monarch Money, Rocket
Money, Mint and other files, see [Connectivity](P8-connectivity.md).
The optional category review uses existing categories in the active
household. Imported labels alone cannot create a category, share notes or
attach tags. If a category or household changes, review the file again.

Choose a file and destination account, then review new rows, exact and
possible matches, and skipped rows. The preview lists the source
line and reason for each skipped row. Money in, money out, and net show the
exact amounts that will post in the destination currency. Imported transactions
are marked for review.

Every bank formats differently and none of them say how, so most of the work is
refusing to guess wrong:

- Match the file's columns to date, description, and amount, or choose separate
  debit and credit columns. Mintea suggests mappings when it recognizes the
  headers. Recognized currency and ledger metadata still apply after editing
  the mapping.
- `03/04/2026` is March 4th or April 3rd depending on the bank's date order.
  Mintea infers the order from valid dates when it can and asks when the file
  is ambiguous. You can override the order before previewing.
- Amounts arrive as `$1,234.56`, `(45.00)`, `45.00-`, or split across debit and
  credit columns written unsigned. For a bank file with one amount column,
  choose whether positive amounts are deposits or withdrawals. Mintea skips
  unreadable and zero amounts and shows their line numbers.
- A description can contain the delimiter, quotes, or a line break.

The preview treats same-date, same-amount rows with matching original
descriptions as exact matches. A remaining posted bank row with the same date
and amount is a possible match. Review these separately and include a row only
after confirming it is a different transaction. Each existing row can match
once. Hidden posted transactions still match. Pending rows and split
allocations do not stand in for posted statement transactions.

The destination account supplies the currency. The importer skips currency
mismatches, pending source transactions, and split allocations. A CSV with
multiple source accounts requires one source per import. For ambiguous values,
change the mapping or split the file by account. When amounts include explicit
currencies, check both the source headings and the cells.

Preview and commit use the same account-scoped matcher. A commit locks the
account, rechecks the reviewed matches, and writes the approved rows together.
If the matches changed, it returns a new preview without writing any rows.
After an interrupted request, preview the file again to see what is already
present.

### CSV export

Mobile readers can select a UTF-8 CSV up to 10 MiB using the platform
document picker. Exports use the system share sheet on mobile and a file
download on the web.

Export accounts or transactions for all active accessible accounts or one
chosen account. Transaction dates can use a preset or an inclusive custom
range. The preview shows the dates, scope, total rows, rows by currency, and
how many rows are hidden, pending, or split allocations. The download uses the
prepared rows and checks that the accounts are still accessible. Large exports
read every matching page up to 50,000 records. Narrow the range or choose one
account if the file exceeds the limit.

Exports include accessible hidden records, pending activity, and split
allocations. Sum Ledger amount separately by currency to avoid counting split
allocations twice. Choose one account when exporting transactions for import
into a destination account.

### Business and rental statement

Choose **Reports → Business** and one or more tags. Positive income and
income reversals appear together. Charges and refunds determine expenses.
For a tagged split, a bank correction without an assigned category has
its own **Bank split amount adjustments** line under income or expenses.
The CSV marks the correction separately. Tagging just one allocation does
not apply its tag to an untagged correction. Check other uncategorized
rows separately before using the net figure. Exclude
pending, hidden, removed and transfer activity. A tag on a split original
applies to its allocations. An allocation with two selected tags counts
once. A hidden account still contributes its eligible posted transactions.

Open a category or month to see the entries that contribute to its totals.
Months with uncategorized entries show a separate count. The uncategorized
disclosure at the top of the statement shows those entries. Save the filter
settings privately or download the reviewed statement as CSV. Mintea reads
the underlying rows again before exporting and stops if the reviewed output
changes. The view does not publish a Family statement or generate a tax
filing. The currency selector uses posted codes for accessible accounts,
including foreign rows inside a domestic account. Each currency has its own
20,000-row limit. Over-limit periods require a narrower scope before totals
are shown.
Install `20261221013100` before rolling out the client.

### Portable JSON archive

In Settings, prepare an archive to review the number of records before
downloading. Version 2 preserves integer minor units and millionths as
decimal strings. It includes readable active accounts, balance history,
activity and splits, categories and tags, manual holdings and price history, account rules,
budgets, bills and personal goals, contributions, kept local plans and
personal saved reports. It adds receipt metadata for the owner, correction
summaries, private tag caps and the reader’s explicit alert preferences.
It omits Family publications, provider credentials, sign-in data, receipt files,
private credit history, removed accounts and unkept drafts. Download receipts
individually as their owner. Export credit entries separately from
[Credit center](../CREDIT_CENTER.md).

An archive covers all dates and may include Family accounts, pending entries
and hidden activity. Keep the file private. Mintea rechecks the current user,
household and account access before saving. A changed scope or a request
over 100,000 records stops preparation. The file is for portability.
It cannot restore a household or reconnect a bank.

### Account balance history

Open Balance history from an account to see its dated snapshots and recent
trend. The owner of a manual account can add a snapshot or correct a balance
on a past date. To update the current balance, use the account editor.

Choose **Export balance history CSV** under **Dated snapshots** to save
all available readings for that account. The file includes dates, amounts
and known currencies. It omits names and account identifiers. A blank
currency means the original reading has no verified denomination. A
debt appears as a positive amount owed, with overpayments shown as
negative. A portfolio label cannot fill a gap in the recorded currency.
Mintea checks the entire history at once before saving. If someone
corrects an amount, refresh and review the change before trying again.

When importing an export, remove today's reading, separate currencies and
confirm missing denominations against your records. Divide long histories
into files of up to 500 dates each. Only supported historical balances can
be imported into a manual account.

The owner can preview a balance-history CSV in the selected account.
Use three columns named `Date`, `Balance`, and `Currency`. Include one
snapshot per date, using `YYYY-MM-DD` and the account currency on every row.
Enter amounts owed as positive and credits or overpayments as negative. A
file can contain up to 500 past dates. Matching dates and balances are
skipped. Different balances at existing dates require an explicit choice to
replace them. The reviewed changes save together and stale corrections
require a fresh review.

Historical snapshots feed the account and net worth charts. A correction
that would otherwise become the newest snapshot records the current balance
on the household's reporting date when that day's snapshot is missing.

### Follow-on slices

- **Shipped** — merchant and account breakdowns
- **Shipped** — monthly trend charts and multi-period comparison
- **Implemented** — private saved reports
- **Implemented locally** — Family report settings
- **Implemented locally** — personal report images use the displayed date range,
  currency, and a generic scope label. The default shows cash-flow direction and
  whether income or spending activity was recorded. Turn on **Include exact amounts**
  for monetary totals. Creating an image uses only the verified report already on
  the device. It never includes saved report names, account or filter labels,
  merchants, notes, links, identifiers, or entry details. Family reports, Business
  statements, and the calendar have their own scopes and are outside this feature.
  Each preview opens with amounts hidden. The image uses Mintea’s
  monogram, ivory background and forest green panel in both appearances.
  Native exports are 840 × 600 pixels. Web downloads use twice that resolution.
  Its leaf design stays the same for every total. Long spending credits
  keep the amount together and move the words “net credit” below it.
  An opaque background covers the rest of the report so a screenshot of
  the masked preview does not reveal the underlying balances. On the
  web, the covered report also leaves the accessibility tree. Closing
  the preview returns keyboard focus to the share button.
  During a routine account check, Mintea covers the preview, turns off
  exact amounts and cancels any export still being prepared. The dialog
  stays open. If the check confirms the same data, the reader can review
  the masked image again. Suspending the screen also cancels unfinished
  exports and clears the choice to show totals. Lost access, a replaced
  report or going offline ends that review.

### Verification

- The [report image browser check](../../tests/reportImageBrowser.test.mjs)
  uses the same [fictional export](../LANDING_PAGE_EVOLUTION_PLAN.md#verification-and-next-steps)
  as the welcome page. Run it in WebKit and Chromium. Check that the
  covered amounts stay out of the accessibility tree, closing the dialog
  restores focus and showing amounts requires a fresh choice. Within each
  browser, two reports with different totals but the same date range,
  currency, activity and direction should download identical masked
  1680 × 1200 PNGs. Repeat the preview with VoiceOver and TalkBack on
  the release builds.
- Unit tests cover transfer and split exclusion, refund netting, the null
  savings rate, category/group/merchant/account breakdown ordering and shares,
  uncategorized bucketing, quiet months, comparison against an empty period,
  and cash-flow conservation, scope, and drilldown membership.
- Ask Mintea tests reconcile answers and supporting rows against Reports,
  including refunds, income reversals, split allocations, currencies, named
  group ambiguity, previous periods, and unsupported queries. Purchase-pattern
  tests cover split purchase counts, merchant history requirements, and
  equal-length comparisons under the selected account and currency.
- Report image tests compare exports with different hidden amounts and report
  labels, check exact totals and long credits, and reject invalid or empty
  periods. The component checks interrupt a pending export on each platform
  and verify that the old request stays cancelled after access returns.
  Local rendering checks include balanced cash flow and large credits in
  currencies with a three-letter code.
- [Local checks](../PRODUCT_REVIEW.md) use synthetic accounts, including
  unequal visibility, refunds and purchases split across categories.
  Repeat on staging with approved test identities before rollout.
