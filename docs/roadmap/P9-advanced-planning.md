[← Roadmap index](../PRODUCT_ROADMAP.md)

# P9 — Advanced planning and polish

**Development branch.** Open Plan for a daily cash forecast, monthly
scenarios, or a debt payoff estimate. Local browser, simulator, and emulator
results are recorded by build. Hosted rollout and current physical-device
verification remain open. [Product review](../PRODUCT_REVIEW.md) ·
[Mobile verification](../IOS_ANDROID_PLAN.md)

The everyday spending estimate excludes downward corrections to a split
deposit. A test case with $180 in purchases over 60 days and a $120 payroll
correction previously projected $5 a day. The corrected estimate uses $3.

## First visit and weekly review

- **Try the sample.** The web homepage lets you categorize a purchase,
  mark sample bills paid, and change a savings contribution. The full
  preview carries those choices. Web and native show the updated category
  spending and room under the budget after a change. Reopen a transaction
  and choose **Restore original category** to undo that category change
  while keeping your other demo edits. Reset restores the fictional
  household and clears the choices from the URL on web. The
  native sample uses a fixed calendar. Exiting discards edits and returns
  to the welcome or authentication screen you came from. In a configured
  build, **Check signup status** returns to the signup screen, which checks
  availability before asking for credentials. An offline release keeps
  the sample and help links and omits the unavailable account actions.
  [Native sample](../../apps/mintea/app/preview.native.tsx)
- **Compare a savings goal.** In the demo, open **Savings goal** to see
  the $1,600 left for Lisbon. At $400 per month the projection reaches
  $4,000 on October 31, 2026. Choose $800 to finish two months sooner,
  or $200 to finish four months later. The example keeps the $2,400
  starting balance and assumes deposits at month end beginning in July.
- **Find a feature.** The web tour pairs nine examples with a directory of
  [100 tools](../../apps/mintea/components/landing/featureGuide.ts). Search
  for “app lock” or “sign out everywhere” to see which control affects one
  device and which affects other sessions. Open the guide and use Back.
  The same tool should have focus, with the start of its explanation in
  view. Search text stays out of the address and the guide request.
  For tools without a public guide, check the directions in the result.
  “Card statements” should lead to payment planning in Accounts and
  “import holdings” should explain where to find the CSV template.
  Check that a search for “CSV” also includes transaction imports,
  business and rental statements, recorded sales and data exports.
  Try “PDF” or “QIF” to find supported statement formats and manual
  entry instructions. “Share a budget” should explain the limits on new
  Family members. “Get in touch” should open support and “Touch ID”
  should lead to the app lock instructions. “Contact my bank” should
  explain how to reach the bank directly, without opening a Mintea
  support request.
  Compare “log in” with “log out” and removing a manual account with
  deleting a Mintea login. “Send money” should explain that Mintea
  cannot send a payment. “Record a transfer” should lead to manual entry.
  On a phone, tap the summary under **Transactions & imports**. Check
  that the list matches its count and that **Expand all** still reaches
  every tool, including at 200% text size.
