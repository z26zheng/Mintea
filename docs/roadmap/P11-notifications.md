[← Roadmap index](../PRODUCT_ROADMAP.md)

# P11 — Notifications

**Release status.** Alerts includes a private inbox, per-reader delivery
preferences, bill reminders and free account thresholds. The email changes
require contract `20261229012000` or later. Use the [current release](../RELEASE.md)
for deployment. Keep both product email senders and their
schedules off in production pending the separate delivery checks below.
New optional email requires [reviewed consent and a signed-out opt-out](../OPTIONAL_EMAIL_WITHDRAWAL.md).
No current or scheduled sender approval is permitted at launch. Keep
standalone welcome mail and [phone delivery](../NATIVE_PUSH_LAUNCH_HOLD.md)
off. Existing in-app alerts and withdrawal remain available.

Preferences distinguishes saved topics from active delivery. When the
sender review confirms a pause, the screen shows the pause and the number
of saved choices. If the review cannot load, Mintea leaves new opt-ins
unavailable without claiming that delivery has stopped. Both cases allow
withdrawal. A confirmed change of email address turns off all four topics
even when the person changes back to a previous address. In-app settings
and personal Quiet hours stay in place.

Routine email is opt-in. Eligibility, account visibility and the recipient's
delivery preferences are checked before sending. An unread condition can go
away when a member loses access. Use two members with different account
visibility to verify budget totals and confirm read and resolved alerts stay
out of the delivery queue. Account security email uses Supabase Auth.
Sensitive Family changes have their own inbox events and delivery switch.

The [last check before sending](../../supabase/migrations/20261228083000_recheck_alert_handoff.sql)
uses the same posted spending and income as the original budget evaluation.
A refund, corrected category or revised plan can clear an alert while it
waits. Recheck after looking up the address and after waiting for a send
slot. Count a send against the provider limits when the final check passes.
The [priority check](../../supabase/migrations/20261228084000_recheck_waiting_alert_priority.sql)
also runs after a wait. If a more urgent bank issue appears, the routine
message gives up its place without using an attempt or the reader's daily
allowance. Exact retries keep their original place while still eligible.
A change after handoff cannot recall an email.

Local delivery tests use fictional recipients and a simulated provider.
Hosted scheduling, real inbox delivery, scheduled cleanup and signed-device
push remain release checks.

## Customer email release plan

The [19 previews](../AUTH_EMAIL.md) include Auth templates, both
address-change inboxes and Family access notices. The sample week starts
with product mail paused. Only the requested reset link reaches the
fictional inbox. Three comparison views assume Family access mail is
available and vary the optional topics. In the local PostgreSQL and PostgREST rehearsal,
two dispatchers shared one allowance for a 25-alert queue. A second member
had a separate allowance. After both an optional and a Family provider
response were lost, signed feedback three days later matched the original
addresses across opt-out and an address change.

