[← Roadmap index](../PRODUCT_ROADMAP.md)

# P3 — Core monthly budgeting

**Development branch.** The recorded production check reached the August
build. The first-limit flow and reviewed changes below are local. Hosted
rollout and current physical-device checks remain open. [Product review](../PRODUCT_REVIEW.md)

## P3.1 — Monthly category budgets

Budget uses USD. Pick a month to review posted spending or plan ahead. For
other currencies, open the corresponding report with the selected month's
dates through today. Future months show plans and targets. Budget refreshes
the household and its reporting time zone when you return.

- **Choose a category.** In the limit or target picker, enter a category
  or group. Search or Return focuses the first match. On the web, Down
  enters the list and the arrow keys move through the results. Activate a
  category to open the editor. Choosing a category leaves the plan unchanged
  until Save.
- **Return to a month.** The web address keeps a validated `month=YYYY-MM`.
  Reloading or returning through Back restores the selection. Changes of
  month wait for an open editor. A conflicting limit or monthly cap retains
  the entered amount while Mintea refreshes the original month's plan.
- **Choose a month.** The picker opens on the selected month. On the web,
  Up or Down from Year enters the month choices. Arrow keys move focus
  through the months, and Return or Space selects one. **Go to current month**
  uses the household's reporting calendar.
- **Start with one limit** appears for the current month after Mintea confirms
  there is no cap, category limit, or active target.
  Set a monthly cap or start with an eligible expense category and a fixed
  or flexible limit. You can start without spending history. Overview shows
  the current plan even before account setup. Use cash in
  Accounts and recent expenses in Reports to guide the amount.
- If posted spending fails to load but Mintea can verify this month’s plan,
  Budget shows the saved monthly cap and eligible category limits. Open a
  saved limit to edit it, or choose **Retry spending** to restore spending
  totals and remaining amounts.
- **Check the categories over their limits.** Overview counts them even
  with money left under the monthly cap. A refund can bring a category
  back within its limit. In the sample household, the category shows the
  exact overage after you close the editor. For example, $429.58 spent
  against a $400 limit leaves $29.58 over, regardless of the room in
  other categories.
- See planned, spent, and remaining amounts by category and group.
  **View transactions** opens the posted entries behind a total. Credits
  reduce spending. Transfers, hidden or pending entries, deleted entries, and
  ineligible splits stay outside the total. Budget shows uncategorized and
  unplanned spending separately from expenses in excluded categories.
  On the web, Tab reaches the transaction list only when there are entries.
  For a limit with no activity, it goes straight to the edit action.
