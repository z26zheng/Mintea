[← Roadmap index](../PRODUCT_ROADMAP.md)

# P0 — Data trust and account hygiene

Account merge, export, connection health and deletion existed in the baseline.
The development branch adds atomic manual balances, correction and import of
dated snapshots, optional authenticator verification and resumable deletion.
Deletion checks run before confirmation and again on the server. A remaining
household needs an owner and a plan for any retained account history.
Merge undo and recovery after losing every sign-in factor remain open.

Correctness is a prerequisite for every total, chart, report, budget, recurring
schedule, and goal.

### Keep full payment card numbers out of statement text

Before opening imports, verify the [prospective checks](../STATEMENT_TEXT.md)
against the exact app and workers. Show the affected line numbers before
Preview. Offer omission or a corrected copy. Recheck display and original
descriptions before every matching or save request. A reader must be
able to keep a short ending or a reference and correct an existing label.
Exercise legacy writes, restoration, bank sync and the same request after
a lost response. Record provider permission and the scope of older copies
separately. This work leaves earlier records in place.

### Reviewed account edits and removal

An account owner can edit the balance or name, check dated history and review
a statement. Leaving a changed form by Back, Escape or a close button offers
**Keep editing**. Entering an equivalent amount, such as `-20,25` for a saved
−20.25 balance, leaves Save disabled. A negative cash balance is labeled as
an overdraft. On a new account, Return checks the opening balance and
moves focus to the selected sharing choice. The initial choice is **Only me**.
Review the net worth contribution before choosing **Add account**.

When recording today’s balances from Overview, the account picker shows
**Needs balance** first and labels entries already **Recorded today**.
These statuses use the household reporting date. A failed status check
leaves eligible accounts selectable without guessing which balances are
missing. Selecting an account opens the editor for review.

**Confirm today’s balance** records the displayed amount on the household
day for a visible, owner-managed manual deposit account. First check the
amount and currency. If today’s saved amount differs, review both amounts
before replacing it. The [server check](../../supabase/migrations/20261222145000_confirm_manual_account_balance.sql)
verifies ownership, session, household access, revision and the same-day
observation. A conflicting edit requires a new review. This action leaves
the account amount, ledger and prior dates intact.

**Family** shows the current readers and asks about sharing with current
and future members. This applies to a new manual account and to the address,
valuation and history of a new property. A change in membership clears the
confirmation. The [creation check](../../supabase/migrations/20261221046400_review_new_account_sharing_audience.sql)
verifies the same readers while holding the household lock. A person who
leaves and rejoins gets a different membership token. Repeating an already
committed request with the same details returns the original account.
If a response is lost, the open form keeps the original details and checks
for the receipt in the same household as the same owner. A retry retains
the original request ID. A changed household currency cannot silently
change the proposed opening balance or currency.

Before removing a manual account, review posted, pending and hidden entries,
linked transfers, balance history and affected plans. Opening a preview leaves
the account intact. The [removal procedure](../../supabase/migrations/20261221014200_review_manual_account_writes.sql)
compares revisions before saving. Even an edit with unchanged record counts
can require a fresh review. Verify the other leg of a transfer remains
available as a separate entry after removal. Disconnecting a bank and
removing a manual account have separate workflows.

### Card usage and manual limits

