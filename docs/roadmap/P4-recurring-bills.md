[← Roadmap index](../PRODUCT_ROADMAP.md)

# P4 — Recurring bills and subscriptions

**Development branch.** Bills combines estimated payment patterns with
schedules you choose to track. The [product review](../PRODUCT_REVIEW.md)
records local results separately from hosted rollout and device checks.

## Bills & subscriptions

On a phone, use the controls above the date range to open requests,
Family bills or a new bill. If an offer needs attention, **Review bill
requests** replaces **Bill requests** in the same place. At larger
text sizes the controls wrap so each label remains visible.

- **Go straight to subscriptions.** Choose **Subscriptions** in Search or
  open `/bills?section=subscriptions`. Sign in if prompted. The selection
  opens once and moves focus to the section heading. A link with conflicting
  section choices opens Bills with its usual selection.
- **Find a subscription.** In **Active** or **Ended**, search by name or
  account. The same search follows you between those two lists. Clearing
  the search returns focus to the field. The review queue and totals
  stay independent of the search.
- **Compare charges.** With multiple active schedules, **Highest charge**
  ranks individual payments within each currency. **Annual cost** compares
  prices at the current rate for a full year. For example, $12 a month ranks
  above $120 a year because 12 monthly payments total $144. The annual
  total appears above the number and amount of the payments. Check the due
  date for the next charge. One-time and ending schedules stay
  visible below the estimates in their currency. Use **Next 12 months** for
  a forecast based on actual scheduled dates.
- **Check the next renewal.** Choose **Next due** for date order, including
  plans that start after the forecast ends. While payment history is
  incomplete the date option reads **Scheduled date**.
- **Find a bill.** Use **Search bills** in the management view. The counts
  filter with the search. When a different list has a match, choose
  **Show matches** to open that list with the same search. Clearing the
  search leaves the underlying schedules and due totals unchanged.
- **Track a schedule.** Add a manual bill or track an estimate after reviewing
  its dates and payments. An estimate keeps its account and currency. A
  manual bill lets you choose both. Frequencies include one time, weekly,
  every two weeks, monthly, quarterly, and annual.
- **Choose the date rule.** For a monthly, quarterly, or annual bill, use
  the first payment's day or choose **Last day of the month** for later
  payments. A February 28 first payment with the last-day rule recurs on
  March 31. Tracked estimates carry their detected day into the schedule.
- **Work a due date.** Move one date, mark it paid, skip it, or undo the
  mark from the calendar. The agenda follows the moved date. Each mark
  updates the schedule revision. An older editor or review needs a refresh
  before it can save, pause, restore, or remove a bill.
- **Check an interrupted payment update.** If marking, skipping or
  undoing a payment stalls, the open Bills screen names the bill and
  due date. Choose **Check payment status** to read the latest schedule
  for that bill and original date. The check sends no payment update.
  Review the current mark before making another change. After closing
  the screen, use Calendar to check the same date.
- **Reverse a mistake.** After marking paid or skipping from Upcoming,
  **Review payment** opens the Calendar on that occurrence's effective
  date. Choose **Undo mark paid** or **Undo skip**, then **Return to
  Upcoming**. The previous 7, 14 or 30 day window remains selected.
  These actions change a reminder without moving money.
- **Correct a moved date.** When a date moves outside Upcoming, choose
  **Review moved date** to open the occurrence in Calendar. **Review move**
  remains available for a paid, skipped or automatically matched occurrence.
  Remove a confirmed match before changing the date. Restoring
  the due date preserves an existing paid or skipped mark. A matched
  payment can appear on its actual posting day. The series is unchanged.
- **Check what's due.** Upcoming totals unpaid charges over 7, 14, or 30 days
  by currency. If an estimate could duplicate a tracked bill, Upcoming and
  Overview show how much of that currency’s total may overlap. The estimate
  stays visible even when the match is uncertain. The 30-day warning covers
  the entire list, including items below the first three rows on Overview.
  The calendar distinguishes estimates, tracked due dates,
  posted or paid items, and skipped dates. **Today** follows the household
  reporting date. A date you picked remains tied to that calendar day.
  On web, arrow keys move by days or weeks and Page Up or Down changes months.
  Screen readers receive the full date, selected state and schedule markers.