- **Homepage motion.** On phones and desktops, the closing photograph
  stays in place while steam rises and light moves across the glass.
  Tap the tea or use the keyboard to make a ripple. Pause the animation,
  open the demo and go back. The tea should still be paused. Reduced motion
  and data saving show a still. If both image sizes fail, the demo link
  remains available. See the [layout checks and loading costs](../LANDING_PAGE_EVOLUTION_PLAN.md#verification-and-next-steps).
- **Retrace a sample decision.** On web, leaving a sample limit editor
  for a purchase review discards the unfinished amount. Back returns to
  the budget control. When a purchase is opened from cash flow through
  Activity, a category change keeps the route back to the report.
  At narrow widths and with large text, actions wrap or stack.
- **Continue after sign-in.** A supported web destination survives sign-in.
  The continuation keeps the page only. Family invitations take priority.
  Signing out clears the destination. On web, **Skip to content** moves focus
  into the active page. Search from the rail or More to open a destination or
  Settings task under the current account's access. On native, **Home**
  returns from sign-in to the welcome screen, and navigation exposes the
  selected destination to screen readers.
- **Public support.** Help, Privacy and account deletion information have
  bookmarkable browser routes. Open the deletion review from the public page
  and return there after sign-in. Complete the typed confirmation only in
  the authenticated review. Verify publisher contact and deployed URLs before
  store submission. [Store submission](../STORE_SUBMISSION.md)
- **Check the week.** Weekly review compares the latest seven reporting
  dates with the previous seven. **Open latest 7 days in Reports** uses
  the dates and currency beside the button, even if Reports previously
  showed a different week. Today uses activity posted so far. Pick an
  available currency and open the transactions behind the largest spending
  changes and money movements. Closing a transaction returns focus to the
  evidence row after the review refreshes, with the section control or
  heading as a fallback. Upcoming shows tracked and estimated bills for
  seven dates, with paid, skipped, and canceled items excluded.
- **Review possible duplicates.** Equal posted debits on the same account
  and currency can appear when they have a reliable merchant or description
  match within a day. Check both entries from the review. Repeated clusters,
  uncertain matches, and splits stay out. An incomplete read withholds the
  affected comparison or schedule.
- **Resume a Settings draft.** Search by task or use the draft count.
  Drafts are held in memory for the verified reader. A different account
  clears the workspace. Current name, time zone, and bank label are checked
  before a reviewed save. A paused or offline save leaves the draft open.
  Review changed records before submitting again.

## Planning

### Daily cash forecast

Choose 30, 60, or 90 days. See pooled cash in one currency or one eligible
depository account. Starting cash uses the lower of the recorded and bank
available amounts when both are present. Accounts with stale balances or
connection issues may be excluded. Enter current cash for the session or
refresh the account. An entered balance belongs to one account or the exact
set of accounts in the selected currency. Hiding or adding an account
invalidates a manual total for the affected pool. Entered paychecks and
hypothetical cushions also depend on that selection. A new reporting day
or time zone clears manual starting cash. Reopening Plan refreshes the
household and rechecks balances, bills, and posted activity.

- **Follow the bill schedule.** Tracked dates and marks take priority over
  detected estimates. An unlinked manual bill replaces an estimate only when
  one dated amount and payee match uniquely in both directions. Ambiguous
  evidence stays visible for review. A planned card statement counts on its
  selected cash account. A newly posted matching transfer below the
  statement amount can prompt a review in Bills. Both entries must link
  back to each other and match the card, cash account, currency and amount.
  Keep the full planned payment in the forecast until reviewed. Pending
  activity, transfers, unplanned debt payments,
  overdue bills, and foreign-exchange conversion stay outside the forecast.
- **See what's outside the total.** The forecast labels partial results and
  explains possible payments and overlaps, overdue bills, missing balances,
  and missing activity history. **Bills outside this forecast** shows the
  next eligible date per affected unassigned or out-of-scope bill. From the
  projected low, open the date in Bills after household access is checked.
  These rows explain what's missing from the calculation. They are a list of
  next dates, with no subtotal for repeated charges.
- **Choose everyday spending.** The optional estimate uses 60 days of
  eligible posted debits outside modeled bills and starts tomorrow.
  When a split payment settles a tracked bill, the estimate also excludes
  its individual allocations. Rejecting the match restores the due date
  and makes eligible allocations count toward everyday spending again.
  For each cash account, Mintea looks for a posted record at or before
  the start of the window or a manual ledger that already existed then.
  At least three of the four 15-day periods need activity, with at least
  one eligible debit in the window. If evidence is short, the forecast
  shows the date range and leaves everyday spending out of the chart.
  Choose **Use scheduled cash only** to compare a purchase without this
  estimate. The result keeps that assumption visible. A saved monthly
  scenario can adjust pooled USD
  cash at future month starts. A spending reduction pauses when everyday
  spending is absent or the reduction exceeds the amount modeled that month.

### Before payday

Payday estimates need a recent pattern of posted paycheck-category deposits
for the same account, currency, and payer. Weekly and biweekly patterns use
four deposits, and monthly patterns use three. Nearby, similar posted deposits
can account for an expected payday. Later cycles stay out after a missed
cycle without supporting evidence.

Use **Add expected paycheck** to try several dated deposits for a
verified account or cash pool. Choose a date after today within the
90-day forecast. An entry outside the displayed window takes effect
when the window includes that date. Edit or remove entries as plans
change. These assumptions are temporary and leave Activity untouched.

Use **Review estimates** to adjust an individual payday. Replacing one
removes its original amount before including the new one. Omitting one
leaves other dates in the pattern intact. Remove the adjustment to use
the estimate again. If the original estimate changes, review the new
forecast. Similar posted, entered and estimated deposits can block a
duplicate. Compare the daily balance, purchase preview and **Before
payday** after every change. Once payday arrives, check current cash.

**Before payday** shows the next estimated or entered deposit, the lowest
closing balance before it, and any earlier first shortfall. Review the day's
calculation and the posted deposits behind an estimate. Payday amounts use
closing cash. A same-day bill can clear before the deposit arrives.

### Cash cushion and purchase comparisons

- **Cash cushion.** Review the first projected shortfall, lowest closing
  balance, and first recovery to zero if one falls inside the range. Try
  adding hypothetical cash on the first shortfall date. The suggested
  amount covers the deepest modeled deficit. Edit the amount or remove
  the preview. The day detail and low compare the same forecast with and
  without the cushion. Changing the forecast scope or reporting calendar
  clears the applicable comparison. The preview makes no deposit.
- **Test a purchase.** Enter one cost, a date, and a minimum closing cash
  amount. Compare each case's lowest balance, margin, and first day below
  the minimum. If only the purchase causes the shortfall, try the largest
  cost that fits on that date or the first later date when the full cost
  fits. Both check every subsequent close through the end of the range.
  A negative minimum models an overdraft. An active cushion is shown in
  the comparison. When the cost crosses the minimum, check the amount
  missing on each affected date. A [Budget preview](P3-budgeting.md#try-a-purchase)
  can supply the cost even on a first visit to Plan. Incomplete inputs
  or posted activity newer than the
  starting balance can withhold results. Reset removes the session preview.

### Monthly scenarios and debt

- **Monthly cash flow.** Test a 3-, 6-, or 12-month USD scenario against a
  recent baseline or amounts you enter. The recent baseline needs three
  completed months with usable posted activity. For a quick plan, enter a
  name, income and spending. **Next** from the name focuses income.
  Choose **Add monthly changes or a one-time cost** for more detail.
  **Hide adjustments** keeps the signed monthly changes, cost and cost
  month visible in the summary. Fix invalid amounts and dates before
  closing the editor. Reopening a saved plan with changes shows its inputs.
  A one-time cost retains the
  calendar month you choose. Older relative costs keep their behavior until
  edited. Keep up to five named scenarios and compare two over shared dates.
  Open a month for income, spending, costs, and net cash flow. Local scenarios
  stay in the session unless secure device storage is enabled on mobile.
- **Debt payoff.** Compare avalanche and snowball for editable USD debts,
  including interest-only plans or budgets below the minimums. Preview just
  the extra portion of a reviewed single- or multi-debt plan in daily cash.
  Known bills or paired payments can reduce an extra so the payment counts
  once. Pending or mismatched pairs, lost access, or uncertain obligations
  can pause the affected extra. Verify the regular payment separately.
  [Goals and debt](P5-goals.md)

## Overview and account history

- **Open the week from a phone.** When the review count takes the quick
  action next to **Add transaction**, open **Weekly review** below the
  purchases in **Recent activity**. If that card is hidden or has no
  current rows, open **Tools → Weekly review**. The review keeps the
  selected currency. Hiding Overview details hides both shortcuts.
- **Plan before connecting.** With no accounts, Overview shows the
  current Budget card alongside setup. Choose **Skip for now** to focus
  on the plan and **Show account setup** to return. This choice lasts
  while the view is mounted. Hiding overview details also hides setup.
  Other cards appear when there is an account to review.
- **Start an eligible ledger.** Add a manual balance, link a bank, or open
  Budget without an account. A property can be added from the manual
  account form. If the visible accounts cannot take manual transactions,
  Overview and Activity route entry to account setup. Statement import also
  offers an eligible account path. With one verified empty ledger, Recent
  activity explains why an opening balance is separate or when to wait for
  bank sync. **Import statement** appears for eligible accounts. Closing the
  importer returns focus to that button or to Recent activity after the first
  entry arrives. On iOS and Android, the app waits for recent activity to
  refresh before returning accessibility focus. When activity is hidden,
  focus returns to Overview. Check both VoiceOver and TalkBack on devices.
  A manual ledger also offers **Add your first transaction**.
  A manual account starts private. To share it, review the current
  Family audience and confirm before saving. An open transaction draft keeps
  its chosen account and asks you to review again if access changes.
  An opening balance is a balance observation. Recorded zeroes remain visible.
- **Start a history.** A single balance gives today’s starting point.
  **Add earlier balances** names a single eligible account. With several,
  choose an account in the chart’s currency and group before entering a date.
  The balance card and **What changed?** use the same labels as recent
  activity, including when duplicate names appear in different groups.
  Imported transactions leave the recorded balance intact. Compare two
  observations to see the change without inventing a value before the
  first date. [Statement review](P8-connectivity.md)
- **Keep balances current.** From Net worth, **Update today’s balance**
  opens an eligible manual checking, savings or credit card account. If
  several qualify, choose one first. While only part of the first day is
  recorded, show the current total and label the history coverage. Once
  the chart covers every included account, **Update balance** stays
  available beside **View accounts**, including on days with carried
  balances. The editor reloads the account before saving. Correcting
  today’s amount replaces the dated observation without creating a purchase.
- **Review the month.** Cash flow shows spending even before the first
  deposit. Income and spending share a chart scale, with signed credits
  and reversals labeled. Budget separates posted spending, reserves, and
  room left. Upcoming bills shows the next three charges and the full
  30-day total by currency. **See all** opens that window in Bills. Choosing a
  charge opens its date and brings the agenda into view.
  See [Bills & subscriptions](P4-recurring-bills.md#bills--subscriptions)
  and [Budget](P3-budgeting.md).
- **Return to the opener.** Add transaction, Weekly review, and the
  verified review count sit together. On compact screens, **This week**
  opens the weekly review. The count opens Activity's review queue. Bulk
  review acts on eligible original transactions within a mixed selection
  and counts the split allocations skipped.
  Closing a purchase detail, add-history form, or Weekly review opened
  from Overview restores focus to its opener or an available fallback.
- **Inspect balance changes.** **What changed?** reconciles the chart
  endpoints with recorded balances. Open History for a specific account
  to see its source dates or choose two dates. A dashed interval carries
  forward a prior reading and identifies the original date. A change in
  represented account coverage interrupts the line and withholds the
  comparison. Combined views distinguish original balances, rates, and
  new coverage. [Currency](P10-multi-currency.md)
- **Keep details private.** **Hide details** removes amounts, names,
  charts, and account and transaction rows from Overview. It keeps
  short Budget, cash-flow, and bill statuses. The device stores a
  preference for the current reader. **Show details** reveals it locally.
  Other pages retain their own display and access rules. If financial
  access cannot be rechecked, Overview labels any last loaded balance and
  withholds history, account details, activity, goals, and bill evidence.
- **Arrange the cards.** Edit overview lets you reorder, hide, or reset
  eight cards. Keyboard focus follows the moved card, switching to the
  opposite arrow at either end. Hiding a card focuses its Show action.
  On web the two rows slide into place unless reduced motion is on.
  The device stores card identifiers for the reader.
  Opening Budget, Reports, Bills, or the review queue uses the scope
  shown on Overview even if you last used a different filter.

## Native and private records

- **Receipts.** The account owner can attach, download, and remove private
  JPEG, PNG, or PDF receipts up to 5 MiB each, including on Family accounts.
  A soft-removed transaction keeps its receipts for recovery. Native can
  capture photos, select files, and use system sharing for exports.
- **Receipt text.** Review pasted prices or iOS on-device recognized text.
  Confirm uncertain lines and allocate the difference before saving the
  items. Attach the original image separately. Android recognition is
  awaiting SDK disclosure and device review.
- **Launcher and lock.** Native shortcuts and widgets open Add transaction,
  Activity, or Bills. Launcher surfaces omit balances, names, and activity.
  A shortcut can wait through sign-in, verification, and the device lock
  before opening an authorized page. If the user has two unfinished forms,
  each form gets its own review, starting with the visible one. **Keep editing**
  cancels the pending navigation. The iOS lock has an app-switcher
  cover, including when a modal is open. Verify these paths on hardware
  before claiming device or store readiness. [Mobile plan](../IOS_ANDROID_PLAN.md)

## Planned

Obligation calendars for more account types, tax reports, offline mode, and
broader privacy controls remain planned. A local tagged statement is available
for business and rental activity. Bookkeeping and filing stay separate.
[Tagged statements](P2-reports.md#business-and-rental-statement)