In Accounts, expand **Card usage** for the amount owed, total limit and usage
by currency. A card needs a positive limit and a matching balance observation
from today or the previous four household dates. A linked card also needs an
active connection and valid consent. A missing, stale or unverified balance
stays outside the percentage. Credits appear separately and never cancel a
different card’s debt. Review individual cards for over-limit amounts even
when combined usage is below 100%. Card usage measures recorded balances.
The account list leaves the percentage to the verified Card usage view.
A recent sync on one connection does not establish that every card got
a new balance. [Partial refreshes](P8-connectivity.md#when-some-balances-stay-the-same)

On phones, **Accounts** puts search and balances above Credit center and
card usage. Check the full first row on a short phone with the navigation
bar visible. Keep the Profile shortcut and both account actions in reach.

Use Credit center to keep a private history of scores
you enter and mark when you reviewed a report. It has a separate export.
Enrolled Sandbox testers can authorize one fictional report with MFA. Resolved
test consent expires 30 days after provider cleanup. Older unresolved sessions
retain the minimum needed for cleanup. Live bureau access remains pending. [Credit center](../CREDIT_CENTER.md)

Each included card has a [payment estimate](../CREDIT_CENTER.md#estimate-a-card-payment).
Check that a card outside the verified percentage has no estimate using
its balance. Users can still type their own amounts in Credit center,
including when private score history fails to load. A direct Credit center
link returns there after sign-in and drops query data.

The owner can open a manual card to set a positive **Credit limit**, update
it or clear it with an empty field. The [reviewed edit](../../supabase/migrations/20261221049000_review_manual_card_credit_limits.sql)
checks the saved revision and currency and can save the balance and limit
together. A limit-only edit leaves the last balance date and history intact.
Changing a manual limit in Mintea has no effect at the card issuer.

If the amount owed or credit is unchanged, choose **Confirm today’s balance**
from the manual card’s account editor. This saves an observation for today and
refreshes Card usage when a limit is on file. The observation keeps the current
amount, currency and limit. It also leaves activity intact.

### During an upgrade

Apply the ordered migrations through backend contract
`20261225171000`. Recheck the savings approval and both account
verification deadlines after concurrent changes. Verify that a second
staff session cannot end another session’s shift and that an expired
assignment cannot publish a quote.

Verify a lost receipt upload reply leaves one attachment
after a retry. A removed upload must stay removed until the user explicitly
chooses to save again. [Receipt checks](../ANDROID_RECEIPTS.md)

Check that a [reviewed bill match](P4-recurring-bills.md#confirm-a-posted-payment)
uses one eligible debit once. Change the charge or share the account from
a second session. The old review must lose its authority, and the account
balance and transaction must stay unchanged. For a detected subscription,
post a second eligible debit after preview. Both the old and refreshed
confirmations must fail until only one debit qualifies.

On a private savings goal, race two corrections to the
same contribution. Verify one balance change and one retained history row.
Replay the original contribution request and expect `MT410`. Check that
the correction never clears a different unread receipt.
[Goal activity](P5-goals.md)

For a single edit, read the current audience before
review. Change an account from private to shared while Undo waits. Verify
that the write stops and earlier private values remain private. Repeat
after a membership change. [Transaction review](P1-smart-transactions.md)

Existing bank purchases must stay unchanged until sync
supplies new evidence. Compare a saved date and amount separately. Reject
a stale review without touching either edit. [Bank import](P1-smart-transactions.md#reviewing-bank-values)

Check [card confirmation](../../supabase/migrations/20261222155000_confirm_manual_card_balance.sql)
with a credit, an amount owed and a simultaneous update. For a recorded
transfer, test the [paired review](P1-smart-transactions.md#remove-a-recorded-transfer)
and reject new attempts to match or unmatch a deleted payment.

Verify the [bill evidence guard](../../supabase/migrations/20261222142500_lock_bill_account_before_evidence.sql)
and matching Edge revision before publishing the
client. Test write guards during the earlier compatibility cutover and
the budget and transfer migrations through `20261221057000`. [Release procedure](../RELEASE.md)

An older client can still read permitted records. Reopen an editor in a
current client to change a name,
share an account, replace a spending plan or remove records when its request
lacks a reviewed revision. Recheck the retained balance and both members’
access after each conflict. A bank disconnection needs an explicit choice
about keeping or removing its history.

The local PostgREST rehearsal sent earlier unversioned requests after a
current editor saved a new name, private visibility and a $67 limit. The
server returned HTTP 409 for the stale changes. The name and access stayed
current and the $67 limit survived replacement and deletion attempts. The
current editor could save again after reading the latest revision.

### Compare balances by date

From Overview, open **What changed?** to see how each account contributed
to the selected period. A newly represented account appears separately.
Choose an account for both source readings, or open **History → Compare dates**
to choose your own start and end. When no reading exists for a date the
comparison uses the last earlier one and labels its date. Two dates backed
by the same reading cannot establish a change. A loan shows how much is
owed, so paying down debt lowers the amount owed and raises net worth.

With a single balance date, Overview explains when the trend becomes
available. **Add earlier balances** opens History for an eligible account.
A matching latest reading and current balance share one headline. Select a
different date to inspect it, then use **Clear point** to return to the
current amount. An older match cannot verify a newer bank reading in a
different or unknown currency.

Before showing the history, Mintea checks the account revision and matches
the number of dated readings to a fresh count. This guards against a
short page or a sharing change during the read. Correcting a past reading
recalculates the comparison. Install the [balance evidence function](../../supabase/migrations/20261221015600_balance_change_evidence.sql)
before releasing the new chart.

### Correct several historical readings

Use a CSV from History on a supported manual account. Review new dates,
differences and identical readings separately. Keep an earlier value or
accept the CSV amount on each conflicting date. Confirm the number and
dates of the selected changes. If the history changed elsewhere, check
the latest values before saving again. A historical correction updates
the comparison without changing a more recent balance.

### Check a statement

On a manual cash or credit card account you own, open **Reconcile statement**.
Enter the inclusive dates, opening amount and closing amount in the account
currency. For cards, enter amounts owed as positive and credits as negative.
Purchases increase the amount owed. Refunds and payments reduce it. Transfers
and hidden entries still change the account. A split
counts once at its full value. Pending entries appear separately. A posted
entry in another currency prevents a comparison until it is resolved.

Open the supporting entries to investigate a discrepancy. Reconciliation
never writes a balance, saves a snapshot or posts a balancing transaction.
Use the card’s **Statements** shortcut to plan the payment.
[Local evidence](../PRODUCT_REVIEW.md) includes a 1,013-entry statement.

### Scope

- **Shipped** — conservative likely-duplicate account detection
- **Shipped** — reviewed account merge with a dry-run impact summary
- **Shipped** — one-to-one reconciliation of overlapping transactions
- **Shipped** — transfer of non-overlapping transaction and balance history
- **Shipped** — preservation of the archived source account and merge audit
  metadata
- **Shipped** — transfer suggestions plus manual match and unmatch
- **Shipped** — sync diagnostics, as connection health: plain-language Plaid
  errors, consent-expiry and staleness warnings, and in-place reconnect
- **Shipped** — self-service account deletion
- **Implemented** — scoped CSV and reviewed JSON exports on web and mobile
- **Implemented** — open the reviewed portable archive from the merge preview
- **Implemented locally** — owners can review archived merges they completed
  from **Duplicate accounts → Show merge history**.
- **Implemented for verification** — owners can compare overlapping activity
  in a manual and linked account before making any account changes.
- **Implemented for verification** — optional authenticator-app MFA for Mintea sign-in
- **Planned** — user-facing merge undo
- **Implemented locally** — the deletion review explains when household
  access ends. Mintea requests cancellation of web purchases. A native payer
  must cancel in the App Store or Google Play to stop future charges. Keep
  unresolved purchases under [billing review](../CONNECT_BILLING.md) until
  the original provider confirms the outcome. Rehearse live cancellation,
  delayed store approval and support recovery before selling. Verify the
  [same-device receipt](../DELETION_RECEIPTS.md) after a lost deletion reply.

The product must never silently merge two accounts based only on a name, balance,
or last four digits.


---

## Account access on this device

Mintea rechecks the current household, member roles, and visible account access
when the app returns to the foreground or opens a financial screen after the
previous check has aged. While the app is open, it also checks once a minute.
These reads contain identifiers and permissions only. Financial screens stay
covered while access is being verified on return, and a failed check offers a
retry without clearing drafts.

When a blocking account check or session renewal takes more than 1.5 seconds,
the covered workspace offers **Switch account**, local **Sign out**, **Help** and
**Privacy policy**. A successful response during a confirmation leaves
the decision open and the workspace covered. Cancel reveals the workspace
only after access is verified. A failed check keeps the exits during Retry.

When account access or household membership changes, Mintea replaces the
financial cache and opens screens with fresh data. Earlier requests stay with
the retired cache. Personal plans on the device stay with the signed-in user.
Unchanged access keeps mounted drafts. When a browser tab confirms a save, it asks other tabs to verify access
before loading any update. The signal contains no account information.
If browser messaging and temporary storage are both unavailable, the
regular checks remain in place. A pending save still triggers a check if
a change in account access replaces the previous cache before it finishes.
Changes made on another device can take
up to the next foreground check to appear.

## Sign-in and recovery

On a phone, use **Profile & sign out** on Overview, Accounts, Activity
or Budget, or open **Profile** in More. The label stays visible at 320 pixels. With large text, the shortcuts can
wrap below the title. On desktop, open **Profile** in the sidebar. It
stays in view on short windows while the other links scroll. The identity
card shows **Switch account** and **Sign out**. Both are also available
from **Settings → Access**. Searching for “log out” or “switch
user” opens the controls for review. Check the email and the warning about
unsaved work. **Cancel** keeps the workspace before confirmation.
Once you confirm, wait for sign-in before handing over the device.
Switching ends this sign-in
and opens an empty sign-in form. Browser tabs sharing this login sign out
together. Other devices and linked banks stay connected.

Search for “log out of all tabs” to review this browser’s sign-in.
“Sign out on another device” and “logout everywhere” open the other-device
review. Confirming there ends renewal of other sign-ins. Already issued
access can last until it expires. If the response is lost, Mintea reports
that it could not confirm the result. Only an explicit retry sends a new
request. After success, **Sign out here too** opens the separate review
for this login. Cancel there to stay signed in on this device.

An explicit exit also retires any invitation associated with a previous
confirmation or password reset email. Reopening that expired link must
leave the next user’s form free of the previous invitation.

Settings search and the main Search both understand “log out of this
phone”. A bank refresh leaves these controls available. During a confirmed
bank correction or disconnection you can open the controls and see why
confirmation is paused. Keyboard focus goes to the signed-in identity while
the buttons are disabled. You can leave as soon as the request finishes or
times out, even while account details refresh. A timeout leaves the bank
change unconfirmed. Check the connection before trying again.

On the account creation screen, **Stop waiting** clears the password.
An email may still arrive if the request was already sent. A late
registration reply cannot replace the next sign-in. During authenticator
verification, **Continue sign-in verification** returns from Help to the
original flow. A pending invitation stays out of the Help address.
If a password reset reply is lost, check your inbox and spam first.
The link can still work on the device that requested it. A newer attempt
can replace the earlier one. Mintea checks again just before sending the
request, so an older tab cannot send using a superseded verifier.

If another tab is holding the browser storage lock, Mintea waits up to
five seconds to acquire it. A timed-out request cannot sign anyone out
later. If the browser denies storage, the same confirmation offers a
retry. Close other Mintea tabs, allow site data, and try again. Do not
hand over the device until the sign-in screen appears.

After confirmation, the browser remembers the opaque login ID and exit
choice. Tabs sharing the same login can read the warning, including a
new tab or one restored from history. A replacement sign-in has a
different ID. The warning contains no password, token, email, invitation
or financial data. A separate tab warning protects the initiating tab
if the shared write fails. If both stores reject writes, only the open
page can keep its warning. That page also stops financial requests from
using the old login, including a request still waiting to read it.
A failed exit leaves the saved session on the device until local removal
succeeds. Retry the exit. Reloading or closing the page cannot confirm it.

Web downloads check the starting login and screen again under the
credential lock just before the browser takes the file. Preparing the
data and checking account permissions happen outside the lock. Files
already saved to the device must be removed separately.

The warning also covers a switch from a Family invitation. Mintea never
puts the invitation in that warning. If a returning browser tab can no
longer read the shared login, it hides the workspace. Allow site data
and choose **Try again** to check which login is current.

**Cancel sign-in** stops a pending password request and clears the
password for a fresh attempt. After credentials are accepted, a delayed
security check offers **Cancel and sign out**. If storage blocks the exit,
the account stays covered even when verification finishes. **Try signing
out again** retries the local exit. **Retry account switch** opens the
blank sign-in form after successful removal. Sign in again to return
to the same household. Preserve the original route for a Family invitation or
password reset. Browser startup clears authentication response fields before
the router captures its initial address. When an older link returns to
Home and fails, Welcome offers **Try signing in** or **Request a new
reset link** without displaying the original address or provider error.
An existing session stays signed in. Recovery then offers **Review
reset options** for the current account. A pending sign-out keeps
Welcome covered until the local result is known.

The new form clears the previous email, password, notices and link errors.
Only the tab that chose **Switch account** asks for a different account.
A failed Google return from an account switch restores the switch prompt
with a blank email field. On Android, a late Google return from a canceled
attempt can reach the next chooser. Keep the active attempt open through
the normal return window and accept only its matching callback.
Finishing an old account chooser after signing in and out elsewhere must
leave both tabs signed out. Verify this with the [shared-device checks](../PRODUCT_REVIEW.md#shared-device-checks-december-23).

On the native lock screen, both exits work without unlocking the household.
The review omits the email and name. Cancel returns to the locked screen
and a late biometric result cannot uncover it. Both exits remain available
after authentication if the device is still saving a preference. On
Android versions before 13, **Open Mintea Help** is available while screen
protection is pending or has failed. A late reply must leave private
content covered after the user chooses Help.

On a shared browser, the same exits close private receipt previews in
every tab sharing the login.
Anyone who downloaded a file must remove that copy separately.

On small screens, reveal both controls together after the access check.
Search for “shared computer” to open this session or “left shared computer”
to review remote sign-out. Neither search ends a session by itself.

If a phone is offline, a failed bank confirmation leaves the exit
available. When connectivity returns, notification cleanup may retry.
A failed bank request needs a new decision.

If the security check after sign-in stalls for ten seconds, Mintea keeps
the household covered and offers **Try again** or **Cancel and sign out**.
A late answer cannot open the household. Another browser tab can still sign
in while a password reset or Google callback waits for a reply.

On a trusted device, choose **Settings → Access → Sign out other devices**
to stop other Mintea sign-ins from renewing. Review the account first.
This sign-in and tabs sharing it stay active. Existing access on another
device can last until its token expires. This cannot erase downloaded
files or end a Google or Apple session. A fresh review is needed if this
login changes or the result is uncertain.

If a saved sign-in cannot be restored, the locked screen offers **Try again**
and **Forget this sign-in**. Forget remains available during a stalled retry.
It removes only the saved login on this device. A late reply must neither
restore the forgotten account nor remove a replacement login.

On a phone, **Search** is also on Overview. Access places the session
controls first. Editing the display name in Profile accepts an empty value
to remove the name. The form warns that some family views then show the
email address.

Mintea clears stored access on this device before attempting remote
revocation of that session. It cannot confirm remote revocation during an
outage. Open tabs reconcile the changed credential, and pending reads
cannot take the next user’s token. When account verification is unavailable,
the access screen offers **Try again**, **Switch account**, **Sign out**,
Help and Privacy. After a failed check, the exit options remain available
while a retry is in progress. Financial details stay hidden through a
confirmed exit. The sign-in challenge also links to authenticator guidance.

If an older page can no longer load sign-in after a confirmed exit, Mintea
can reload the sign-in page once. Recovery is limited to the expected route
within 15 seconds while online. A guarded draft, new login, pending verifier
or unavailable browser storage leaves the user in control of reloading.
The reload never repeats sign-out or a financial action.

If a signup confirmation link has expired or was opened on another
device, request a fresh one from that screen. Use the email address
from signup and open the replacement in the browser or app that sent
the new request. The original password is unnecessary for this step.

Each email request has an opaque ID. Before starting a signup or reset
exchange, Mintea checks that it still has the matching request and local
verifier. Opening an older email cannot consume a newer one. Opening a
link twice leaves the first exchange and its family invitation intact.
The requesting browser removes the code and request ID from the address.
The local test checks that two tabs make only one exchange request.

For an email account, open **Settings → Access → Password and sign-in**
and request a reset for the current address. Reopening Access preserves the
60-second resend countdown for that session. The code must return to the
requesting session in the same app or browser. The local integration test
uses GoTrue, a local mailbox and PostgreSQL. See [Contributing](../../CONTRIBUTING.md)
for the opt-in check. Social sign-in availability depends on the platform
and configured providers.

If a reset or confirmation link no longer applies while someone is signed in,
check the address before continuing. Use password settings for the current
account or open Profile to switch. A new recovery session clears any unsaved
password, even for the same email address. Refreshing a token in the current
session preserves the draft. The web update uses the initiating recovery
credential even if another tab signs in while the request is in flight.

The email and password form leads on short screens. Choosing password reset
can reuse a valid email from sign-in in memory. Sending or resending a reset
link requires an explicit action. An incomplete authenticator code returns
focus to the field. Confirm a successful reset only in the matching session.
Check interrupted Google return, recovery and sign-out against configured
providers on staging.

### First reporting day

An account created without a time zone can start in UTC. Only the server
can decide whether the household still needs its first reporting zone.
Keep an explicit choice of UTC, even when the phone has a different zone.
Check the household before sending the device zone. For a saved choice,
expect no initialization request. A missed reply can arrive before the
database commits, so a pending choice alone cannot justify a second save.

Before release, test a month boundary on web, iOS and Android with a
fictional household. Delay the first profile response, then drop the reply
after the server saves the zone. Check that Overview, Budget and Reports
use the saved reporting day without a restart. On Android, repeat with
a reused connection and an HTTP 408. Verify that each initial update
sends one POST and the app checks the household’s saved zone. Repeat
with the request interrupted before it reaches the server. Also close the
connection while the database is still saving, pause the app and resume
before the change commits. Within one running sign-in, allow at most five
follow-up reads after a lost reply. Later visits can check the saved choice
once without sending another time zone. If a second device saves first, both
clients must show the winning calendar. Leave Overview, change the zone
on another device and return within five minutes. Check the new month
without waiting for the timer. Hold a replacement profile read for 15
seconds. Retry must become available and a late response must not replace
the saved calendar. Switch accounts or remove household
access during a check and verify that no earlier household data appears.
Keep the installed checks separate from the local database and browser
results. Before opening household invitations, verify that a membership
change during the initial save cannot act on a newly joined household.
The client checks its own view of membership. The existing server operation
derives the household from the current profile when it runs.

### Sign-in email

Open **Settings → Access → Sign-in email** or search for “change email”.
A confirmed account that signs in only by email can request a change in
a build with [verified email changes](../RELEASE.md#verified-email-changes).
Google and Apple users manage their addresses with their providers.
Password reset stays in its own row.

Both inboxes must confirm. The old address remains the sign-in address
until then. Checking status sends no email. The request checks the
current account, proposed address, previously reviewed pending address
and session before sending. A draft belongs only to the initiating
session and stays out of search results, routes and persistent storage.
When a browser sees another account replace its credential, it retires
the earlier workspace before waiting for a network refresh.

Family members can see the confirmed email. Invitations to the previous
address need to be sent again. Changing the address keeps the same user,
household, two-factor enrollment and records. The confirmation page
does not exchange a link for a new login. A working verified session
keeps its existing assurance level.

## Native session recovery

The [mobile verification matrix](../IOS_ANDROID_PLAN.md) covers startup,
foreground-only renewal and device-only session persistence. A storage
migration retires old plaintext sessions. Interrupted writes keep the last
published copy. A removal marker protects sign-out before cleanup. A return
link must exchange a code using the verifier on the requesting device.

Native sample drilldowns offer **Back** below the content. Back follows the
route through Cash flow and transaction details, and returning to the
sample Overview keeps edits.

## Resume account deletion

Start at public `/delete-account` or open **Settings → Access → Review account deletion**.
Sign in to review the affected records and give typed confirmation. Unresolved
credit cleanup or an outstanding test transfer blocks deletion until resolved.
Download receipt files from Activity and the private score journal from Credit
center before deleting. The portable archive includes receipt metadata. If
household data was deleted before Mintea could remove your sign-in, sign in
with the same account and select **Check account deletion status** on the
account access screen. Mintea verifies the session and requires fresh typed
confirmation before resuming a deletion already in progress. Financial screens
remain covered while account access is unavailable.

If the last reply went missing, open **Delete account → Check a recent
deletion** on the same device or in the same web tab. The app can confirm
completed deletion with a [private receipt](../DELETION_RECEIPTS.md)
without a new sign-in. The receipt is usable for up to seven days.
An unconfirmed check alone cannot establish whether the account still exists.

The confirmation belongs to the membership, affected accounts and bank
connections shown at review time. A change can invalidate it even when
the counts stay the same. If an edit is still in progress, review again
and type **DELETE** only after checking who and what will be affected.
An active account shared with Family can block deletion even when hidden.
A removed account or a completed merge source alone does not.

On iOS, **Back to deletion review** returns from Accounts or Bank
connections when opened from this review. If a phone cannot verify
which older plans to clear, deletion pauses. Recheck before deleting
or explicitly accept that older plans may remain on the device.
Either choice requires typing **DELETE** again.

A remaining reader’s own manually entered bill can survive removal of
the account it used for matching. Look in **Hidden** before recreating
the bill. Review the terms and dates before restoring reminders. Imported
payment evidence stays with its source.
[Store submission checks](../STORE_SUBMISSION.md)

## Review manual account removal

The removal review links to receipt galleries for the account. Download any
files you want to keep, then remove the attachments or finish an outstanding
upload or removal before continuing. A changed receipt list requires a fresh
review. Recorded sales stay available in Holdings and the owner archive.
Related savings transfer receipts keep their dated evidence and may lose
verification against the removed account. Apply migration `20261221020300`.

### Recover a recently removed manual account

The removal review says when an account qualifies for 30-day recovery. Open
**Accounts → Recently removed**. If there are no accounts left, start with
**Review removed accounts** above setup on Overview or Accounts. Compare
the posted, pending and split entries and balance snapshots, then confirm
**Restore privately**. If the list is still refreshing, the confirmation
stays visible with **Check Accounts again**. The account returns
to the same household under the same owner and is private. Previously hidden
entries and accounts stay hidden. Eligible activity returns to the owner’s
reports and exports, and the account keeps its former net-worth setting.
Transfer matches, Family visibility, attribution, reviewer assignments and
notifications stay cleared.

Recovery is available for eligible removals confirmed with the updated client.
Property and investment accounts, merged accounts, accounts with provider
history, and accounts with dependent alerts, rules, bills or savings links
use the existing removal flow. Recovery reviews cover up to 20,000 live
ledger rows per account. Restore requires the same current membership,
valid account and row revisions, and authenticator verification where
required. Any conflict leaves the removal in place. The end of the 30 days
closes recovery in Mintea. Underlying records follow the existing retention
and deletion rules. Apply migration `20261221027000` before deploying this
client.

## Authenticator sign-in

The Security screen enrolls a TOTP authenticator through Supabase Auth. A setup
becomes active after the user verifies a code. Users can enroll a second
authenticator and remove a lost one from an already verified session. Sign-in
and password recovery continue through the authenticator check when a verified
factor exists. Losing every verified authenticator and session has no
self-service recovery flow.

Device app lock covers the code and setup key while the user switches to
an authenticator. Returning to the same visit can resume setup. Leaving
the route or switching sessions retires that visit. If cleanup cannot
reach Auth, discard the unfinished setup on the next visit.

Mintea checks the signed assurance claim and active Supabase session against
Auth's verified factor records. Restrictive RLS policies cover app tables,
PostgREST checks before calling RPCs, and user-facing Edge Functions check
before invoking service-role operations. A user without a verified factor can
keep signing in with their existing method.

Before enabling enrollment on a hosted project, verify TOTP enrollment and
verification in its Supabase Auth configuration. Verify the PostgREST
pre-request hook, direct RLS access, and one authenticated Edge endpoint with an
AAL1 test session and again after TOTP verification. Apply the MFA gate after any
migration that adds app tables, and extend its restrictive policies and tests
when new tables are introduced.

## Product requirements: Data Trust

Implementation status: the first vertical slice described below is shipped in
production.

### Problem

The same real-world account can be connected more than once through separate
Plaid Items. Without reconciliation, its balance and transactions count twice.
Transfers between owned accounts can also look like income and spending unless
both sides are linked.

These failures are difficult to notice and undermine every downstream number.

### Goals

- Detect high-signal duplicate candidates without making automatic destructive
  decisions.
- Let the user choose which live account to keep.
- Explain exactly what a merge will do before it runs.
- Preserve unique history and count overlapping history only once.
- Keep enough archived state and audit metadata for support and future undo.
- Make transfer linking understandable, symmetric, and reversible.
- Immediately refresh every affected balance, chart, list, and summary.

### Non-goals for the first slice

- Automatic merges without review.
- Fuzzy transaction deletion across unrelated accounts.
- A complete undo UI.
- CSV import/export, MFA, or account deletion in the first vertical slice.
- A second financial aggregation provider.

### Duplicate detection

A candidate is shown only when all of the following are true:

- both accounts are active, linked accounts;
- they came from different Plaid Items;
- currency, account type, and asset/liability direction agree;
- non-empty account masks agree;
- institution identity agrees by Plaid institution ID or normalized name.

Official name, subtype, current balance, and sync health increase confidence but
cannot create a candidate on their own.

### Compare a manual and linked account

In **Duplicate accounts → Compare a manual and linked account**, choose two
accounts you own in the current household. Both must be visible, included in
net worth, and agree on currency, account type, asset or liability direction,
and Private or Family access. The comparison covers depository and credit
accounts. The linked account needs a successful sync and active consent.
Mintea verifies its connection before and after reading both ledgers together.

**Check for overlapping activity** compares up to 60 reporting dates and 500
rows per account. If the joint read is incomplete, use the two activity links
to continue the review. A possible overlap requires at least three unique
purchases matching by date, amount, and normalized original description, with
at least three distinct values for each. Matches must span at least seven days
and cover at least 60% of the eligible purchases on each side in the common
window. Repeats, transfers, pending or hidden activity, splits, and edited bank
dates or amounts cannot establish overlap. Sparse evidence is inconclusive.

Use the dates, amounts, and activity links to check whether both balances
represent the same money. The comparison is read-only. The merge flow remains
limited to eligible linked accounts. [Pre-release checks](../PRODUCT_REVIEW.md#first-use-and-account-comparison)

### Merge experience

For each candidate, the user sees:

- institution, account name, type, last four digits, current balance, Plaid
  profile label, and connection health;
- a clear choice of which connection to keep;
- the number of transactions that will move;
- the number of overlapping transactions that will be archived;
- the number of missing balance-history days that will be copied;
- receipts that move onto kept transactions and transfer links that cannot stay paired;
- account-linked rules, bills, savings links and alerts that stay with the
  archived account;
- a warning that the other account will stop contributing to net worth and
  stop importing new activity, with a link to prepare an optional backup.

The operation must be one database transaction. The destination account keeps
its identity, settings, current balance, and overlapping transaction edits.
Unique source transactions and their splits move to it. Missing balance dates
are copied without adding same-day balances together. The source account and
overlapping source transactions are soft archived with merge metadata.
If the old bank still has another account, it continues syncing that account.
When the merge retires the final account and the bank does not confirm
disconnection, **Finish disconnecting** remains available after reopening Mintea.

The preview is checked again against the account, the matched transactions,
receipts, tags, and linked settings. Changed details require a new preview even
if the totals match. An unresolved pending bank transaction on the old account
blocks the merge until it posts or has a matching hold on the kept connection.
If the provider removed a hold and it could still post, the source stays
active through the same seven-day wait used by CSV import. Keep an account
with an open bank correction or unrestored allocations so that its bank
activity review remains available. You can merge after resolving the review
and restoring the allocations when the bank returns the earlier figures.
Keep the account with investment holdings, lots, recorded sales, a cash-flow
journal, or balance history the other account does not have. Linked Family
records can also require review before that account can be retired.

Apply `20261221024000` before using the updated merge review. Updating Mintea
is required to confirm a merge after that migration. The portable archive
includes ledger data and settings. Save receipt files separately in Activity.
Migration `20261221038000` adds the bank review and removed-hold checks to
both preview and confirmation.

### Keeping verified balance history

The [merge review](../../supabase/migrations/20261221055000_review_verified_merge_balances.sql)
shows matches and conflicts separately. If the kept account has a balance
with an unknown currency, its owner can opt in to filling that gap. The two
accounts must share a currency and visibility setting. A verified balance
on the retiring account must match the date and amount exactly. A conflicting
investment currency disqualifies that date. The preview shows counts and
up to three recent dates of each kind.

The choice starts unchecked. Leaving it unchecked keeps existing overlaps
untouched. A change during review requires another preview and clears the
choice. Opting in fills only missing currencies, preserving the amounts and
the current balance. This is separate from copying missing dates.

### Merge history and recovery

Open **Show merge history** in Duplicate accounts. A history entry shows the
archived account, the merge date, and the ledger entries and balance dates
still stored under that archive. These counts describe current retained data.
Open the kept account to compare its activity and balance history with a
statement or archive saved before the merge. If the kept account changes
ownership or household, its details become unavailable in this history.

A safe reversal needs the original account settings, the transaction moves and
overlaps, and the earlier values for copied balances, receipts and transfer
links. The existing merge saves the source account, actor, destination and
date. It also admits only matching linked accounts. A future reversible
manual-account merge needs its own reviewed record of changes and a check
for intervening edits, including hidden activity. The recently removed
manual account flow applies only to its own removal receipts.

Migration `20261221039000` adds this read-only history with the existing
financial verification requirements.

### Transaction overlap

The first slice uses an intentionally narrow one-to-one fingerprint:

- posted date;
- amount;
- currency;
- pending state;
- the original bank description with only case and whitespace normalized;
- occurrence number among otherwise identical transactions.

Only Plaid entries with an original bank description and no corrected date or
amount enter overlap matching. Manual and CSV entries move intact. Different
provider IDs may still arrive later as separate activity, so check the kept
connection after its next sync.

### Transfer experience

An unpaired, posted, unsplit transaction may show possible counterparts when:

- the candidate is in a different active account;
- currencies match;
- amounts are exact opposites;
- dates are within seven calendar days.

Candidates are ordered by closest date, then newest activity. The user chooses a
counterpart. Both rows point to each other and are excluded from cash flow.
Either transaction can unlink the pair.

A Plaid removal that breaks a transfer waits for the connection owner's
approval. On the next successful refresh, Mintea removes that entry, unlinks
both sides and flags any surviving entry in **Activity → Needs review**.
That entry can count as income or spending. An exact, eligible repost can
restore the original pair and its exclusion from cash flow. If the entry
returns separately, check it in Activity. [Bank activity reviews](P8-connectivity.md#review-a-bank-correction)

### Safety and authorization

- All merge and transfer mutations run in Postgres functions scoped through
  `current_household_ids()`.
- Source and destination accounts must belong to the same household and agree
  on type, currency, and asset/liability direction.
- Transfer pairs must be symmetric, exact-opposite, cross-account, same-currency
  transactions.
- Split, pending, hidden, removed, or already-paired transactions cannot be
  newly linked.
- The client never receives Plaid access tokens.

### Success measures

- Zero automatic merges.
- No same-day balance double counting after a merge.
- No asymmetric transfer pairs.
- A confirmed merge refreshes accounts, transactions, and charts without a
  reload.
- Users can understand the merge outcome without financial terminology.
- Duplicate-account support incidents and cash-flow correction work decrease.

### Verification

- Pure unit tests cover account candidate detection and false-positive guards.
- Migration review covers authorization, one-to-one overlap, split handling,
  history copying, and symmetric transfer invariants.
- Local database tests blocked a merge after a bank correction or a removed
  hold appeared after the original preview. After the bank reversed a currency
  correction, restoring the split let the merge carry both original allocation
  amounts to the kept account. The removed-hold test also verified that the
  merge preview reopened after the seven-day wait.
- A local database test read a completed merge from the archive, checked the
  kept account’s hidden and archived states, and confirmed that permission
  changes and financial MFA withhold protected details. Presentation tests cover
  the read-only history, available destinations and interrupted access checks.
- The full test suite, TypeScript checks, and web production build pass.
- Browser verification covers desktop and phone widths, light and dark themes,
  empty/loading/error states, preview/cancel/confirm, transfer match/unmatch, and
  keyboard-visible focus states.

### Second vertical slice: CSV export — shipped

Getting your data out is a data-trust guarantee, not a reporting feature: an
app that holds a decade of financial history and offers no way to leave it is
asking for trust it has not earned.

Users can export from Settings → Export:

- active transactions the user can access, for all dates, a preset, or a custom range;
- active accounts the user can access, including hidden accounts, with balances and institutions.

Transaction exports include hidden and pending entries, tags, notes, accounts,
and split allocations. The export pages through the visible records and their
reference data. Before handing off the file, it checks the prepared rows,
category, merchant and tag names, and tag assignments, including on split
allocations. Changed details require a new preview. More than 50,000 records
or a failed page produces an error rather than a partial file. Choose a
shorter custom range for larger ledgers.

Amounts are signed, plain decimals. Sum `Ledger amount` within each `Currency`
to get a total without counting split allocations twice. `Amount` retains the
value of each allocation and `Split of` identifies its original transaction.
`Account ID` distinguishes accounts with the same name. Files include a UTF-8
byte-order mark and prefix formula-like text so spreadsheets open it as text.
The `Linked transfer` column marks a paired row without identifying the
other account. Review both sides and link them manually after importing.
The [import checks](P8-connectivity.md#multi-account-statement-import)
describe what happens when a spreadsheet changes split or ledger fields.

Web downloads the file. iOS and Android open the system share sheet for
saving or sending a copy. Dismissing the sheet does not confirm a save.
Verify the destination before sharing financial data.

For one account's dated balances, open **Balance history → Dated
snapshots → Export balance history CSV**. The export checks every date,
including those below the visible rows. See [Balance history](P2-reports.md#account-balance-history)
for signs, currency and reimport limits.

If you leave the screen, switch browser windows or background the app
during the final check, start the download again. Mintea also rechecks
the reader and access before it releases a CSV or archive. Once the phone
has opened its share sheet, use that sheet to cancel or choose a destination.

### Portable archive

Settings → Export → Portable archive prepares a free, versioned JSON file with
its own preview. The archive covers all dates in the current household and
includes the reader’s Private accounts and Family-visible accounts. CSV filters
apply to CSV files. The preview counts records before download and calls out
that the file contains unencrypted financial data.

Version 2 includes current balances and history, transaction details with split
and tag references, synced goals and their recorded additions, any local goals
and kept scenarios available on this device, saved report views, bill plans and
occurrence overrides, budget settings, category and merchant reference data,
account-specific rules, and readable manual investment positions. Goal totals
also reflect any starting balance and manual corrections; those are outside the
addition journal. Account and transaction IDs link records within the archive.
Money fields encode exact minor units as decimal strings, and position decimals
use integer millionths. The `local_plan.scenarios` list includes all kept
scenarios. `local_plan.scenario` retains the first for older consumers.
The `family_attributions` section identifies the reader and uses numbered
labels for other members within that file. It omits member identifiers,
names, email addresses and private-account assignments.

Version 2 adds owner-only receipt descriptions, types, sizes and dates,
bank correction summaries, explicit notification preferences, account currency
preferences and manual edit flags. It includes private tag caps even if
their tag has been removed. Repeated targets use archive-local identifiers.
A reader’s sharing changes, [savings transfer receipts](P5-goals.md#transfer-receipts)
and [open purchase lots](P7-investments.md#open-purchase-lots) stay owner-only.
Private saved searches include the text the owner entered. If a referenced
filter is unavailable, the archive omits that search’s settings. The preview
discloses that the text may be sensitive. The download checks those records again. A new account grant, changed journal
or withdrawn sharing grant can invalidate a preview.
The file omits storage paths, push tokens, request keys, delivery history
and other members’ contact details. A caption can contain personal data.
Keep exported files private.

Preparation and download both verify current authorization and compare
exported account details, including balances and card limits. Download
also rechecks Family attributions across all included transactions,
including entries without one at preview. If these change, prepare a new
preview. Separate ledger pages can be read at different
times. The archive is not a transactionally consistent database backup.
Preparation stops on a failed read
or more than 100,000 records. Bank connection metadata, sign-in data, receipt
files, removed accounts, and data kept only on another device are outside the
archive. There is no archive import in this slice.

### Third vertical slice: connection health — shipped

A stale balance that looks current is the worst failure this product can have:
every total, chart, budget and goal downstream inherits it silently, and the
user has no way to tell. The data to detect it was already stored on every
Plaid Item — status, error code, error message, consent expiry, last sync — and
none of it was reachable. Settings showed a status badge and a date.

Now each connection states what is wrong in the user's own terms and what to do
about it:

- Plaid error codes are translated into plain language, with the raw message
  from the bank as a fallback so a code we have not seen is never swallowed;
- consent expiry warns two weeks ahead, because a connection can be syncing
  perfectly today and still be days from going dark;
- a connection that reports success but has not produced data for five days is
  called out as out of date, since silence and health look identical otherwise;
- anything fixable by re-authenticating offers Reconnect in place, wired to
  Plaid Link update mode so it repairs the existing Item rather than creating a
  duplicate.

Reconnect is deliberately not offered for mere staleness. The connection
reports healthy, so re-authenticating is unlikely to change anything and would
send the user through Link for nothing.

A banner on the Accounts screen carries the worst problem to where the user
already looks at their money, rather than waiting to be discovered in Settings.

### Balance freshness

An accepted balance response updates all eligible linked accounts and its
dated net worth snapshots in one database transaction. Removed accounts keep
their last recorded history. Unknown accounts, missing balances, and currency
mismatches leave existing balances untouched.

The saved refresh time records a successful real-time balance write. An
older cached response cannot overwrite a newer observation. Cached balances
are held back for 24 hours after a saved real-time refresh. The free release
uses cached balances for Production. The [live balance helper](../PLAID_BALANCE_COSTS.md)
checks the one-hour window and retries transient database failures with the
same provider response.
