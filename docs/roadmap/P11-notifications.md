[← Roadmap index](../PRODUCT_ROADMAP.md)

# P11 — Notifications

Status: **Partial** — Alerts includes a private inbox, per-user delivery
preferences, bill due reminders, and free account thresholds. Hosted evaluator and
dispatcher scheduling remain pending.

Routine email is opt-in. Eligibility, account visibility and the recipient's
delivery preferences are checked before sending. An unread condition can go
away when a member loses access. Use two members with different account
visibility to verify budget totals and confirm read and resolved alerts stay
out of the delivery queue. Account security email uses Supabase Auth.
Sensitive Family changes have their own inbox events and delivery switch.

Local delivery tests use fictional recipients and a simulated provider.
Hosted scheduling, authenticated inbox delivery, retention jobs and
physical-device push verification remain open. No schedule is active here.

## Customer email release plan

The December 27 audit found six Auth templates, one welcome message, one
general alert and one weekly reminder. The previous dispatcher deduplicated
each event but could process 25 different emails for one person in a batch.
The [19 previews](../AUTH_EMAIL.md) include a sample week with three
delivery choices, ten Auth templates, both
address-change inboxes, two access notices and six product examples.
Two dispatchers running against the same 25-alert queue produced one
request to a simulated provider. A second member had a separate allowance.
In a separate test a new critical connection issue took priority over 26
routine alerts. Local PostgreSQL and PostgREST also verified overlapping
consent changes, exact retries, a lost response and a delayed complaint
after a change of address. Through the actual workers, the test dropped both
an optional and a Family provider response. Signed feedback three days later
matched the original addresses after opt-out and a change of address.
Custom Auth SMTP, product scheduling and
delivery to real inboxes remain unverified. The [release sequence](../PRODUCT_ROADMAP.md#before-release--customer-email)
makes each channel prove its own readiness.

### What reaches the inbox

| Customer event | Sender and timing | Release work |
|---|---|---|
| Confirm signup, reset a password, accept an Auth invite or change a sign-in address | Supabase Auth sends the requested action promptly. Secure email changes need both confirmations. Respect request rate limits, expiry and intentional resends. | Four action templates cover these requests. Verify secure links and both confirmation orders on the approved site and signed apps. |
| Password or email changed, authenticator added or removed, sign-in provider linked or unlinked | Supabase Auth sends one security notice to each required address after a verified change. Keep recovery and support easy to find. | Verify all six notice switches, the old inbox after email changes and the removal wording for both verified and discarded factors before Free. |
| Family invitation | The owner sends the private link directly. Mintea explains this at creation and confirms a verified join in the app. The Supabase Auth invite is a separate flow. | Check lost replies, expired and revoked links, session changes and the joined Family name. Never send another invitation from the alert queue. |
| Account deletion requested or completed | Show the review and any outstanding cleanup in the app. Confirm completion only when the data cleanup and Auth removal both commit. Offer a [same-device receipt](../DELETION_RECEIPTS.md) for up to seven days. | Rehearse a lost reply, fresh sign-in, expiry and soft deletion. Never retain a deleted profile just to send a follow-up. |
| Family role change or new reader of shared accounts | Record the change in Alerts. Queue a private notice to the affected member or sharing owner, independently of optional mail. Ordinary sharing edits stay in the app. | Before Free, verify [Family access notices](#family-access-notices), changed membership, suppression and cleanup. |
| Purchase, renewal, payment failure, trial or price change if offered, cancellation, refund | Use the verified seller's receipt or notice from Stripe, Apple or Google. Add a Mintea notice only for a required event the seller does not cover. Send to the payer. | Before sales, verify delivery, amounts, tax, effective dates and remedy against each enabled provider. One failure notice per unresolved episode except required reminders. Test recovery, delayed approval, grace and charge reversals. |
| Transfer consent, scheduled debit or change, completion, failure, cancellation or return | The designated provider or Mintea confirms each required state transition to the authorized person. A submitted transfer has not settled. | Before transfers, verify required lead times, reversals and delivery evidence with the provider. Include mandated disclosures. |
| Credit consent, report readiness, assistance authorization and service outcome | Use provider-required notices and one private status change when action is needed. Open the signed-in record for reports, terms and supporting evidence. | Before each service, test refusal, withdrawal, revocation, disputes and support. No score or financial details in a preview. |
| Optional alert or weekly review | Mintea sends only for explicitly selected topics and within the shared limits below. | Verify the dispatcher, preferences, unsubscribe and feedback before enabling scheduling. |
| Welcome and everyday purchases | Show setup in the product. Imports, balance changes, ordinary purchases, bill reminders and amount thresholds stay in the app. | Keep [standalone welcome mail](../WELCOME_EMAIL.md) off for launch. No inactivity campaign, upsell, daily summary or onboarding series. |

Requested actions, essential security notices and required financial
communications are independent of optional preferences and volume limits.
Use the authoritative event ID, state transition, intended recipient and
sender to deduplicate retries. A provider webhook is evidence to reconcile,
never a reason by itself to email the customer. A ledger entry imported
from a bank is different from a transfer Mintea initiated.

The [financial notice review](../FINANCIAL_NOTICES.md) covers 50 purposes
across the three sellers, transfers, credit and assisted bills. It checks
who can send each message, who should receive it and when. The fictional
histories contain 88 transitions and 66 deliveries. A restore, a replay or
a read of an old status should never create a second receipt. The review
runs offline. All six services still need real delivery evidence.

### Family access notices

When a role changes, notify that member. When someone joins, notify each
existing member who shares an active account. Other existing members can
receive the optional Family membership alert instead. The new member
gets a join confirmation in the app. A reviewed change to account visibility
creates one in-app update per affected peer for the whole edit.

The [access migration](../../supabase/migrations/20261228067000_confirm_family_access_changes.sql)
records the security event and job in the transaction that changes access.
It does not backfill. The [grouping update](../../supabase/migrations/20261228068000_coalesce_unsent_family_notices.sql)
combines pending changes of the same kind for the same membership until
the first provider handoff. An address lookup failure still allows grouping.
If the provider may have received a message, keep its original key for
reconciliation. A member rejoining stops further attempts to send that
member’s earlier departure email in the same Family. Other members’
changes stay eligible. Keep each in-app change visible.
Use a generic subject and direct people to Family
after sign-in. Do not name anyone or include account details. These
notices have no unsubscribe link and use no optional allowance.

After the [delivery checks](../RELEASE.md#delivery-settings), start the
protected scheduler at one call per minute. Each call processes up to
five due jobs. Monitor oldest pending age, held jobs and uncertain
responses. Recheck the exact membership, confirmed address, pending
deletion and suppression at handoff. A lost worker has a 15-minute lease.
Retry only the same destination, content and key within 23 hours of
the first handoff. Hold jobs at five attempts or 24 hours from the event.
Before the first handoff, a [confirmed address change](../../supabase/migrations/20261228076000_recheck_family_notice_address.sql)
during lookup triggers the same bounded retry as a failed lookup. This uses
no provider request. An earlier admission fixes the destination and content.
Investigate holds with support. Never redirect an uncertain request.

Each Auth lookup, claim and receipt wait has a four-second limit. The
worker continues to later jobs when a response is missing. A nonzero
`uncertain` count can mean a claim or receipt committed without a reply,
even when the worker reports zero sends. Reconcile the original key and
lease. Monitor repeated access changes across scheduler calls. Preserve a
separate record of every change in Alerts.

### Optional mail budget

- Start with **zero** optional email. Offer connection health, budget,
  Family membership and weekly review individually. Turning off all alert
  emails keeps in-app choices, push permissions and account mail intact.
- A weekly-only reader gets at most one review per household week,
  eligible from Monday 9 a.m. household time. All four topics together
  share **one email in any 24 hours and three in any 168 hours per
  recipient**. These are ceilings. An empty queue sends nothing.
- Recheck the latest consent, address, household, source version,
  quiet hours, provider suppression and read, snooze or dismissal state
  before handing off. A quiet period waits. Once a limit is reached,
  keep further items in Alerts according to the reader's preferences.
  Never build a queue of catch-up emails.
- Count an uncertain handoff conservatively. A retry must use the same
  delivery key inside the provider's safe window. A new problem,
  renewed opt-in or change of household does not reset a personal limit.
- Include a visible preferences link and a one-click unsubscribe for
  optional mail. Verify that link scanners cannot change consent with
  a GET. Never put unsubscribe controls on a password reset.

Migration [20261228063000](../../supabase/migrations/20261228063000_limit_optional_notification_email.sql)
stores a private receipt per delivery version. Each one records the choices
in effect when the provider request started, a binding to the destination,
and a fingerprint of the exact request body. Ranking happens before the
25-row limit. A recipient lock keeps the claim and final eligibility check
together. The priority order is an outstanding provider retry, a critical
connection, the weekly review, other connections, Family and budget.
The first handoff must be less than 24 hours after the event. A retry
must reuse the same key and identical content within 23 hours of that
handoff. The latest attempt counts against both rolling limits. A new
template, origin, sender or unsubscribe secret can block a pending retry.
Reconcile any ambiguous handoff before changing these settings.
A confirmed address change during the first lookup results in a fresh
lookup with backoff. No email slot is reserved until admission. A change
after admission stops a retry to a different inbox.

The optional alert headers use [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058).
A POST to `/functions/v1/notification-email-feedback/unsubscribe` must carry
the original opaque query token and the one-click marker. Configure gateway
and proxy logs to exclude query strings. The link works for 45 days while
the receiving address is the current sign-in address. It stops topics that have stayed
on since issuance. Replays cannot undo a subsequent choice. GET and
OPTIONS never change consent. A generic response to an expired or used
link keeps the account private. Verify current choices in Preferences.
The worker stores only a digest of the token. After 45 days, remove the token digest,
consent snapshot and message fingerprint. Retain the provider reference
and destination binding to match complaints while the sent delivery exists
and for at least 90 days from handoff if replaced or removed. Unconfirmed
rows expire after 45 days. Deleting the Auth identity removes its history.
Keep this route available when alert sending is paused. In received mail,
verify the sending domain signs both List-Unsubscribe headers with DKIM.
The visible preference link works independently of inbox support.
Search Help, Settings or the app for **stop alert emails** to open
**Alerts → Preferences**. Test single topics and **Turn off optional alert emails**.
The status beside the heading shows whether every topic is off, only the
weekly reminder is on, or several topics are on. Each save reads the
preferences back from the server. Test a lost reply before and after a
write and a second device changing a topic during opt-out. Only a current
read with all four topics off can confirm the opt-out. On the web, check
that Space toggles the same switch again after saving. When a bulk action
finishes, focus should move to the result or retry button unless the
reader already moved elsewhere.

Run `public.prune_notification_email_history()` from a protected service
at least daily, including when both senders are paused. It returns only
`jobs_removed` and `receipts_changed`. A pass removes up to 100 access jobs
after 45 days, minimizes up to 50 receipts and removes up to 50 expired
receipts. Repeat bounded batches until fewer than 100 jobs and fewer than
50 receipt changes remain. Separately review persistent address suppressions.
Cleaning delivery evidence leaves in-app history intact.

### Personal Quiet hours

**Local checks, December 28 UTC.** On an iPhone 17e simulator and Pixel 8
emulator, we enabled weekly mail and saved 11 PM to 8 AM UTC. A cold launch
restored the chosen topic and the schedule on all four topics. Turning
off optional mail kept quiet hours intact. Turning off quiet hours then
left every topic and schedule off. The iOS check included dark mode and
Accessibility Large. Android used 160% text and another cold launch.
The web check covered keyboard navigation, conflicting saves and lost
responses at 320, 390 and 1200 pixels. All three used fictional readers.
Signed physical devices and hosted mail remain separate release checks.

Open **Alerts → Preferences → Quiet hours** on web, iOS or Android.
The schedule starts off. Choose an overnight preset or enter two different
times, then save. For example, **10 PM to 7 AM** pauses new handoffs from
10 PM through 6:59 AM in the displayed time zone. At 7 AM an eligible
alert can be considered on the next check. A message already with a mail
or phone provider can still arrive. There is no promise to send every held
alert when the window ends.

The schedule applies to the four optional email topics and matching
phone notifications. It leaves the inbox, requested emails, security
messages and essential Family access notices available. Saving a schedule
does not opt anyone in. Turning it off keeps delivery choices intact.
The saved zone follows local daylight saving rules in the household zone
selected at save time. Travel and later household time zone changes leave
that personal schedule alone. Edit and save to adopt a new household zone.

The [database update](../../supabase/migrations/20261228070000_set_alert_quiet_hours.sql)
checks the current login, household, time zone and previously displayed
schedule. It saves all four topic windows together. If older settings
differ, show that the topics have different schedules until the reader
chooses a common one or turns them off. A stale edit must reload the
saved times. A missing reply should trigger a read before a retry.

[Local delivery tests](../../tests/alertQuietHoursLocal.test.mjs) cover
both sides of midnight, unchanged consent, another household member,
simultaneous edits and a time zone change. In the overnight test one
essential role change reached the simulated provider. Reading an alert,
dismissing another and switching a topic off and back on all prevented
older emails. The next eligible alert retained its allowance. Repeat in
controlled inboxes and on signed phones before enabling delivery.

### How to sign off

1. **Current candidate.** Use one recognizable sender, a clear subject
   and preview, one main action and a specific recovery or support path.
   Test narrow and wide widths, large text, images off, accessible links
   and contrast. Test the plain text alternative for product messages.
   Keep action tokens out of previews and logs. Turn tracking off.
2. **Before Free.** Follow [Auth verification](../AUTH_EMAIL.md) in
   controlled external inboxes. Check SPF, DKIM and DMARC alignment,
   support replies, expired and reused links and unexpected changes.
   Compare Gmail, Apple Mail and Outlook on phone and desktop.
   Confirm both Family notices, the membership check, one review per burst
   and independent cleanup. Pause signup if essential mail fails. Keep recovery available.
3. **Before optional scheduling.** Rehearse a backlog of 25, concurrent
   runs, an interrupted handoff, a cap boundary, daylight saving, a
   topic change, an address change, a Family exit, a complaint and a
   hard bounce. Check that a handled push or inbox item gets no reminder.
   Verify the same choices on web, iOS and Android. Rehearse stopping the
   scheduler without stopping Auth.
4. **Before enabling each money service.** Record the event, required
   timing, authoritative sender, deduplication key and support owner.
   Rehearse duplicate and late webhooks with fictional receipts. Compare
   [verified history and delivered notices](../FINANCIAL_NOTICES.md#map-verified-transitions),
   then [match each seller to settlement](../FINANCIAL_NOTICES.md#connect-receipt-reconciliation).
   Hold the affected service on a missing, duplicate, late or misdirected notice.
5. **First controlled cohort.** Review aggregate handoffs, delivery
   failures, oldest unsent essential event, suppressions by reason,
   opt-outs, complaints and duplicate reports daily for the first week,
   then weekly. Compare cost with the [operating budget](../OPERATING_COSTS.md).
   A wrong-recipient message, duplicate required receipt or cap breach
   stops the affected channel for investigation. Never collect opens,
   customer inbox contents or links to measure engagement.

### Check mail volume

Run [the mail health report](../../scripts/notification-email-health.sql)
in a fresh private operator connection after the Family email upgrade.
It opens a read-only transaction and returns a single row of counts and
queue age. It must fail for app roles. Keep results in a private operational
review. The report requires no customer address, message, link or account ID
in the output.

- **Frequency.** Both violation counts should be zero. Each new optional
  message in the last 168 hours is checked against that person's previous
  reservations, including the prior week. Two attempts with the same
  provider key count as one message. A retry moves the earlier message’s
  cutoff. Imported reservations count toward the limit but are excluded
  from new sends. Pause optional email on a violation.
- **Access and recovery.** Check open jobs, oldest age, held jobs and
  provider replies still unconfirmed after 15 minutes. Investigate an
  overdue security event with support. Check the original provider
  request before retrying. A hold can reflect suppression or a changed
  membership. It never authorizes a different address or a second key.
- **Feedback.** Hard bounces and complaints count when recorded, even for
  earlier messages. Link use counts consumed one-click links from recent
  handoffs. It cannot measure all preference changes. Failed and suppressed
  rows reflect the most recent state of each retained delivery. Account
  deletion and cleanup can remove evidence.

### Protect sign-in and recovery capacity

Before turning on optional email or increasing enrollment, compare the
[verified registration limit](../BANK_COST_RECONCILIATION.md#budget-for-new-households)
and the private mail report with the provider's team usage at the same time.

1. Read `optional_people_opted_in` for current demand. One person who
   selects four topics counts once. Anyone can change their mind, so budget
   for every existing Auth identity, including unconfirmed accounts, plus
   all unused registration slots. A missing ceiling, an unverified signup
   limit or an unknown reserve means keep optional sending paused.
2. Read `optional_first_handoff_ceiling_24h` and
   `optional_first_handoff_ceiling_31d`. One person can start at most
   one optional message in 24 hours and 15 in 31 days. Four weeks allow 12
   and the last three days allow three more. These are conservative bounds
   on new messages under the current policy. Budget separately for pending
   responses, retries and in-flight mail.
3. Subtract actual usage and a funded reserve from each provider limit.
   Cover signup, resends, recovery, security notices, Family access, other
   services on the same team and unexpected peaks. A completed password
   reset can take two messages. An address change can take three. Check
   both the remaining day and the billing cycle. Leave optional email off
   if either ceiling exceeds the corresponding spare allowance.

[Resend's published limits](https://resend.com/docs/knowledge-base/resend-sending-limits)
for Free are 100 recipients per UTC day and 3,000 per month. Inbound mail
handled by Resend also counts. For example, with 60 daily and 1,800 monthly
slots already used or reserved, 40 daily and 1,200 monthly slots remain.
At 40 potential readers the bounds are 40 and 600. A 41st reader would
exceed the daily allowance. Keep sign-in available and pause optional email
first. These example reserves are illustrative.

The report cannot reserve provider capacity or prove delivery. Recheck
the actual meters throughout the pilot. Test concurrent dispatch and
account recovery against the team's separate per-second rate limit.
Paid overages require explicit billing configuration. Do not count them
as available capacity without approval and a verified spending limit.

### Follow a bill reminder

After marking an alert read, open its destination while the inbox refreshes.
Only the selected card waits for the write. Recheck the signed-in reader,
household and destination before navigating. Leaving Alerts, replacing the
session or changing the intended target cancels late navigation.

Opening a due reminder takes the reader to the verified occurrence in
Bills. Check the original schedule and the effective date if the charge
moved. Show the amount for that occurrence even if the next charge has a
different price. With two bills on the same day, only the matching row
gets focus. Scrolling or choosing another action cancels automatic focus.
A reminder for an already settled charge cannot offer to pay it again.

A [confirmed payment](P4-recurring-bills.md#confirm-a-posted-payment)
suppresses that occurrence’s reminder. Check the association again just
before delivery. If the payment changes or the owner removes the match,
reconsider the reminder using current eligibility and delivery preferences.
A moved renewal must have both its original date and its new date before
the cancellation cutoff. Test two dates on one weekly plan so confirming
one charge cannot silently settle the next.

### Budget corrections

The [budget evaluator](../../supabase/migrations/20261221056000_reconcile_budget_split_adjustments.sql)
uses posted USD activity visible to the recipient. When the bank lowers a
split purchase from $10 to $9, the $1 correction reduces spending. It cannot
trigger an unallocated income alert. A downward correction to a deposit
reduces income. The original split allocations stay available for review.
Apply this migration before the [transfer review update](../../supabase/migrations/20261221057000_review_removed_bank_transfers.sql)
at `20261221057000`. After approving removal of one side of a transfer,
recheck the remaining entry for each recipient. An eligible exact repost
restores the match. Verify that the two linked entries no longer count
toward income or spending before enabling delivery.

### Bank warnings and actions

The [alert coordination update](../../supabase/migrations/20261228071000_coordinate_alert_delivery.sql)
checks live bank health for the same reader and household before updating
both connection notices. A worker with a delayed reply can no longer
retire a newer problem. Pending setup and missing balance coverage alone
do not call for a new bank login. Consent can still expire. A known
deadline takes effect even while the bank reports a pending expiry.

A warning read covers that warning. If access fails, the failure is a
fresh alert, subject to the same opt-in, snooze, quiet hours and shared
delivery limits. Opening an old warning cannot mark a later failure read.
A reader who already saw the failure in the live Inbox should receive no
second reminder. Test an old card, two simultaneous workers, a recovery,
a fresh failure and a snooze. Compare what the Inbox shows with what
the email and native workers consider eligible.

The [priority check](../../supabase/migrations/20261228077000_recheck_alert_priority.sql)
uses the same [bank permission evidence](../PLAID_PERMISSIONS.md) as the
owner’s connection screen. A blocked permission check needs attention.
A partial withdrawal can produce one warning instead of a second stale
card. A failure during a snooze gets its own event time, delivery consent
and version immediately. The snooze still postpones contact. A later
opt-in or newly enrolled phone cannot inherit the older event. When
severity changes during email preparation, re-evaluate the queue before
consuming the shared allowance. A blocked push claim rechecks its source,
device and login after waiting. A stale claim yields no token.

### Weekly review reminders

After `20261221012100`, a member can opt into a weekly alert and email.
The local week begins Monday. Reminders become eligible at 9 a.m. Monday
in the household time zone. Read, dismissed or snoozed reminders suppress
a pending redundant email. The message contains a generic invitation to
open **Weekly review**. Sign-in and the current household’s access checks
precede the financial details. In the review, closing a supporting
transaction returns focus to that evidence after access is verified.
Check quiet hours, an address change and opt-out while a delivery is
queued. Hosted scheduling and delivery still need verification.

A [direct visit](../../supabase/migrations/20261228075000_acknowledge_weekly_review.sql)
can also handle this week’s reminder. The signed-in reader must have
opted in to a weekly topic. Wait for a current, visible review after the
account and bill checks. A visit before Monday at 9 a.m. can prevent the
same week’s reminder even before generation. Preserve previous choices,
including **Mark unread** and snooze. The server records no report data.
A changed login, household, reporting day or time zone prevents a stale
acknowledgement.

Opening the review from a valid push records a read and stops its pending
email. A retry after a lost reply can reopen the same review for the
original device and login. It cannot undo **Mark unread**, use a different
week or consume an unrelated notification. Other push taps open Alerts
and leave individual cards for the reader. A message already handed to
the provider cannot be recalled. The local rehearsal also expired a login
while a tap waited on an uncommitted read. The read rolled back, and the
original reminder remained eligible.

## Model

**The in-app store is the source of truth. Email and push are delivery channels
for the same records, not parallel systems.** One generator, one set of
notifications, several ways to reach someone. Otherwise three systems disagree
about what happened, and Mintea emails a user about something they read and
dismissed an hour earlier.

**Notifications come in two classes, and conflating them is the failure mode.**

| Class | Example | Truth is | Clears when |
|---|---|---|---|
| **Derived condition** | A connection needs reauthentication; a category is over budget | Computed from current state | The condition itself resolves |
| **Discrete event** | An import finished; a merge completed; a member joined | A thing that happened at a time | The user dismisses it |

A derived condition must never be stored as a fact and left there. Writing a row
when a connection breaks produces a notification centre full of problems the user
already fixed — which is precisely the stale-data failure the connection-health
work exists to prevent, reintroduced one layer up. Derived conditions are
evaluated against current state and disappear on their own. Only discrete events
are recorded as history.

## P11.1 — The notification centre

- **Shipped** — a per-recipient notification surface with an unread count,
  reachable from More or Settings
- **Shipped** — severity that distinguishes *your data is wrong* from *something
  finished*, and orders accordingly
- **Shipped** — a deep link from every notification to the thing it is about
- **Shipped** — unread and read sections, permanent dismissal of events, and
  a 24-hour reminder for current conditions
- **Shipped** — retirement of the Accounts and Budget banners into this surface;
  `ConnectionsBanner` and `DuplicateAccountsBanner` now survive only in the dev
  preview route
- **Shipped** — an empty state that affirms health rather than showing nothing;
  for a product whose claim is that its numbers are right, *everything is
  current* is information
- **Implemented locally** — critical alerts stay individually visible above the
  Unread and Read sections, even after they are read. Low balances, large
  transactions, bill reminders, savings deadlines, and irregular expenses can
  group by kind, severity, and read status. A group shows the number of notices
  and a date or date range when available. Upcoming deadlines appear in due
  date order within their priority. Each alert keeps its own amounts, link,
  read status, and snooze or dismiss action. Bill reminders open the relevant
  day in the Bills calendar.

## P11.2 — Derived conditions, connection health first

- **Shipped** — connection health as the first source: reauthentication
  required, consent expiring within fourteen days, and a connection reporting
  success but producing nothing for five days
- **Implemented locally** — migration `20261221013800` applies the same
  owner, membership and connection checks to the inbox, email and push.
  It checks every eligible bank connection, including those beyond a page
  of results. Consent within 336 hours requires attention. A healthy
  connection with no new sync for 120 hours can trigger a stale warning.
  Push also requires the corresponding in-app topic to be enabled.
- **Shipped** — over-budget and unallocated-income conditions with stable
  month and category keys. Evaluation runs for the signed-in recipient and follows
  their visible, posted USD budget activity, including refunds and eligible split
  children. The household’s reporting calendar sets the current month.
- **Shipped** — automatic resolution: a condition that no longer holds is marked
  resolved and its pending email suppressed. Budget alerts stop appearing when
  a contributing account is no longer visible or the reporting month turns over.
- **Shipped** — opt-in in-app bill reminders for expected occurrences on tracked
  schedules, from three days before the effective due date through the due date.
  Moved dates and paid, posted, skipped, cancelled, or hidden bills follow the
  current schedule. A final check confirms the same schedule and occurrence
  revisions and current account access after checking for posted payments.
  If payment history reached its limit, linked reminders wait for a complete check.
- **Implemented locally** — **Savings deadlines** and **Upcoming irregular
  expenses** are separate, off-by-default in-app preferences. Started Budget
  targets use their exact due day or month end in the household reporting
  time zone. A funding review can appear from seven days before the deadline
  through the deadline. A private balance check from today for the current
  target revision suppresses that review if it covers the target. An expense
  reminder shows the schedule from three days before the deadline through the
  deadline. The schedule does not establish payment status. A funding review
  takes priority when both apply. Each stored repeat cycle has one key for
  read and snooze state, even when the reminder changes type. Install
  migration `20261221028000` before rollout.
- **Shipped** — personal account thresholds in each account's currency. Owners
  can set a low balance for assets and a large debit threshold. Large debit alerts
  show up to 50 posted matches across the last seven household calendar days.
  Transfers, pending entries, and hidden activity are excluded. Low-balance
  alerts use the last recorded balance and require a matching observation from
  the last five household calendar days for linked accounts. The inbox shows
  the original currency and links to the relevant account or transaction.
  Thresholds and bill reminders never create email delivery entries.
- **Partial** — duplicate accounts awaiting review; surfaced in the centre, but
  without a durable evaluator behind it
- **Planned** — billing conditions from [P12](P12-subscriptions.md): payment
  failed, card expiring, trial ending. Each is derived rather than an event — a
  failed payment resolves itself when the card is fixed — so they fit this
  slice's model exactly, and [P13.4](P13-subscription-experience.md)'s dunning
  has no delivery path without them

A broken connection is the highest-value thing Mintea can say, and it is
currently the quietest. Every downstream number inherits a stale balance
silently, and the user has no reason to open the app to find out. It is also the
cheapest, because the logic already exists in `connectionHealth.ts` and only
needs somewhere to appear.

## P11.3 — Discrete events

- **Shipped** — family member joined and left records, queued when the
  membership row changes
- **Shipped** — a durable email outbox keyed by source notification and version,
  which is what makes the cross-channel dedup below possible
- **Planned** — completion records for imports, merges, retroactive rule runs,
  and bulk edits, each naming what actually changed
- **Planned** — billing events from [P12](P12-subscriptions.md): renewed,
  cancelled, refunded
- **Implemented locally** — role, reader and sharing events, and bounded
  retention for email jobs and delivery evidence. Set a separate retention
  schedule for the in-app event history.

## P11.4 — Escalation to email and push

- **Shipped** — durable deduplication in the database. The provider's
  idempotency key suppresses retries for twenty-four hours, which does not cover
  a daily job that runs again tomorrow
- **Shipped** — suppression of an escalation for anything already read in-app,
  dismissed, resolved, or provider-suppressed
- **Shipped** — a log-only delivery mode for development and end-to-end
  verification, so testing never sends real mail; note the disposable fixture
  identity is `mintea-e2e@example.com`, undeliverable by design and therefore a
  guaranteed hard bounce against the suppression list below
- **Shipped** — personal in-app controls for connection health, budget, family,
  possible duplicates, and bill reminders. Email for future connection, budget,
  and family alerts requires explicit opt-in. Existing preferences inherited
  the old email default, so launch requires a fresh opt-in. The dispatcher
  respects stored quiet hours and rechecks opt-in, read state, and live scope
  before handoff. A resolved connection condition that returns gets one new
  delivery version. Email content is generic and links to the authenticated
  app.
- **Implemented locally** — verified permanent bounces and complaints stop
  future optional and Family access mail to that destination. Ordinary
  opt-outs do not stop security notices. Supabase Auth is independent.
- **Implemented locally** — one alert email budget across all topics,
  an all-off control in Alerts and one-click unsubscribe headers. Auth uses
  a separate channel. Account lifecycle and provider receipts still require
  the [event checks](#what-reaches-the-inbox).
- **Implemented locally** — a protected scheduler entry point on
  `notification-dispatch`. An authenticated app request evaluates only
  the caller. The server path reads up to five opted-in members per page
  from current profiles and membership. Use `nextCursor` as `afterUserId`
  until it returns null. Track failures separately and retry with the same
  delivery identifiers. Keep server credentials out of every client.
  Recheck the recipient's address, current alert, notification preferences,
  suppression list and quiet hours immediately before delivery.
- **Pending** — install the [current release contract](../RELEASE.md) before the updated client and
  dispatch function. Verify that a staging schedule in log-only mode gets
  a retryable pause and keeps its queued rows. Enable
  `MINTEA_NOTIFICATION_EMAIL_ENABLED=true` and `EMAIL_DELIVERY_MODE=send`
  only for controlled delivery. Verify delayed sends, interruptions and
  opted-out members before considering live delivery. No scheduled job is
  active in this branch.
- **Implemented locally** — phone notifications for connection health, budget,
  family membership, and the weekly review reminder. The Access settings add
  per-device consent in configured native builds. The Alerts preferences still
  control which categories are eligible. Push starts with alerts that occur
  after enrollment. The device registration expires after 14 days without a
  verified foreground renewal.
  Returning from system settings checks the device permission again. The
  status updates even when cleanup of an earlier enrollment is pending.

## Resend feedback setup

1. Apply the [current release contract](../RELEASE.md) and deploy `notification-email-feedback`
   in the same Supabase project as the product email dispatcher.
2. Add a staging Resend webhook for `email.bounced` and `email.complained`
   at `/functions/v1/notification-email-feedback`. Set its endpoint signing
   secret as the Edge-only `RESEND_NOTIFICATION_WEBHOOK_SECRET`. The route
   verifies the original body and signed timestamp. It needs no Resend API key.
3. Check both email channels with controlled recipients. Verify Resend returns
   the opaque `mintea_delivery` [tag](https://resend.com/docs/dashboard/emails/tags)
   on signed [bounces](https://resend.com/docs/webhooks/emails/bounced) and
   [complaints](https://resend.com/docs/webhooks/emails/complained). Matching
   requires a known reference, the original address and a consistent provider
   ID. A signed match can recover a missing acceptance response. Never fall
   back from a malformed or conflicting tag. Untagged messages use a saved
   provider ID and destination. Pre-upgrade rows without an address binding
   require the current address.
4. Check suppression after opt-out, changed address, duplicate or delayed
   callback and lost acceptance. Ignore temporary bounces, unrelated mail and
   tampered requests. A suppressed address must stay blocked without changing
   the user's choices. Verify cleanup with no sends. Configure production
   separately. Keep the webhook and unsubscribe endpoint available during a
   sending pause. Never log full callbacks, links or recipient addresses.

[Resend webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests).

## Native push release checks

A confirmed local sign-out or account switch asks iOS or Android to
dismiss previously delivered Mintea alerts and clear the last tapped
notification. Remote revocation proceeds independently. Test the local
cleanup with the network unavailable and verify that a late revocation
does not clear the next account’s alerts. A notification already in transit
can still arrive. Opening it must recheck the signed-in recipient.

The isolated provider test used 14 synthetic identities and 11 eligible
devices across three pages. It checked permission changes, quiet hours,
previously handled notices, expired access, authenticator requirements,
rate limits, ambiguous handoffs and concurrent retries. It also checked
receipt processing, notification destinations and revocation. A simulated
ticket or receipt cannot confirm delivery to a physical device. The local
permission checks cover blocked or failed permission reads, retry and a
return from system settings during cleanup. Verify opt-in, delivery and
revocation separately on the configured release build.

1. Apply migration `20261221013300` and deploy `native-push-dispatch` to staging.
   The migration starts with an empty project allowlist. Keep
   `MINTEA_NATIVE_PUSH_ENABLED` disabled while checking the build and scheduler.
2. Use the staging EAS project with APNs and FCM v1 credentials. Set
   `EXPO_PUBLIC_MINTEA_NATIVE_PUSH=true` and
   `EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID` to that project's ID at build time.
   Supply `MINTEA_PUSH_GOOGLE_SERVICES_FILE` as the Android build file and
   set `MINTEA_PUSH_APNS_ENV=production` for a distribution build. Verify the
   generated app has the expected APNs entitlement and FCM configuration.
   Check each signed build against the same EAS project and the Android
   bundle against the approved Firebase file. [Package checks](../STORE_BUILDS.md)
3. Allowlist the staging EAS project ID in `native_push_projects` with
   `enabled=true`. Set the Edge-only `MINTEA_PUSH_SCHEDULER_SECRET`. Have the
   scheduler authenticate with the Supabase service-role bearer and
   `x-mintea-push-scheduler` header. Check the `dry-run` mode, following
   `nextCursor` as `afterUserId` until null. Dry runs read eligible recipients
   and report counts.
4. For approved staging device tests, configure the Edge-only
   `MINTEA_EXPO_PUSH_ACCESS_TOKEN` with Expo push security enabled. Enable
   `MINTEA_NATIVE_PUSH_ENABLED` and schedule `send` in bounded pages and
   `receipts` on a separate cadence. Observe aggregate ticket and receipt
   results. Expo tickets indicate acceptance, and device checks confirm whether
   the OS displayed a notification.
5. On physical iOS and Android devices, verify no prompt on first launch,
   consent and OS denial, turning off the Android channel, a generic
   lock-screen notification, and a single delivery through concurrent scheduler
   runs. Check quiet hours across midnight, handled and resolved alerts, a
   recurring alert's new version, and the current Monday 9 a.m. weekly window.
   Tap with the app foregrounded, backgrounded, and cold, including while
   device-locked, MFA-blocked, signed out, and switched to another user.
   Verify the two destinations and that reinstallation, token rejection,
   sign-out, removing consent, and losing household access stop delivery.
6. Enable production with its own credentials and allowlisted EAS project only
   after staging passes. Disable the Edge send switch and the allowlist row to
   stop new handoffs. A notification already accepted by Expo can still appear
   until its five-minute provider TTL expires.

## Family, privacy, and rendering rules

- A notification has one recipient. Generation is household-aware, delivery is
  personal: a connection problem reaches the connection's owner, a shared
  over-budget category is evaluated independently using each recipient’s visible
  accounts. An evaluation request refreshes the caller’s own conditions.
- A notification may never reveal an account the recipient cannot see. P6 states
  this for private accounts; P11 ships first, so the constraint is written here
  and not inherited later. Titles, counts, grouping and empty states are all
  capable of leaking existence.
- Amounts render per recipient, in that person's display currency, at the rate
  for the date the amount describes. Dates render in the household's reporting
  time zone. Payloads therefore carry native amounts and a rate date, never a
  pre-formatted string — retrofitting this after alerts ship is the expensive
  order.

## Non-goals

- Real-time transport. Alerts refresh on focus and periodically while the
  app is open. Changing an in-app topic also refreshes the inbox. Saving
  email choices or quiet hours reloads just the preferences. Returning to
  the inbox checks for current alerts.
- Marketing, onboarding drips, or product announcements. P11 carries statements
  about a household's own money.
- Per-notification snooze durations chosen by the user, beyond a single sensible
  default.
- In-app notifications as an audit log. P6.4's activity log answers *who changed
  what*; P11 answers *what needs your attention*.

## Success measures

- A connection that breaks is visible without opening the Accounts screen, and
  stops being visible once it is repaired, with no user action either way.
- Every *needs attention* condition in the product appears in exactly one place.
- No notification names an account, institution, amount or count the recipient
  is not entitled to see.
- Reading a routine alert before handoff prevents its optional email.
  Required account and Family access notices follow their own rules.
- A daily evaluation that runs twice does not notify twice.