- **Open from Overview.** The card shows the full 30-day total by currency
  and up to three rows. A row opens its calendar date after Mintea
  rechecks access and the due list. **See all** opens the same 30-day window.
  Pending or unavailable reads withhold the total.

Schedules and date marks belong to their owner in the current household.
Bills refreshes household, account access, date, and payment history on return.
When linked account access cannot be verified, unlinked schedules remain
available. While the payment history check is pending, partial or unavailable,
Bills withholds totals and the empty-agenda message. A repeated payment ID
across pages or account batches requires a new read. Tracking and marking
dates leave the ledger alone.

Opening Bills from a widget or another screen rechecks schedules and
payment history. While the check runs, the calendar keeps date navigation,
known schedules and **Add** available. A partial or failed read explains
the missing history. Upcoming, Calendar, Manage and Subscriptions wait for
verified evidence before declaring that nothing is due. Returning from a
draft or privacy check starts a new check. Late responses from another
reader, household or day cannot complete the current one.

### Try Bills without an account

The fictional household starts with $1,935.98 due across four charges
from June 20 through July 19. The agenda shows $74.99 left in June and
$1,860.99 in July. Marking July’s $1,850 rent paid leaves $10.99 in
July and $85.98 overall. Clear the check to undo it. No money moves.

On phones, choose **View calendar** to filter by month or day. Larger
screens show the calendar beside the agenda. **Show 30 days** restores
the full list. The count, paid amount and remaining total always cover
the whole window, including when the calendar shows a single day.

### Calendar reminders

Save a calendar file for the next 12 months, excluding the first
anniversary. It contains bill names, dates, and a reminder one day before
each due date. Web downloads the file and mobile opens the system share
sheet. Anyone who receives the file can read it. Import it separately.
Changes in Bills affect new exports. An older import needs a calendar edit.

Mintea rechecks household access, schedules, date marks, and visible posted
evidence before saving. It omits estimates, paid or skipped dates, and bills
on hidden or inaccessible accounts. Changed inputs or incomplete payment
history require a retry.

