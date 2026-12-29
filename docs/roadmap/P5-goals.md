[← Roadmap index](../PRODUCT_ROADMAP.md)

# P5 — Goals

Plan in the development branch includes savings tracking and debt payoff estimates.

Automated savings schedules are test-only. Enrolled households use verified
synthetic accounts in a simulator or separately gated Dwolla Sandbox. Keep
ordinary savings on linked balances and recorded contributions. Dwolla
verified a fictional customer. [Open Banking](../AUTOMATED_SAVINGS.md#verify-open-banking-access)
is disabled, so the two test banks, available balance and transfer cycle
still need external verification. Processor approval and live transfer
operations are pending. An activation waiting on another edit rechecks the review and
account verification deadlines before creating a schedule. Reopen the
review after either expires. [Automated savings](../AUTOMATED_SAVINGS.md)

- **Implemented** — named savings goals with a target amount, optional target date,
  monthly contribution, manual contribution recording, and progress.
  A small positive contribution is visible below 1%. Only a fully funded
  goal shows 100%. The goal card leads with the amount and target and
  includes the contribution action and history.
- **Implemented** — estimated completion and the monthly amount needed to reach a
  deadline. **Review pace** opens **Plan by date**. The estimate starts at
  the end of next month and counts only month-ends on or before the deadline.
  Moving a February 27 deadline to February 28 in 2027 adds a contribution.
  Try a monthly amount, preview the completion date, or use the amount needed
  to reach the target rounded up to the next cent. Save the date, estimate or
  both. The recurring contribution schedule and recorded savings stay intact.
  A changed goal, reporting month or linked balance calls for a fresh review.
  Estimates omit interest. [Budget](P3-budgeting.md#private-savings-preview)
  shows the current or a later month separately.
- **Implemented** — single-debt payoff estimates from entered values or a visible
  loan or card balance. Users supply APR, minimum and extra payment and can
  review dates, interest saved and a monthly schedule. The model assumes a
  fixed APR, monthly accrual and monthly payments. The daily forecast checks
  same-currency payment evidence across eligible cash accounts. It also
  requires a recent, verified debt balance before adding an extra payment,
  even when the last known balance still matches the plan. Refresh the
  debt in Accounts and check the forecast again. It counts each confirmed
  payment pair once. A conflicting posting pauses the affected extra, and a
  payment above the modeled installment pauses subsequent extras until the
  remaining balance can be reviewed.
- **Implemented** — compare avalanche and snowball in Plan with one USD monthly
  budget across multiple debts. Both strategies cover minimums first. Each
  estimates interest, a payoff month, and monthly payments by debt. Users may
  copy a name and balance from their own visible USD credit or loan accounts
  and supply the APR and minimum. The comparison stays in the session.
  The minimum-only estimate stops each payment when its debt is paid off.
  Avalanche and snowball redirect the freed amount to the next debt. Compare
  the months and interest saved against that baseline. If a minimum cannot
  cover interest or the debt outlasts the 50-year model, the comparison
  withholds savings. Actual lender minimums can change.
- **Implemented** — separate local and synced goals. Local goals stay in memory for
  the session, with secure device-only storage available on native. Before
  **Turn off device saving** removes the saved copy of local goals and
  kept cash flow scenarios, review both collections or choose **Keep saving**.
  Changes to the plans or a switch away dismiss the review. Removing a
  synced goal separately explains the loss of its contribution history and
  transfer receipts. Bank records stay intact. Savings opens synced goals
  when available, except when a local plan exists and there are no synced
  goals. Goals sync privately in the current household. Local goals remain usable
  when goal sync is unavailable. Accepting a
  family invite carries private goals from the signup household to the new one.
- **Implemented** — Close, Cancel, Escape and Android Back ask before
  discarding a changed goal. Choose **Keep editing** to return to the
  draft. Synced edits, deletes and new contributions check the latest
  revision. Synced saves and removals verify the original reader and
  household at the time of the change.
- **Implemented** — after an interrupted goal save or removal, choose
  **Check goal status**. A confirmed change refreshes the list. If the
  original version is still present, retry the same change or **Stop
  retrying**. Stopping leaves an open edit intact. The earlier request
  may still finish. For a new goal, **Check later** keeps the original
  request in memory and requires another check before retrying. After a
  reload or new sign-in, check the goal list before creating another.
- **Implemented** — after a lost response, choose **Check contribution
  status**. If the same session still offers **Review pending contribution**,
  the retry uses the original amount and request. A saved contribution
  appears with a receipt even after a reload. Check the amount, then choose
  **Done** to acknowledge it before adding another. Acknowledgement leaves
  the money recorded. Older clients and scheduled contributions do not
  create these receipts. [Receipts](../../supabase/migrations/20261224020000_reviewed_savings_contributions.sql)
- **Implemented** — two contributions to the same goal can have the
  same amount. The [private lookup](../../supabase/migrations/20261224030000_check_savings_contribution.sql)
  verifies the original request even after another client reviewed the
  receipt. If a different entry changed the goal, check the pending
  contribution. Mintea shows the latest balance and keeps the amount
  for review. Choose **Cancel** to leave the balance alone.
- **Implemented** — when a new entry on a private synced goal matches
  a contribution recorded within 24 hours, Mintea shows the earlier time
  in the household time zone. Choose **Cancel** if it was the same deposit.
  For a separate deposit, explicitly choose **Record another** with the
  amount shown. This also works after another device has acknowledged the
  receipt. A failed history check keeps the amount editable and pauses the
  save. If the server rejected a stale retry, **Review latest balance**
  refreshes the goal while preserving the amount.
- **Implemented** — open **Goal activity** on a private synced goal.
  Choose **Undo contribution** or **Undo planned contribution** on the
  latest eligible entry. Check the amount, recorded date, planned date
  when present and the resulting balance. **Keep contribution** cancels.
  An intervening goal change, a linked balance or a missing review
  revision makes the entry ineligible. A planned deposit recorded before
  this update has no review revision. If Mintea can’t verify planned dates,
  the owner can still read the recorded dates, amounts and reversals after
  Mintea rechecks ownership and the goal revision. Undo pauses for every
  entry. Choose **Retry planned dates** to check the schedule again.
- Undo subtracts the amount once. The entry stays in history as **Undone**
  and drops out of progress, the budget, the plan’s recorded count and
  duplicate warnings. The planned date stays resolved. The next date
  stays on schedule. To correct the amount, add a separate contribution.
  No money moves. If the reply goes missing, choose **Check goal activity**
  before reviewing another change.
  [Manual corrections](../../supabase/migrations/20261224060000_reverse_private_goal_contribution.sql)
  and [planned corrections](../../supabase/migrations/20261226075000_reverse_planned_savings_contribution.sql)
- Open **Goal activity** or **Recorded contributions** on a synced
  goal to see its dated additions. The list omits the starting balance and direct
  corrections to the saved amount, so its sum may differ from current progress.
  Only the current owner can read these additions. The owner’s JSON archive
  retains the recorded amount and date of an undone contribution along with
  its reversal date. The archive omits review permissions and request keys.
- **Implemented** — private synced goals can link to a visible USD savings or
  money-market account, or a manually recorded USD cash account set aside for
  savings. One account backs at most one goal per person. Family-shared accounts
  can be tracked independently in personal workspaces, which are never pooled.
- **Implemented** — linked progress counts the lower of recorded and available
  cash when both are present, floors it at zero, and caps it at the goal
  amount. Withdrawals lower progress on refresh. A connected account needs a
  matching recent balance. Losing access pauses tracking and hides the source
  details. The manual record stays separate and resumes when the user unlinks.
- **Implemented** — when tracking pauses for an out-of-date manual cash
  balance, the owner can choose **Update balance** and then **Confirm
  today’s balance** if the amount is unchanged. Review the old and new
  amounts before replacing a different same-day record. **Check bank
  balance** opens a connected account. A shared reader can ask its owner
  to refresh it. **Manage account link** changes the source. An inaccessible
  account has no balance shortcut. [Balance review](P0-data-trust.md#reviewed-account-edits-and-removal)
- **Implemented** — a per-goal savings trajectory uses the current progress and
  the user’s planned future contributions. Account links only track balances.
- **Implemented locally** — Family goals have their own USD targets and
  a dated journal. Choose the participants and review the audience before
  sharing. Each person can record and remove their own contributions.
  Leaving removes that person’s additions from progress. The creator can
  edit the target or stop sharing. This never moves funds or exposes a
  private goal or account. See [Family goals](P6-family-accounts.md#family-goals).
- **Implemented locally** — in One debt, choose a card or loan you own,
  supply its payment terms, then test extra payments in Cash flow. Pick a
  funding account you own in the same currency and a first payment date.
  The [daily forecast](P9-advanced-planning.md) compares cash with and
  without those extras. Keep regular payments in Bills. If the forecast
  cannot verify all of a regular installment, check the missing amount
  and due date before relying on the projected low balance. An extra
  payment only models cash above that installment. The preview ends
  with the session and cannot submit a payment to a lender.
- **Implemented locally** — compare extra payments across multiple eligible
  USD debts in daily cash flow. Use tracked regular payments and a funding
  account you own. A $260 payment budget with two $100 minimums leaves
  $60 for extra payments. If one tracked statement already uses $125,
  at most $35 remains for extras. Resolve a missing payment date or
  changed balance before relying on the projection. See
  [Cash flow](P9-advanced-planning.md).
- **Implemented locally** — set a weekly, every-two-weeks or monthly
  contribution plan for a private synced goal. Review the oldest due date to
  record one contribution or skip it. The plan shows the next date, outstanding
  dates and the number of contributions recorded on the current schedule.

## Recurring contribution plans

Search for **Plan recurring savings** to open the synced Savings guide.
Set up, change or stop an actual transfer through your bank. For a linked
goal, **Transfer receipts** reviews eligible deposits already reflected in
the account balance. **Test savings transfers** opens guidance for enrolled
simulator and Dwolla Sandbox workspaces. Pending return checks on a
settled Dwolla Sandbox transfer keep the goal available for reconciliation.
Revoke the schedule to stop future transfers. Remove the goal after
the worker finishes its checks. [Return monitoring](../AUTOMATED_SAVINGS.md)

In **Plan → Savings**, open a private synced goal that tracks savings manually.
Choose an amount, frequency and first contribution date. Monthly plans use the
first date’s day number. A shorter month uses its last day, then the schedule
returns to the original day when the calendar allows it. For example, January
31 is followed by February 28 in a non-leap year and March 31.

Use **Review due contribution** after setting the money aside. Confirm the
reviewed amount to add it to the contribution history and saved total. If the
same amount was recorded on this goal in the last 24 hours, check the earlier
entry before choosing **Record a separate deposit**. Skip the due date if it
was the same deposit or you missed the contribution. An undone contribution
does not count as a match. The
[recent contribution lookup](../../supabase/migrations/20261226064500_find_recent_savings_contribution.sql)
checks the amount and current goal revision together. It returns only the
most recent matching entry’s identifier and time. If the check is unavailable, retry it
before recording. If the goal changed, check the current plan and reopen the
due review.
History shows the original planned date alongside the time the addition was
recorded. The plan keeps skipped dates and the original decision for an
undone entry. Retrying that decision cannot restore its balance.
The [updated contribution review](../../supabase/migrations/20261226170000_version_planned_contribution_undo.sql)
checks the date and Undo eligibility together. A scheduled contribution
requires its exact due date at confirmation. An older client can still
show the entry. If Mintea cannot load the updated review, history stays
read-only while you retry.
Each confirmation resolves one date. Use **Review oldest due date** to
record or skip each open date before changing the amount, frequency or first
date. The database rechecks the reporting date when the edit arrives. After
an interrupted change, use **Check current plan** before trying again.
When a Record or Skip response is lost, keep the goal open. The
[decision check](../../supabase/migrations/20261226173000_check_planned_contribution_outcome.sql)
uses the original plan, due date and amount and the refreshed goal
revision. It reports a recorded, skipped, undone or still open date
without sending another decision. If the plan changed, review Goal
activity before adding a deposit. A change of reader clears the check.
Linking an account pauses reviews. Unlinking restores the open dates.
**Stop plan** asks for confirmation before removing unreviewed and future
dates. It preserves recorded contributions and past decisions.

The schedule uses the household reporting date. It never moves money or
records contributions automatically. The monthly estimate in Edit goal remains
available separately. The owner’s archive includes the active plan and each
recorded or skipped due date. Follow the [release order](../RELEASE.md)
through the [plan guard](../../supabase/migrations/20261225082000_preserve_due_savings_contributions.sql)
and [private goal checks](../../supabase/migrations/20261225083000_scope_private_savings_goal_edits.sql)
before publishing these controls.

## Transfer receipts

For a private goal linked to an eligible savings account, open **Transfer
receipts**, then choose **Find posted transfers**. Review a posted pair
between two accounts you own and the incoming amount
and date. Confirm once to keep a private receipt. Removing the receipt is a
separate reviewed action. The linked balance still determines progress.
A receipt creates no transaction, contribution, automatic transfer or second
increase in savings. After you switch back to manual tracking, prior receipts
stay available under **Goal activity → Transfer receipts**.

If no eligible pair appears, choose **Open savings account activity** on
a verified link. Match the posted deposit to the withdrawal from your other
account. Pending transfers and transfers with saved receipts stay out of
the list.

After a lost reply, **Check transfer receipts** refreshes the goal,
saved receipts and any open matches. Review the list before saving or
removing again. The check sends no second write. Matching an amount and
date alone cannot confirm which transfer changed.

Apply `20261221014300` with the archive update. Verify retries, reversed
or unmatched transfers, unlink and relink, loss of access and owner-only
exports. The [Budget preview](P3-budgeting.md#private-savings-preview)
keeps the actual cash amount and the planned contribution distinct.