Verify the [confirmation page](../AUTH_EMAIL.md#protect-one-time-links)
before publishing the four action templates. Repeat the signup, resend
and recovery throttling checks from web and both signed apps.
Verify custom Auth SMTP, real inbox delivery and scheduling separately for
each channel. [Customer email release sequence](../PRODUCT_ROADMAP.md#before-release--customer-email)

### What reaches the inbox

| Customer event | Sender and timing | Release work |
|---|---|---|
| Existing account confirmation, password reset or sign-in address change | Keep pending confirmations and returning access available. Supabase Auth sends requested links subject to expiry and request limits. Secure email changes need confirmation at both addresses. | Verify intentional resends, recovery and both confirmation orders on the approved site and signed apps. |
| New signup or Auth invitation | New accounts and invitations are [paused](../LAUNCH_SCOPE.md). The preview gallery includes examples for testing. | Rehearse both paths with fictional accounts. Keep enrollment closed until the market and delivery checks pass. |
| Password or email changed, authenticator added or removed, sign-in provider linked or unlinked | Supabase Auth sends one security notice per event to each required address. Discarding an unfinished authenticator setup can also generate a removal notice. | Verify all six notice switches, the old inbox after email changes and the removal wording for both verified and discarded factors before Free. |
| Family invitation | New invitations and joins are paused. Owners can still revoke pending invitations. The Supabase Auth invite is a separate flow. | Check lost replies, expired and revoked links, session changes and the joined Family name. Never send another invitation from the alert queue. |
| Account deletion requested or completed | Show the review and any outstanding cleanup in the app. Confirm completion only when the data cleanup and Auth removal both commit. Offer a [same-device receipt](../DELETION_RECEIPTS.md) for up to seven days. | Rehearse a lost reply, fresh sign-in, expiry and soft deletion. Never retain a deleted profile just to send a follow-up. |
| Family role change or new reader of shared accounts | Record the change in Alerts. Queue a private notice to the affected member or sharing owner, independently of optional mail. Ordinary sharing edits stay in the app. | Before Free, verify [Family access notices](#family-access-notices), changed membership, suppression and cleanup. |
| Purchase, renewal, payment failure, trial or price change if offered, cancellation, refund | Check the payer's purchase channel. Use Mintea via Stripe on web or the applicable Apple or Google receipt. Assign one sender for any required event that lacks coverage. | Before sales, verify delivery, amounts, tax, effective dates and remedy against each enabled provider. Allow one failure notice per unresolved episode. If a seller requires an additional reminder, document and verify it as a separate purpose before enabling that channel. Test recovery, delayed approval, grace and charge reversals. |
| Transfer consent, scheduled debit or change, completion, failure, cancellation or return | The designated provider or Mintea confirms each required state transition to the authorized person. A submitted transfer has not settled. | Before transfers, verify required lead times, reversals and delivery evidence with the provider. Include mandated disclosures. |
| Credit consent, report readiness, assistance authorization and service outcome | Use provider-required notices and one private status change when action is needed. Open the signed-in record for reports, terms and supporting evidence. | Before each service, test refusal, withdrawal, revocation, disputes and support. No score or financial details in a preview. |
| Optional alert or weekly review | New subscriptions and sending are paused. Existing opt-outs remain available. When enabled, only explicitly selected topics can send, within the shared limits below. | Verify the dispatcher, preferences, unsubscribe and feedback before enabling scheduling. |
| Welcome and everyday purchases | Show setup in the product. Imports, balance changes, ordinary purchases, bill reminders and amount thresholds stay in the app. | Keep [standalone welcome mail](../WELCOME_EMAIL.md) off for launch. No inactivity campaign, upsell, daily summary or onboarding series. |

Requested actions, essential security notices and required financial
communications are independent of optional preferences and volume limits.
Use the authoritative event ID, state transition, intended recipient and
sender to deduplicate retries. A provider webhook is evidence to reconcile,
never a reason by itself to email the customer. A ledger entry imported
from a bank is different from a transfer Mintea initiated.

The [financial notice review](../FINANCIAL_NOTICES.md) covers 52 purposes
across three purchase channels, transfers, credit and assisted bills. It checks
who can send each message, who should receive it and when. The fictional
histories contain 92 transitions and 70 deliveries. A restore, a replay or
a read of an old status should never create a second receipt. The review
runs offline. All six channels still need real delivery evidence.

### Continue from an email

Product mail opens a fixed app destination. Family access and optional
Family alerts use `/family?from=email`, budget uses `/budget?from=email`,
and the weekly reminder uses `/review?from=email`. Bank mail opens
`/settings?section=banks&task=connections`. The visible preferences link
opens `/notifications?pane=preferences`.

Preferences shows the signed-in address. If the message was for another
account, choose **Switch account** and confirm. Sign in again to open the
other account's own preferences. Switching should never change either
reader's choices. Ordinary sign-out clears the task.

If you need to set or reset a password first, use the link on the same
device or in the same browser tab that requested it. The return to
Preferences lasts up to 15 minutes from the request. It opens the recovered
account's own settings once. No email choice changes automatically. If you
use a new tab or take longer, open Alerts → Preferences after signing in.

On the web, sign in with the receiving account in the same tab. With tab
storage available, Mintea keeps the allowlisted task for up to 15 minutes
across a reload. It drops the email marker when it resumes the task. The
current account and household determine what the destination can show. Test a
signed-out click and sign-in reload for each destination, plus an expired
task and a sign-in as a different member. The local route tests verify the
allowed parameters and reject extra email parameters. Repeat on the approved
site and signed apps. [Continuation tests](../../tests/authFlow.test.mjs)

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
An optional join alert belongs to one continuous membership. Leaving
stops the old join email and prevents a stale phone alert. Rejoining
creates a fresh event, even when the two memberships share a timestamp.
Older joins without a verifiable membership stay in Alerts. Essential
notices still record the access that was granted.
Use a generic subject and open **Family → People** so readers can check
roles and membership. Include the same destination for optional membership
emails. Verify an active session, a sign-in reload and a second visit after
switching panels. Clear the email marker when People opens. Never select
a person or change a role from the link. **Account sharing** shows the
reader’s own sharing choices. Keep names and account details out of mail. Access
notices have no unsubscribe link and use no optional allowance.

Recheck the exact membership, confirmed address, pending deletion and
suppression at handoff. A lost worker has a 15-minute lease.
Retry only the same destination, content and key within 23 hours of
the first handoff. Hold jobs at five attempts or 24 hours from the event.
Before the first handoff, a [confirmed address change](../../supabase/migrations/20261228076000_recheck_family_notice_address.sql)
during lookup triggers the same bounded retry as a failed lookup. This uses
no provider request. An earlier admission fixes the destination and content.
Investigate holds with support using the original key. Monitor repeated
changes across scheduler calls, when separate access emails can still be sent.

### Optional mail budget

- Start with **zero** optional email. Offer connection health, budget,
  Family membership and weekly review individually. Turning off all alert
  emails keeps in-app choices, push permissions and account mail intact.
- A weekly reminder is eligible once per household week from Monday 9 a.m.
  household time. The other topics are considered at delivery checks after
  their events. Across all four topics, Mintea can hand off at most **one new
  email per recipient in any 24 hours and three in any 168 hours**. Provider
  delivery can occur later. An empty queue sends nothing.
- Recheck the latest consent, address, household, source version,
  quiet hours, provider suppression and read, snooze or dismissal state
  before handing off. Quiet hours can delay a new handoff for any eligible
  optional email, including urgent bank alerts. When a delivery check hits a
  limit, that alert stays in Alerts according to the reader's in-app preferences.
  A delayed first check can send only a still-eligible alert less than 24 hours old.
- Count an uncertain handoff conservatively. A retry must use the same
  delivery key inside the provider's safe window. A new problem,
  renewed opt-in or change of household does not reset a personal limit.
- Include a free signed-out stop link, a preferences link and a one-click
  unsubscribe for optional mail. Verify that link scanners cannot change consent with
  a GET. Never put unsubscribe controls on a password reset.

The [email preference update](../../supabase/migrations/20261228082000_guard_alert_email_choices.sql)
checks the version of the topic the reader saw. Turning all topics off
updates all four versions, even when a topic was absent or already off.
An earlier opt-in from another device can no longer undo that choice.
To turn mail back on, review the saved preferences and choose a topic
again. Quiet hours and in-app changes leave email consent intact.
An older client can still turn off an enabled topic. Its all-off
request also retires old versions for topics it did not display.
When an older client tries to stop mail during an active change, the
server returns a conflict. Reload and check the choices before retrying.
If the server lacks the new preference column, the current app keeps
the inbox, in-app controls and opt-out available. Enabling mail requires
the current client and server.

A handoff rechecks whether the weekly review became eligible during
address lookup. Before committing either kind of email, the server also
checks the confirmed address, suppression, household membership and the
underlying alert after waiting for capacity. A newly recorded complaint,
hard bounce or Family exit blocks the stale claim and rolls back its
attempt. Optional mail also rechecks quiet hours, consent, the age of
the event and the Monday boundary. A message already handed to the
provider may still arrive.

Migration [20261228063000](../../supabase/migrations/20261228063000_limit_optional_notification_email.sql)
stores a private receipt per delivery version. Each one records the choices
in effect when the provider request started, a binding to the destination,
and a fingerprint of the exact request body. Ranking happens before the
25-row limit. A recipient lock keeps the claim and final eligibility check
together. The priority order is an outstanding provider retry, a critical
connection, the weekly review, other connections, Family and budget.
The first handoff must be less than 24 hours after the event. A retry
must reuse the same key and identical content within 23 hours of that
handoff. The latest attempt counts against both rolling limits. A confirmed
address change during lookup uses backoff before the first admission. Only
admission reserves a slot. After admission, a mismatch with the original
address holds the job. Reconcile ambiguous sends in both queues before
deploying new email links or changing the sender, origin, template or secret.

A slow optional source gets at most four seconds in a shared read window
for the inbox. During a same-session retry of a partial result, keep
verified Family access notices visible. Recheck after a session change,
return to the app or household switch before showing the inbox again.

The optional alert headers use [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058).
A POST to `/functions/v1/notification-email-feedback/unsubscribe` needs the
original opaque query token and one-click marker. Exclude query strings
from gateway and proxy logs. New links must work for at least 60 full days
after sending while the receiving address is still the sign-in address.
The [withdrawal migration](../../supabase/migrations/20261228090000_control_optional_email_withdrawal.sql)
keeps unused credentials for 75 continuous days from the latest authorized
attempt or a later signed send, delivery or delay. The [recipient check](../OPTIONAL_EMAIL_WITHDRAWAL.md#timing-and-cleanup)
keeps this window when the API reply is lost. Address changes turn off
the four optional topics and require new choices for that inbox. A restored
address does not restore the earlier authorization. Check the provider's
actual sending delay and signed events before opening delivery. A stop covers all continuous choices in that message.
Replays preserve later choices. Check the saved state after cleanup on days
44, 45, 46, 59, 60 and 61. A successful HTTP response alone proves nothing
about a particular choice. Previously pruned links need support or Preferences.
The [one-click POST](https://resend.com/docs/dashboard/emails/add-unsubscribe-to-transactional-emails)
returns an empty 200 without redirecting. A used or expired credential
gets the same response. An unavailable store returns 503 so the inbox can
retry. GET and HEAD open the standalone confirmation page without reading
or changing consent. Check a scanner visit and a signed-out visit. Verify
the opaque value travels to the page in the URL fragment, is removed from
the address bar and is sent only in the confirmed POST body to the configured
project. Verify no referrer, cookies or third-party requests. Confirm the
saved choices independently in Preferences.
Check that the sender's DKIM signature covers both List-Unsubscribe headers
in received mail, and keep the route available when sending is paused.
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

Repeat the [browser opt-out check](../../tests/weeklyReviewBrowser.test.mjs)
at 320 pixels with doubled text. Change the start of Quiet hours before
enlarging the text. Both times should stay readable and the draft should
survive the resize. Lose the save response after turning off all topics.
Verify the readback confirms the change, moves focus to the result and
keeps all four topics off after reload. Refresh from a second tab while
the confirmation has keyboard focus. Keep focus there during the check
and replace the confirmation if the saved choices have changed.

Run `public.prune_notification_email_history()` daily with the service role,
including when both senders are paused. Each call can remove up to 100 access
jobs, minimize up to 50 receipts, remove up to 50 expired receipts and
retire up to 50 inactive consent records. The last three counts contribute
to `receipts_changed`. Repeat
until `jobs_removed` is below 100 and `receipts_changed` is below 50. Review
persistent address suppressions separately. The job also drops capacity
buckets older than the 31-day window and its opening partial hour, and
cleans up expired one-second admission timestamps. If dispatch holds the
capacity lock, the next run can finish that part of cleanup. [Receipt retention](#resend-feedback-setup)

### Bounded dispatch

After the [delivery checks](../RELEASE.md#delivery-settings), start essential
Family checks at one call per minute. `POST /functions/v1/notification-dispatch/access`
requires service authorization and handles up to five due jobs per call.
Optional mail uses `POST /functions/v1/notification-dispatch`. A signed-in
request processes only that reader. A protected scheduler processes up to
five opted-in readers per page. Follow the [retry procedure](#recover-from-a-dispatch-429)
if a page reports `deferred` or `rateLimited`. For other responses, pass
`nextCursor` back as `afterUserId` until it returns `null`.

The worker waits up to four seconds for queue reads, Auth, claims and
receipt writes. Optional evaluation has the same deadline. Optional dispatch
stops starting new queue items for a reader after 20 seconds. The provider
request has its own eight-second deadline. The optional scheduler can return
the next cursor after a reader times out. Family processing continues to the
later jobs in its page.
`failedRecipients` includes optional evaluation or queue-read failures.
`uncertain` indicates an unconfirmed claim, receipt write or provider pause,
even when no send was reported. Check the original provider key and
15-minute lease before taking action. [Local delivery tests](../../CONTRIBUTING.md#optional-local-email-delivery-checks)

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
phone notifications. The inbox stays available. Requested emails, security
messages and Family access emails follow their separate delivery rules.
Saving a schedule does not opt anyone in. Turning it off keeps delivery choices intact.
The saved zone follows local daylight saving rules in the household zone
selected at save time. Travel and later household time zone changes leave
that personal schedule alone. Edit and save to adopt a new household zone.
When a clock repeats, quiet hours start at the first occurrence of the
chosen start and finish at the last occurrence of the chosen end. A
1:30 AM to 7 AM window stays quiet when the clock goes back to 1 AM.
When a clock jumps forward, use the new local time. The [clock tests](../../tests/notificationCadence.test.mjs)
include a 30-minute shift and check both email and phone delivery.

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
in a fresh private operator connection on the current contract.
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
- **At 15 minutes.** Check unconfirmed handoffs separately from requests
  the provider accepted but still reports as delayed or has no final
  outcome for. The report separates waiting optional and essential mail.
  Check open and held Family jobs and the age of the oldest open job.
  Investigate overdue, failed or suppressed Family notices with support.
  Reconcile the original request and lease before any action. A held job
  can reflect suppression or a membership change.
- **Outcomes.** The report counts the latest effective provider outcome
  once per receipt in the reporting window. Hard bounces and complaints
  count when recorded, even for earlier messages. The `access_hard_bounces_168h`
  and `access_complaints_168h` counts identify the Family subset. Escalate
  those to support without retrying a suppressed address. Keep provider outcomes
  distinct from optional queue failures and cap suppressions. Consumed
  one-click links are one source of opt-out evidence. Account deletion and
  retention cleanup can remove evidence.
- **Capacity.** Use the policy approval, pause and recent admission totals
  to explain product deferrals. Check shared product and optional usage in
  each window alongside Family queue age and the provider's team meters.
  Check `capacity_approved`, `capacity_expired` and `provider_pause_seconds`.
  Remaining values are per window. The smaller allowance controls, subject
  to the per-second pace. A missing policy or provider pause yields zero
  remaining even when the raw usage looks low.

### Protect sign-in and recovery capacity

The [product email capacity migration](../../supabase/migrations/20261228081000_protect_product_email_capacity.sql)
starts closed. Pause both product senders and their schedules across the
migration and worker update. Keep feedback, unsubscribe and cleanup
available. The database requires a current approved policy and available
capacity even when a sender's separate switch is on.

Both product senders share a rolling one-second admission limit and product
ceilings for 24 hours and 31 days. Optional mail also has its own ceilings for
those two longer windows. Each admitted provider attempt counts once, including
an exact retry of an earlier message. A failure or lost reply leaves the
reservation in place. Family access draws only from shared product capacity.
At migration, retained attempts are conservatively assigned to the hour
of their latest handoff. For older receipts without exact provider history
count all recorded attempts, with a minimum of one. Subtract usage missing
from retained history, including deleted accounts, from the available
provider headroom before setting limits. Keep both senders off if the
remaining allowance is unknown.

The [loopback worker rehearsal](../../tests/notificationCapacityLocal.test.mjs)
verified that only one of two competing requests reached the provider for
the last slot. Optional exhaustion left the Family reserve available. A
simulated 429 on either channel stopped the other before an address lookup.
Recovery reused the same key and content.

#### Size a free pilot

The December 28 UTC [Resend Free](https://resend.com/pricing) check showed
100 transactional emails per UTC calendar day and 3,000 per month, with
paid overages off. The team shared 10 API requests per second across all
keys. [Usage limits](https://resend.com/docs/api-reference/rate-limit)
count both sent and received mail handled by Resend, including tests.
Mintea's inbound forwarding uses ImprovMX separately. Confirm the limits
and remaining usage again at release. The
[operating budget](../OPERATING_COSTS.md#where-the-amounts-come-from) models
a separate paid plan for a larger population.

**Example with empty counters.** Suppose the team reserves half the
allowance for signup, recovery, security notices, other sending and
unexpected peaks. The following allocations are illustrative. The
installed product ceilings start at zero.

| Allocation | Day | Month |
|---|---:|---:|
| Auth, other senders and safety margin | 50 | 1,500 |
| Family access notices, including retries | 15 | 450 |
| Optional retries | 5 | 150 |
| First optional attempts | 30 | 900 |

If 30 readers select all four topics, they could all need a reminder
on Monday morning. That uses the day's entire first-attempt allowance.
At most 15 first attempts per reader over 31 days would use 450 of the
900 monthly places. A 31st reader could exceed the daily allowance even
with monthly room left. Count people across households, including every
available signup slot. Check each window against actual remaining usage,
the oldest partial hour and any in-flight jobs. Verify peak requests
separately. A team request limit is shared across API calls.

If the forecast no longer fits, keep optional sending paused. Check
signup and recovery first, then Family access. Continue to show alerts
in the app. This example neither authorizes a cohort nor sets a policy.

The longer windows include the current UTC hour plus the preceding 24 or
744 hourly buckets. This counts the entire oldest, partially overlapping
hour. At the next hour boundary the oldest bucket falls out of each window.
Capacity storage holds recent admission timestamps for the one-second limit
and hourly product and optional totals.
Keep the aggregate report private. Exclude recipient and account identifiers,
addresses, message content, delivery keys and raw provider responses from
capacity reporting.

#### Approve or reset the policy

Review the [verified registration limit](../BANK_COST_RECONCILIATION.md#budget-for-new-households),
the private mail report and the provider's team meters at the same time.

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
3. Calculate remaining headroom for the team's per-second rate, provider
   day and billing period. Reserve for Auth SMTP signup, resends, recovery
   and security mail, plus other team senders, retries, in-flight requests
   and unexpected peaks. A completed password reset can take two messages.
   An address change can take three. Supabase Auth SMTP uses the provider
   independently of the product admission gate. Base the reserve on current
   observed and approved limits. Count paid overages only with explicit
   approval and a verified spending limit. [Resend sending limits](https://resend.com/docs/knowledge-base/resend-sending-limits)
4. Require explicit approval from the email capacity owner before setting or
   extending any ceiling. Record the team usage, reserve, selected ceilings
   and next review with the approval. In a short database owner transaction,
   set only the singleton's `approved_until`, `product_per_second`,
   `product_24h`, `product_31d`, `optional_24h` and `optional_31d` in
   `mintea_mail.send_capacity`. Use a finite UTC `approved_until` no later
   than the next review or the end of the funded allowance. Set product
   ceilings within the remaining headroom and lower optional ceilings to
   reserve sufficient Family access volume in both longer windows. Review
   the remaining allowance in each window by subtracting its admissions
   from its new ceiling. Keep optional mail paused if the forecast for new
   optional messages plus retries cannot fit. Set both optional ceilings to
   zero for a Family-only policy. The shared one-second ceiling regulates
   admission timing. Stagger the schedulers to give Family priority and
   keep optional mail off when Family speed or Auth headroom cannot be
   maintained.
5. Read back the policy and rerun the private report after the change.
   Rehearse simultaneous product dispatch, signup and recovery with approved
   controlled recipients. Verify Family can still send when optional reaches
   its own budget and shared capacity remains. Verify feedback and cleanup.
   Keep provider-status tracing off during the pilot to avoid extra provider
   requests. Enable each send switch and schedule only after its separate
   release approval. A scheduled review never extends approval or activates
   a sender automatically.

To reset to closed, pause the affected schedules and switches. For an
optional-only reset, set `optional_24h` and `optional_31d` to zero. For a
full product reset, set all five ceilings to zero and expire `approved_until`
in the same transaction. Preserve `paused_until`, the recent admission
timestamps and hourly totals in either reset. Verify the new state and
recheck the live meters throughout the pilot and before any enrollment,
scheduling or pricing change. Pause optional mail first if headroom shrinks.

#### Recover from a dispatch 429

- **`deferred`** counts a database admission denial. The tentative attempt
  rolls back, and the worker stops this recipient or Family page. Honor
  `retryAfterSeconds`. The optional scheduler repeats the same `afterUserId`,
  with `null` repeating the first page. On repeated deferrals, check the
  approved policy, cooldown, counters and team meters before running the
  queue again. Each later admission rechecks current eligibility.
- **`rateLimited`** counts an admitted request that received HTTP 429 from
  Resend. The worker keeps the original key, address, content and attempt,
  records normal retry handling and separately requests a shared pause for
  both product senders. Preserve successful counts from that page and
  keep its incoming cursor. An `uncertain` count
  calls for checking the pause and original attempt before any replay.
  Already admitted calls can still finish.

| Resend response | Shared pause for Family and optional mail |
|---|---|
| Ordinary throttle or unrecognized response | Use `Retry-After` between 60 seconds and 24 hours. Use 60 seconds if unavailable. |
| `daily_quota_exceeded` | Wait until at least midnight UTC, or longer if the bounded retry hint or 60-second minimum requires it. |
| `monthly_quota_exceeded` | Pause for the maximum 24 hours. Check the actual billing period and keep delivery off until allowance returns. |

The worker checks only a short, bounded error response. It never returns
the provider's diagnostic text. Confirm the reason in the private usage
dashboard. A database pause expiring does not mean more mail is funded.
After a provider 429, pause both send switches and schedules while checking
Auth delivery, Family queue age and team usage. Wait until the recorded
pause ends, confirm the original handoff and current eligibility, and have
the capacity owner approve resumption. Keep original backoff and retry
deadlines. Only still-eligible work can resume. A 24-hour pause outlasts
the 23-hour retry window. Family notices can reach their 24-hour cutoff
without a first attempt. Escalate aging jobs to support before expiry.
Never mint a new delivery key to replay an uncertain send.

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

The alert check uses the same permission evidence as the owner’s bank
screen. A partial withdrawal can become a single reconnect warning. A
legacy production Item with no verified scope waits for an owner reconnect.
[Bank permission rules](../PLAID_PERMISSIONS.md)

If an eligible reconnect or stale warning appears during email preparation,
the worker rechecks the queue before a lower Family or budget email can
use the slot. A current exact retry and a weekly review still outrank an
ordinary warning. Snoozed, dismissed and unopted warnings do not claim a
slot. [Live priority check](../../supabase/migrations/20261228079000_recheck_optional_notification_priority.sql)

An escalation from warning to failure during a bank snooze gets a fresh
version and event time, with consent captured for that version. The snooze
still postpones delivery. A later opt-in or newly enrolled phone starts
with later events.
If a push claim had to wait, recheck its source, device and login before
returning a token. [Alert coordination and permission checks](../../supabase/migrations/20261228077000_recheck_alert_priority.sql)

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

#### Local WebKit rehearsal

Build the revision-stamped [fictional web export](../PUBLIC_PRIVACY_RELEASE_CHECKS.md#run-against-a-local-export).
Keep `MINTEA_PRIVACY_WEB_REVISION` set to the export’s full revision and
use the [disposable PostgreSQL and PostgREST tools](../../CONTRIBUTING.md#optional-local-account-deletion-check).
Use installed Playwright Core and WebKit. If they are outside their default
locations, set `MINTEA_EMAIL_PLAYWRIGHT_CORE` to the package directory and
`MINTEA_EMAIL_WEBKIT` to the browser executable.

```sh
MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" \
  MINTEA_LOCAL_LEDGER_QA=1 MINTEA_EMAIL_WEBKIT_QA=1 \
  node --experimental-strip-types --test --test-concurrency=1 tests/weeklyReviewBrowser.test.mjs
```

The browser uses a fictional signed-in reader. A failed bills read or a
background tab leaves mail pending. Completing the foreground review
suppresses it before any attempt and preserves a later **Mark unread** on
reload. Use the [offline inbox preview check](../AUTH_EMAIL.md#local-rehearsal)
for email layout and keyboard checks. Real sign-in, inbox delivery and
signed-device checks remain separate.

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

- **Email.** Delivery decisions live in the database with the inbox event.
  Use the [optional mail budget](#optional-mail-budget), [Family access
  checks](#family-access-notices) and [delivery settings](../RELEASE.md#delivery-settings)
  to verify each channel. A paused or log-only dispatch leaves queued work
  available. Use simulated recipients for local fault tests.
- **Push.** The configured native builds offer per-device consent for
  connection health, budget, Family membership and weekly review. Alerts
  preferences choose the eligible categories. Push starts with events
  after enrollment. Device registration expires after 14 days without a
  verified foreground renewal. Returning from system settings rechecks
  device permission while earlier cleanup can finish separately.

## Resend feedback setup

Starting with contract `20261229000500`, use `notification-email-feedback` in the same
project as the product dispatcher. In staging, subscribe the webhook at
`/functions/v1/notification-email-feedback` to `email.sent`, `email.delivered`,
`email.delivery_delayed`, `email.failed`, `email.suppressed`, `email.bounced`
and `email.complained`. Set `RESEND_NOTIFICATION_WEBHOOK_SECRET` in the
Edge environment. Keep feedback and unsubscribe reachable during a sending
pause. Verify the signature against the original body and signed headers.
[Resend webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests)

Use controlled recipients for both product email channels. Verify a single
`data.to` recipient, `data.email_id`, the original `data.tags.mintea_delivery`
reference and the lifecycle event’s signed `created_at` in UTC. Verify
permanent bounces through `data.bounce.type`. A valid exact tag and original
address can recover a missing acceptance response for 45 days after the last
handoff and throughout a longer, active optional withdrawal window. Untagged callbacks need an already matched provider ID and address.
Keep the channel off until controlled provider events confirm that the tag
survives a lost acceptance response.
Pre-upgrade bounce or complaint receipts without a binding need the current
address. Malformed or conflicting tags, unrelated messages and temporary
bounces cannot suppress an address. [Resend tags](https://resend.com/docs/dashboard/emails/tags)

[Delivery outcomes](../../supabase/migrations/20261228080000_track_notification_delivery_outcomes.sql)
keep the latest effective outcome and event time on the private handoff.
The provider's `email.sent` report has a separate timestamp while an
optional link is active. It records a send request and cannot prove inbox
delivery. The queue timestamp and the receipt's acceptance time cannot
establish actual sending time. A delay cannot
erase a later-stage outcome. Newer terminal evidence can correct an earlier
result, and a timestamp tie favors failure, then suppression, then delivery.
Permanent bounces and complaints are the only webhook events that add a
Mintea address suppression. A suppression blocks future optional and
essential Family mail to that address and leaves delivery choices intact.
Rehearse out-of-order and duplicate callbacks, recipient changes, opt-out,
lost acceptance and provider failure. Verify real inbox receipt separately.
[Local callback tests](../../tests/notificationWorkersLocal.test.mjs)

Use [provider test recipients](https://resend.com/docs/dashboard/emails/send-test-emails)
for the delivered, bounced, complained and suppressed cases. Budget these
messages. Use controlled inboxes for layout, actual delivery and the
two signed unsubscribe headers. Test [Enforced TLS](https://resend.com/docs/dashboard/domains/tls)
with a controlled destination that cannot negotiate encryption. Do this
separately for Family, optional alerts and [Auth SMTP](../AUTH_EMAIL.md#check-the-sending-domain).
Check the rejection in Resend and determine which events arrive. Compare
delayed messages with [the provider's final status](https://resend.com/docs/dashboard/emails/manage-emails#understand-email-events)
after retries end. Investigate a pending receipt even if the webhook
returned 200. A temporary bounce never creates a permanent local block.

[Team suppressions](https://resend.com/docs/dashboard/emails/email-suppressions)
can start with an Auth message or a manual entry. Mintea tracks
`email.suppressed` against the original handoff and does not mirror the
team list. Review both lists before retrying a missed notice. Keep
support available while signed out. A product delivery report cannot
confirm receipt of an Auth message.

The [daily cleanup](#optional-mail-budget) removes Family email jobs 45 days
after creation. A receipt without an active unsubscribe credential is
eligible for removal if unconfirmed, or for minimization if accepted, at
45 days from the last handoff. An unused withdrawal credential extends
that threshold through the full 75-day window above. A successful stop
clears its digest and snapshot immediately. The cleanup removes ended
consent evidence after 90 days once no handoff still references it.
After 90 days, retain an accepted receipt while its withdrawal window is
open or the exact sent version still exists. While the link is active,
a verified send, delay or delivery can still extend it. Exercise a
[day-100 report](../OPTIONAL_EMAIL_WITHDRAWAL.md#timing-and-cleanup)
after cleanup. Remove outcome details once both the 90-day threshold
and the withdrawal window have passed. The retained provider ID and
address binding remain available for bounce and complaint correlation.
Removing an Auth identity removes its receipt history. Keep aggregate
counts private and exclude full callbacks, addresses, links and tokens from logs.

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