The cancellation and negotiation guides offer an optional all-day calendar
follow-up on a date you choose. It is available in signed-out Help and
in the tracked-bill guides. Review the generic event before downloading
or sharing the file, then import it into your calendar if you want to
add it. [Guide calendar follow-up](../ASSISTED_BILLS.md#choose-a-calendar-follow-up)

## Subscription review

- **Check the price before saving.** A repeating bill or subscription
  shows the scheduled amount, charge count and dates grouped by month.
  The draft covers 12 months from today or a later first charge. It counts
  all scheduled dates, including any already paid. A $9.99 weekly plan
  starting January 1, 2027 has 53 charges in its first year, or $529.47.
  The saved outlook starts today. It excludes the anniversary at the end
  of the window, even if that date can already be opened in the calendar.
- **Find subscriptions.** Estimates open automatically while you have
  no subscriptions. After the first save, expand the estimate count to
  see the remaining candidates. A recently due estimate stays in this list for
  up to 14 days as **Renewal unconfirmed** when Mintea has no confirmed matching payment.
  Check the last posted charge and verify the renewal with your biller. The
  subscription outlook uses saved schedules. Open recent charges before
  choosing **Track as subscription**, which rechecks the dates, account,
  household, and supporting evidence before saving.
- **Review the next 12 months.** The total uses scheduled dates, including
  moves and dates before a planned cancellation. It omits paid, skipped,
  and matched charges. Possible matches stay in the scheduled count until
  reviewed. Currencies stay separate. Incomplete history withholds the
  totals. Shared payment evidence or indistinguishable schedules withhold
  the affected currency's subtotal and chart.
- **Inspect a month or date.** The chart uses the same 12-month window,
  with partial months at either end when applicable. **View charges**
  shows date moves and possible matches. Open a date in the calendar, then
  use **Return to monthly charges** to restore the list and focus.
- **Work the review queue.** Check later charges, overlapping schedules,
  unusually high charges, possible payments, price changes, and renewals.
  Unpaid annual renewals appear in the next 90 days. The private renewal
  flag highlights the next unpaid charge when it is due within 14 days.
  This is an in-app review.
  Annual reviews can be cleared for the session. A changed date or
  schedule can require another review.

A posted credit in an expense category can be a refund even when its
amount matches payroll. It cannot resolve a late paycheck review or
suppress a planned payday. An uncategorized deposit can still require
confirmation. Recurring estimates treat `CAD` and `cad` as one currency
while keeping USD amounts separate.

### Posted subscription spending

In **Bills → Subscriptions**, expand **Posted subscription spending**. Move
between months, review totals by currency and choose **Show payments** to
open the individual ledger entries. The view uses posted payment evidence
linked to saved subscriptions and keeps verified earlier payments for ended
subscriptions. Pending charges, manual marks without a linked posting and
payments claimed by conflicting subscriptions do not count. Missing
evidence can leave the totals incomplete.

The first charge at a lower confirmed rate can also appear in its posting
month when the current review and complete ledger history verify that exact
charge. It counts once when it also has an ordinary verified payment link.
If the evidence changes, reopen the saved rate from posted spending to
check the charge. The rate review leaves the calendar and schedule as saved.

For a subscription saved from an estimate on your private account, open
the payment review list and compare the due date with the posting date.
The original saved payments already count when available. A later exact
charge from the same payee enters its posting month once you confirm it.
For example, a December 25 charge for a January 1 renewal counts toward
December spending. A possible payment stays in the forecast until it is
confirmed or otherwise settled. Removing a reviewed match changes the
subscription total and leaves the transaction intact.

When two or more exact charges could pay one renewal, open **Renewals
with possible matches** in that card. Choose the due date to inspect the
charges in Calendar. This also works for past due dates. **Return to posted
spending** brings you back to the selected renewal. Checking a charge leaves
it out of verified totals until just one eligible payment remains and you
confirm it. A different-priced charge from the same merchant leaves that
exact match available for review.

A payment that posts after a price change still uses the price on its
original due date. A late payment for the previous period does not suggest
changing the price back. Renaming a detected
subscription keeps its confirmed payment receipts and price history. A
final payment can post after cancellation if both its original and any
rescheduled due date precede the cutoff.

Verify that a changed price preserves older charges, a payment removal
updates the applicable month and an ended subscription shows only eligible
history. The **Next 12 months** calendar shows projected future charges.
[History logic](../../packages/core/src/domain/recurring.ts)

### Check possible duplicate subscriptions

**Bills → Subscriptions → Review** flags tracked subscriptions when
verified posted charges on separate accounts suggest the same service
for the same owner and currency. Matching looks for overlapping billing
histories and comparable amounts. Check each account, cadence, last paid
date and amount, then open the schedule for details. Upcoming's **Review
subscriptions** counts each affected schedule once, including a schedule
that also needs price or renewal review.

**Dismiss for this session** clears the comparison from the queue. All
scheduled charges continue to count in the totals. **Restore duplicate
checks** brings the comparisons back. A new payment or edited schedule
can prompt another review. Verify the queue and return focus with screen
readers on rebuilt clients.

### Review a changed price

The review shows the posted amount and date, match status, scheduled
amount, and difference per charge. It can also show the effect across
unambiguous scheduled dates in the next year. Open the source transaction
from the review. **Keep scheduled amount** clears the price review for the
current session. A possible payment stays open in the calendar. You can
restore the price review from the Review tab.

For a manual subscription, adoption starts the new price on the reviewed
occurrence's original due date, even when the charge posts early or late,
the occurrence moves, or you review it after the due date. A direct amount
edit on a manual or detected subscription uses the household reporting day,
subject to the last recorded price boundary. An occurrence with an original
due date before that boundary keeps its prior expected price for matching.
Upcoming estimates, forecasts, and reminders use the saved current price.

A past charge still needs current, unique posted evidence. Matching uses
the effective date and respects account, currency, payee, skips, ignored
payments, and competing claims. Removing or correcting a transaction can
reopen its due date. A replacement at the historical price can match when
it is eligible and unique. Changing the schedule's identity, such as its
account, currency, or cadence, clears incompatible price history. For a
manual subscription, changing the normalized payee can also clear that
history.

The reviewed write rechecks the payment, date, household, and schedule
revision. An older or changed review cannot write that price boundary.
Migration `20261221046300` adds private price history to the plan and its
personal archive. It starts recording from installation. Earlier price
changes cannot be reconstructed from the current amount alone.

### Track a confirmed rate

After your provider confirms new terms, open **Subscriptions → Active**
and choose **Track a confirmed rate** on a subscription linked to your
private account. Enter the amount in the same currency and the date of
the first charge. Keep your existing schedule until you decide to edit it.
Saving a review does not contact the provider, cancel the subscription,
change a payment or update the calendar.

When the first charge posts, choose **Review confirmed rate → Check
posted charges**. Compare the details with the bill, select the debit
and confirm it. Pending charges, transfers, hidden payments, split
purchases and indistinguishable debits are ineligible. If the result of
a save is unclear, choose **Check saved rate** before trying again.

For a regular $12 monthly subscription reduced to $9, the review shows
$3 less for that charge only after you confirm the matching $9 debit.
**Posted subscription spending** counts that debit once in the month it
posted. Open its details to check the transaction. Returning brings you
back to the payment, or to the spending section if it no longer qualifies.
The saved schedule still shows $12. Confirming a price and marking a due
date paid are separate decisions.

In **Compare prices**, choose **Use confirmed rate** to compare a recent,
reviewed price with another offer. The choice only changes the current
price in the comparison. You can still enter a different amount.

A reviewed charge with a different amount stays in **Subscriptions → Review**.
Open **Review confirmed rate** to compare the amounts before checking with your
provider. Confirming a matching replacement or removing the saved rate clears
the follow-up. An edited charge or an indistinguishable duplicate can
invalidate earlier evidence. Check the current debit before relying on it
again. Bank-reported transfers and card payments cannot set a subscription
price.

A partial month, promotion, fee, amount mismatch or changed payment
does not establish savings. Marking an ordinary bill occurrence paid
preserves the review. If the terms change, remove the old review and
check the new terms. Removing a review leaves all transactions in place.

### Review an unusually high charge

With complete payment history, **Bills → Subscriptions → Review** can
show the most recent eligible charge above twice the scheduled amount.
The posted debit must match the account, currency, and payee and fall
near a due date at the current price. A debit can settle its own tracked
occurrence and still prompt a review. For example, a linked $40 payment
on a $15 plan leaves the future price at $15. The debit must be newer
than any other recorded payment for the plan. Split debits, payments
attributed to a different detected schedule, and competing claims are
ineligible. More than one possible payment can withhold the cue.

Compare the posted and scheduled amounts and choose **Open unusually
high charge** to inspect the original transaction. This is a read-only
check. Ask the provider for the terms before deciding whether to edit
the schedule.

### Record a cancellation

Choose **Open cancellation guide** under Bills → Subscriptions for the
provider directory and a private request template. You can also open it
in Help while signed out. Use the biller or app store on your receipt and
ask for written confirmation of when access ends and any final charge.
If your search finds the biller outside the selected category, choose
**Search all categories** to keep the search and reach the first match.
**Show more guides** moves focus to the first newly visible biller.

From a repeating payment estimate in **Subscriptions**, choose **Find
cancellation steps** to see the last posted charge, choose the biller, and
open its public guide or copy the request template. Tracking is optional
when using these steps. The biller handles the cancellation.

Expand an eligible tracked subscription in Upcoming, Calendar or Manage and
open **Cancellation options**. Subscription Review offers the same flow.
You can use the official guide or copy the private **Cancellation request
template** from there as well. After the biller confirms, choose **I have
confirmation** to record the effective date in Mintea.
The remaining dates before it can still appear
in the total, be moved within that period, or prompt a price or renewal review.
Bills, new reminder exports, and forecasts stop projecting charges from the
effective date. Clear the record to resume Mintea's schedule after a
fresh confirmation.

If Mintea cannot confirm the save, choose **Check cancellation status**.
It reads the current schedule for that subscription without sending another
update. If there is a date, Mintea shows the date found on the schedule and
calls out any difference from the date you entered. Compare it with the
provider’s confirmation. If the schedule has no date, choose **Review
cancellation again** and confirm the provider’s date before saving. If the
check fails, retry the status check.

If the provider confirmed one more payment, choose **Review final charge**
after recording the cancellation. Mintea looks for the bill saved from
this cancellation, including a bill you renamed. If found, **Edit saved
final charge** opens that bill. If the check fails, retry or choose **Done**.

A new draft opens only when the check finds no linked charge. Check for a
bill you may have entered separately. Enter the confirmed amount and due
date and choose **Save bill**. For example, if access ends on January 15 but one last
payment is due January 20, the forecast can include that one payment
without bringing back future renewals. The form starts with the
subscription name and currency and leaves the amount and date blank.
The due date must be on or after cancellation. Mintea verifies the current
subscription revision, cancellation date, and account access when saving
the one-time bill. If the schedule or access changed, reopen the current
cancellation to review the charge. Each subscription and cancellation date
can have one saved final charge at a time. If another session saved it
while you were entering the charge, choose **Find saved final charge**.
The [lookup](../../supabase/migrations/20261226083000_read_final_bill_charge.sql)
checks the current reader, membership, cancellation and account access.
It never infers a match from the amount or the provider’s name.

**Back to cancellation** returns to the confirmation. **Done** closes
it without adding a charge. You can add a one-time bill later. If Mintea
has a previous unconfirmed save, open **Add bill** and check that attempt
first. **Check latest** uses the original request ID, even after a
restart. If the account became private or the check fails, the save
stays unconfirmed. Check access, refresh Bills and try the check again.
If someone deleted the saved bill, review the cancellation again before
adding a replacement. Mintea never reuses the deleted bill’s request.
A saved final charge stays a one-time bill. Edit it from **Manage** or
the original cancellation. You can change its name, amount, payment
account or date. The due date and calendar moves must stay on or after
the original cancellation date. If the provider changes the cancellation,
check the separate bill in **Manage**. Mintea keeps the original cutoff
and asks you to correct an invalid older schedule when you edit it.

With complete payment history, Review can show eligible posted debits
dated on or after the effective cancellation date and near a canceled
due date. The check uses the subscription's account and currency,
along with a linked payment or a matching payee and an amount between
half and twice the saved price, inclusive. A payment must point to only
one canceled subscription and be free of recorded or plausible active
claims. The check honors payments already rejected for the due date.
Hidden or inaccessible accounts and pending transactions are outside
the check.

Each eligible transaction counts once. Separate charges on the same date,
even for the same amount, keep their own links. Review shows the newest
12 with amounts, dates, and the account when available. Check each debit
against the provider's final bill or cancellation confirmation. This
comparison is read-only.

## How matching works

Detection groups eligible posted outflows by account, currency, and
merchant or normalized bank description. It excludes generic descriptions,
hidden accounts and transactions, pending activity, transfers, credits,
and split rows. Patterns need at least three monthly, quarterly, or annual
payments, or four weekly or biweekly payments. Mintea scans up to 37 months
and flags history beyond 12,000 candidate payments as incomplete. An
estimate retains at most 60 pieces of payment evidence.

A manual bill with an account needs an exact normalized payee and amount
near its due date, along with the same account and currency. If the
payment is split across categories, the original posted debit can match
an existing bill once. Its current amount must equal the amount for
that date, including any bank correction. The allocations cannot settle
other bills or suggest a new price. Multiple
payments or dates can leave an occurrence open. The calendar shows and
links the possible payments. Rejecting a posted match reopens that date
and ignores that transaction for the occurrence. A plausible changed charge
on a manual subscription remains possible until matched or reviewed. A
due reminder can ask you to check the charge.

### Past-due review

The latest eligible unpaid date per tracked bill can appear after a grace
period. A mark, cancellation or plausible payment explains that occurrence.
An explained later date must not hide an earlier eligible unpaid date.
Bill and payment evidence is refreshed before
a review can save a change. The same review can surface an estimated
paycheck four to ten days after its date. A nearby possible deposit or
unavailable history can suppress it. Distinct regular pay schedules stay
separate when checking deposits. Dismissals are reversible in the session.

## Share a schedule with Family

Under **Bills → Family bills**, review an eligible manual schedule and
select its readers. Recipients see its name, amount, currency, frequency,
and next date. They can dismiss it. Account-linked bills, card statements,
payment-linked schedules, and cancellation records stay private.

A Family schedule is read-only and stays outside recipients' totals,
forecasts, reminders, and exports. Changes to its schedule, date marks,
household time zone, or reader access require a fresh sharing review.
Review sharing shows the current audience and who will lose access.
[Family accounts](P6-family-accounts.md)

## Confirm a posted payment

Open a due date under **Upcoming** or **Calendar**, or open **Manage →
Payment matches** on a tracked bill. Choose **Match posted payment**.
If Mintea already recognized a charge, choose **Review payment match**.
Check the account, due date and posted charge before confirming.

- The bill must use an active private account you own. Manual bills and
  subscriptions can qualify. Unsaved estimates, Family accounts and card
  statements use other reviews.
- Choose a posted debit for the exact amount and currency within seven
  days before or after the due date. A move changes that window. The
  original date still identifies the occurrence and its scheduled price.
  Future-dated, pending, hidden and transfer entries are excluded.
- For a subscription saved from an estimate, confirm a later unsplit debit
  whose payee matches saved evidence or an earlier verified renewal. The
  saved source payments already belong to the subscription. Confirmation
  requires exactly one eligible debit with no competing claim. If another
  debit qualifies during review, the confirmation fails and the date stays
  open. Reopen the review once there is one eligible debit.
- For manual bills and subscriptions, the list shows up to 25 choices.
  Check the note or original description when charges look alike. For
  identical choices, open Activity and add a distinguishing note first.
  Canceling before confirmation leaves both records alone.
- Confirming uses that charge once. It clears the due reminder and
  expected outflow without moving money or editing the ledger. The
  calendar shows the posting date. **Review payment** returns to it.
- **Remove match** reopens the original occurrence. Automatic matching
  ignores that debit for this date until you choose **Recheck matches**.
  After 20 rejections, review the ignored payments before making another
  match. Removing a confirmed match remains available with partial history.
- If a reply is lost, **Check payment** reads the current match. **Stop
  checking** stops the lookup. Closing a review cannot undo a submitted
  change. Reopen the bill to check the result.

[Database checks](../RELEASE.md#rehearsal-and-verification) · [Reminder rules](P11-notifications.md#follow-a-bill-reminder)

## Credit card statements

Open **Card statements** from an active credit account. Enter the closing
date, due date, statement balance, and minimum. Choose a cash account in
the same currency. Leave the planned amount blank for the statement
balance, or enter a positive amount between the minimum and the balance.

Each statement adds a private due date and an outflow from the selected
account. Corrections retain the original date identity and paid or skipped
marks. Both accounts must remain available. A unique posted transfer pair
for the planned amount can settle the date and suppress the outflow and
reminder. Both entries must post between the statement close and seven
days after the effective due date, through today. Ambiguous pairs stay open.
You can reject a match or mark payment yourself.

## Compare prices and savings

Choose **Open negotiation guide** under Bills → Manage for the provider's
official billing channel and a private lower-price request template. The
guide is also in Help while signed out. Ask the biller for a written quote
and confirm any change directly with them. The same provider directory
searches across categories and reveals more billers without opening a link.

**Compare prices** models a tracked recurring bill against terms you
enter. Check **Next charge on current plan** and **First charge under offer**
separately. Both fields start with the tracked next date when available.
Each plan starts billing on its own date. The comparison starts on the
earlier date and ends the day before its first anniversary.

Check **Day of later offer charges** for a monthly, quarterly or annual
offer. An April 30 start could mean May 30 or May 31 for the next
monthly payment. If a $10 introductory price ends before May 31 and the
regular price is $20, those two schedules cost $220 and $230 in the
first year. Choose **Other day or not sure** to withhold the estimate
and price target until the provider confirms the billing rule. Review
the next estimated charge and the comparison anniversary.

Include tax in each price. One-time fees count on the first offer
charge. A promotion given in months starts from that charge. Charges
before the cutoff use the introductory price, and charges on or after it use
the regular price. The review shows both totals, charge counts and the
date from which the offer stays at or below the current plan’s cumulative
cost. With matching monthly charge dates, a $20 service costs $240.
Three months at $10, nine at $25, and a $5 fee cost $260.

If the first offer charge comes later, confirm what you will still owe
on the current plan before then. Choose **I’ll pay all scheduled charges**
or **All charges are waived** only when the provider has confirmed that
arrangement. For uncertain or mixed terms choose **Not sure**. Mintea
withholds the comparison and price target until the costs are clear.
Changes to the terms or verified schedule can require a new choice.

For example, keeping a $100 monthly plan from January through June and
switching to a $100 monthly offer in July costs $1,200 in the first year.
The savings are $0. If January through June are waived, the same offer
costs $600. Mintea treats the first offer date as the start of the new
schedule. Include any final current-plan charge due on that date in
one-time fees.

Keep the tracked next date and frequency to use the saved schedule.
Moving a March 31 charge to April 3 still leaves the regular April 30
charge. Known skips, marks paid, and matched payments stay out of the
forecast. If Mintea can’t verify those dates or resolve a possible
payment in the comparison window, it withholds the total and price target.
When you enter different current terms, confirm them with the biller.
The estimate then projects a regular cadence from your entered date.
Check overlapping charges, prorated amounts, refunds, exit fees and
longer commitments against the provider’s terms. One-time bills and
card statements are outside this comparison.

**Prepare to negotiate** opens a script, official billing links, and a
private **Lower-price request template**. With the first billing dates,
frequency, current price, fees and any introductory terms entered, it shows
the highest regular charge that stays within the current plan’s first-year
cost. You can use it before getting a regular-price quote. If upfront
costs already exceed the current plan or no regular charge falls within
the year, the guide explains what to confirm. For variable charges,
multiple promotions, or a different currency, ask for fixed terms in the
bill’s currency. **Optional concierge help** checks whether assistance is
available. You can contact the provider directly and compare the quote's
written terms in Mintea.

In Subscriptions, select tracked plans to estimate which charges would
be avoided if they stopped before their next payment. Totals use the
same adjusted dates and separate currencies as the agenda. The comparison
leaves out paid or skipped dates, possible matches, overlaps, and plans
already marked to end. If an unusually high charge could belong to one
renewal, Mintea leaves that occurrence out of possible savings while
you review it. Later eligible dates still count. The estimate leaves
the payment unconfirmed and changes no schedules or provider accounts.

## Advisory concierge

**Review bill requests** opens the owner's private follow-ups, including
requests behind newer, closed cases. A ready reply, paused service or
ended authorization can trigger the reminder. **Show all requests** returns
to the full history and the private cancellation and price templates.
Closing a request leaves the payment schedule unchanged.

Intake and desk work start disabled. **Optional concierge help** checks
coverage for an eligible tracked bill and keeps direct provider steps
available. An enabled provider needs a current
approval for its exact channel, currencies and supported actions. Staff
must be on duty with verified MFA. A lapsed approval or changed provider
scope ends desk access even if the original terms later return. The owner authorizes each
private request and can withdraw it from **Bill requests**. A maintainer
verifies each provider’s authorized billing channel and handoff and tests
scope changes before opening intake. The owner confirms cancellations or
accepts quotes with the provider and reviews any schedule change separately.
**Today** uses the device calendar for provider confirmations. The owner
can check the displayed time zone and must review the date again if the
zone changes. Quote deadlines and staff access still use UTC.
An interrupted submission can be checked and retried under the same
request ID. Changing an unavailable provider requires a fresh review and
permission. Staff record provider contact on the current assignment before
sharing a quote. An expired assignment or offer blocks publication.
If a reply is lost and the assignment is gone, the desk can check an exact
publication without resending the result. The check returns a confirmation
only to the on-duty author while the owner’s permission is still valid.
[Assisted bills](../ASSISTED_BILLS.md)

## Planned

- Expand verified provider coverage and add confirmed missed-payment alerts.
- Authorized bill and statement imports.
- Push reminders. See [Alerts](P11-notifications.md) for in-app due
  reminders and delivery checks.

See [Release](../RELEASE.md) for deployment order and older-client checks.