- A generated credit for a corrected purchase reduces net spending. A
  correction to a deposit reduces income. Follow the [budget alert
  checks](P11-notifications.md#budget-corrections) with each reader’s own
  account access and the same household date.
- Suggestions use average net USD spending from three completed months with
  posted Family account activity. View a suggestion, apply it to the draft,
  and save when ready. Private spending can affect your own progress without
  changing the shared suggestions.

## P3.2 — Rollover and flexible planning

- **Monthly cap.** A shared USD cap covers eligible posted spending,
  including unplanned and uncategorized spending. When both a cap and
  flexible limits apply, Budget uses the smaller allowance after remaining
  fixed and irregular commitments. When only fixed limits apply, the
  headline shows what remains in those categories.
- **Which limit applies?** A $40 flexible plan with $100 in groceries
  and $216.55 of net uncategorized spending is $276.55 short. With a
  $1,950 monthly cap, the same purchases leave $1,633.45 under the cap.
  The phone summary names the controlling limit and shows both amounts.
  The Groceries row shows its own $60 overage.
- **Refunds and reserves.** In **Calculation**, a credit above this month’s
  spending in a funded fixed or irregular category gets a separate line.
  For a $500 cap and a $100 unpaid fixed bill, a $20 refund brings cap
  room to $520. The bill still needs $100 and the category keeps the $20
  credit, leaving $400 for flexible spending. A category with no commitment
  keeps no reserve.
- **Reuse last month’s cap.** If the selected month has no cap, open
  **Set cap**. When the previous month has a verified cap, its amount and
  month appear together. Selecting that amount fills the draft. Edit it or
  close without saving. **Save cap** changes only the selected month.
  Copying category limits is a separate action.
- **Remove a cap or category limit.** Check the month and saved amount in
  the confirmation, including for an inactive category. **Cancel**, **Keep
  editing** or Back returns to the editor. With unsaved edits, **Discard
  changes and remove** explicitly drops those edits. A changed saved
  revision requires another review. Removing a limit leaves transactions
  and other months in place.
- **Daily room.** In the current month, positive flexible room is spread
  from today through month end. The comparison uses the same month's
  original plan, including saved carry, before posted activity. Both
  amounts round down to whole cents. Overview and Budget use the same
  headline calculation. **Calculation** shows the constraint, original
  pace, reserves, and credits. Incomplete or stale reads withhold room.
- **Copy or reset.** Copy fills missing destination limits only. Optional
  carry uses a completed month's eligible Family activity. Overspending
  reduces the next limit to a minimum of zero, and credits restore room.
  Budget tracks carry separately from the base to prevent compounding.
  **Reset limits from history** previews changes from the three-month Family
  average. You can omit individual changes. Reset keeps fixed and flexible
  assignments, clears old carry on changed limits, and leaves the cap and
  targets intact. Ineligible categories, active targets, and nonpositive
  averages stay out of the proposal. Stale inputs require a fresh review.

### Apply carry to an existing limit

If you copied a plan before the previous month closed, open the destination
month. Under **Options → Review last month’s limits**, choose **Review carry on
existing limits**. Select the categories to update. **Review** shows each selected
limit, its base and the proposed carry from posted Family spending in USD.
Only **Apply** changes the shared plan.

For example, a $100 November limit and $60 of net posted spending leave
$40. If December already has a $100 base, its limit becomes $140. A later
$5 credit in November changes the proposed limit to $145. Carry replaces
the earlier $40. It does not add another $45 on top of $140.

A category must allow rollover and have a limit in both months. Excluded
categories and active irregular targets stay out of the review. Pending,
private and other-currency activity cannot contribute. Changed inputs
require a new review. If a reply is lost, **Check limits** compares both
the saved limit and its carry without applying the adjustment again.

### Try a purchase

For the current month, choose **Test a purchase**. Enter a positive USD
amount and choose an eligible expense category. **Compare budget** shows
current and projected net spending, category room and the effect on
flexible and daily room where available. The preview identifies a missing
limit or an overrun. It leaves the plan and posted transactions unchanged.
Mintea rechecks the month, activity and limits after reconnecting. An
incomplete review cannot support a new comparison.

Choose **Check cash in Plan** to try that amount in the
[daily forecast](P9-advanced-planning.md#cash-cushion-and-purchase-comparisons).
The budget answers whether the cost fits this month’s limits. The daily
forecast checks which dates would fall below a chosen cash balance. The
app passes the amount and currency in memory for up to two minutes. Plan
verifies the reader, household, reporting date and time zone before use.
No purchase amount appears in the URL.

**All categories** filters the list by fixed, flexible or irregular
spending. The headline and the purchase preview still use the full plan.
Use **Options** for last month’s limits or a reset from spending history.

### When a weekly target and a category limit differ

Weekly pace uses Monday through Sunday within the selected month. A
seven-day target can propose a shared monthly cap. The proposal uses
shared commitments and activity, and your personal pace can include
private spending. A $14 weekly target implies $62 in a 31-day month
without commitments. If the flexible category limits total $40.25, those
limits can still constrain a full week's allowance to $9.09.

The review keeps the original week and month when the household calendar
advances. Check the dates and the latest proposal before saving. The
database rechecks the household, plan, categories, reserves, and visible
shared activity. A changed review needs a fresh preview. The save writes
the monthly cap. Category limits remain editable on their own.

### Private savings preview

Compare a personal savings plan with flexible room and an optional USD cash
amount. Review contributions already made this month and account for
withdrawals. Opening balances and corrected goal totals stay outside
new contributions. For a linked balance, confirm how much of this month's
contribution is still held. A later month projects the contribution up to
the outstanding goal amount. Past months have no preview.

The preview belongs to you. The household cap, transactions, balances, and
savings journal retain their saved values. [Savings and deadlines](P5-goals.md)

### Personal tag plans

Under **Budget → Tag plans**, set a private monthly USD cap for one tag.
Inspect charges, credits, net spending, and the same elapsed part of the
previous month. A tagged original carries its tag into split parts. A
purchase can appear in multiple tag plans. The main budget counts it once.
Eligible posted purchases from a hidden account still count. Hidden
transactions stay out.

A changed cap requires a fresh review before editing or removing it. A
deleted tag leaves its plan under **Unavailable tag** for its owner to remove.

## P3.3 — Targets and irregular expenses

- **Set a target.** Choose a category, amount, optional opening reserve, and
  start and due months. Budget divides the remaining amount in exact cents.
  Before the due month it reserves the planned set-aside. In the due month
  it reserves the expense. Where a regular category limit also applies, the
  larger commitment contributes once after net posted spending.
- **Keep a target draft.** Closing the editor or opening **Monthly limit**
  asks you to confirm if you have unsaved target changes. **Keep editing**
  preserves the draft. **Discard changes** continues to the screen you chose.
  In the repeating target review, **Back** returns to the draft.
  [Monthly limits and carry](#p32--rollover-and-flexible-planning)
- **Set dates and repeats.** A target uses month end unless you choose a day
  in its due month. Clear that day before moving the target to another month.
  A series can cover two to five cycles, repeated every three, six, or
  twelve months. Only the first cycle uses the opening reserve. Editing or
  stopping the series preserves cycles that already started in the household
  reporting time zone.
- **Review upcoming targets.** The timeline lists exact deadlines, planned
  reserves for later months, and the full expenses due each month. The
  due-month set-aside contributes to the expense and stays outside the
  reserve subtotal. Open a target to update its deadline or review funding.
  Past deadlines remain available under **Selected month**. A separate target
  in the same category needs non-overlapping dates.
- **Check private funding.** Record the full USD amount held today.
  Corrections keep earlier checks. The latest check drives the estimate
  through the deadline. Your own history remains available after a shared
  target is removed and appears in your personal archive. **Plan a refill**
  compares cash available today with dated set-asides and an optional
  monthly limit. A new target revision, funding check, or reporting day
  calls for a fresh review. The calculator closes without changing saved
  household reserves or moving money.
- **Open reminders.** Opt in under **Alerts → Preferences**. A reminder
  opens the applicable month and target after Mintea checks the current
  household and due date. An open draft takes priority. Finish or discard
  it before following the reminder. [Notifications](P11-notifications.md)

## P3.4 — Budget alerts

Category-limit alerts use the posted activity each recipient can see.
The optional overall cap is outside alert evaluation. See hosted delivery
and scheduling checks in [Notifications](P11-notifications.md).

For upgrade order and reviewed-write compatibility, see [Release](../RELEASE.md).
