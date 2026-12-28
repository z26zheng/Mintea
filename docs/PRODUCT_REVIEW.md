# Product, bug and design review

December 27, 2026 · Baseline [f19c439](https://github.com/z26zheng/Mintea/commit/f19c439) · [Delivery plan](PRODUCT_ROADMAP.md)

## Scope and method

Three reviews covered the ledger and connections, planning and reports, and the first session and native clients. The baseline findings come from routes, queries, migrations, tests and the running web app. The next section records observations after the fixes. Follow the linked packages for implementation details.

The baseline passed both workspace typechecks and 297 tests. A local staging instance ran PostgreSQL 17, PostgREST with the project's 1,000-row limit, all 19 migrations and a local authentication substitute. Six synthetic accounts and 298 entries included a private account, a refund, a pending charge, recurring activity and two people with different access. The two members saw five and six accounts respectively. The empty household saw zero. No live account, bank login or payment was used. This does not verify hosted OAuth, email delivery, bank sync or signed device builds.

## Verification in the development branch

Unless stated otherwise, these results came from synthetic fixtures in a local
development environment. Hosted release checks remain separate.

### Free setup and provider limits

At `fc0be796`, a 390-pixel Chrome session received a simulated pause on
new bank connections. Import and manual entry stayed available. A single
QFX file survived adding a private USD checking account. Choosing that
account returned keyboard focus to **Change account**. Posting still needed
confirmation and a preview. The receipt and Activity both showed $4.50 in,
$12.75 out and a net of −$8.25. The account balance stayed at $241.75.
The revised editor and preview now explain that distinction.

**Switch account** cleared the first household's data before the next login.
The second household's saved goal opened from Overview at 390 pixels.
At 1,110 pixels, Escape returned focus from the layout editor to **Edit
overview** and Tab advanced to **Refresh overview**. The welcome page kept
the demo and account actions visible at 320, 390, 667, 768, 865 and 1,460
pixels. These were browser viewports with fictional data and local Auth.

The same candidate passed 43 ledger and seven account deletion checks
on PostgreSQL and PostgREST. The clean install had 289 migrations. The
populated Family preview upgraded from 22 to 292 records. Competing
sessions tried to spend the final production pilot and live balance
allowances. An interrupted reply kept its reservation. A paused pilot
blocked fresh requests while allowing verified repairs. All provider
calls used simulated responses.

### Website cost and availability

At `0a18f7c0`, the production-style export and both [static hosting
packages](STATIC_HOSTING.md) passed local verification. With two production
publishes and 30 credits held back each month, the [Netlify estimate](STATIC_HOSTING.md#estimate-the-monthly-traffic-budget)
left 240 credits for traffic. Home and its explicitly linked resources
used 11 requests and 983,874 gzip bytes. Including the packaged landing
artwork raised that to 15 requests and 1,344,448 gzip bytes. At the
published rates that allows about 8,029 such page loads, or 2,903 if
those bodies are sent uncompressed. Later navigation, bots and other
requests consume additional credits. These figures estimate file delivery
only. They do not measure visits, active households or hosted performance.

### Where development and production differ

The December 27 [deployment diagnostic](RELEASE.md#inspect-the-deployed-integrations)
checked the public release marker before and after all 20 worker preflights,
including billing, billing notifications and balance checks. The earlier
hosted installation did not report the candidate revision. Hosted
Auth reported email confirmation and Google sign-in enabled. Delivery to
external inboxes and signed native sign-in remain separate tests.

At `a600d760`, the web build, iOS and Android exports and both native
client configuration checks passed. The run covered 5,210 Node tests,
149 Edge Function tests, 77 Python tests and all 21 Expo Doctor checks.
Signed builds and store review remain separate steps.

The development candidate at `a1c1c68e` passed 41 ledger checks and seven
account deletion checks on isolated PostgreSQL 17 and PostgREST. A populated
Family fixture upgraded from 22 to 290 migration records. During a SimpleFIN
save, a second database client paused the service and waited for the first
import to commit. An exact retry returned the existing receipt. An outstanding
review could no longer save, including after reopening. A new review saved
the second posting once.

A [fictional transfer rehearsal](AUTOMATED_SAVINGS.md) dropped a successful
reply and revoked enrollment. The operator recovered the original transfer
and waited for both legs to settle. The test recorded one transfer submission,
one charge against the savings limit and no change to the household ledger.
This exercises the local integration. [Provider access and approval](PRODUCTION_INTEGRATIONS.md)
still need separate evidence.

### Corrections after the first review

In an imported Rocket Money file, two accounts had the same name,
institution and masked number. One was checking and one was savings.
The new review blocks the conflicting source even when a row with missing
details names one of those types. An independent account still imports.

In the credit form, **Other or unknown** survives a brief browser tab
switch. The reader must still choose a supported model to save. Returning
online after an interrupted deletion clears the reconnect message and
keeps the manual check available. A network connection alone cannot
resume device plan saving.

### Session search, device storage and monthly plans

A search for “sign out of another browser” used to select this browser.
Workspace and Settings tests now distinguish the current sign-in from
other devices. Both destinations still open a review.

On the iPhone 17e simulator at `c3cb02c6`, a fictional reader saved a local
goal and monthly scenario. Both survived a restart. Canceling deletion or
changing the device cleanup choice cleared the typed confirmation. The
local server simulated a lost reply. Saving stayed paused across a restart
and pending, malformed and failed status checks. A verified check let the
reader save a new goal. Switching readers exposed neither the first
reader’s goals nor their scenario. The server recorded one simulated
request, four recovery checks, zero repeats and zero real deletions.

The phone keyboard could obscure the first amount after typing a
scenario name. The revised editor advances from the name to income
and keeps adjustments out of the initial form. A component test projects
a six-month surplus of $1,200 on $800 monthly income and $600 spending.
A $25 monthly pay cut, $10 more spending each month and a $90 one-time
expense reduce that to $900. The test checks the closed summary,
invalid dates, saved values, reopening and starting a fresh plan.

### First visit, statements and credit entries

The updated Overview pairs account setup with Budget on a wide display.
At 667 pixels in landscape, both setup choices fit above the bottom tabs.
At 320 pixels and 200% text, **Import statements** previously broke inside
words. Its label, the statement instructions and **Destination account** now
wrap at spaces. Opening the manual form from Import and pressing Escape
returned focus to **Add manual account**. A second Escape focused
**Import statements**. Signing out cleared open forms across three views.

Opening **Add manual account** before selecting a file exposed another
layout issue. At 320 pixels and twice the default text size, “Investment”
and “Credit card” split in the middle. The updated form kept all six
account types readable. Right Arrow moved from Credit card to Loan.
Tab reached the currency control. **Keep editing** restored that control
and preserved the selection and **Only me** privacy setting.

In a fictional credit history, entering 713 on December 24 and 729 on
December 25 for the same bureau and model showed a 16-point increase.
**Add another score** kept that source and started with no score or date.
The separate blank form cleared the source as well. Signing out closed
an unfinished third entry in all three views. The test used manual entries
and did not request a credit report.

The blank form action is now **Add for another bureau or model**.
Component tests cover **Other or unknown**, which prevents saving until a
supported model is selected, preserves the remaining draft fields and keeps
unlike score models out of the selected history. A test also moved the
reporting day past midnight while saving. A manually entered date stays
fixed, while **Today** requires the current reporting date.

In Search, pressing Enter for “alternative to Plaid” focused the bank
coverage guide. **Check SimpleFIN** opened the correct section in Import.
The local server omitted the optional service, so the app offered Retry.
No provider session started.

### Switching accounts and recovering a budget

In a 320-pixel browser, saving the first monthly cap during an outage in
the spending query hid the cap and showed a technical error. After the
fix, the saved $1,750 limit remained visible at 320, 390 and 667 pixels.
Reopening the editor showed $1,750.00. Closing it returned keyboard
focus to **Edit monthly cap**. Spending stayed unavailable until retry.

The public walkthrough reduced the budget amount from $868.32 to
$781.90 and bills from $1,935.98 to $1,920.99. Undo restored each
starting value. At 390 pixels and twice the usual text size, the
recovery and confirmation links stayed separate. Opening recovery
focused the heading.

On a phone, Overview now spells out **Add transaction** instead of
**Add**. In Chrome at 320 and 390 pixels, it remained readable at
default and doubled text size. More kept **Profile & sign out**,
**Alerts** and Search above Bills and Plan. Signing out in a narrow
window cleared the previous reader at all three widths. The second
reader could sign in and out independently.

In **Add manual account** at 320 pixels and double-size text, the
balance picker split “Overdrawn” across two lines. After the fix, the
two choices stacked at 320 and 390 pixels. They fit side by side at
667 pixels. Tab went from **Overdrawn balance** to the amount, then
to **Only me**. Signing out in one view closed both open forms in the
other views and returned all three to sign-in. These checks used a
fictional account in Chrome. No account was added.

In Weekly review, expanding the bill list focused the first newly
visible bill. On the month picker, Left Arrow moved from December
to November without changing the selected month. In Settings, the
tag color changed from Slate through Mint to Blue, and closing the
editor restored focus to Tags.

### Statement files and credit Help

Before the fix, a file with a $500 transfer and a $25 purchase offered
both for import. The importer now lists explicit OFX, QFX and QBO
transfers under **Skipped**. The focused checks cover files containing
only transfers, a mix of credits and debits, and switching between
manual, owned and shared linked destinations. The duplicate review
leaves the bank posting visible.

One bank deposit posted on December 20 with a December 14 authorization.
With a matching statement entry on each date, the original review
suggested hiding the December 20 entry. The database test now requires
no suggestion for either entry and rejects an outdated hide request.
Nine generic memos also stopped producing suggestions, including
**MOBILE CHECK DEPOSIT**. Named deposits and refunds still qualified.

Searching for the exact Help title **Where can I get a free U.S. credit
report?** previously returned no result. That title and **Get a free US
credit report** now find the report guide first. These checks concern
navigation to a public resource. They do not pull a report or a score.

### First-account and bill review

In Chrome at 320 pixels, two checked consent boxes and a selected charge
looked correct but read as unchecked. After the fix, each control reported
its visible state. A $9 posted charge on a $12 monthly schedule showed
$3 less for that charge. The price prompt cleared and the debit appeared
once in December. Closing its editor returned focus to the same payment.

Editing the debit to $9.50 removed it from verified spending and moved
focus to the spending section on return. Reviewing that amount flagged
the mismatch with the confirmed $9 rate. The $12 schedule stayed intact.
On a repeat check, Upcoming and Manage both kept the scheduled $12 and
stopped prompting for a second price review of the verified debit. A
possible match still required a separate decision about the due date.
In Compare prices, selecting the $9 rate preserved a $7.50 offer.
The comparison withheld projected savings until the dates could be
verified.

The fictional Bills screen showed $1,935.98 due across 30 days while
its initial list accounted for only $74.99. The agenda now shows the
June and July groups together. The 320-pixel and desktop tests mark
rent paid, check the July subtotal and undo the change. Both native
and web fixtures exercise the calendar filter and return to all dates.

An April 30 offer with a May 31 promotion cutoff exposed a $10 error.
For a $20 monthly service discounted to $10 before that date, the tests
now distinguish $220 on the 30th from $230 at month-end. The review
requests the missing billing rule before displaying a target. Keyboard
focus returns to the unanswered choice.

The first-bank tests exercise the alternate Plaid profile form and
suppress it during connection recovery. Empty phone ledgers expose
one import control after access is verified. Search tests distinguish
help with a named subscription or credit score from a request history
or a private journal entry. These checks use fixtures. Verify Plaid
profile selection in Sandbox before relying on provider behavior.

In Chrome, a fictional rent payment at 320, 390 and 667 pixels took
July from $1,860.99 to $10.99 and the full window to $85.98. June stayed
at $74.99. Undo returned all three amounts to their starting values.
Switching to July and back kept all four charges in the 30-day total.
The narrowest layout exposed a repeated heading and wrapped controls.

The first-bank test times out a stalled lookup and retries. An old empty
reply cannot override a new saved connection. The Welcome tests return
keyboard focus to Profile or a visible sign-up link after resizing.
A failed mobile provider switch can return to Home without abandoning
a Family invitation. A simulated midnight between clock checks leaves
the credit entry available for date review.

### Current release candidate

At `da9ce506`, a local Chrome check used two fictional households.
**Profile → Switch account** returned to a blank sign-in form. After a
second reader signed in and reloaded, only the second household's activity
was present. **Profile → Sign out** returned to sign-in and stayed signed
out on reload. The test used a local Auth substitute and PostgREST.

At 320 × 568, 390 × 844 and 667 × 375, the sample offered account creation
and sign-in before scrolling through the tasks. Back restored focus to the
chosen link at each width. In the signed-in Overview, a $24.99 purchase and
equal refund remained visible under **Offset by credits**. A $10 purchase
and $15.25 refund showed a $5.25 net credit. The detail rows accounted for
both results.

On December 27, the [FinBank Sandbox check](INSTITUTION_COVERAGE.md#verify-mastercard-testing-access)
observed one mock checking account and seven credits. The [Dwolla check](AUTOMATED_SAVINGS.md#verify-dwolla-sandbox-api-access)
verified an application token and the Sandbox API root. The
[mobile configuration](IOS_ANDROID_PLAN.md#current-state) matched the
public release settings. No customer data, transfers or store uploads
were part of these checks.

On December 27, Google Search Console confirmed ownership of the public
domain. The linked Play account showed **Website verified** and **Trader**
after reload. Google was still reviewing the uploaded documents. The
account could not yet verify phone numbers or create an app. Domain
ownership establishes who controls the site. The [public links](STORE_SUBMISSION.md#public-urls)
and signed builds need separate checks before submission.

On December 27, a local iPhone 17e simulator build at `2d326438` kept
monthly adjustments across restart and cleared the deletion confirmation
when the device-copy choice changed. After the single simulated deletion
request lost its reply, the app kept saving paused through another restart,
a pending status, a malformed response and a failed check. The next valid
status restored saving. A second fictional reader could not see the
original plans. The test removed its local credentials and shut down the
simulator.

On Android API 36 at `e211f9bb`, an ARM64 test build used a local fixture
with a test-only loopback exception. A saved goal and a monthly scenario
survived a cold start and stayed private from a second reader. Changing
the device-copy choice cleared the typed confirmation. After one simulated
deletion lost its reply, the app kept saving paused across a restart and
three inconclusive checks. The fourth check restored the option to save
without restoring either removed item. No real account was deleted.
The test removed its login and shut down the emulator.

At `3715deb3`, an isolated PostgreSQL 17 and PostgREST installation
applied 286 migrations and passed 40 ledger and seven deletion cases.
The populated Family preview upgraded from 22 to 289 migration records.
The service-only credit check returned configuration flags and counts.
Tests denied both anonymous and signed-in users, rejected expired and
simulator-only enrollment, and kept the check separate from report consent.
These tests used fictional identities.

At `d06af960`, the isolated PostgreSQL 17 and PostgREST stack applied
275 migrations and passed 39 ledger cases. A fictional private purchase
had three matching category corrections. A second reader and an
unrelated reader could neither see nor accept the suggestion. A save
waited for a concurrent category rename and then rejected the outdated
choice. A fresh choice saved successfully. Undo restored the original
category. Neither action changed the three corrections. The deployment
tests also rejected altered permissions and a modified check in the
editor. These tests used fictional bank entries.

At `07d7bd8f`, typechecking and 477 focused checks passed across sign-in,
deletion, planning and recovery. The browser harness covered canceling
Google sign-in, restoring focus and ignoring a delayed attempt after
another login. The native deletion tests changed the cleanup choice,
interrupted the final review after removing local copies and dropped a
server reply. Only the affected reader's local plan saves pause after an
unconfirmed device-first attempt. That version kept the pause only until
the app closed. A fresh **Check deletion status** result can release that pause
when it verifies deletion is no longer in progress. A stale response
cannot clear a newer attempt. These tests used simulated providers and
device storage.

The later native client saves a per-reader flag in secure storage before
sending the request. The flag contains no plan or financial information.
Versions without the flag cannot recover an earlier interrupted attempt
after a restart. Simulated cold starts covered an unreadable store,
a different reader and a stale status result. A regression also showed
that a last Family owner could stay paused indefinitely. A fresh status
check now lets that owner save plans again when no deletion is in progress.
The ownership restriction still prevents account deletion. With the new
backend, the check also expires an earlier confirmation that has yet
to start. Once the server has started the request, device saving remains
paused. Earlier clients only read the status and cannot stop a delayed
request from starting later.

In statement tests, a credit with a destination account could affect
income when the file omitted the transfer code. Automatic duplicate
suggestions could also include a masked memo or a transfer with underscores
in the description. The updated checks reject these cases. A competing
pending credit now invalidates an earlier confirmation.

At `074ba64f`, a Release build on an iPhone 17e simulator read $3.49,
$4.75 and $2.25 from a fictional receipt and again from its saved photo.
Both scans completed with the loopback backend unavailable and no upload
during recognition. The first **Save receipt** committed and lost its
reply. The second call reused the request. PostgreSQL contained one
available attachment and one matching image. **Save split** stayed
disabled until the reader approved allocating the $0.83 difference,
then disabled again on withdrawal. Reapproval and an explicit save
recorded $3.77 for Groceries and $7.55 for Uncategorized against the
original $11.32 purchase. Authentication and object storage were local
substitutes. The test left the simulator's radios unchanged.

On the same revision, the Android 16 Pixel 8 ARM64 emulator read the
same three prices with the local API unavailable. The first save lost its
reply. Two upload attempts with the same request left one receipt and
one matching stored image. The approval, withdrawal and reapproval
steps enabled, disabled and enabled **Save split** respectively.
PostgreSQL held the same $3.77 and $7.55 allocations.

At `8a6f080e`, Chrome showed $868.32 left in planned categories.
Assigning the $86.42 purchase to Groceries reduced that to $781.90.
Undo restored $868.32. Changing
monthly savings from $400 to $800 moved the goal estimate from October
31 to August 31. Paying one bill reduced the amount due from $1,935.98
to $1,920.99 and Undo restored it. At phone width the header obscured
the June 8 chart reading after selection. Check the date and $72,694.10
balance together after opening the second page of chart values.

At `ee6a7bd1` in Chrome, the same 320-pixel chart showed June 8 and
$72,694.10 together below the header. **View values** stayed on readings
13–24 of 32. From the landing page, changing the sample budget and
marking a bill paid carried the revised amounts into the corresponding
budget and bill calendar.

At 320, 390 and 667 pixels, **Switch account** cleared the previous
household from all three open views. A new reader saw account setup.
They recorded a private $1,450.25 checking balance and a $7.85 expense.
Recent activity and net cash flow showed the expense once. The manually
recorded balance remained $1,450.25, as explained on both sides of the
save. The deletion review counted one account and zero bank connections.
Its final action was disabled. The sole owner of a Family with other
members instead saw **Manage family**. Neither preview submitted deletion.
Signing out from Profile returned all three views to sign-in with no
visible account names, reader identifiers or amounts.

These browser checks used fictional accounts, local PostgreSQL and
PostgREST, and simulated authentication. At double text size, the
390-pixel sign-in controls split a word and stranded a question mark.
Retest both recovery actions and their focus order after changing the
layout.

On December 26 Chrome opened the older home page instead of the
requested content on **both** production addresses. Direct navigation
to `/help`, `/privacy`, `/delete-account` and `/security/delete-account`
reproduced this while signed out. The local public pages opened the
expected guides, including the link from Privacy to Delete account.
The [hosted check](https://github.com/z26zheng/Mintea/actions/runs/51977580727)
found the same 22 migration records, no Storage objects and no completed
backup visible. These checks provided no evidence of a production upgrade.

The local PostgreSQL and PostgREST rehearsal at `afc62d12` passed
36 ledger and six account deletion cases. The encrypted fictional Family
database moved from 22 to 274 migration records, including the three
historical versions. A clean database has 271 migrations. The rehearsal
also rejected an occupied restore target, a changed migration history
and unsupported Storage content. Production recovery remains unverified.

At `1fa67875`, PostgreSQL 17 and PostgREST passed all 38 local ledger
scenarios. A separate rehearsal blocked IP connections and IP listeners
for the process and its children. The four recovery checks passed with
a fictional encrypted Family copy, including the upgrade from 22 to
277 migration records. The [hosted preflight](https://github.com/z26zheng/Mintea/actions/runs/51993600169)
still found 22 records and no visible completed backup.

The [read-only production check](https://github.com/z26zheng/Mintea/actions/runs/51969637344)
at `cd0f7060` found 22 migrations and no visible completed backup.
The linked role could read the checked schemas, tables and sequences.
The Storage catalogs were empty. Keep the hosted upgrade separate until
the operator has verified backup coverage, a restore and the final writes.

At `3b77f822` in Chrome, **Highest charge** put $120 a year ahead of
$42.50 a month, $12 a month and $3 a week. **Annual cost** ranked them
at $510, $156, $144 and $120. At 320 pixels, a simulated bank startup
failure kept one free statement import action and disclosed the SimpleFIN
fee. Opening Import worked. In the score comparison, changing the later
date from December 24 to December 19 kept December 11 as the starting
date and changed the difference from 13 points down to 8 points down.
The earlier design emphasized individual payments under **Annual cost**
and wrapped each score and date across multiple lines. The revised layout
gives priority to yearly totals and separates the point change from the
dated readings.

At `7c6da51e` all 4,847 Node tests, 69 Python tests and 113 Edge tests
passed. Web, iOS and Android exports passed. The local database passed
35 ledger, 6 deletion and 3 Family checks including the encrypted
22-to-272 rehearsal. At 390 × 202 in Chrome, Tab reached **Show results**
with a blank search. Enter focused **Transaction results**. The next
three purchases stayed readable as focus moved below the date header.
Signing out removed the previous identity and cleared the email field.

In Chrome at 390 pixels, a search for 125 fictional $5 purchases showed a
net of −$250 for 50, −$500 for 100 and −$625 for all 125. **Load more**
moved keyboard focus to purchases 51 and 101 as they appeared. Tab
continued to 102. After sign-out, the form showed no ledger rows, earlier
name or email address.

The mobile Budget summary explained the $276.55 shortfall under a $40
flexible plan, including $216.55 in uncategorized spending. The same
household still had $1,633.45 under a $1,950 cap. In Credit center,
**Older scores** reached a 718 entry dated December 11. The comparison
with 705 on December 24 showed **Down 13 points** at both 320 and 390
pixels. **Done** returned focus to **Compare scores**. These were
manually entered values in a test household.

In the desktop savings example, changing the contribution to $800
gave an August 31 completion date. Back returned to **Compare savings
dates** with the chosen amount and date. Tab moved to **See your accounts**.

In a local browser with two fictional households, switching accounts
cleared all three open views at 320, 390 and 667 pixels. The next login
showed only the second household’s balance and activity. At 200% zoom the
Profile shortcut and both session actions remained accessible. A daily
chart with 92 readings let the keyboard reach the previous day, the first
day and the latest day. The Overview shortcut for a December 29 bill
moved focus to that date in the agenda. A failed sign-in link offered
sign-in and an expired recovery link reached the reset form.

In the browser at 390 pixels, opening the November 24 Juniper Stream
payment and returning restored the expanded subscription and keyboard focus.
A second Experian FICO 8 entry for December 1 showed the saved 717 next
to the proposed 724. **Back to draft** restored 724, the date, bureau
and model, with focus in the score field. Profile offered both account
actions. Signing out returned to an empty form. All data was fictional.

On the Vercel preview of [#167](https://github.com/z26zheng/Mintea/pull/167),
moving the fictional $86.42 Cove Market purchase to Groceries reduced the
remaining budget from $868.32 to $781.90. Lowering the Groceries limit to
$400 left $631.90 overall. Focus returned to **Edit Groceries limit**.
Reopening Budget showed $429.58 of $400 and a colored meter. The $29.58
overage was missing from the text. The new tests check the exact warning
after returning, a zero limit, a limit equal to spending and the
category count on both phones. The signed-in Overview tests cover a
refund, an excluded category and an incomplete report.

The spending comparison explained a $173.56 increase as $203.56 more
in uncategorized spending and $30 less on groceries. Browser Back from
the $86.42 purchase returned focus to **Explain spending change**. Back
from a $102.38 purchase under **Largest expenses** returned to **Ask
Mintea**. These checks exercised remounted controls after a data refresh.

At 390 × 202 pixels, Tab reached **Show results** after leaving an empty
search. Enter moved to the results region and Tab reached the first
purchase. Its date still covered the top of the row. Activity now unpins
the date when the controls, date and full purchase cannot fit together.

At contract `20261226145500`, 35 ledger checks and six deletion checks
passed on a fresh 269-migration cluster. A separate encrypted restore
rehearsal upgraded a fictional Family installation from 22 to 272 records.
A held account update outlasted the original session. Neither a replay nor
a new SimpleFIN preview returned details to the expired session. The
test feed stopped a duplicate $12 purchase after a $10 restaurant hold,
including when the provider removed the hold 167 hours earlier. The same
hold stopped blocking at 168 hours. These were isolated tests.

The earlier candidate at `20261226130500` passed 34 local PostgreSQL and PostgREST
ledger checks and six account-deletion checks. The clean database applied
268 migrations. A separate cluster restored the encrypted 22-record Family
fixture and upgraded it to 271 records. When two clients saved the same
SimpleFIN posting to different accounts, only one save succeeded. The
original request recovered the result after a lost response. A read-only
receipt check waited for the save and returned its original count. The
check withheld the count for another session or a visibility change. A later
preview skipped the same posting after edits and deletion, and held
changed bank details for manual review. A concurrent sharing change
invalidated the original destination. These tests used synthetic bank data.
[Import checks](RELEASE.md#simplefin-operator-checks)

The previous build passed 32 PostgreSQL and PostgREST ledger checks and
six account-deletion checks at contract `20261226102500`. A separate local
cluster restored a fictional encrypted 22-record Family database and upgraded
it to 269 records. The final charge
check returned the saved bill after a lost reply and a duplicate attempt.
It rejected a stale review, another reader and a hidden account on either
bill. Deleting the charge allowed a new review and preserved the old request
as used. A second session could rename the bill and choose the cancellation
date. The database rejected changing it to monthly, scheduling it earlier
or erasing its original cutoff. [Subscription cancellation](roadmap/P4-recurring-bills.md#record-a-cancellation)

Two readers
acting as the same owner undid the same scheduled deposit while another
client retried the original recording. The goal balance fell once. The
recorded count fell from two to one, and the due dates stayed intact.
A Family member could neither read the private decision nor undo it.
A scheduled contribution review checked one recent amount match and rejected an older
goal revision after Undo. A separate database fixture verified that a
matching deposit is still found after 501 older entries. A concierge
request that waited for provider approval to expire left no case behind.
A settled test transfer kept its return check when the owner tried to
remove the goal. The owner could remove it after the last check. The
[release instructions](RELEASE.md#verify-the-published-web-revision)
now include a check for mismatched web deployments on the two public hosts.

The statement review now blocks a pending or currency warning above a
recognizable CSV header before the reader can map that warning as column
names. Web Back and the iOS swipe both offer to keep or discard a previous
draft. An eligible SimpleFIN subscriber can add a first destination after
previewing the currency. Tests use fictional accounts and provider replies.

On Android 16, a Release build at `89ac1b18` read a fictional $11.32
purchase from the file picker. The [three item prices](ANDROID_RECEIPTS.md#verification)
totaled $10.49. The local server refused requests throughout the scan
and received no upload until **Save receipt**. It committed the first
save and withheld the reply. The retry returned the same request and
attachment.

On an iPhone 17e simulator running iOS 27, the Release build at
`077856b5` opened the fictional receipt from Photos. A slow initial
load and six default simulator pictures made the first attempts
unreliable. The successful run selected the paper receipt, then blocked
the test backend during recognition. Vision found $3.49, $4.75 and
$2.25, totaling $10.49. It excluded $0.83 in tax and the $11.32 total.
The first save committed and lost its reply. Retrying the same request
left one receipt and one stored file. The gallery downloaded that file,
and a second scan with the backend blocked returned the same three
prices with no further upload. The split draft was discarded.

This test isolates recognition from the network. During a separate run,
the routine foreground access check fell inside the outage. Mintea hid
the private screen until it could verify access. Both successful scans
started with verified access and an image already on the device.
The test used neither a physical camera nor a store-signed binary.

A native photo test finished validating the main image at 29 seconds.
A stalled preview crossed the original 30-second deadline. The image
remained usable when the separate thumbnail deadline expired. Cancel
during that same interval still discarded the result and cleaned up
the late temporary file.

On desktop in Chrome, returning the fictional $86.42 Cove Market purchase
to Uncategorized restored June budget room from $781.90 to $868.32.
Maple Coffee stayed in Shopping, cash flow stayed at $3,732.90 and net
worth stayed at $76,502.68. The same restore worked at 320, 390 and 667
pixels. A second browser pass in the updated grid verified one, two and
three category columns at those widths. Groceries showed a checkmark and
announced its selected state. Subscriptions kept its over-limit warning.
Restoring the category returned the budget to $868.32 at each width.

A separate two-cluster PostgreSQL rehearsal at `f953bafa` captured the
original migration names and SQL, changed a transaction and added a
private file. The first capture no longer matched. The final one passed
after restore, including the files checked separately from their database
metadata. Missing or damaged files, a revoked grant and a modified archive
each failed their checks. This exercised fictional data only.

An earlier encrypted restore rehearsal on PostgreSQL 17.12 rejected a modified
archive and recovered the 22-version fictional Family database in a new
database on the same isolated cluster. With the fixture’s roles already
present, the restored database preserved shared and private access, then
passed the upgrade to 267 migration records. The test discarded the archive
and encryption key. [Rehearsal instructions](RELEASE.md#family-preview-history)

On December 26 the populated upgrade at `663448b1` applied 257 migrations
through `20261226013500`. Seven accounts, 303 transactions and 2,708
balance observations kept their identifiers and totals between migrations
209 and 257. All 61 local API scenarios and the 29 checks in the
[ledger script](../scripts/test-local-ledger.mjs) passed. The copied CSV
scenario used the existing synthetic sample after its path was corrected.

A PGlite test reproduced the risk of merging a Sandbox account with
one in Production. After the fix, PostgreSQL 17 and PostgREST 16
confirmed that only the connection owner could see the saved
environment. The new reader preserved the old reader’s account
access. Review and confirmation both rejected a mixed pair. The source,
its posted charge and the connection stayed unchanged. A fresh review
with matching environments succeeded. This used fictional connections.

An earlier populated upgrade at `35ef407c` applied all 256
migrations through `20261226011000`. The rehearsal preserved the identifiers
and balances for 7 accounts, 303 transactions and 2,708 dated observations
between migrations 209 and 256. All 61 API scenarios and the PostgreSQL
and PostgREST ledger checks passed. Authentication, storage and providers
used local substitutes.

- The first rehearsal caught a missing restrictive MFA policy on the
  private final-charge receipts. The table already denied direct API
  access. The corrected run verified the policy and rejected a stale
  cancellation. An interrupted receipt insert rolled back the bill.
  Replaying a completed request recovered the original charge.
- The [Sandbox savings queue](AUTOMATED_SAVINGS.md) returned 125 cases
  in pages of 50, 50 and 25. The old API still returned its first 50.
  A change that preserved the count invalidated the original cursor.
  Only the service role could read the queue.
- A historical CSV test needed the account visibility returned by the
  current review. With that input, the test exercised the same assertions.

An earlier run passed 27 ledger checks. A linked card’s Wallet payment and refund each matched a later
bank posting. Two sessions confirmed the same extra entry. One hide
succeeded and both sessions could check the same Undo result. Changing
sharing while a confirmation or Undo waited for the account lock
blocked the stale request. The purchase-only API returned no credit
rows to an older client.

At `c5b637fd`, WebKit at 320 pixels showed the original transaction and
clearing dates from a fictional Apple Card statement. A reversed sign
failed locally. Only explicit approval added three private rows. The
balance stayed unchanged and a repeated file added nothing. In Credit
center, an older time-zone response could not replace the verified day.
The draft survived the tab return without changing saved history.
Bank recovery checks covered the owner and a Family member at 320 and
390 pixels. A simulated SimpleFIN account rename on another client
stopped the import until the owner reviewed it again.

At `1448b110`, local Release builds on the iPhone simulator and Android
API 36 emulator switched between two fictional households. The second
household survived a cold restart. After sign-out both apps restarted
at sign-in. The generated app labels read **Mintea**.

The same fictional receipt opened through Photos on iOS and the file
picker on Android. Both readers found $3.49, $4.75 and $2.25, leaving
$0.83 on the $11.32 purchase. The local fixture stored the receipt
metadata, then returned an HTTP 503. Retrying kept one active attachment
and the original amount. All three items appeared in each unsaved split
draft. Eleven Android image and PDF tests also passed in a test host
without Internet permission. [Details](ANDROID_RECEIPTS.md)

At `1448b110`, eleven local WebKit journeys covered the main profile
entry, Overview, small-phone statement import, localized amounts, transfer
receipts, bill workflows and a simulated second bank connection. Both manual
and linked statement imports posted one approved line and left the
balance unchanged. Profile returned to the right person across tabs.

- A delayed SimpleFIN destination save previously lost the reviewed
  statement when the new account appeared in a background refresh. The
  revised flow checked the saved account once and kept the review open.
  Another client’s rename still required a new review. Leaving the
  browser window cleared the bank preview.
- A lost transfer receipt reply triggered a read-only check. The ledger,
  goals and balances stayed unchanged. Staff recovered a delayed case
  action using a fresh queue check and the original request ID.

The Apple Card file review addressed two risks in generic mapping.
A positive purchase could look like income and an optional purchaser
column had no role in duplicate matching. The dedicated file review
now checks signs and discards that column before preparing rows. Tests
cover a private card becoming shared and a repeated request against
manual and linked destinations.

Two regression cases failed before the fixes. A seven-column CAD file
now stays in the generic CSV mapper. A linked purchase posted one day
after its clearing date is now offered for review. One posting accounts
for one occurrence, even when the file repeats the amount. The local
PostgREST test recovered a lost reply with only the intended refund
and payment added to the private card. [Supported exports](roadmap/P8-connectivity.md#apple-card-monthly-csv)

At `0d071aef`, 32 local WebKit checks covered the public home, help,
privacy and deletion pages in both personal and publisher builds. We
checked 320, 390 and 1,440-pixel widths and loaded the pages at 390
pixels with JavaScript disabled. The publisher build showed its configured
name and one support link on each page. The personal build kept the
product name and public links without publisher details.

In the compact menu, Escape returned focus to **Menu**. Choosing a
section moved focus to that section. After a provider confirmation
near midnight in Kiritimati, a fresh read returned the chosen local
date and one new revision. The tracked bill stayed unchanged.

At `594b6e55`, the December 25 PostgreSQL 17 and PostgREST rehearsal
upgraded from 19 historical migrations to 251 and reached contract
`20261225213500`. The populated fixture retained seven accounts, 303
transactions and 2,708 balance observations across the final upgrades.
All 61 API scenarios and 25 ledger checks passed. The release probe
rejected 11 changes to Activity search, 26 to statement imports, 86 to
purchase move recovery and 27 to concierge and savings consent checks.
The first bank check expected a redirect from a legacy iOS build. With
that expectation corrected, all 21 authenticated checks passed against
a simulated provider. Only an opted-in iOS build with a matching return
address received a redirect.

- The owner recorded an accepted offer using either side of midnight UTC
  in Los Angeles and Kiritimati. A Family member and an unrelated reader
  could neither read nor resolve it. After a lost response, the legacy
  and current clients recovered one receipt and the tracked schedule
  stayed unchanged.

- Two sessions chose a destination from the same list. One received a
  review and the other had to refresh. A delayed choice left the winner
  intact. A lost reply could be checked without moving the entry again.
- SimpleFIN compared the selected lines with posted activity in the
  reader’s other accounts. The API checks covered repeated charges,
  individual account counts and other readers’ access.
- A savings review and a funding verification each expired while the
  database was waiting for a row. Neither created a schedule or event.
  A fresh review worked and an exact retry returned the same receipt.

At `dc774ba7`, WebKit found both composed and decomposed accents in
the signed-in household. A saved search retained literal punctuation
after reopening and excluded wildcard lookalikes.

Local WebKit checks at `d5f3ddea` used the 249-migration schema.

- At 320 and 390 pixels, four Overview controls fit in one row with
  44-pixel targets. At 390 pixels the single **Bills** shortcut opened
  **Due soon** directly. **Close** on desktop and browser Back on a narrow
  dark display restored focus to the selected account.
- A lost move reply recovered the purchase under its intended account
  after one write. In a separate case, renaming the destination disabled
  retry, and checking the move retired the original request. The server
  rejected its delayed arrival.
- Banks checked SimpleFIN access without requesting a preview or making
  an import. CAD setup started with no account type and an empty opening
  balance. Canceling discarded the preview without a write. A separate
  destination rename required fresh review. Explicit confirmation
  imported one charge and left the original entry and balance unchanged.
- A detected renewal counted in its posting month and was removed
  without a ledger or provider change. Two eligible debits remained
  reviewable without recording a match. The first differing-price case
  timed out waiting for **Posted subscription spending**. A fresh,
  independent rerun matched only the exact renewal and removed it
  without a ledger or provider change.
- Canceling a held sign-in cleared the password and restored focus.
  Another held request timed out after 20 seconds. A replacement sign-in
  completed before the old reply. In two tabs, only the fresh login
  submitted after release of the lock.
- At 844 × 390 with 100% and 200% text, both transaction pickers reached
  the last result, restored focus and left the ledger unchanged until
  **Record**. Free U.S. credit report help opened from Search and while
  signed out.

Local Release builds at `f643d794` passed cancellation, switching between
fictional households, sign-out and cold restarts on the iOS simulator
and Android API 36 emulator. Eleven Android receipt instrumentation tests
passed in a host without Internet permission. Five covered image
recognition and recovery, and six covered PDF previews. In a separate
Android flow, an explicit retry after a simulated HTTP 503 retained one
active receipt using a local storage metadata adapter. The automation
continued from the split draft and verified three item prices, $3.49,
$4.75 and $2.25. The split was left unsaved.
[Mobile verification](IOS_ANDROID_PLAN.md#current-state)

The local runs used fictional records and simulated providers. Hosted
rollout, live bank and service checks, physical devices and store signing
remain open.

**Hosted release is pending.** The read-only preflight at `66c08360`
verified the 22 migration records, historical Family definitions and
permissions, dry run and gateway configuration. The public release RPC
still returned HTTP 404 with PostgREST code `PGRST202`. The original
project needs a private recovery check before its first upgrade.
A previous check at `58b5574c` also found four missing Edge routes
and eleven routes without the required release revision.
[Hosted checks](RELEASE.md#rehearsal-and-verification)

#### December 26 release and recovery checks

- [Main CI at `0a375aa7`](https://github.com/z26zheng/Mintea/actions/runs/51899574924)
  passed 4,501 Node tests, 51 Python tests, 111 Edge Function tests,
  21 Expo checks, the web build and both native JavaScript exports.
  A missing dependency in the CSV
  test fixture had stopped the previous run before the hosted checks.
- [The production job](https://github.com/z26zheng/Mintea/actions/runs/51899574924/job/160467023874)
  completed read-only preflight. GitHub skipped web deployment. Vercel
  reported a deployment limit. The home page, Help, privacy, account
  deletion and three return paths served the same previous HTML as before
  the merge. Verify Vercel can publish the target revision before upgrading.
- On `16911846`, Android API 36 passed all 11 receipt instrumentation
  checks. The iOS 27 simulator took 29 seconds to prepare the selected
  image, including the tap, on a busy host. Xcode reported one receipt
  test passed. The wrapper expected a different success message and
  stopped before the final database count. Both app runs used the same
  request for a retry after a simulated lost response, received the
  existing attachment and showed all three prices in the draft. Android
  and a separate loopback database replay verified one active attachment
  on the original $11.32 purchase. These runs predate the picker updates.
- A partially migrated backend can have a deployment table without a
  published revision. A simulated interrupted upgrade now stops on
  preflight until the owner approves the current revision. The deployment
  also stops if main moves during either worker drain.
- Two identically named test checking accounts appeared as the same
  choice. Tests check that distinct sources remain usable and a changed
  source name invalidates the preview. An expired SimpleFIN setup now
  leads to instructions to check access with the provider.
- The hosted email settings still showed the default templates and
  custom SMTP switched off. The real Auth SDK with a simulated server
  returned a restricted-delivery error. Sign-up, resend and password
  recovery now point to Help and discard the rejected request.
- The store build checker inspected 13 packaged privacy manifests in the
  local iOS Release simulator build at `92cde55d`. App Store privacy
  answers, required reasons and third-party SDK signatures still need the
  [signed build review](STORE_BUILDS.md). Android submission now checks
  that the deployed bank worker recognizes the same package as the AAB.

#### December 26 browser and sign-in checks

- The Vercel preview at `92cde55d` opened the sample household. Categorizing
  the $86.42 Cove Market purchase raised Groceries to $429.58 and left
  spending at $2,763.10. Reset, exit, Help and account deletion instructions
  were reachable. Settings regression tests verify an explicit Profile
  visit focuses the account once. Returning from a subpage keeps the
  existing panel position on web, iOS and Android.
- A tester could review a local credit simulation and then have test
  access changed before submission. The worker now rejects a different
  mode before loading a provider. A fresh review is required to send a
  verification text. Signed-out Help offers direct links to each bureau
  for disputes, freezes and fraud alerts without requiring a Mintea login.

- Native auth tests reproduced a device locking after the SDK read a login.
  The household now stays covered until secure storage can verify that
  login. If the warning store is unavailable and the credential is absent,
  the next login can start normally. A delayed empty read cannot remove
  the next reader’s sign-out warning. The tests also covered an interrupted
  account switch, a failed forget and a password reset.
- A signed-out visitor could follow the public deletion link, reload
  sign-in, then land on Overview. The browser now keeps the review route
  in that tab for a matching sign-in. Tests rejected stale attempts and
  unrelated logins. The user still confirms deletion separately.
- Simulated Plaid outages on reconnect offered free statement import as
  a secondary action. An unsupported bank offered import first. Tests
  checked a stale destination, changed account access and navigation
  away from the originating account. Provider coverage still needs a
  check with the approved test tenant.

- WebKit at `fe9c4e46` checked 21 sizes twice, at standard and double
  text size. All 42 layouts kept the tested text, controls and chart
  within their containers. The short landscape tests also checked the
  whole **Try the demo** button before scrolling. Stored preferences,
  keyboard navigation, demo entry and browser Back used local routes.
- At `406ca907`, the compact Overview identified the Activity queue
  beside Weekly review at 667 × 375. At 320 × 503 the first purchase
  and its amount remained visible. Closing Weekly review restored
  focus. At 320 pixels in dark mode, signed-out Help separated scores,
  reports, bureau protections, card charges and bill request status.
  It left the search phrase out of the URL. Signed-in Search opened
  the corresponding guide, bureau resources or private history.
- At `fe9c4e46`, the accepted offer compared a $120 quarterly schedule
  ($480 for the year) with three $20 monthly charges, nine $40 charges
  and a $10 setup fee ($430). The comparison required a first charge
  date and left the saved schedule intact. A separate cancellation
  committed once and lost its response. A scoped read recovered the
  date, and a full reload kept it without another write.
- The WebKit account tests at `50328e80` used simulated sign-in and
  local PostgreSQL. They covered the original browser, a different
  browser, a replacement email, password recovery, account switching,
  a failed Google return and six account email templates. The same
  browser build checked masked SimpleFIN matches and adding another
  destination in the same currency without reading the provider again.
- The corrected [local Auth check](../scripts/test-local-auth.mjs)
  at `a39557c8` ran against GoTrue 2.200.0 and four disposable local
  databases. Recovery, sign-out isolation, authenticator enrollment,
  both email-change confirmation orders and signup resend passed.
  The capture service received 13 fictional messages. Hosted delivery,
  Google sign-in and actual bank authorization remain separate checks.

#### Earlier checkpoints

At `df6515c3`, the earlier rehearsal reached the same contract after
248 migrations. All 61 API scenarios passed, and the earlier review
recorded 23 passing ledger checks. The release probe rejected 74 changes
to move recovery and 10 to concierge and savings consent checks.

At `49751662`, the populated PostgreSQL 17 and PostgREST rehearsal reached
contract `20261225164000` after 244 migrations. It retained seven accounts,
303 transactions and 2,708 observations. All 61 API scenarios and 17 local
ledger checks passed. The release gate rejected 37 changes to private bill
payment checks, 46 to purchase move recovery, 26 to the statement contract
and 58 to balance coverage. Both workspace typechecks and 282 focused Node
tests, including billing and release checks, passed before the final merge
into this checkpoint.

The ledger integration rejected stale and refreshed confirmation attempts
with `40001` when a second eligible debit posted after preview. After that
debit became ineligible, the owner confirmed the remaining renewal and
replayed the same request. The receipt stayed private and the ledger and
balance stayed unchanged during confirmation and replay. WebKit confirmed
one renewal in its posting month, then removed the match. The ledger and
provider state stayed unchanged. [Payment matching](roadmap/P4-recurring-bills.md#confirm-a-posted-payment)

### Earlier December 25 candidate checks

The populated PostgreSQL 17 upgrade at `d986bac6` passed through 243
migrations and reached contract `20261225161000`. It retained seven accounts,
303 transactions and 2,708 observations. All 61 local API scenarios passed.
The balance export matched 1,002 observations across the API page boundary.
The release checks rejected 58 changes to balance coverage, 44 to the
interrupted move controls and 26 to the statement contract.

In WebKit at `cfe50714`, adding an unrelated account left an unconfirmed
purchase move locked. Renaming the destination disabled retry. Checking
the move restored the original account, and the server rejected a delayed
copy of that request. The first database rehearsal caught a missing
restrictive policy on the recovery table. The corrected upgrade passed
the multifactor checks, including rejection of a weakened policy.

Before the upgrade, five postings could flag all seven QFX charges as
possible matches. The same fixture now leaves the two unmatched charges
new in OFX, QFX and CAMT. The focused database tests covered these files
in both orders. An unsaved pre-upgrade approval required a new preview
and wrote nothing. A saved receipt replayed and continued without
inserting the same charge twice.

In a second case, two same-day purchases had the same amount. A manual
statement listed an unfamiliar merchant that day and one of the two
payees the next day. Using the first posting for the unfamiliar merchant
could incorrectly offer to import the second row. The matcher now chooses
an equally strong alternative. In WebKit at `e097c099`, both rows started
unchecked as possible matches. Selecting and clearing a row left the
ledger and balance unchanged. The database tests also checked a group of
512 postings and protected stronger same-day evidence from reassignment.

Three more WebKit checks on that revision covered repeated purchases,
destinations and retrying the import in a different format. A QFX
file contained two identical Café purchases and a misleading encoding
comment. One nearby posting left one possible match and one new purchase.
Confirming the new purchase posted it once. Importing the QBO copy added
nothing and left the balance unchanged. A separate check switched from
a Canadian dollar card statement to a U.S. dollar card statement
and required fresh confirmation of the destination.

All 16 local ledger checks passed at `d986bac6`. The earlier full run at
`90888765` passed 4,104 Node, 39 Python and 100 Deno tests, both workspace
typechecks, the web build, 21 Expo Doctor checks and both native exports.

At `aea1251c`, both workspaces passed type checking and the web build
passed alongside 4,078 Node, 39 Python and 99 Deno tests.

At `e4399399`, 43 local bank checks and ten WebKit scenarios covered
pending setup, sign-in recovery, transaction-only updates, delayed balance
responses, SimpleFIN review and account switching. A cached balance reply
issued before the bank denied access could previously clear the new
warning. The fix keeps the warning until a later eligible response and
leaves an independent paid refresh intact. Family sees a general warning.

At `4bb77f0b`, the bank checks expanded to 47, including delayed setup
and balance replies after a change in access. A late setup response
cannot create accounts after a newer denial. Repairing balance access
invalidates replies to requests made before the repair. All 100 Deno
tests passed on that revision.

The earlier December 25 read-only check
against `d986bac6` returned HTTP 404 for the release RPC and four Edge
routes. Eleven routes responded without the required release revision.
The public domain served HTML on all five checked routes but the four
public information pages lacked their canonical links and publisher
contact. [Hosted checks](RELEASE.md#rehearsal-and-verification)

The earlier rehearsal at `76e12f62` covers CAMT.053 imports, [Overview and bank recovery](https://github.com/z26zheng/Mintea/pull/122), [Activity word search](https://github.com/z26zheng/Mintea/pull/121), [Family and phone changes](https://github.com/z26zheng/Mintea/pull/120), [bank returns](https://github.com/z26zheng/Mintea/pull/119) and [reviewed bank statements](https://github.com/z26zheng/Mintea/pull/118). Results below apply to the revisions tested at the time.

| Area | Evidence or implementation | Pending |
|---|---|---|
| Schema and Edge | At `76e12f62`, the populated PostgreSQL 17 rehearsal advanced through 19, 209 and 234 migrations, ending at contract `20261225080000`. The last upgrade retained seven accounts, 303 transactions, 2,708 balance observations and the sum of balances. All 61 local API scenarios passed. The release checks rejected 101 altered database configurations, including ten changes to the Activity word matcher. Ten authenticated bank callback checks used a simulated provider. | Verify the hosted database contract, worker revision, authentication redirects and public routes against the exact release. [Release checks](RELEASE.md) |
| Saved bank authorization | A published installation pauses four workers before the authorization fence. A populated installation without a published revision pauses all eleven original workers, including on retry. The migration holds open legacy receipts for reconciliation. The app supports scoped status, preview and confirmation before a separate refresh imports accounts and activity. | Verify the hosted drain on retry, regional responses, operator reconciliation, Sandbox and signed-device flows. [Authorization checks](RELEASE.md#saved-bank-authorization-checks) |
| Connectivity | Local SimpleFIN checks covered owner scope, encrypted access, concurrent previews, sanitized output, pending omissions, zero ledger writes and forgetting saved access. The readiness checks rejected 12 altered cases each for SimpleFIN and credit review dates, plus 20 for statement imports. | Verify SimpleFIN setup and preview with approved test access. Exercise CSV, OFX, QFX, QBO and CAMT.053 on web and signed devices, including wrong destinations and a dropped import reply. [Connectivity checks](roadmap/P8-connectivity.md#review-a-bank-statement) |
| Sign-in and first use | Every main tab on a phone and the desktop sidebar lead to Profile. The signed-in email appears above both exits. The candidate also adds compact web signup and exact-link focus recovery on Welcome. [Exits and recovery](#exits-and-recovery-december-23) · [First use](#first-use-and-account-comparison) | Verify configured provider returns, physical device interaction and the exact hosted release. |
| Account overlap | An owner-selected manual and linked pair can show possible overlap from recent posted purchases. The check reads activity without changing either account. [Comparison limits](roadmap/P0-data-trust.md#compare-a-manual-and-linked-account) | Verify paired reads and access changes on a configured release client. |
| Bills | Private payment confirmation and removal, self-service guidance and private request tracking are implemented. Subscription history groups verified posted payments by month and currency. | Repeat the changed price, cancellation and ambiguous payment checks on the release environment. Advisory concierge intake remains disabled. [Bills roadmap](roadmap/P4-recurring-bills.md#posted-subscription-spending) |
| Credit and savings | Manual scores show age and source, bureau review dates require confirmation and their export includes both. Private goal contributions support reviewed Undo with the journal retained. Fictional report and transfer flows have restricted test paths. | Verify external Sandbox access and cleanup when available. Live bureau access and automated transfers require separate approvals and provider arrangements. [Credit center](CREDIT_CENTER.md) · [Goals roadmap](roadmap/P5-goals.md) |
| Investments | Two eligible accounts can show side-by-side time-weighted returns over the same completed dates and currency, with reviewed account evidence. | Verify missing balances and cash flows, concurrent edits and access changes. External pricing, trade and benchmark feeds remain pending. [Investments roadmap](roadmap/P7-investments.md#compare-account-returns) |
| Receipt scanning | At `1448b110`, eleven Android instrumentation tests passed on an API 36 emulator in a host without Internet permission. Five covered picture recognition and recovery. Six covered PDF rendering, cleanup, cross-reference validation and retry. On both platforms an interrupted receipt save recovered one attachment and three item prices. | Physical capture, assistive technology, file destinations and store-signed runs remain unverified. [Android receipts](ANDROID_RECEIPTS.md) · [Mobile plan](IOS_ANDROID_PLAN.md) |
| Public web, store and account deletion | Help, Privacy and the deletion request path are implemented. The company section appears when publisher name and support email are configured. The client and outbound email support an approved site origin. | Verify the domain, redirects, mail links, public URLs and publisher contact after deployment. Complete signing, listing declarations and review access using synthetic records. [Store submission](STORE_SUBMISSION.md) · [Store builds](STORE_BUILDS.md) |

### First-use and account comparison

WebKit at `4d886f80` verified the development candidate at 320 pixels with
enlarged text, in a dark phone layout and on desktop. Browser Back restored
focus to the initiating Welcome link after a remount. The narrow form kept
the entered email and the control order as the viewport shortened. The
fixtures also check reduced motion and guard unrelated history entries.
Repeat with a screen reader and an actual phone keyboard on the signed build. [Form tests](../tests/nativeFirstRun.test.mjs) · [Welcome tests](../tests/demoRoutes.test.mjs)

On the same build with a disposable PostgREST ledger, both account pickers
returned focus, three fictional purchases matched and the two activity links
opened the right accounts. A second household member’s private activity
stayed hidden. Expiring consent during the joint read suppressed the result.
An account with 501 transactions kept both links and produced no inference.
The browser made no ledger writes. Recheck on a configured release client. [Matching tests](../tests/manualPlaidComparison.test.mjs) · [Presentation tests](../tests/manualPlaidComparisonPresentation.test.mjs)

### Recovering savings changes, December 25

The populated upgrades at `0e839bb4` and `74314a17` passed 61 API cases
each and kept seven accounts, 303 transactions and 2,708 balance readings.
The database refused to erase a due date through a plan edit. Replaying
the same contribution added it once. The release checks rejected 16 altered
plan configurations and 21 altered private goal configurations.

The second upgrade verified goal creation, lost-response replay, removal
and rejection of invalid reader, household, assurance and revision values.
At `fb144789`, WebKit lost the reply to a committed create and recovered
one private goal. The reader skipped one date and recorded the next once.
A second household member could not see that goal. Pending editor requests
survive a data refresh within the same login. A reload clears the local
request. Check the goal list again before creating a replacement.

[Goal behavior](roadmap/P5-goals.md) · [Test transfer limits](AUTOMATED_SAVINGS.md)

### Daily use on small screens, December 25

At `c11a97ce`, a 320 × 480 WebKit viewport with 200% text left 375 pixels
for the account form. Before the change the title occupied 528 pixels
vertically. Close and Save stayed reachable at 320, 390 and 768 pixels.
An iOS Release simulator at `aea1251c` canceled sign-out, switched to a
second fictional household and kept only the new session across restart.
After sign-out, a cold start showed sign-in without either balance.
On the same revision, an Android 36 emulator passed Back and Cancel from
the exit prompts, switched accounts and cold-started with the second
balance. Signing out from Activity stayed signed out after restart.

At `b115ec40` a WebKit test opened a purchase from Overview with two
same-named checking accounts in the household. **View account** opened
the correct account by ID. Browser Back and Escape restored focus to
the account action at 320, 390 and 1,170 pixels. At 320 pixels with
200% text, the action measured 222 × 45 pixels. Unsaved description
changes disabled the action and left the original entry intact.

A delayed transaction read exposed a return-focus failure at `8ac1fcbe`.
With the same 1.28-second delay at `c70e6e5a`, **View account** regained
keyboard focus when the purchase returned. The three screen widths and
large-text editor check passed again. A move with an unconfirmed result
keeps the account shortcut unavailable until the saved entry is verified.

A simulated web tab switch in Credit center hid the private fields, read
the journal again and restored the unfinished score. An unfinished date
required confirmation again. Cancel and page reload cleared drafts.
Deleting the last score returned focus to **What to record**. Lost save
and removal replies needed only a read to confirm the result. Check
browser background suspension and the device lock on release clients.

With no matching euro credit card, the statement picker offered manual
setup. After a Canadian dollar OFX selection, changing to a U.S. dollar
QBO file required a fresh confirmation. The preview made no writes.
Confirmation recorded one $12.75 charge on the chosen card and left all
balances unchanged.

At `ea6c47bd`, WebKit started in an empty USD household with a CAD
credit card statement. At 390 × 844 the name, opening balance, visibility
and **Add account** all fit. At 320 × 568 with 200% text the expanded
choices reflowed. Escape returned focus to **Review type and currency**.
Canceling preserved the selected file. An incompatible choice blocked
saving. **Use statement details** kept the name and balance and focused
**Add account**. Saving created one private CAD card. Only after a
separate destination selection and confirmation did the $12.75 purchase
appear. The recorded card balance stayed at zero.

Local WebKit at `0781a0d5` used fictional data after applying
240 migrations through contract `20261225134000`. At 320 and 390 pixels
with 200% text, Profile, Search, Settings and Help stayed readable and
reachable in More. Add and Edit kept whole words and reachable 44-pixel
controls. Each form showed the full date beside its calendar button.
Escape returned focus to the button. The checks selected Transfer and
opened Actions by keyboard, returned from Help to More, and reached
Record and Save with unsaved drafts.

Overview checks covered 12 widths from 320 to 1,440 pixels, including both
sides of the sidebar transition at 1,059 and 1,060. At 1,240 and 1,260 pixels,
Net worth and Cash flow stacked independently of Recent activity and
Upcoming bills. The measured gap was 21 pixels for each pair. The checks
also covered revealing hidden details, restoring the default layout, dark
mode and a custom layout. The privacy view hid ledger text. The sparse
layout passed after card measurements were batched into the next animation
frame to resolve a browser resize observer warning. At 1,260 pixels,
changing the root font from 16 to 32, 16, 24 and 16 pixels kept keyboard
focus on the original **View report** button. Earlier reflow had replaced
the focused button and left focus on the document.

At 390 pixels with default text, Add, Weekly review, privacy and Tools
shared one row. At 320 pixels with 200% text, Tools described the hidden
Weekly review action. Enter opened Tools and Escape returned focus to its
button. A purchase needing review took the direct slot. After a CAD report,
Weekly review opened Reports for the selected latest seven days in USD.

The 768-pixel tablet rail kept Search and Profile fixed at 100%, 150%
and 200% text. Checks also covered keyboard paging at 900 × 344 with 200%
text, modal focus return, canceling a Profile confirmation and phone
landscape. Both exits were reachable from Profile when opened from
Overview, Accounts, Activity or Budget at 320, 390, 660, 768 and 1,260
pixels. More was checked at 320, 390 and 660, and Bills, Plan, Alerts and
Reports at 320. Repeated Profile visits preserved the Activity query
through both the visible return control and browser Back.

The current candidate has local iOS simulator and Android emulator evidence.
Production, physical devices and assistive technology checks remain open.
[Current candidate](#current-release-candidate)

At `ce943aac`, an Overview with posted activity and no review queue
fit Add, Weekly review, privacy and Tools in one row at 390 pixels. At
320 pixels and 200% text, Tools opened Weekly review and Escape restored
focus. A queued purchase took the direct slot. In a desktop and phone
month with spending only, net cash flow was −$38.49 from two entries.

A WebKit session opened a prior CAD report, then followed **Open latest
7 days in Reports** from the USD weekly review. The request used the
latest seven dates and USD. The drilldown showed the single $11.25
purchase, excluding both prior purchases. The other five WebKit scenarios
covered Activity, Bills, tablet navigation, balances and private export.
Both workspace type checks and 513 focused tests passed.

At `bcf4b632`, four WebKit scenarios covered Activity, Bills, tablet
navigation and balances. At 320 pixels and 200% text, **Transactions**
fit on one line and the full Search hint was readable. Keyboard checks
covered Actions, returning from Import, selection and reduced motion.
A short ledger ended at its last row. A longer one showed all 50 entries
on the first page and six more on the next, with the oldest entry once.

At the same narrow width, the Bills summary started 78 pixels earlier
at normal text size. At double size, each tested action had at least a
44-pixel target with no horizontal overflow. The tablet sidebar kept
Search and Profile available as links scrolled, including with a
32-pixel root font. Both workspace type checks and 319 focused tests
passed after integration at `c5a02bb5`.

Nine local WebKit scenarios at `9515e72b` used fictional households.
The first balance previously extended three pixels under the bottom
tabs at 660 × 340. With the extra caption removed, the last line of
the amount ended at 236, above the navigation at 275. It also fit at
200% text size. A negative €1,234,567.89 balance kept its sign, currency
and cents across two lines at 320 pixels. Browser checks covered the two
themes, the 320-pixel sign-in form, partial chart coverage, scrolling,
cash flow and the report reached from that card.

In that earlier run, a second window hid the first household on account
switch. Cancel, Back, sign-out and reload preserved the expected session.
Budget checks kept a draft on Cancel and removed a confirmed cap only from
the reviewed month.

An empty schedule showed **No bills tracked yet**. An annual plan due
outside the next 30 days showed **No upcoming payments found** instead.
Component checks also withheld earlier figures and empty states through
a household change, a new reporting day, refresh and offline reads.

The web runs do not establish native text scaling, screen reader output
or signed-device behavior. Repeat the same paths after store signing.

### Finishing an interrupted bank authorization, December 25

At `1fa200ca`, the populated PostgreSQL 17 rehearsal advanced through
19, 209, 234 and 235 migrations. The last step preserved seven accounts,
303 transactions and 2,708 observations. All 61 local API scenarios,
15 authenticated callback checks and 83 Deno tests passed. The release
checks rejected 48 changes to the bank authorization contract. A
non-UTC database timestamp first caused a failed review. The corrected
worker accepted the original timestamp and displayed the household time.

A legacy grant stayed on hold. Only the original login could finish a
recent grant. Rechecking after a lost reply found a single saved
connection without another provider exchange. Four WebKit cases covered
the interrupted return, a saved authorization and alternate ways to
import. Cancel left the ledger untouched. Returning to the page required
a fresh check. **Refresh banks** was a separate action.

Both workspace type checks, all 3,873 Node tests, 33 Python tests and
21 Expo Doctor checks passed at the same revision. The web, iOS and
Android exports passed the client checks. After the private bill and
store page changes were integrated, both type checks and 296 focused
tests passed. The provider and worker rollout were simulated. Hosted recovery,
regional worker availability and reconciliation still need verification.
[Release procedure](RELEASE.md#saved-bank-authorization-checks)

### Interrupted bank sign-in and alternate imports, December 25

In three local WebKit scenarios at `16302c76`, a reader found the
statement option before starting Plaid. A lost exchange reply led to
**Check bank connections**. A review allowed one attempt for another
bank. The earlier connection appeared later in the saved list. An expired
return opened Import with no account selected. A Family member could see
that a shared account had stopped updating without seeing its owner’s
bank actions. Searching Help for “bank connection interrupted” now leads
to the review steps.

Both workspace type checks, 234 focused Node tests and 72 Deno tests
passed. The populated PostgreSQL 17 rehearsal at `d14bb9cc` upgraded
through 234 migrations. It preserved seven accounts, 303 transactions
and 2,708 observations. Fifteen authenticated bank callback checks used
a simulated provider. Two readers tested the private connection status
and SimpleFIN pilot boundary. Only the selected tester could connect.
The preview left the ledger unchanged, and forgetting saved access
succeeded. The release checks rejected 101 altered configurations.

All bank tests used fictional data. Check the configured Link modes,
provider enrollment, permissions, delayed replies and signed-device
returns separately before enabling a provider.
[Connection review](roadmap/P8-connectivity.md#returning-from-bank-sign-in)

### Custom domain, sign-in and recovery, December 25

At `66f8a417`, two local WebKit scenarios passed at 320 × 568. The default
web build showed **Continue with Google** alongside email sign-in. The
email-only build showed **Previously used Google?** and opened **Set a Mintea
password** with the entered email and cleared the sign-in password. The
browser made the simulated recovery request only after **Send reset link**. The
request used the initiating origin and the expected recovery parameters and
PKCE challenge. **Back to sign in** returned to an empty password field.
Both builds fit the viewport and signed in with a local email identity.

The earlier `b3400a14` run passed 374 focused tests. The Vercel and client
configuration recheck passed 42. The prebuilt verification fixture compared
the configured origins, publisher and mailbox with the compiled client and
public pages. It checked the iOS association and rejected conflicts or
incomplete publisher details. A personal custom domain passed with both
contact settings unset. The route tests checked the privacy headers for
sign-in, recovery, Family and legacy Home returns. [Release procedure](RELEASE.md#custom-public-domain)

The WebKit run exercised the form and a simulated recovery request. Hosted
Google exchange, delivery and redemption of sign-in mail, redirects on both
production origins, and deployed headers still need release verification.
The legacy production build remains the reference until the custom-domain
rollout and matching backend are verified. Store signing and provider
approvals remain separate. [Auth return allowlist](RELEASE.md#auth-return-allowlist)

### Exporting a private balance history, December 25

At `5427dcb8`, the populated local upgrade from 235 to 236 migrations
preserved seven accounts, 303 transactions and 2,708 observations. The
release check rejected 25 changes to the verification function, access
rules and currency trigger. In a separate test account, PostgREST capped
a direct query at 1,000 rows. The export check returned all 1,002
readings with exact signed cents and a blank unknown currency. Changing
a balance on an existing date changed the result. Another reader and a
stale account revision both failed verification. WebKit repeated the
320-pixel download and cancellation checks with the new function.

At `e1ebb3a0`, WebKit opened a fictional CAD card on a 320-pixel screen.
Closing the page during the final read canceled the first download.
A second attempt saved `mintea-balance-history.csv`. Both amounts,
their signs, dates and currency matched the expected file byte for byte.
A second household member could not open the private account. The account
and its snapshots stayed unchanged.

After integrating the bank recovery, store and bill changes, both type
checks and 173 focused tests passed at `474b5b59`. The CSV and archive
checks covered losing focus, hiding a tab, a sign-in change during the
last browser check and keeping an open native share sheet available.
Native sharing used a test adapter. Verify the destination app separately.

### Finding an older bill request, December 25

At `cd90c375`, a WebKit check with two fictional household members put
an offer behind 20 newer closed requests. The owner reached it from
**Review bill requests** without paging. The other member could not see
the offer. Closing the request cleared the reminder and left the price
and scheduled payment unchanged. Both templates downloaded without
household or offer details. No external billing service was contacted.
Both workspace type checks and 179 focused tests passed. Live concierge
service still requires approved providers and staff.

### Credit, bill requests and account switching, December 25

At `f802319a`, both workspace type checks, 3,768 Node tests, 66 Deno tests,
33 Python tests and all 21 Expo Doctor checks passed. The web, iOS and
Android exports passed their client checks. These used synthetic settings.

At `154b8555`, all eight WebKit scenarios and 51 focused tests passed
after the file handoff changes. Public Help separated finding a credit score
from requesting a report. A lost reply after a score save or removal led
to a read without a second write. The report date field received focus
when opened, rejected tomorrow and supported a past date, edit, reload
and clear. Downloading a future **Personal check-in** left the private
journal unchanged and kept score and account details out of the file.

Tests at `62209b4a` covered rapid refocus, a lock during preparation and a
new session for the same reader. An abandoned file request stayed canceled.
An ordinary refresh kept the draft. The Sandbox test account had to confirm
again after changing bureaus. Both type checks, 326 focused tests and a
repeat of all eight WebKit scenarios passed.

Both reviewed bill templates downloaded as plain text. The browser
stayed on Bills and contacted no provider. The native adapter tests used
simulated system share sheets. Signed builds still need receiving-app
checks. No bureau, cancellation service or negotiation desk was connected.

Profile was reachable from the main tabs and compact secondary screens.
A switch across two windows, Back, sign-out and a cold reload showed the
expected identity. Budget checks covered retaining a draft and removing
only the reviewed month’s limit.

### CAMT.053 imports, December 25

Both workspace type checks, 3,749 Node tests, 66 Deno tests and 33
Python tests passed at `76e12f62`. Web, iOS and Android exports passed
the client checks. Expo Doctor passed all 21 checks. These were local
exports with synthetic configuration. Signed store builds remain pending.

At `76e12f62`, a 320-pixel WebKit viewport opened a version .001.08
`.xml` file. A second fixture at 390 pixels used a version .001.10
`.camt` file. Each saved a single private purchase for $12.75. The
picker excluded a credit card and a bank account in another currency.
Repeating the file showed a possible match. The manual balance stayed
unchanged. Neither the other Family member nor an unrelated household
could read the private purchase in the database checks.

The browser checks found no unused memo, source filename, XML or test
reference in outgoing requests, displayed content or browser storage.
The 274 focused checks covered mapped labels, hold expiry and conflicting
same-day, authorization-date and adjacent-day matches. A PostgREST
test dropped the confirmation after commit, checked the receipt and
retried the same request. Exactly one row remained. A changed format
could not reuse that receipt. Provider exports and signed-device file
pickers still need separate validation.

### Partial balances and statement choice, December 25

At `fabca5e8`, the populated PostgreSQL 17 and PostgREST upgrade passed
61 API scenarios and rejected 15 changes to the balance refresh contract.
Of four eligible accounts, one returned zero in the right currency. Three
had a missing amount, missing row or wrong currency. Only the first
received an observation. An archived account stayed outside the count.
A retry returned the same one of four after an account changed, and a
disconnect blocked a stale write.

At `0d1ea961`, both workspace type checks and 1,215 focused tests passed.
WebKit showed the partial balance warning, a cooldown with no immediate
retry, and a complete update that cleared the warning. The Settings date
stated that at least one balance had refreshed. These checks simulated
the Edge response with a local ledger.

On the same build, missing-bank guidance led to the file picker without
starting a provider session. The owner opened a CAD account. A USD
statement hid that suggestion. Choosing a compatible QBO still required
an explicit account selection and confirmation. The owner saved one
private debit. Its OFX copy showed one exact match and left the stored
balance unchanged. The other Family member saw no private entry.
For a Rocket Money file with one complete and one incomplete source,
the preview sent only the complete row. The ledger held one private USD
debit and kept the original account balance.

On the sparse desktop fixture at `1a10fe9d`, the net worth card shrank
from about 398 to 270 pixels and cash flow moved up 104 pixels. The
populated chart and activity remained usable from 320 to 1,440 pixels.
Recovery from Home opened the removed-account dialog, returned focus
on Cancel and restored the private account after confirmation and reload.
These results cover the local web client. Signed file pickers, hosted
workers and live provider behavior need separate verification.

### Overview and unsupported banks, December 25

At `8f1b882b`, the balance plot stayed at the same height during pointer
and keyboard inspection in 26 WebKit checks at 320 to 1,440 pixels and
16 to 32 pixel root font sizes. The six range controls fit, the quick
actions kept whole words and the bottom tabs stayed within the viewport.
All 257 focused tests passed, including the owner alert for a bank that
now needs statements and the mixed alert when another bank needs sign-in.

At `8a36a7d2`, WebKit exercised the populated Overview at 12 widths
from 320 to 1,440 pixels. In the fictional household, recent activity
started 432 pixels from the top at 320 pixels wide. A tap opened the
chart. A drag left it collapsed. Moving back from the latest recorded
point showed a carried balance and the date it came from. The cash flow
card opened the same month in Reports. At 320 pixels with enlarged text,
the action moved below the month instead of breaking the word.

At 320 and 390 pixels, the owner followed the unsupported bank warning
from Accounts and Settings. A reviewed OFX preview used the chosen
linked account. The other Family member saw the shared balance and
the warning without the connection phone, provider details or owner
actions. An expired web return opened import with no destination set.
These checks used local PostgreSQL, PostgREST and simulated sign-in.
Live bank returns and signed native builds need separate checks.

### Search and web styles, December 25

At `f5be996a`, 3,708 Node tests, 66 Deno tests, 33 Python tests, both
workspace typechecks, 582 relative links and all 21 Expo Doctor checks
passed. Web, iOS and Android exports completed. A separate WebKit run
caught a visual defect despite that successful export.

With the same public environment and Metro cache, a second checkout loaded
the first checkout’s CSS input path. The linked stylesheet shipped raw
`@tailwind` directives. The build now includes the checkout path in the
cache key and checks the actual stylesheets linked from the export.
The guard rejected the broken build. Two successive checkouts produced
compiled layout utilities with the same cache after the fix.

At `2cca49c8`, WebKit found a purchase using reordered words, accented
text and notes at 320 pixels. A saved search found the same purchase at
390 pixels. Literal digits retained their existing behavior. Profile
opened with the right identity from every main page and the compact
secondary tabs. A separate WebKit run at `f4e33684` confirmed that a
replacement Family invitation survived an explicit account switch without
putting the pasted token in the address bar or browser storage.

### Public site and small screens, December 25

[Mintea](https://mintea-ai.app/) and the original deployment both returned
the production client over HTTPS. The public build still needs the new
publisher content, sign-in callbacks and the matching backend release.
Both authoritative nameservers and public resolvers returned the new
domain’s two ImprovMX routes and SPF setting. ImprovMX recorded both
configured test messages as forwarded and delivered. Confirm inbox
placement and support replies separately. Inbound forwarding does not provide SMTP
for the app’s sign-in mail or outbound support.

The candidate website passed WebKit checks at 320 pixels with JavaScript
on and off. Home, Help, Privacy and Delete account all showed the configured
test publisher, blank email link and correct canonical address. On phones,
About opens the publisher section from the header. All three account setup
actions fit above the navigation bar at 320 × 530. The investment comparison
showed both full dates at 390 and 1,240 pixels. In the synthetic example,
the returns were +21% and −5% after accounting for an external deposit.

### Setup, Activity, Budget and Reports on small screens, December 25

WebKit checks used a loopback client and fictional records. At 320 × 530
the first setup screen showed **Skip for now**, both manual options and
bank linking above the bottom bar. Skip and resume returned focus to the
new control or heading at six widths from 320 through 1,312 pixels. A
larger text check repeated the flow in dark mode.

| What went wrong | Fix and verification |
|---|---|
| A narrow Activity action row pushed the search and selection tools down the screen. | Add, Refresh, Import and Select share a row on phones. Selection, search, clearing and the first Budget action passed at widths from 280 to 479 pixels. |
| The two budget setup choices wrapped unevenly. | At 320 pixels both labels fit on one line. The amount, cutoff date and calculation are visible before scrolling. The actions stack for larger text. |
| Closing the report image preview with Escape dismissed its parent menu. | The inline handler leaves events from a modal portal to the dialog. In WebKit, Escape returned focus to Share image and Saved reports at 320, 390 and 459 pixels. The wider layout retained direct actions. |
| A malformed Family invitation could carry a reader to sign-in. | Direct, duplicate and conflicting tokens offered replacement first. A valid replacement continued to sign-in. The signed-in route also rejected a broken link. Timeout and uncertain join handling have component tests. |

The bank-return build at `c0fc827c` passed 3,695 Node, 66 Deno and
25 Python tests, web and both native exports, and ten authenticated
callback cases against a simulated provider. With a simulated Link SDK,
WebKit resumed one exchange and sync in the original browser tab. No
real bank was connected. Signed handoff and live provider checks remain open.

### Getting back to a task, December 25

The phone Overview used most of the first screen for one chart. The compact
version keeps the total, change, dates, recorded points and carried values
visible. **Explore chart** reveals the range and a table of values. The
preview is used only when the data supports a meaningful comparison.

In local WebKit with fictional balances, Recent activity started at 484,
490 and 494 pixels from the top at widths of 320, 390 and 560 pixels.
The check covered twelve widths through 1,440 pixels, keyboard expansion,
retained focus and a dark appearance. Larger layouts retain the full chart.

| How to reproduce | Local result |
|---|---|
| Start a monthly cap from Home, enter an amount and go Back | **Keep editing** preserved the amount. The subsequent save wrote the cap once. Changing carry-forward required a separate review and left the amount in place. |
| Search in Activity, open Accounts, then open an account's Activity | The account view started with its own empty query. Closing it and the account returned to the original Activity filter. |
| Open Profile twice from Activity | The visible return control and browser Back both restored the original search. The switch and sign-out actions remained available. |

Physical-device verification and the matching hosted revision remain open.

### Finding a purchase, December 25

A newly recorded purchase could appear below older purchases on the same
day because the entry ID decided their order. Activity now uses transaction
date, then recorded time and finally ID. A local PostgreSQL and PostgREST
check placed records a microsecond apart and gave two records identical
timestamps. The ordinary list, filtered results and a saved search returned
each expected record exactly once. Splitting an older purchase later in
the day keeps its allocations at the time of the original purchase,
including when a different member made the split. Each allocation still
retains its own creation time. Older clients kept the original reads.

A populated upgrade through `20261224090000` retained seven accounts, 303
transactions, 2,708 balance observations and the sum of balances. All 61
local API scenarios passed. The release check rejected 24 changes
to the two Activity functions and the split time field and 15 changes to bill permissions, policies
and triggers. Simulated credit, bills and savings checks passed. Hosted
verification and release remain open.

### Everyday checks, December 24

The public build puts **Switch account** and **Sign out** under **Settings
→ Session**. In the development build, open **Profile** from any main tab
or the desktop sidebar, check the email and choose an action. Search also recognizes “log out” and
“switch user”. Confirming a switch ends the current sign-in and opens a
fresh form.

| Task | Finding and check |
|---|---|
| Sign out on shared devices | At 320 × 530, opening the other-device review originally showed only its heading. The next action could also land behind navigation. WebKit verified the full review and **Sign out here too** from Search and Settings search. A test server recorded separate requests for other devices and for this login. Escape canceled the local review without a request. |
| Leave a stalled sign-in | Mobile provider tests covered Cancel before a browser opened and while it was pending. The next login kept its own destination and credentials. Web recovery tests kept **Open Profile** available when **Go back** was also available. Live provider returns still need a configured build. |
| Reach the first balance | In WebKit at 320 × 530, moving credit tools below account groups left the first amount visible but clipped the row. Compact heading and summary spacing let the full row clear navigation. Its lower edge responded to taps with and without a card. |
| Open an alert on a slow connection | A held inbox refresh no longer delayed the bill after one successful mark-read request. A separate check settled the bill from another session before opening the reminder. The old alert offered a return to Alerts and no second mark-paid action. |
| Choose a category without a pointer | In a 320 × 530 web viewport, arrows moved between filtered choices and Return focused Groceries. Activating the focused row opened the editor. Escape left the limit count unchanged. |
| Reach Profile from another tab | WebKit opened Profile from Home, Accounts, Activity, Budget and More. Bills, Plan, Alerts and Reports offered the same shortcut. A failed calendar check on Budget or Plan still left both exits within reach. On mobile web, More identified itself as the current section on its child pages. |
| Find sign out on a small screen | WebKit verified the labeled compact link from the five phone tabs, plus Bills, Plan, Alerts and Reports. After selecting Profile at 320 pixels, both session actions were on screen and keyboard focus landed on Switch account. |
| Leave with browser storage full | A confirmed exit could leave a waiting financial request able to use the departing login when neither store accepted the warning. Provider tests now block requests during removal and after failure, even before the view updates. A request sent before confirmation may still complete. |
| Recheck an earlier purchase | A new session for the same owner could see a saved purchase in Activity but could no longer check its original request. Entering it again created a second purchase in the local fixture. **Review recent Activity** clears earlier filters so the owner can check first. |
| Prepare a CSV on a phone | At 320 × 568, the contents panel covered **Preview CSV**. The panels now grow independently when stacked. WebKit reached both the preview and cancel controls. Cancel kept the preview, a late response made no file and a subsequent download created one file. |
| Review interrupted edits | A stopped transaction check ignored its delayed response. A second read found the saved description without another write. Changing CSV sources preserved a possible-match choice on **Keep editing** and cleared it after explicit discard. |
| Check a planning change | At phone width in WebKit, Escape preserved an irregular target after **Keep editing**. A forecast accepted two temporary paychecks, rejected a duplicate and cleared the remaining estimate on reload. Restoring the original date of a moved, paid bill kept the paid mark. |
| Return after scrolling Settings | Reopening Profile after a long scroll could leave the email and session controls off screen. The page returned to the identity and focused **Switch account**, including in a 280-pixel-high window. |
| Hand over a phone | Release builds on an iPhone simulator and an Android API 36 emulator opened Profile from Budget and Activity. Cancel kept the first user signed in. Switching opened a blank form. A restart showed only the second household. Signing out and restarting showed neither household. [Mobile checks](IOS_ANDROID_PLAN.md#shared-device-recovery-on-december-24) |
| Stop a delayed sign-in | On Android, canceling the request could leave the keyboard on the Home link. The corrected build cleared the password, kept the email and sent the next three test characters to the masked password field. The abandoned request did not restore the login after restart. |
| Reopen an earlier email | A rejected confirmation or recovery link could carry an old Family invitation into another sign-in. Web, iOS and Android auth tests confirmed that an explicit exit retires that invitation. The old link did not start a provider exchange. |
| Return from confirmation help | Android Back now returns from a pending confirmation resend to the sign-in form with the switch prompt intact. A late response cannot reopen it. This was checked in the component harness. |
| Leave authenticator setup | With setup waiting for a reply, WebKit closed the dialog and switched users. The old result stayed private after the response and a reload. Separate local GoTrue checks covered enrollment, removal of an unfinished setup and verification. |
| Update several balances | A two-account household could tell which balance still needed a reading. WebKit saved both separately, checked the intermediate status, reopened the picker by keyboard and verified the result on reload. |
| Correct a moved bill | A bill could disappear from Upcoming after a date change. Tests verified a direct route to the moved occurrence in Calendar and a return to the original window. Restoring a date preserved existing paid or skipped marks. |
| Enter a second payday | The forecast accepted only one manual paycheck, and only when it could infer none. Tests now cover multiple dates, replacing or omitting a specific estimate and rejecting a duplicate or changed estimate. These changes stay in the forecast. |
| Reuse a budget cap | WebKit copied the previous month’s cap into a draft without saving it. Cancel kept an edited amount. Confirming removal cleared only the selected month. Canceling a category limit removal also kept the draft. |
| Find a purchase after attaching a receipt | A filtered Activity list could hide the new transaction after the receipt editor closed. Component tests verified a direct link to the saved row, including when the account was created during entry. |
| Correct a recent purchase | After a save, Activity offers **Undo edit** only for a reversible change. Editing a new purchase now gives it one confirmation and keeps the correct balance action. An edit to a different entry keeps its own link. |
| Start over on a transaction | Escape could miss a newly opened reset confirmation while it animated. Escape now works on entry. Both Escape and **Keep editing** preserved the draft. A confirmed reset left the editor open. These checks made zero ledger writes. |
| Protect an interrupted exit | A saved login could reopen the old household from the warning without another password. The warning now offers only a retry and help. Login-specific warnings cover other tabs when site storage works. A different login with the same email can still open its own workspace. |
| Choose a transaction account | A hidden account filter could silently suggest a different account. The composer now requests an explicit choice and preserves the typed amount until the user selects an account. |
| Save a private file | Other tabs could replace the login during file preparation. The browser now checks the current login immediately before starting the download under the same lock that protects credential changes. A completed download stays on the device. |
| Find Profile | Short windows could push the account link out of view. In WebKit, the link stayed on screen at five desktop and tablet sizes, down to 980 × 344. Each target was at least 44 pixels in both directions. Escape canceled the exit. |
| Use a short sidebar | WebKit reached every destination at seven window sizes. On the wide sidebar and the narrow rail, Enter or Space moved keyboard focus to a revealed link. The return control brought focus to the first destination. Profile stayed in place. |
| Leave Family during a switch | A delayed Family departure reply could replace a later sign-in’s current page. One tab left Family. A second tab switched accounts before the reply arrived. Releasing it kept the new person on their own Profile. |
| Check a slow balance save | In a 320-pixel WebKit window, a delayed save used to block Close and Back. **Check saved balance** received focus after the timeout. With the response held after committing, both a changed and an unchanged amount produced one observation each. With the request interrupted before committing, the check made no write. Only an explicit retry recorded the amount. Done closed the editor even during a stalled refresh. |
| Verify a rescheduled bill | A payment check could report an unmarked due date after a schedule edit removed it. A second session moved the date while the first request was waiting. The original screen reported that the date was no longer available. The database contained no new payment mark. |
| Switch after phone notification setup fails | A failed setup could show a stale error on the next sign-in. Controller and routing tests now cover a failed enrollment, an unfinished device removal and an alert that arrives after a switch. Live push delivery remains unverified. |
| Recover a bill update | A 320-pixel window showed **Check payment status** when a saved payment lost its reply. The check found the exact bill and date. **Review payment** and Undo cleared the mark without saving twice. |
| Review a bank purchase before importing | A December 21 CSV included a $4.75 purchase posted on December 23. The preview flagged the authorization date. A $65.32 purchase was saved while the browser waited for the reply. **Check for imported rows** showed one exact match, one possible match and zero rows to post. The three requests were a preview, a save and a preview. |
| Import the same statement twice | Two PostgreSQL sessions submitted a reviewed purchase, one with a category and one without. In either order, the second session waited for the first, returned an updated preview and added zero rows. |
| Retry a switch | WebKit blocked sign-out during an account switch. Retry reopened a blank account chooser both in place and after reloading. An unrelated login retired the warning. A provider test delivered a stale Android Google callback while a second chooser was open. Only the current return completed sign-in. |
| Follow a Family link | A retry could forget an invitation opened while an account switch was blocked. After the fix, a second fictional user reached the correct invitation review. The sign-in URL and browser storage contained no invitation token. Joining still required a separate decision. |
| Reach Help | At four desktop sizes, from 1,060 × 480 to 1,440 × 1,000, the fixed sidebar showed one Help link beside Appearance. Closing Help returned keyboard focus to the link. Profile showed both exits in dark mode. |
| Read Overview | A populated household exposed large gaps below short cards. WebKit checked 11 widths from 320 to 1,440 pixels. The two columns kept 20-pixel gaps at the larger sizes, including both sides of the sidebar change at 1,060 pixels. Bill amounts retained the cents in USD and CAD. |
| Open a delivered reset email | A simulated gateway failure after the request used to make the link appear expired. WebKit showed the inbox reminder, opened the simulated link once and allowed a switch without changing the password. Separate local GoTrue and mail tests covered reset, two-factor verification, email changes and confirmation resend. |
| Choose the right form | “Record income” used to open Expense. Search opened Income, Refund and Transfer for the corresponding phrases. All three forms closed without a discard warning or a ledger write when untouched. |
| Keep unsaved work | Escape in an edited savings goal offered **Keep editing** and preserved the name. An explicit discard cleared it. A clean goal closed directly. After a failed transaction refresh, retry restored the draft without a write. Save changed the original entry once. Switching users in another tab during a retry kept the draft and transaction private. |
| Check the right balance | Two manual accounts had the same name. **Review balance** on the transaction receipt opened the selected account. Opening the editor left both balances unchanged. |
| Review a contribution | A local server committed $12.75 and the browser lost the reply. Reloading showed the receipt and one history entry. After the browser lost the acknowledgement reply, a second reload still showed a single contribution. |
| Distinguish equal amounts | Two tabs submitted $12.75 each. The first request never reached the server. Its tab identified the second receipt as a possible separate entry. A status check restored the first amount beside the refreshed balance. Cancel and reload left one contribution. In a separate test, the original request succeeded and another client acknowledged it. A single lookup confirmed it without another write. |
| Find free help | Search opened the U.S. report guide and the official link also appeared while signed out. Both bill guides exposed a private request template with no tracked bills. Neither guide submitted a request. |
| Keep sign-ins separate | Tests paused registration while preparing a confirmation and while waiting for a reply. Switching accounts retired both attempts. In WebKit, verification Help omitted the pending Family invitation from its address. Returning kept the invitation, cleared the six-digit code and allowed cancellation to a blank sign-in form. |
| Replace a saved mobile login | A newer link could interrupt the final write of an older link. Activation and acceptance now happen together after the last check. Storage tests verified a failed replacement kept the original login on restart. |

The local rehearsal upgraded the original 19 migrations to 209 and kept
six accounts, 300 transactions and 2,706 observations. After more
fictional records were added, the upgrade from 209 to 224 kept seven
accounts, 303 transactions, 2,708 observations and the exact sum of
balances. All 61 API scenarios passed after updating the test clients
to send reviewed account visibility and contribution revisions.

A fresh 209-to-225 run retained the same seven accounts, 303 transactions,
2,708 observations and balance sum. The first pass exposed an older
client helper that read a transaction without the required audience and
a test setup that wrote worker logs to a different file. After correcting
both, all 61 API scenarios passed at `20261224050000`. A separate
PostgreSQL and PostgREST test delayed Undo until a concurrent sharing
change committed. The server refused to restore the private text.
[Release procedure](RELEASE.md#rehearsal-and-verification)

A third populated rehearsal reached 226 migrations and `20261224060000`
with the same totals. Four WebKit checks used a 320 × 568 viewport.
A $12.75 contribution took a $95 goal balance to $107.75. Cancel and
Escape preserved it. Undo restored $95 even when the success reply was
lost. A failure before commit offered **Check goal activity**, which made
no write. Changing the balance to $150.25 from a second session rejected
the stale correction and showed the updated amount. Switching users in a
second tab closed the review without submitting it or revealing the goal
to the next household.

A fourth rehearsal reached 227 migrations and `20261224070000`. The
same records and balance sum survived. All 61 API scenarios passed.
The release check rejected 15 changes to bill permissions, policies
and triggers in a disposable transaction.

In WebKit, two $42.48 charges with the same merchant and day were
distinguishable by their notes. Without distinct details Mintea offered
inspection in Activity. Confirming and removing the selected match left
the account balance and ledger rows unchanged. Both replies were lost
in another run. The status checks issued no additional payment writes.
An edit from another session invalidated a pending choice. Switching
accounts in a second tab removed the first household’s note and bill.

At 320 × 480, a long note could push a confirmation off screen. The
action row now stays visible while details scroll. Choosing a different
payment returned keyboard focus to the earlier choice. Escape closed a
stalled status check without undoing the match or submitting it twice.
[Matching rules](roadmap/P4-recurring-bills.md#confirm-a-posted-payment)

Local Edge checks used simulated providers. The credit flow verified one
fictional report, denied a repeat request and cleared access on withdrawal.
A staff shift change ended access from the earlier session. Withdrawing
the cancellation or negotiation request left the bill unchanged. A lost
savings submission reply produced an operator exit code of 2. Running the
operator again checked the existing request. Settlement recorded exactly
one simulated $25 debit and credit and left the household ledger unchanged.

Read-only production checks found that the public pages still served the
prior build. The version endpoint returned 404 and the worker preflights
did not confirm the required revision. The checks made no household or
bank requests. Live provider service, publisher verification, signed store
distribution and physical device testing remain open.

### Exits and recovery, December 23

The earlier public build puts **Switch account** and **Sign out** under
**Settings → Session**. In the development build, open **Profile** on
Overview or in the desktop sidebar, **More → Profile** or
**Settings → Access**. Check the email before confirming. Switching clears
the current session and opens an empty form for the next person.

The latest WebKit checks used fictional households and a local PostgreSQL
and PostgREST instance. The browser intercepted authentication and blocked
external traffic. The rows below describe separate checks.

| Task | What happened |
|---|---|
| Find Profile and switch | At standard text sizes, Profile kept its label from 320 to 1,240 pixels. The confirmation described browser tabs, drafts and other devices. Cancel kept the original household. A second tab hid it on sign-out. Back and reload did not restore its account after a switch. |
| Stop a slow sign-in | Cancel cleared the password. An abandoned password reply and a delayed initial security check could not replace the next login. A browser callback removed authentication fields before the router recorded its first address. |
| Recover a blocked exit | When another tab held the storage lock and verification finished first, the old Overview previously appeared after five seconds. The corrected screen stayed private, reported that the user was still signed in and offered a retry. Releasing the lock alone did nothing. Retry produced a blank form. The December 24 review removed the option to reopen the saved login. |
| Reload after an interrupted exit | Reloading after a failed verification exit or Profile switch previously reopened the household. With tab storage available, the same login now returned to a warning without identity or balances. A retry reached a blank form. **Cancel** is available before confirmation. Once confirmed, checking the stored login alone cannot establish who is holding the device. |
| Return after a pause | A slow foreground check or session renewal offered both exits while hiding account details. Completing the check during a confirmation kept the decision on screen. Cancel returned to the original household. Sign out survived reload. |
| Correct a balance | Recording $1,321.98 and $3,000 separately left one observation per account for the day. Correcting the second to $3,040.06 gave $4,362.04 without creating a third row. The picker stayed open beyond the 30-second cache refresh. |
| Recover a removed account | With no active account, **Review removed accounts** appeared above setup at 320 pixels. After a private restore, Mintea waited for verification before showing the account again. Its visibility survived reload. |
| Find a first purchase | From the empty Review queue, a new user created a manual account and recorded a $12.75 expense. After Done, **View Activity** revealed the single saved row. On a CAD account, both expense and refund previews explained why the USD budget would stay unchanged. |
| Find and correct a purchase | A delayed access check preserved a search for more than six seconds without adding it to the URL. Dropping a request before the save and dropping a response after the save both allowed a read-only check. A corrected transaction remained reachable after it left the filter. |
| Review a bill | A moved occurrence kept its original $15.01 amount after the next charge became $10.01. Opening its alert selected the matching bill among two on the same day. A settled reminder could not trigger a second payment record. |

Additional component and provider tests covered these cases.

- Opening a tab with unreadable shared storage hid the previous reader’s
  workspace immediately. After access returned, Retry used the current
  login, a replacement login or a blank form as appropriate.
- A failed Family switch retained the interrupted-exit warning on reload
  without storing the invitation. A late join reply left a newer screen
  alone. **Check join status** handled a lost response without a second
  submission.
- Settings search found “log out of this phone”. A pending bank refresh
  left both exits available. A submitted bank change paused confirmation
  only while the write was pending. These checks used simulated bank
  operations.
- A simulated keystore failure kept the phone’s sign-out warning across
  a provider restart. Unlocking the keystore allows a retry while the
  workspace stays covered. The separate warning store accepts a login UUID with
  an optional switch hint, or a generic flag. Neither can authorize access.
  If both stores refuse
  writes, a restart can lose the warning.
- Adding an account from filtered Activity previously lost the link to
  the first recorded expense. Tests checked the original filter, search
  and **View transaction** link after a verified account addition.
- Activity rows kept a long signed amount and included a date in the
  accessible name. The split editor opened from an allocation and kept
  its draft on return. An intervening edit blocked a stale save.
- Missing historical readings no longer hide **Update balance** for an
  eligible manual account. A stale or mismatched account list still
  blocks the shortcut. Unverified totals remain marked on the chart.

Separate runs used a disposable GoTrue instance with local mail capture.
Password and confirmation flows, link replacement, PKCE recovery in two
tabs, concurrent switching, online revocation, offline exit, renewal,
authenticator enrollment and a delayed challenge passed. Both orders of
email-change confirmation and a fresh-device confirmation resend passed.
These runs used no personal identity or bank connection.

[Mobile checks](IOS_ANDROID_PLAN.md#daily-tasks-to-verify-on-both-platforms) ·
[Local authentication checks](../CONTRIBUTING.md)

### Local database checks, December 23

The [local fixture](../scripts/local-ledger-fixture.mjs) applied all 221 migrations to PostgreSQL 17.12
through contract `20261223033000`. It started with seven fictional accounts
and 302 transactions. All 61 API scenarios passed in one run through
PostgREST 16.8. Authenticated account and transaction reads enforced row
security. The scenarios included a 1,204-row CAD import and pagination
across 1,488 entries. The run used local substitutes for authentication,
storage, and external providers. The focused ledger and deletion checks
also passed on separate fresh databases with all 221 migrations. Both
directions of a change between private and Family visibility invalidated
the owner’s earlier batch review and Undo.
[Ledger script](../scripts/test-local-ledger.mjs) · [Deletion script](../scripts/test-local-account-deletion.mjs) · [Local verification guide](../CONTRIBUTING.md#optional-local-account-deletion-check)

A separate fixture upgraded from 209 to 221 migrations. It preserved four
accounts, 12 balance observations, four memberships, 36 transactions, 35
capture receipts, and the original row revisions. The owner, another Family
member, and an unrelated reader still saw 20, 19, and eight transactions,
respectively. After the upgrade, the member categorized and undid two existing
entries. The owner replaced the description of a purchase and both transfer
legs without changing balances.

Four unreviewed requests to record an expense or transfer on a Family
account returned HTTP 400 with `22023` and an update message. Two reviewed
transfers with stale visibility, one for each account, returned `MT409`.
The rejected requests left the ledger and receipts intact. A corrected
request saved exactly two entries and one receipt. An older client saved
an expense and a transfer using private accounts. Replaying either request
returned the same IDs. The pre-upgrade Family-to-private transfer replayed
with old and new arguments after an account became shared. When a Family
account became private, a member who previously recorded an entry in it
could no longer retrieve the entry ID.
[Capture migration tests](../tests/manualCaptureMigration.test.mjs)

The ordered deletion-lock, recording-visibility, and legacy-recording patches
each cleared the simulated deployment revision and kept the preceding backend
contract. The separate out-of-order checks returned `P0001` for each patch
and preserved migration history, the contract, the simulated revision, and the
existing RPC definition.
[Release procedure](RELEASE.md#rehearsal-and-verification)

A separate test helper initially ran migrations in PostgreSQL single-user
mode. The resulting account table was in the system identifier range.
Row security was enabled in the catalog but inactive for an authenticated
reader. A direct read exposed an unrelated fictional account. Both local
checks now use a running server, verify effective row security and compare
direct account reads with the expected set. The independent 61-scenario
run and populated upgrade used normal connections from the start.

An earlier installation used 218 migrations and the same starting counts.
PostgREST enforced a 1,000-row response limit. The first run passed 55 of 61 scenarios. The
other six passed after restoring a missing sample CSV, restarting the
mock workers with the current local gateway key and retrying one
interrupted synthetic sign-in. No app changes were needed for those six.
The suite included 75 historical exchange-rate comparisons and a round
trip of 1,204 CAD entries. Authentication, storage, bank, mail and push
services used local substitutes.

A separate populated upgrade from migration 209 to 218 retained 302
transactions, seven accounts and seven memberships. The later 217 to
218 rehearsal retained 343 transactions, 31 accounts and seven memberships.
That fixture had an earlier development version of the category check.
The test replaced that function in place and retained its grants. The
fresh installation tested the tracked migrations without that workaround.

### Profile and first balance, December 23

WebKit used a local sign-in substitute and separate fictional households.
The checks used the database contract above and blocked external requests.

| Task | What happened |
|---|---|
| Find Profile | The Overview shortcut was visible at widths of 320, 375, 390, 768 and 1,240 pixels. The initial icon-only control at 320 pixels now keeps the Profile label with standard text. The 390-pixel confirmation kept the name and email in view. |
| Switch on a shared computer | An earlier version briefly showed the previous household after another tab replaced the login. After the fix, the previous ledger was absent when the second tab received the storage event and on every sampled frame after restoring an outdated page. Cancel preserved the first household. Switching opened a blank form, and Back could not recover its accounts. Signing out of the second household survived a reload. |
| Start a balance history | **Record today’s balance** saved one dated $1,234.56 observation. Done and reload kept that single observation. The form also rejected three decimal places. **Keep editing** retained the draft, then Enter saved the corrected $987.65 once and Overview showed the new total. |
| Refresh a search | Activity kept the word “ceramics”, the matching purchase and keyboard focus after refresh. At 320 pixels the search field had its own row above Filters, Saved and Select. The search stayed out of the URL. |

### Finding a purchase and leaving the app, December 23

| Action | Observed result |
|---|---|
| Use the keyboard | Enter in Search opened the fictional Willow ceramics purchase at −$40.00. “Target” also matched Budget. Arrow Down and Enter opened the transaction search. Neither query appeared in the URL. |
| Change a search | **Keep current search** retained the original merchant. **Start new search** cleared earlier filters. At 320 × 480, searching for `-$6.25` and choosing **Find exact amount** found one posted expense. |
| Open a balance | With a search matching no accounts, the Overview balance shortcut cleared the old query and opened the requested currency. Switching between the ordinary tabs preserved a subsequent savings search. |
| Leave | An earlier local browser run at 320 × 480 found both exit choices in **More → Profile**. **Sign out** returned to an empty sign-in form, and **Exit demo** returned to the homepage. Component checks now cover the phone Overview’s direct **Profile** link, including an icon-only state with an accessible name. |
| Recover or leave while checking access | Local regressions cover a failed access retry interrupted by leaving the screen. On return, the exit choices stay reachable and the household remains covered. A failed Google return from an account switch keeps the switch prompt and the empty email field. |
| Try the native sample | Component checks cover Back at the bottom of sample pages, preservation of sample edits, and the return order through Cash flow and a transaction drilldown. |
| Retry an interrupted edit | A component test reproduced the missing **Check update** action after opening a saved search. The corrected view can recover Undo without resending the edit. A new login or access revision invalidates the old controls. |
| Resize Android Settings | The component test used a 640 × 260 window on an 800-pixel display. The header scrolled with the account controls. A keyboard resize retained the previous layout until dismissal. Confirm the interaction in an Android split-screen window. |

An earlier build passed 305 focused account-access, sign-in, native
first-run and navigation checks in local test harnesses. The browser checks
above used a local provider and fictional households. Export
regressions rejected renamed category, merchant and tag labels and changed
tag assignments on split rows after preview. The archive also rejected
a first Family attribution on an included entry. Receipt checks cover
retrying a failed PDF page, retiring stale previews and retrying camera
permission after returning from system settings. Notification regressions
cover refreshed phone permission while old enrollment cleanup is pending.
File destinations, physical device interaction and actual reminder delivery
remain unverified.

### Category recovery and description replacement, December 23

A loopback API used fictional households and a local sign-in substitute.
The test discarded successful replies for a two-entry category change
and a stored-description replacement. A fresh sign-in by the category
editor recovered the receipt with a read-only check and undid the
batch. Other readers were denied. The account owner could replace a
description on activity recorded by another Family member. A Family
join invalidated an open description review and required a new one.

Retrying the exact description replacement returned success and kept
the revisions from the first commit. That commit invalidated the entire
earlier category Undo. On a $45.67 transfer, replacement from the
private destination updated both stored descriptions on both entries.
Balances, transfer links and original capture IDs stayed the same.
Family search found the new description on the shared side. [Transaction roadmap](roadmap/P1-smart-transactions.md#replace-a-stored-description)

### Bill comparison and savings guidance, December 23

Automated calculation and component checks compared identical $24 monthly
plans starting January 1 and January 15. Both totaled $288 through
December 31. The earlier offer reached lasting break-even on December 15.
A separate fixture kept both the March 31 charge moved to April 3 and
the regular April 30 charge. The current plan totaled $312 against $300
for the offer. Unverified tracked dates withheld both the comparison and
the negotiation target. [Bill comparison](roadmap/P4-recurring-bills.md#compare-prices-and-savings)

Component tests checked access to official guides and request templates
with concierge intake disabled. Search opened **Plan recurring savings**
for contribution and receipt guidance and **Test savings transfers** for
the separate test-program guidance. Rebuilt clients still need physical
device and assistive technology checks. Live provider handoffs and
external transfer Sandbox verification remain pending.

### Amount search and upgrade checks, December 23

We searched for equally priced CAD and USD purchases in the same household.
The most recent rows used USD. A CAD search returned all five CAD purchases
in pages of two, including two on the same date. A partner saw the four
shared purchases. A different household saw none. A refund and a different
amount stayed out of the result.

Only the owner could open the saved search. The currency and exact cents
survived an archive export. A client using the old API could neither open
the restricted filter nor overwrite it with a broader one. After the owner
explicitly removed the currency, that client could open the revised search.

A clean PostgreSQL 17 installation started with seven accounts and 302
transactions. A separate upgrade from 215 to 216 kept the legacy ledger
function and its grants unchanged. These checks used local PostgREST and
fictional data. [Release procedure](RELEASE.md#rehearsal-and-verification)

### Shared-device checks, December 23

| Task | What the check showed |
|---|---|
| Switch users | With two browser tabs open, Taylor chose **Switch account** on Profile. Both tabs reached sign-in without a previous email or password. Only the initiating tab offered a different Google account. Switching from Riley to Taylor replaced the $2,476.59 Overview in the other tab with Taylor’s $8,554.75. |
| Leave an account chooser open | While one tab showed a local imitation of the Google chooser, the other signed in as Riley and signed out. Completing the old choice could not sign Taylor in. Starting a new switch worked. Hosted Google redirects still need a separate check. |
| Recover from an old email | All six tests for repeated or superseded links failed before the fix. They cover each pairing of signup and reset requests, plus two tabs opening one link. With local GoTrue, an older reset left the newer one usable. Two tabs made one exchange request and recovery kept financial data hidden. |
| Find Settings on a small phone | At 320 × 480 in WebKit, **Profile** and **Settings** were both on the first screen of **More**. The Settings row moved from 980 to 239 pixels below the top. Arrow keys kept focus in Search. A shorter simulated keyboard viewport kept the selected result visible. The test ended at the signed-out notice. |
| Leave a form | Component checks cover a late sign-in, confirmation or reset response after an account switch. The previous email, password and link errors stay cleared. On native, leaving a pending exchange also releases the loading screen. |
| Switch while a receipt is open | A third tab opened Profile at 320 × 400. Both 44-pixel controls cleared the bottom navigation. Cancel returned focus to Sign out. After switching, the previous PDF, text and balance disappeared in every tab. Back did not restore them. Signing out gave the same result. |
| Finish a slow change | A profile update took 34 seconds. The user could still leave. After signing in as someone else, the late result did not expose the former account. |
| Inspect a PDF | The browser showed a two-page receipt, a separate text view and a working zoom control. At 320 pixels the page controls fit on one row. A damaged file showed an error and offered Download. |
| Find an everyday action | Searching for “Activity”, “Bills” and “Record activity” opened Transactions, Bills and the entry form. “Find a transaction” cleared an old hidden-only filter and put focus in the search field. |
| Correct a saved purchase | A $3.19 manual purchase moved from a card to a wallet. Its balance shortcut followed the move. Removing it cleared both shortcuts. Restoring it returned a single entry with the correct account. |

The browser used two fictional households and a local provider. The separate
[authentication checks](../scripts/test-local-auth.mjs) used the Supabase SDK,
local GoTrue and a local mailbox. They also covered confirmation resend on a
second client, revocation on other devices, offline sign-out and both orders
of a two-inbox address change. No external email or live bank was required.

### Everyday account and activity checks, December 23

A local Google-only test identity with a verified email received a recovery
link. Setting a Mintea password and signing in on a second client kept the
same user ID and Google identity. The SDK test for sign-out also used a
fresh client with no local session guard. GoTrue rejected the old refresh
token and accepted the independent login. These checks used no live provider.

A populated PostgreSQL 17 upgrade through migration 214 preserved 328
transactions, 21 accounts and seven memberships. Two simultaneous manual
balance confirmations produced one dated observation per card, including
a card in credit. Neither the balance nor the credit limit changed. A
different household could not confirm either card.

In the browser a card opened with $75 owed. A $40 charge, a $10 refund
and a $30 payment matched a $75 close. A $76 close showed $1 more owed.
**Cancel removal** restored keyboard focus to **Remove transfer**.
**View other entry** then opened the $30 withdrawal in the paying account.

Two API submissions behind the same PostgreSQL lock retired one pair.
A different household and an outdated review were rejected. Migration 215
then preserved all 336 transactions, 24 accounts and seven memberships,
including the new fixtures. An independent clean installation with 302
transactions and seven accounts passed all 61 API scenarios. Embedded
database tests cover a private rejected match, a stale bill, a manual
investment transfer and an acknowledged removal after hiding an account.

### Cleanup during a Family role change, December 23

The [local deletion check](../CONTRIBUTING.md#optional-local-account-deletion-check)
reproduced a deadlock on PostgreSQL 17.12. A Family role edit had locked
the departing member while final cleanup held the household. The failed
transaction preserved the member, a $250 balance and the surviving profile.

With [the cleanup patch](../supabase/migrations/20261222154500_lock_deletion_rows_before_cleanup.sql),
the same role edit and four separate locks on a household, membership,
account and bank connection each interrupted cleanup within 1.5 seconds.
The receipt stayed incomplete and no balances changed. The pending
deletion prevented the role edit. Two concurrent retries returned the
same result. The surviving ledger and subscription history stayed intact.

The test passed with the first 213 migrations and later on fresh databases
with 219 and 220. These runs used fictional identities and simulated
disconnect acknowledgements. Hosted cleanup remains unverified.

### Account deletion, December 23

The isolated database had seven accounts and 302 transactions at migration
212. In separate tests, changing who belonged to a household or replacing
an account with another of the same count invalidated the original deletion
review. A busy household required a new review before any request was saved.
The old service entry point could no longer prepare a deletion.

All 38 focused checks passed on the rerun. They covered a switch during
confirmation, an offline submission and a late server reply. A remaining
member’s manual subscription kept its terms and price history. The member
could restore it from Hidden without inheriting the former bank connection.
No real account was deleted.

### Budget carry after an early copy, December 22

Migration 209 advanced the contract to `20261222151000`. The populated
PostgreSQL 17 database kept 321 transactions, 18 accounts and 7 memberships.
The second isolated database kept 302 transactions, 7 accounts and 7
memberships. Two signed-in members submitted the same adjustment while
a database lock held both requests. One succeeded and the second received
a revision conflict. An unrelated household was denied.

At 320 × 530 the browser kept the Review count and Apply button in view.
A loopback gateway dropped a successful reply. The repeated request hit
the revision guard. The client read back the original $100 base and the
new $40 carry, confirmed the matching $140 limit and returned focus to
Options. A new review omitted that limit. On a 640 × 260 screen the
category list scrolled independently of the footer.

The $100 base became $140 with $60 of posted Family spending, including a
split and a credit. Private, pending and CAD entries were excluded.
Reviewing the same figures produced no write. After a $5 reduction in
spending, the result was $145. An $80 limit remained unchanged. Both
changed source spending and a destination edit invalidated a prior review.

### Restoring a bank purchase, December 22

A clean PostgreSQL 17 installation applied all 208 migrations through
`20261222150000`. Upgrading an independent populated database from 204
preserved 17 accounts, 320 transactions and 7 memberships. No observation
was invented for an old purchase. Two concurrent restores waited on the
same account lock. One succeeded, the other required a fresh review. A
different household could not restore the purchase. A later simulated
bank update followed both restored fields.

In the browser, an open comparison showed $19.25 saved and $18.43 from
the bank. The bank changed to $17.98 during review. Confirmation rejected
the old comparison, and reload retained the saved amount. The new review
showed $1.27 less money out. Restoring the amount kept December 22.
Restoring the date next changed it to December 20. Reopening showed $17.98,
December 20 and the original note. At 320 × 530 both dialogs showed the
two values, Restore and Cancel. Cancel returned focus to the right button.

The wider API rerun passed 59 of 61 scenarios on the reused fixture.
Historical balances and the peer export expected the original three-entry
household, which had gained simulator and browser activity. The same
assertions passed on the clean fixture, including 75 currency comparisons
and a 1,204-row CAD round trip. Hosted sync and release remain unverified.

### Shared devices and interrupted sign-in, December 22

An offline bank approval could stay queued and keep the sign-out buttons
disabled. The Settings tests now check immediate failure and an available
exit. Separate notification tests cover reconnecting while phone cleanup
is still pending.

Two browser tests reproduced sign-in waiting for an earlier tab’s reset
or Google exchange. The second login now completes before either response
returns. Neither response can replace that login. A stalled exchange exits
after 20 seconds. A separate test delayed the security check after a
successful password submission. The household stayed covered and the
reader could retry or sign out after ten seconds.

A password typo on a supported web link no longer loses the destination
when the same person corrects the password in place. Tests cover changing
the email, switching methods, leaving the form, reloading and receiving a
different login. None of those cases resumes the failed attempt.

### Everyday access and recovery, December 22

The first pass followed visible controls from the profile card, then repeated
each task from Search. For account switching, two browser tabs shared the
same session. The service desk used a separate browser origin. All names,
purchases, accounts, email addresses and provider responses were fictional.

| Task | What changed and how it was checked |
|---|---|
| Find the exit | Sign-out was tucked inside Access. The Profile card now shows **Switch account** and **Sign out** beside the signed-in identity. The sidebar and the top of More link to the card. At 1907 × 949 both buttons were 44 pixels high. At 667 × 375 the search field and title shared a row. At 320 × 530 the confirmation and both actions fit above the bottom tabs. Escape returned focus to the opener. |
| End other sign-ins | With local GoTrue, two sessions signed into one fictional account. After **Sign out other devices**, the second login could no longer refresh. The current browser refreshed, its shared tab retained that session and an independent account could still refresh. This checks renewal. Existing access on another device can last until expiry. |
| Recover offline | A loopback gateway held a refresh on reload. The locked screen showed no name, balances or purchases. **Forget this sign-in** worked while a retry was stalled. Releasing the old response and reloading did not restore the earlier session. The next reader opened an empty household. |
| Use Search | Typing “switch to another account” matched one task. Enter opened the expanded Access controls and focused the row. It took no action on the session. |
| Change readers | Switching in one tab returned the second to sign-in. Only the initiating tab offered the different-account prompt. After signing in, both tabs showed the new household. Back did not reopen the earlier household. The previous profile draft disappeared. |
| Protect a newer sign-in | In an isolated browser check, Web Locks and the IndexedDB fallback each preserved the replacement login through eight competing writes. The lock database held no records. Blocked writes returned an error and left the stored session alone. |
| Recover access | A local GoTrue server and SMTP capture verified password sign-in, offline exit, and a password reset linked to the initiating session. Online sign-out invalidated the original refresh token, while an independent session could still refresh. With email confirmation required, a second client requested and redeemed a new confirmation link and retained the family invitation. This used actual SDK requests on loopback. Public email delivery and hosted provider redirects remain unverified. |
| Change the sign-in email | In a loopback browser and local GoTrue mail capture, the first confirmation left the old sign-in active. The second updated the Profile card and the other tab. The old address then failed to sign in. The new one reopened the same $1,520.10 Maple Checking account and $4.75 Jasmine tea purchase. Switching from a second tab cleared an unsent address even after signing back in. SDK integration covered both confirmation orders. [Hosted verification](RELEASE.md#verified-email-changes) is still required. |
| Correct a purchase | The $11.32 private manual purchase disappeared from both tabs and returned exactly once after Undo. Local database checks covered simultaneous requests and rejected a different household or request ID. A shared $54.99 purchase warned about every reader and the lack of Undo. Cancel kept the charge and returned focus to the removal control. |
| Keep a task in context | Adding a transaction with one card selected prefilled that card. A bill search reduced six matches to one and offered to switch groups. A new category group appeared even with an unrelated filter active. |
| Choose a bank connection | Two simulated connections at one institution had the same name, account masks and sync status. The owner saw phone endings 0101 and 0102 in Accounts and Settings. Each opened the intended connection and repeated its ending before disconnection. Cancel kept both connections. Tests cover repeated or missing phone labels and readers without permission. |
| Correct the selected account | Two owner sessions sent the same move for an $11.32 manual purchase. Both returned the original ID. Replaying the original purchase also returned that ID. A different household could neither inspect nor commit the move. Of two different requests to move it back, one succeeded. Neither account’s recorded balance changed. |
| Recover after closing | The owner removed the private entry. A separate owner session could review the entry and its exact account for the remainder of the ten minutes. A different household could not. Two restore requests left exactly one live purchase and no remaining review. |
| Scan a receipt on Android | On the API 36 emulator, the local reader found apples at $3.49, oat milk at $4.75 and bread at $2.25. Review excluded the heading, $0.83 tax and $11.32 total. Zoom, fit and hide preserved the selection. Clearing apples left two items worth $7.00. A first attempt with the mirrored pointer closed the sheet. Repeating the flow by keyboard succeeded. |
| Start without a bank | Sam skipped account setup and set a $150 monthly limit. Both tabs showed $150 left before any account existed. After reopening setup and adding a manual account, a $4.75 expense reduced the remaining budget to $145.25. Both tabs agreed on one posted entry and −$4.75 in cash flow. The manually recorded balance stayed at $150. A second tab initially took about 45 seconds to see the new account. |
| Follow an inactive reset link | Opening the reset and forgotten-password routes while signed in offered a choice of password settings or switching accounts. The shortcuts opened the right controls without sending email. A regression test reproduced a password draft crossing recovery sessions. Changing the session now clears the draft, including when the person is the same. Refreshing a token keeps it. |
| Retry a mobile sign-in | A test reproduced a failed provider callback on a cold start losing the choice to switch accounts. A retry for a matching request now asks the browser for a fresh session. Hosted social providers still need a configured-device test. |

### Everyday workflow checks

| Task | Browser or service evidence |
|---|---|
| Reach sign-out on a phone | At 360 × 780 the old Search result opened Access with part of both buttons behind the bottom tabs. Moving the session row first brought the lower edge of each action from 744 to 362 pixels. At 320 × 530, searching “logout” opened both actions and the full confirmation fit above the tabs. Cancel returned focus to Sign out. |
| Edit the profile | Removing Riley’s display name showed the warning about email visibility. The second tab updated to “Your profile”. Restoring the name updated both tabs. The simulated email request kept its disabled resend control after leaving and reopening Access. |
| Reset during a switch | A local GoTrue test changed accounts between the reset preflight and submission. Only the initiating password changed. The replacement login and password remained usable. A separate test verified that the replacement verifier also survived. |
| Add a transfer destination | Creating another Willow Checking originally lost the transfer amount and memo. Cancel and successful creation now keep the $12.37 draft. After explicit destination selection, the two posted legs netted to zero. Activity, Overview, the account picker and filters distinguished Accounts 1 and 2. Both mobile rows wrapped within 360 pixels. |
| Choose a balance history | With one eligible account, Overview named Maple Checking. After a second account with that name was added, keyboard search opened Account 2 with $650. At 320 × 600, Account 1 opened with $1,520.10. Adding a $1,300 earlier balance showed a $220.10 increase, separate from the other account’s $650 ending balance. |
| Follow a month | Choosing November from December set `month=2026-11`. Reloading Budget and going Home then Back both kept November. |
| Check a lost response | A loopback proxy replaced a committed purchase response with HTTP 504. Closing the form and reloading showed **Check recording**. The read-only result opened the original $5.59 Blue Plum market entry. An independent owner login could not confirm a separate $6.25 request. Replaying that request preserved its original receipt and one purchase. |
| Undo a payment status | Riley marked the $18.40 Aspen studio reminder paid and opened **Review payment**. Calendar focused December 22 with the correct entry expanded. Undo restored the amount. Repeating with Skip and **Undo skip** kept the seven-day window selected. |
| Correct a credit | A $5.78 bakery return counted as income against $91.16 in spending. **Categorize as refund** moved it to Groceries. A second tab then showed $0 income, $85.38 spending and the same −$85.38 cash flow. Undo reversed the change. Reapplying it and recording a new $2.43 refund left $82.95 spending. |
| Choose a category quickly | At 360 × 780, tapping the first search result during a refresh could close the picker with the field still blank. The form and picker now read the same list. Twice, after the required-field warning, immediately choosing Groceries cleared the warning and changed the preview. Discarding the draft kept the ledger unchanged. |
| Reload a requested task | After a reload at sign-in, the initiating tab opened April 2027 in Budget. Another tab opened Overview. Account creation, activity entry, import and the review queue also reopened as requested. |
| Recover the sign-in page | A local server withheld the sign-in code bundle once after a confirmed exit from Profile. One fresh page load showed sign-in. Back kept the household private. Tests exercise offline mode, pending drafts and a replacement session. |
| Retry a purchase once | After a $6.71 recording lost its confirmation, Retry, Close and reload still left exactly one purchase. **Check recording** opened that purchase. **Done** cleared the reminder. The same refresh now covers activity, budget and report figures after an uncertain response. |

### Account switching and everyday recovery follow-up

| What we checked | Result with fictional households |
|---|---|
| Find the exit | At 1,907 × 949 in dark mode both actions are beside the email, with 44-pixel targets. At 320 × 600 the first item in More is Profile with “Switch account or sign out”. |
| Replace a session | A local provider checked the account chooser and the browser’s proof key. Riley’s normal login succeeded. On the second attempt, Taylor signed in by password in another tab while the chooser was open. Completing Riley’s older request showed “You’re already signed in”. Both profiles still showed Taylor after reload. Hosted Google redirects remain unverified. |
| Leave and restart | On the iOS simulator, Cancel kept Riley’s session. Switching to Sam and restarting showed $150 in assets, a $145.25 remaining budget and one $4.75 purchase. Signing out and restarting opened Welcome. Android Back kept Taylor signed in. Switching to Riley changed $8,554.75 to $2,476.59 with three entries to review. |
| Finish a reset timer | A component test reopened Access with 250 milliseconds left. The old countdown could stay at one second. Resend now re-enables on expiry without an unrelated action. |
| Navigate on Android | With a hardware keyboard, opening either exit confirmation could send the next Tab back to Search settings. Now Cancel retains focus. One Tab reached the matching confirmation. Returning to Cancel and pressing Enter restored the opener. A confirmed exit and cold launch opened Welcome. The full “This week” label remained visible when the review count arrived after login. |
| Check a purchase | Replacing “Juniper” with “Orchard” immediately hid the old row. Closing the $3.65 Orchard transaction preserved the query and returned focus to that row. Clearing search restored the ledger. |
| Reconcile an inflow | An uncategorized $1.28 credit appeared in the income explanation in both Reports and Overview. Correcting it to Groceries reduced income to $0 and spending from $82.95 to $81.67. Net cash stayed at −$81.67. The unavailable savings rate explained that positive net income is required. |
| Customize the dashboard | Hiding Budget, saving and reloading retained it in Hidden cards. Show Budget restored it to Overview. |
| Keep native content private | An unlock result arriving after sign-out began could uncover the previous household. Component tests exercise a delayed capability check, an active prompt, a failed preference read, retry after failed sign-out and repeated taps. |
| Confirm a manual balance | The Rainy day fund had no usable observation. After confirming $2,713, both tabs showed 30% of $9,000 with $6,287 remaining. A second run at 320 pixels displayed the conflicting $2,650 and proposed $2,713 before replacement. Done returned to the goal. The database had one observation for the day and all 312 ledger entries. |
| Close a request | Closing River Music without a provider outcome ended the fictional concierge request. The $19.99 bill stayed scheduled. Repeated same-day requests now show their UTC times in both the list text and accessible names. |
| Check the household day | At UTC midnight five savings tests failed because the fixture used the Mac’s previous day. The revised tests passed in Los Angeles, UTC and Kiritimati. The enrollment check deliberately gives the database and household different calendar dates. |

### Reviewing pictures and income

| Task | Result with fictional data |
|---|---|
| Read a saved picture | On Android 16, the account owner opened a saved PNG on an unsplit purchase and chose **Read item prices on this device**. **Keep reviewing** retained three selected items after a close attempt. The calculator distributed $0.83 over $10.49 of items. The adjusted prices were $3.77, $5.12 and $2.43. The review grouped these into $3.77 and $7.55. After saving, the local database held one $11.32 parent, two matching parts and the same single attachment. The [iPhone simulator check](#current-release-candidate) covered reopening and scanning without saving a split. Physical camera checks remain open. |
| Check the savings rate | With $92.99 of spending, an unclassified $1.13 refund was the only income. The review explained why the rate came to −8,129.2%. Moving the refund to Groceries left $91.86 of spending and no income. Net cash flow remained −$91.86. The explanation now said positive net income was needed. |
| Reach Profile without scrolling the whole sidebar | At 1280 × 720 the desktop sidebar kept Search, Appearance and Profile visible around the navigation links. The links can scroll independently. |

### Switching, setup and finding a purchase

| Task | Result with fictional data |
|---|---|
| Check the redesigned Profile | At 1,907 × 949 in dark mode the active name, email, **Switch account** and **Sign out** fit in one row. At 320 × 600 in light mode the buttons stacked below the email and both were visible without scrolling. Cancel returned keyboard focus to **Sign out**. |
| Review an invitation under a different account | An invitation for Parker opened under Riley. Cancel kept the pasted link. Switching by password returned Parker to review. **Check invitation** showed an explicit **Join family** step. Closing kept Parker’s own household and Riley revoked the unused invitation. No email was sent. |
| Begin with an overdraft | An opening balance of −$100 survived a change from Cash to Other asset and back. **Record activity** chose the new account. A $4.15 purchase opened the saved transaction and left net worth at −$100. |
| Record a transfer | From one of two Willow Checking accounts, **Record activity** opened with Account 1 selected. The other choice was Account 2. The $1.25 summary displayed both, the date and the reminder that no money moved. **Done** returned focus to the original shortcut. The balance remained $2,476.59. |
| Find a receipt | Both `11.32` and `-$11.32` with **Find exact amount** matched the $11.32 purchase. Reports showed $3.77 and $7.55 across the two categories. Cash flow stayed at −$91.86. |
| Protect the next reader | A pending name edit survived cancelling exit. Switching accounts dropped that draft and the invitation. The previous household did not appear in the new profile. |

### Earlier hosted observations

The production website served the August build. Read-only checks confirmed
that the authentication settings advertise email and Google sign-in and
that Plaid sync and webhook preflights respond. Plaid sync answered in
all 14 SDK regions with the requested region header. The new schema version
was unavailable, so the release probe correctly withheld readiness. No
production record was changed by these checks. The live web entry used
the intended HTTPS project with a publishable key. Its public authentication
settings returned 200. The local production-configured export uses the same
project with a legacy anonymous key. The public social image returned 200.
The baseline commit had a successful Vercel production build and a failed
[backend deployment](https://github.com/z26zheng/Mintea/actions/runs/31567628393).
The old log endpoint returned HTTP 410. The cause could not be verified.
These results do not establish that the next deployment has permission to
update the database or publish a client.

### Populated upgrade and API checks

On PostgreSQL 17, Supabase CLI 2.111.0 found an extra `supabase/` in two
notification template paths. With the paths corrected, the CLI installed
the original 19 migrations and upgraded to 179 through `20261221057000`.
A synthetic household retained six accounts, 11 transactions and both
members. The rehearsal counted 22 guarded tables and checked representative
signed-in and service writes. A partial upgrade kept the guards in place.
The compatibility migration released the guards. The job still refused to
deploy workers at every incomplete version, including the calendar, credit
limit, removed account, category review, active household, balance
history, removal, duplicate account and budget correction migrations.
A second push with the full set preserved the records.

The rehearsal used simulated Edge rollouts. A failed rollout cleared the
published revision and a retry published the expected SHA. The preflight
rejected a blank database override and a missing MFA hook. See the
[release and recovery procedure](RELEASE.md) for hosted checks.

All 61 local integration scenarios passed against PostgreSQL and PostgREST.
The run started with 15 accounts and 306 transactions, including a separate
household with its first imported statement. When local test credentials
expired, Edge requests were denied. Renewing the isolated service restored
access. Three checks that assumed an empty household now verify the imported
rows, the exact dates with balance coverage and isolation between readers.
All 75 two-date currency comparisons across three readers reconciled to
independently calculated amounts. Tests of external messaging, bank
events, receipt storage and failed worker deployments used substitutes.
They do not establish bank availability, email delivery or production readiness.

### Cross-platform review, December 22

| Workflow | Finding and verification |
|---|---|
| Statement privacy | Two synthetic cards ending in 7780 had separate, masked source labels. A flagged description blocked the duplicate check. **Skip flagged rows** left only the $12 refund. **Keep full text** required a new preview and showed a $38.19 purchase and $12 refund, a $26.19 decrease. Discard left the ledger unchanged. Automated checks also cover dotted numbers in the original bank text and a card ending of 1284 that could be mistaken for income. |
| Recurring costs | A weekly $9.99 subscription starting January 1, 2027 showed 53 dates and $529.47 in the draft year. The saved December 22, 2026–December 21, 2027 view included 51 dates and $509.49. Moving the start to February 29, 2028 placed it outside that window. Deleting the test schedule restored $575.64 across 36 charges. A separate test kept a charge on the first anniversary available in the calendar and outside the total. |
| Days with purchases | After removing the temporary transfer, the browser showed $5,679.64 net cash flow. A separate database count found 13 posted expense debits on 9 of 21 completed dates. Ask Mintea showed 12 days with no recorded purchases and a three-day stretch starting December 3. With only Travel rewards selected, 10 entries fell on seven dates and 14 dates had no recorded purchases. Today alone returned no completed dates. |
| Split refund corrections | Tests reproduced a $20 split refund corrected to $15. Ask had counted the $5 bank adjustment as a purchase and broken a three-day streak. It now shows three days without a purchase. The $5 correction remains in the ledger and net spending. A separate $4.35 purchase outranks the correction when asking for purchases. |
| Split bill payments | Splitting a $140 posted debit into $85 and $55 made Weekly review show another $140 due. The forecast showed a $40 shortfall on December 23. In the corrected API replay, the calendar and Bills each matched the original once. The low before payday stayed at $100. Rejecting the match restored the shortfall. Restoring the match and removing the split both left $100. An outdated change failed, and a second household saw no payment. The forecast also excludes matched allocations from the everyday spending average. |
| Homepage animation | Losing the WebGL context could leave a blank illustration. During recovery, two different cups overlapped for half a second. The fallback now uses a 30 KB still rendered from the same model. Forcing loss in the browser showed one cup throughout recovery, with a fresh canvas. Reduced motion displayed the still without a canvas. The still fit at 320 and 390 pixels. Tests also cover a model loading after its canvas was retired. |
| Sample net worth | The phone welcome chart started in January and showed a $9,948.04 gain. Opening balances switched to December and $9,392.27. Regression tests for both phone platforms now check the same six-month gain, direct access to balances and a one-year selection that survives the return to Overview. |
| Sample links | A link to Maple Coffee opened Cove Market on a phone, and a link to the Groceries editor opened the list. Router and component tests cover links at startup, switching between links in an open sample, invalid parameters and returning to the original sign-in screen. |
| Keyboard and loading feedback | A category without posted expenses had an extra keyboard stop before Edit. Rendered web markup now shows just the edit action. Rows with purchases still open their entries. With reduced motion, the loading indicator remains visible without rotating, and pending buttons keep their name and busy state. |
| Android sample | On an Android 16 emulator, categorizing the $86.42 purchase left $781.90 in planned categories. Marking Radio Wave paid left $1,920.99 due. Increasing the monthly savings pace from $400 to $800 moved the projection from October 31 to August 31. At 200% text size, the welcome actions remained available, the calendar was legible and **Undo Beacon Internet payment** wrapped and worked. |
| Reordering Overview | At 390px, moving Budget to the top left keyboard focus on the page body. After the fix, focus moved to **Move Budget down**. Moving Savings goal to the bottom focused its Up button. Hide and Show kept focus on the same card and Escape returned to **Edit overview**. The two rows traded places over 170ms by default and moved immediately with reduced motion enabled. |
| Interrupted choices | In the browser, leaving a $999.35 sample grocery draft for a purchase review and going Back restored the $550 limit. One more Back returned to Overview. Categorizing the purchase from cash flow left $781.90 in planned categories. Returning focused **View all activity**. At 320px, an empty Add activity form scrolled to the summary and identified the missing account, amount and description. |
| Merchant search | Typing `ove Cof` and pressing Down twice reached Grove Coffee after Cove Coffee. Space chose it and returned focus. Discard left the $6.28 purchase unchanged. Creating a new merchant and clearing the current one have separate controls. |
| iOS dismissals | Three failing tests reproduced Budget and bulk Activity getting stuck when a scene disconnects mid-transition. Tests now disconnect layout effects, omit callbacks or deliver them during a retry. Budget, Activity, report choices, Ask and Search can recover without executing an earlier action. The tests simulate host behavior. The exact timing of native window reuse still needs hardware verification. |
| Forecast and investments | A single-debt forecast could deduct another $30 without a recent balance. Tests now require a current debt check. Investment return tests reject missing rows when a fresh balance or journal count disagrees with the completed read. The app separates account fees from external transfers and labels gains for positions with known basis. |
| A bank removes one side of a matched transfer | A simulated bank once turned a restored $12 transfer into both income and spending. Sync now paused before removal. A second reader could neither inspect the review nor approve it. The owner approved, withdrew and approved again. After refresh the remaining $12 was flagged. An unchanged repost restored both links and zero totals. A $13 repost left both entries unmatched and flagged. |
| Bank history | At 320px, the changed repost appeared as **Entry returned**. A link opened the current −$13 entry and returned focus when closed. An earlier exact match still read **Transfer restored**. Bank review headings followed the page and section hierarchy. |
| Cash flow | With the changed transfer, web, iOS 27 and Android 16 agreed on $8,513.36 net income, $2,834.72 net spending, $5,678.64 net cash flow and 66.7% saved for December 1–22. The prior period showed $5,514.09. Groceries opened $89.58, $103.50 and $132.40 purchases. A $22 credit reduced $325.48 of payments to $303.48 net spending. |
| Duplicate subscriptions | Web and Android showed two $14.99 Cascade Music schedules on separate accounts. Upcoming showed $29.98 due, and Subscriptions showed $359.76 for 24 charges. The review count initially read zero. After the fix, dismissal changed two to zero and restoration brought both back. Both schedules remained in the totals. Removing one plan in an isolated API test left $179.88. |
| Payday evidence | A categorized refund could suppress a matching planned or estimated paycheck and a missed-paycheck review. Tests keep the refund separate and preserve caution for unclassified deposits. Recurring estimates now group upper- and lowercase CAD history without pooling a separate USD charge. |
| Household dates | Device calendar rules in Pacific/Apia shifted December 30, 2011 to December 31. Calendar-only amounts, labels and intervals now retain the household date. Regression tests include Pacific/Kiritimati across the year boundary. |
| Keyboard choices | In the 320px web form, typing `0001` and pressing Down focused the $135.09 card. A second Down reached the $1,991.87 deposit account. Enter selected it. Space chose Groceries from category search. Discard returned focus to Add transaction. In account setup, searching for Canadian Dollar and selecting CAD changed the balance field and returned focus to the currency control. |
| Navigation | Enter opened the selected $800 savings example at August 31 instead of October 31. Back returned to Goals with $800 selected. The calendar kept the $14.99 payment and $1,920.99 still due. Sign in focused the heading, then Tab reached Email address. The Android switch-account page suggested an unavailable Google button. The revised native copy only asks for email and password. |

### December 22 follow-up

| Workflow | Finding and verification |
|---|---|
| First statement | At 320px, an empty household opened Import in Transactions. Creating a destination used to reset the selected file. After the fix, the same file supplied $18.56 on checking and $42.80 on a card across two separate account creations. Both receipts stayed marked complete. PostgreSQL held one entry per account, both private and marked for review. Overview showed $61.36 spent and $142.81 in net worth from the $200 balance and $57.19 debt. Searching for either Monarch Money or Rocket Money opened a fresh importer. |
| Slow account verification | With a 1.8-second delay, the returning screen initially cleared the file before checking the new account. A retest restored the selected source, focused Destination account and required another preview. Canceling a second account kept the original review. Saving it retained the file and required a new destination. |
| Business & rental | A tagged $100 expense corrected to $90 and $170 income corrected to $150 used to give $70 net. Regression tests now give $60 in both the statement and Reports. The CSV identifies the two corrections. A tag on one allocation does not pull in an untagged correction. |
| Sample chart | Hover showed February 25 at $67,637.57. Arrow Left from June 20 showed June 16 at $73,246.45. Home showed the first date and Escape restored $76,502.68. The yearly view fit at 320px and the three chart layers had zero animation duration under reduced motion. Gesture tests used simulated events. |
| Duplicate accounts | A 390px web review offered four matching balances. Changing one before confirmation invalidated the review. Focus returned to Preview. The new review showed three matches, one conflict and an unchecked choice. After opting in, PostgreSQL showed three verified dates. December 3 remained unverified at $1,011.55 and the current balance stayed $1,042. |
| Corrected bank splits | A $9 purchase had $7 and $3 allocations and a $1 bank correction. Overview, Reports and Budget each moved from $81.73 to $90.73 spent, with no income. Reports showed $6.78 in credits including a $5.78 refund. Removing the fixture restored $81.73. A separate SQL regression reproduced and then prevented a false $1 unallocated income alert. |
| Chart inspection | Keyboard selection in Overview showed $2,558.32 on December 12 and $2,476.59 on December 21. Selecting a date in Values kept the chosen point visible. Clear returned focus to the chart. Updates and canceled touch gestures no longer overwrite a newer selection. |
| Web navigation | Family and Investments each exposed one active main landmark. Focus followed the destination after loading. Closing a saved editor whose opening button vanished returned focus to the active page. |
| Native reports and deletion | A currency code in a Business & rental filename stopped the native CSV export. Tests now allow the generated filename and cancel a pending share when leaving Reports. Separate tests delayed a secure storage migration or a multi-part save during account deletion. The final cleanup ran after the earlier writes. Native file sharing and storage used test substitutes. |
| Removing a manual account | A change to a historical balance’s currency could leave a removal confirmation valid. Tests now cover an unknown currency confirmed as CAD and a CAD balance corrected to USD without changing the cents. Both removal APIs reject an outdated review. Retrying an identical correction leaves the new review valid. |
| Moving from another app | A synthetic Monarch statement had $87.51 out and a $5.78 refund. The user approved Restaurants on a purchase and refund. Only those two rows received it. All three entries needed review. No notes or tags were copied. A repeat preview found three exact matches and zero new rows. Simultaneous confirmations posted once. The API rejected a stale category and a destination in a previous household. |
| Import drafts | A Mint statement showed $7.18 out, $5 in and a $2.18 decrease. Close, Escape and browser Back prompted about the draft. Keep editing preserved the destination, choices and signs. Discard left the ledger unchanged. A Rocket Money file with several accounts required selecting the intended source. At 320 pixels, Add and Import remained visible on Transactions. |
| Holdings currency | A USD account could accept price and basis columns explicitly denominated in euros. The importer now rejects a conflicting code or symbol in a mapped money column when the row uses that amount. A blank optional cost basis remains blank. |
| Holdings preview | At 390 pixels, a EUR file in a USD account flagged line 2 and disabled Review. Replacing it with a USD file refocused Match CSV columns. Both amounts mapped automatically. Space and Escape returned focus to the column control. Keep editing preserved 12.25 units at $8.40, $102.90 in value and $98.75 of basis. Discard returned focus to Import CSV and left zero holdings. |
| Account switches | A successful save used to move keyboard focus to the page body. Both switches now stay focused after Space. With a delayed database response, Tab reached the next control while saving. Completion left focus there. The reserve finished private, visible and included in net worth. |
| Preview without a backend | At 1,440, 390 and 320 pixels the full homepage offered a demo and tour without sign-in links. The tour opened the $86.42 Cove Market purchase. Groceries left $781.90 in planned categories. In Bills, selecting June 22 and checking Paid reduced $1,935.98 to $1,920.99. Progress showed one of four paid and $14.99. Selecting July kept those totals. With all four marked, the remaining amount was $0. Clearing Beacon Internet restored $60 due. Reset restored $1,935.98. |
| Demo exit | The browser could reopen old sample edits after Exit demo. A 390-pixel retest kept the paid flag across Back and Forward within the visit. After Exit demo, Start free or keyboard Sign in, Back showed zero of four paid and $1,935.98 due. |
| Adding an import destination | At 390 pixels, an import already pointed to Willow Checking. Opening Add manual account, entering a name and choosing Keep editing preserved that name. Discarding the new account returned focus to Add manual account with Willow Checking still selected. |
| First balance history | Import kept the current balance at $2,476.59. A Dec 12 opening observation of $2,558.32 and Dec 21 close reconciled to an $81.73 decline (3.2%). Overview, What changed?, account history and posted cash flow agreed. A date before the opening observation had no balance. Clearing the selected point restored keyboard focus to the chart control. |
| Small-screen reports | At 320 pixels, selecting the third band of the cash-flow diagram opened the $2,100 rent payment with its merchant and date. The explanation stayed clear of the screen edge. The numbered lists offered the same evidence without requiring a precise tap. |
| Purchase timing | The Budget preview could open Cash flow before Plan had ever been visited. In a separate forecast, an $18.42 cost lowered the projected minimum from $32,352.42 to $32,334.00. With $32,350 to keep, $2.42 fit. The full amount put four daily closes below that floor by $3.73, $7.82, $11.91 and $16. |
| Short spending history | Three $100 expenses across 31 observed days used to imply a 60-day rate of $5 per day. Tests now require evidence back to the window start for every selected account. A scheduled-only comparison requires a deliberate choice when evidence is short. |
| Purchase with limited history | After choosing scheduled cash only, an $80 purchase from $2,476.59 left $2,396.59. That was $3.41 short of a $2,400 minimum for all 30 closes. Trying $76.59 reached the minimum exactly. Reset returned focus to the amount. In the December 22 replay, the limited-history warning appeared once. Choosing scheduled cash moved focus to the amount and the same comparison held through January 20. |
| Forecast account changes | Two $500 accounts and a $1,000 manual starting balance could leave an outdated $250 projection after hiding one account and testing a $750 purchase. With a $100 minimum, the regression now calculates a $250 deficit from the remaining $500. The web check started at $35,446.14 across three accounts. After entering $38,123.45 and hiding a private $3,305 reserve, two accounts gave $32,141.14. Restoring the reserve returned the forecast to $35,446.14. The entered figure stayed cleared. |
| Offline Android sample | On a Pixel 8 emulator the standalone APK opened without a backend. After $14.99 in June and $1,850 in July were marked paid, Android Back returned to the $70.99 remaining amount. Exit and reentry restored $1,935.98. |
| Android task preview | Even with a blank stored thumbnail, the Pixel 8 emulator could show a live account balance in Recents. The native cover now has its full dimensions when attached. The emulator showed an opaque cover over both Overview and the open account chooser. Returning to Mintea restored the chooser. |
| Android widget | At standard text size the Add, This week and review labels fit on a Pixel 8 emulator. With a decimal keyboard open, the Activity widget prompted before leaving an $18.42 draft. Keep editing preserved it. Discarding after opening the Bills widget showed December’s dates, the $2,100 posted rent, a $54.99 phone estimate and all five tabs. No transaction was submitted. |
| Android large text | On the Pixel at 200%, Overview actions stacked and Budget kept its exact daily amount. Selecting December 22 in Bills changed the agenda. After the fix, Activity put four filters in two rows and selecting Assigned showed its empty state. Returning to normal type showed the full This week label. |
| Midnight with a draft | A December 21 draft kept its original date and $18.42 amount after midnight. Reopening Add offered Use today. A launcher shortcut to Bills prompted before leaving, then opened December 22. The Bills widget also waited for the account chooser to close before prompting about a transfer. |
| Nested editors | A shortcut could stall after confirming two drafts because the second editor was still behind the first. A router test with a statement review and account creation now checks each decision in order, cancellation, a save in progress and a change of reader. On the Pixel, the Bills widget prompted first about a new investment account, then about the transfer beneath it. Keep editing restored the transfer. A second widget launch and discard opened Bills. The ledger still held eight accounts and 303 transactions. |
| Interrupted saves | Hiding an editor during an in-flight save could leave the form busy after it returned. Four failing observer tests passed after updating TanStack Query. They cover successful and failed saves that finish before or after the editor returns. |
| Removed Family accounts | The list hid a removed account while a direct request could still return its balance. The new policy excludes deleted and merged sources from live reads and writes. PostgREST returned no card or balance history after removal. Owner recovery restored the card privately with its original limit and history. Previously downloaded copies remain outside Mintea. |
| Manual credit limits | In the phone browser, reducing the limit from $12,500 to $12,000 moved usage from 14.9% to 15.5%. Restoring the limit restored 14.9%. The $1,864.51 owed, all 451 balance snapshots and their database revisions stayed unchanged. A separate CAD fixture exercised stale requests, credits, over-limit balances and clearing the limit. |
| Decimal input | The French web Add activity form could interpret `1,234` as 123,400 cents. Money forms now reject that three-place amount in comma-decimal locales. The browser blocked Save for this limit and treated `12500,00` as the existing $12,500.00. Investment quantities still allow six places. Saved Activity filters retain their original cents. |
| Budget preview | A $400.57 grocery test raised net spending from $303.48 to $704.05, $24.05 over the limit. Flexible room fell from $1,198.28 to $797.71 and daily room from $108.93 to $72.51 over 11 days. Repeated resizing and closing left one summary. The preview created no transaction. |
| CSV review | Clearing the parent reference in an exported split could add $25 of an allocation to its $100 parent. Generated CSV tests now withhold inconsistent rows and repeated IDs. A linked transfer retains a review hint without identifying its counterpart. Relinking remains manual. |
| Browser controls | At 390px the report period sheet focused the selected row. Escape kept the original month and returned focus. The entrance measured 250ms normally and 0ms with reduced motion. With a simulated slow request, Edit account and its access check both used the dark surface. |
| Calendar recovery | A suspended dialog could intercept clicks on Retry. After simulated loss of calendar access, retry was clickable and restored the report start date. A Family report retained its title, account and proposed reader but required sharing review again. |

### Release review

| Area | What changed and how it was checked |
|---|---|
| Bank exports | The web picker rejected a Windows-1252 file before preview. The UTF-8 retry preserved “Café Horizon”. A semicolon statement with a zero credit skipped an invalid three-place debit and asked for a four-digit year for `31/12/99`. Only the valid $25 debit entered the preview. |
| Fractional holdings | In the 390px dark theme, the file’s `12,375` price offered 12375 or 12.375. The wrong choice blocked review of `0,250` units. Decimal comma showed 0.25 units, $3.09 estimated value and $2.80 cost basis. Discard returned focus to Import CSV. |
| Kept bank history | In a 390px browser, matching amounts with an unknown currency and CAD both required review. Confirming only the first as USD restored a second point to the chart. A second tab saved $15.75 on the other date, blocking the older $14.50 review. Refresh cleared the selection. PostgreSQL retained $12.35 and $15.75 on those dates and $1,289.32 as the current balance. |
| Android release builds | Changing only the public client settings left Gradle using an older bundle. Rebuilding the embedded JavaScript now gives the offline sample and local test APK distinct client settings. The iOS simulator packages also passed the switch. Both platforms passed signature checks with local test identities. |
| Household calendar | A member who had moved between UTC+14 and UTC−12 could lose a valid endpoint and gain a date outside the 90-day comparison window. The four failing boundary cases now pass using the household calendar. A same-value bank refresh verifies only the household day of the observation. |
| Spending questions | On Dec 21, $2,821.72 of net expenses over 20 completed days gave $141.09 per day and $987.60 per week. Weekend groceries opened three charges totaling $325.48. All six weekend days counted. |
| Negotiation | A $15.99 monthly plan and $24 in switching fees gave a break-even target of $13.99 monthly. A $12.99 quote saved $12 over 12 charges, with a July 26 break-even date for a Dec 26 start. No provider was contacted. |
| Forecast | A past-due bill without a funding account now prevents an unqualified purchase or payday comparison. Blank or reference-only payroll descriptions can no longer create a paycheck prediction. |
| Overview | At 1,366 pixels the chart metric, range and currency share the first row. At 320 and 390 pixels the range moves to its own row. The account totals are labeled as latest balances while exploring a previous date. |
| Connections | Setup can be retried after an unavailable script or a stalled token request. Tests use SDK substitutes. The 45-second deadline ends before the bank flow opens. A missing native exit can require restarting the app. |
| Loading | The label keeps its space during a save. The indicator follows the action color and stays out of the accessibility tree. A live Reduce Motion change overrides a pending platform read. |
| Email | Paused dispatch returned a retryable response and left 14 queued reminders unchanged. A separate simulated provider exercised successful handoffs, suppression, complaints and bounces. |

### Findings after the first review

| Area | What changed and how it was checked |
|---|---|
| Manual setup | With only a $254,317.99 property, Add transaction explained which accounts can hold entries. Creating a private $30.15 cash account returned to that account and brought net worth to $254,348.14. Both fixtures were removed after the test. |
| Family sharing | Selecting Family listed the other member and blocked creation until confirmation. Changing visibility cleared the choice. The API rejected stale membership and unreviewed sharing. Simultaneous identical requests created one account. |
| Older clients | Stale writes returned 409. The new private visibility, revised name and $67 budget survived. A bank disconnect requires a reviewed choice about keeping its history. |
| Subscription prices | With two prior $15 payments, two concurrent reviews of a $20 payment produced one change. Earlier dates still matched at $15. A duplicate earlier charge reopened that month for review. Price changes made before this migration cannot be reconstructed. |
| Privacy | Hiding Overview removed amounts, names and chart values from the visible controls and accessibility tree on web and iOS. A second web tab concealed its contents too. Revealing one tab left the other concealed. Other destinations continue to show details. |
| Keyboard | Closing an Overview transaction returned to its $6.28 purchase. Closing Weekly review and account creation restored their opening controls. Account types used three columns on desktop, two at 390px and one at 320px. |
| Cash forecast | With $100 entered as opening cash, the first shortfall was $2,104.07 on Jan 2 and the largest was $2,173.60 on Jan 19. Adding the first amount delayed the shortfall by a day. Adding the second brought the low point to $0. The form refused $0.001. |
| Family and Reports | Incoming and outgoing cash were $8,523.36 and $2,843.72. Reports paired a $22 credit with its expense and showed $8,501.36 income and $2,821.72 spending. Both calculations left $5,679.64. |

### Earlier development checks

These checks describe the fixture and build at the time of each trial.
See the [mobile verification record](IOS_ANDROID_PLAN.md) for device coverage.

| Flow | Observed result |
|---|---|
| Demo feedback | In the web preview, assigning Cove Market to Groceries left $781.90 in planned categories. Escape restored the $550 grocery limit and the opener. Space marked Radio Wave paid, changing scheduled bills from $1,935.98 to $1,920.99, and restored the original amount on a second press. |
| Currency evidence | A later unknown observation superseded an earlier verified one. A USD observation in a CAD account stayed separate. The chart preserved known zeroes, identified partial coverage and retained source dates. The same checks covered the older chart entry points. |
| Upgrade and currency history | PostgreSQL 17 applied the new migrations through `20261221043000` to the local household database. All 2,708 manual balance records kept their account currency. Across two viewers, 50 independently calculated comparisons matched the API results. In separate upgrade fixtures, a bank observation for 7,500 cents rejected USD, then verified CAD on refresh. The older date stayed unverified. |
| Existing bank splits | An upgrade fixture with a previously changed parent received one adjustment. Hide, Restore, both Undo paths and a later bank correction kept the generated row aligned with the original while leaving the user’s allocations unchanged. |
| Monthly renewals | At 320px and 1280px, three subscriptions totaled $575.64 for 36 charges. May showed $47.97. Opening Forma Studio’s $12.99 payment selected May 18, 2027. **Return to monthly charges** reopened May’s three charges and restored focus to that payment. |
| Activity search | A Cove Coffee search returned 16 matches with −$95.22 posted and −$6.75 pending at 320px, 390px and desktop width. At 320px, the text area grew from 48px to 204px and the whole merchant name fit. |
| Goal cards | At 320px and 768px a $240 balance and $1,200 goal appeared together. The card showed 20% progress and $960 remaining. At $100 per month the estimate was October 2027. |
| Sign-in continuation | A fresh /budget visit lost its destination when the router mounted before the private tabs. After the fix, the local sign-in screen identified Budget. Signing in opened Budget with $1,198.28 remaining. Only fixed page names can be resumed. |
| Keyboard and small screens | In the in-app browser, Tab, Enter and Tab moved from Skip to content to Budget and then Previous month. The title was Budget · Mintea. At 320px both themes showed $2,821.72 posted and $4,020.00 in category limits on single lines. At 1280 × 720 the appearance controls ended at 712px. |
| Subscription comparison | Two tracked monthly estimates of $12.99 and $18.99 produced 24 expected charges from Dec 21, 2026 through Dec 20, 2027. Selecting Cinema Club showed $227.88. Adding Forma Studio gave $383.76. No cancellation was requested. |
| Spending questions | A question about rising restaurant spending returned the actual decrease. The drop from $117.77 to $101.50 matched $11.68 less at River Kitchen and $4.59 less at Elm Bakery. Cove Coffee had one purchase in each comparison period. Each opened the corresponding $6.28 or $7.29 charge. |
| Recorded sales | The downloaded CSV kept 1.25 units, $105.01 gross, $1.02 in fees, $80 basis and a $23.99 realized gain. The second sale preserved 0.000001 units and $12.33 net with blank basis and gain. Annual net proceeds were $116.32. A year with no records offered no export. The $182,455.01 account balance stayed unchanged. |
| Build configuration | A cached QA client leaked into a normal export. After isolating Metro transforms, [nine exports](IOS_ANDROID_PLAN.md#verify-which-backend-the-app-uses) distinguished local, demo and ordinary builds. All 21 Expo Doctor checks passed. |
| Bills from Overview | In Chrome Person 1 the seven-day view showed $119.98 for Dec 21–27. Overview showed $2,251.96 for Dec 21–Jan 19. **See all** set the window to 30 days, focused Due soon and showed all six charges, including the three in January. |
| Daily room | December’s $1,198.28 left across 11 days including Dec 21 yielded $108.93 per day, rounded down. The same $4,020 plan before spending gave $129.67 per day across 31 days, a difference of $20.74. |
| Web recovery | With the local Budget script unavailable, the app showed a reload option. Plan still held a $500.01 purchase on Jan 5 and a $29,500 minimum. Restoring the file and reloading opened December with $1,198.28 remaining. See [initial script sizes](LANDING_PAGE_EVOLUTION_PLAN.md#web-startup-and-page-recovery). |
| Purchase preview | The lowest close went from $29,867.54 to $29,367.53. The suggested $367.54 cost left $29,500.00 at the lowest date. A date beyond the forecast returned focus to the date field. Reset returned to amount entry. |
| Investments without positions | The $182,455.01 recorded balance was visible before entering positions. With no cash flows the $182,066.07 starting value gave +0.21% over Nov 20–Dec 20. A hypothetical −0.37% benchmark showed a difference of 0.58 percentage points. Editing the rate cleared the comparison. |
| Family goal retry | Concurrent $10.13 requests recorded one addition. After the partner withdrew $2.01, replaying that request reported removal. The $10.38 total, progress revision and journal stayed unchanged. |
| Report download | The saved PNG from Chrome Person 1 showed Net inflow, Amounts hidden and Activity recorded for income and spending. It included the dates and USD, with no amounts, account names, merchant names or transactions. With explicit inclusion, the downloaded image showed $8,501.36 income, $2,821.72 spending and $5,679.64 net. A fresh preview opened with Include exact amounts off. |
| Settings draft navigation | Searching for drafts and pressing Down and Return opened the time zone draft. After discarding it, Review 1 draft focused the name. Discard and reload restored the original name. |
| Signed-in iPhone | The [iPhone 17e simulator](IOS_ANDROID_PLAN.md#signed-in-checks-on-iphone) showed $197,375.64 in net worth, $1,198.28 in budget room and $5,679.64 in monthly cash flow. Ask Mintea and the comparison screen reconciled to the same cash flow. |
| Settings drafts | Two concurrent saves for each of display name, household time zone and bank phone label produced one accepted change and one stale save. A partner could not change the owner's phone label. In Chrome Person 1 a name and time zone edit produced a two-result list without either draft value. |
| Statement overlap | A CSV hold blocked import until expiry. Two simultaneous approvals then added one purchase. A late bank posting matched its authorization date 12 days earlier. An edit invalidated the original review. Hide preserved the note, Undo restored the entry, and a second candidate outside the selected range withheld the suggestion. The bank balance stayed unchanged. |
| Recurring savings | A January 31 contribution retried concurrently added $130.01 once. Skipping February 29 advanced the next review to March 31. A $30.01 linked deposit counted in December, the receiving account's posting month. A later edit removed it from verified totals. Receipt actions changed neither saved cash nor account balances. |
| Budget deadlines | With a two-day deadline, a private funding check of $450.01 changed the owner's alert to a scheduled expense while a partner kept an unread funding review. Snoozing one notice left the partner's visible. An unrelated reader had no access. No email delivery was queued. |
| Android keyboard | In the Pixel 8 emulator, the preview and Apply and Cancel buttons stayed above the numeric keypad. A $10.01 Subscriptions limit showed $0.98 over and left $798.33 across planned categories. Doubling the monthly contribution from $400 to $800 moved the projected date from October 31 to August 31. Android Back returned to the sample and Reset restored $868.32. |
| Android Release | Installed the locally signed ARM64 test APK on an Android 16 Pixel 8 emulator. The $86.42 purchase preview and resulting Subscriptions budget both showed $97.41. The packaged permission check detected gallery access from a dependency, then passed after the exclusion. |
| Family bills and keyboard search | Chrome Person 1 confirmed a $48.50 received schedule. Selecting Jules, reviewing and stepping back kept the checked state. The $67.35 share reached Jules only and withdrawal removed it. Escape restored focus and the 30-day total stayed $2,319.31. Command-K and two Down keys opened Display name. A draft survived switching to Reporting time zone. Discard restored Alex. |
| Sale reconciliation | Local API checks covered partial units down to one millionth, $64.71 of selected cost and fees, $64.31 remaining, concurrent duplicate requests, undo, a later edit that blocked undo and release for correction. A member could see the holding and could not read the private journal. Cash, positions and transactions stayed unchanged. |
| Merge evidence | Local API checks showed the same owner-only archive counts and kept account before and after a simulated disconnect. A second household member and an unrelated user could not read the merge. |
| First visit | Chrome displayed the revised homepage and preview at desktop and phone sizes. A proposed $800 limit carried into the fictional household. Changes to activity, bills and goals reset without a sign-in. The compact sign-up form remained reachable at 320px. |
| Weekly check-in | Overview, Budget and Reports agreed on $2,821.72 of posted spending. Reports showed $8,501.36 income and $5,679.64 net. The review shortcut opened three eligible rows. Hiding and restoring an account worked in the browser. |
| History | The local API returned all 1,827 daily points in a five-year interval. The chart query now disambiguates the account relationship in PostgREST. Keyboard input exposed the dated value of $197,602.50 on December 19. |
| Transaction corrections | A $6.28 transaction split 75/25 into $4.71 and $1.57. A 125% allocation was blocked. Removing the split restored the original row. |
| New household | Manual balance entry rejected $2,450.825 and saved $2,450.82. A CSV preview accepted two transactions and excluded three pending, split or currency-mismatched rows. Both new entries went to review. |
| Portability and privacy | API checks covered a 1,204-row CAD round trip, a 1,487-row paged export, private plans, stale edits, and account-dependent alert visibility and delivery suppression. |
| Plaid simulation | Real local Edge handlers with simulated upstream responses recovered an interrupted transaction page, discovered two private accounts, enforced refresh cooldown and preserved user edits through posting. No bank was contacted. |
| Manual history and budget | A second dated balance of $2,210.47 and current $2,450.82 reconciled to +$240.35. Two posted groceries entries ($25.23 less $4.99) left $20.01 under a $40.25 limit. Overview reopened December after Budget had been set to November. |
| Responsive navigation | Browser checks at 320, 390 and 768 CSS pixels exposed a clipped monthly cap and controls crowding an empty setup. Both were corrected. The Overview editor saved order, reset it, and restored keyboard focus on Escape. |
| Demo-only build | A direct link to New transaction opened the welcome screen. Assigning the fictional $86.42 purchase reduced remaining room from $868.32 to $781.90. Exit and re-entry restored $868.32. |
| Weekly targets | December 1–6 received $7.79 of a $40.25 plan. December 7–13 showed $20.24 posted, $9.09 allowed and $11.15 over. Entering $14 a week proposed $62 for December. A second view set $55.50 during review, and the first view required another confirmation before changing that cap. |
| Scenarios | A $300 monthly income reduction plus a one-time $720.49 February expense left $4,679.51 over six months. A three-month alternative compared only the first three months. The difference was $1,170.49. The 60-day daily forecast also incorporated both income changes and the February cost. |
| Navigation | In the production web build, Overview, Accounts, Budget and Weekly review matched their URLs. The review opened Reports for December 15–21 in USD. Keyboard search opened the intended Plan and Settings sections. Escape returned focus to the original control. |
| Archive | A local API trial read 2,255 and 2,706 balance rows in different access scopes. Tests check integer precision and changed visibility before saving. |
| Interrupted operations | Local Edge tests covered private receipt upload, download and removal, owner-only duplicate merges, and retry after a failed last-connection removal. |
| Receipts and exports | A synthetic PNG uploaded through Chrome matched the downloaded file byte for byte. Scoped CSV and JSON files matched the two entries and omitted receipt filenames, owner IDs and bank connection details. |
| Savings | A dated $79.68 addition raised $420.32 to $500 against a $2,000 goal. The contribution history and projection agreed. |
| Weekly review | At 320px, the current seven dates had no spending. The prior seven showed $20.24 and opened both supporting transactions. Ask Mintea returned the same total and evidence for groceries. |
| Subscription review | A $9.49 monthly bill showed $113.88 annualized. Recording a cancellation removed future dates. Undo restored them. The exported calendar held 12 distinct reminders from December 24, 2026 through November 24, 2027, each with a one-day alarm. |
| Cross-tab updates | Marking the bill paid removed it from a second, already open Overview. Undo restored the bill without a manual refresh. Only a refresh signal travels between tabs. |
| Midnight rollover | At 1280px and 375px, Overview advanced from December 20 to 21 in the Pacific time zone without a reload. The net worth series grew from 31 to 32 dated values. |
| Layout and context | The monthly cards align with the chart on the desktop. A reader selected the one-month bar chart, changed appearance, navigated to Accounts and returned. Both the URL and the selected graph matched the screen. |
| Dated questions | Chrome showed $25.23 for December 10 in either English or ISO format. December 10–11 returned $20.24, including the $4.99 credit. The prior Monday through Sunday had $0. A request crossing a gap in the loaded periods prompted a new date selection. |
| Calendar | Keyboard navigation reached February 29, 2024. The end-date calendar blocked days before the start and after the reporting day. The first Escape closed the picker and restored focus. The second closed the form. |
| Receipt items | Two $10 items on a $25.23 purchase received adjustments of $2.62 and $2.61. The grocery refund left $7.63 in groceries and $12.61 in pharmacy. Reports, Ask and Budget agreed. Removing the split restored $20.24 in groceries and $20.01 left. |
| Concurrent edits | A second household member’s tag change blocked a pending split replacement and removal. Reloading preserved both child IDs and the new tag. A stale budget destination rolled back a two-limit reset. Reopening saved both limits and preserved the fixed assignment. |
| Account forecast | An API trial included $21.11 on checking and $28.21 on savings. An unassigned $9.83 payment appeared separately. Only the pooled forecast included all three. Another member could neither see nor mark a private overdue bill. |
| Merchant undo | A member changed three merchants and restored all prior assignments and override flags. Retrying did not write again. Another editor, a newer batch, a lost sharing grant or one stale memo blocked the undo. |
| Shared activity | A local API trial assigned two shared purchases to different members. Each filter returned its one matching row. The archive kept the grouping without user IDs. Making the account Private removed both labels, including after sharing it again. |
| Native startup | The initial iOS 27 simulator build crashed before loading JavaScript. Enabling Expo scene support fixed launch. Xcode built and installed the app, React Native ran its main entry point and the native Plaid module loaded. |
| Native runtime | The locally signed iOS 27 simulator passed [18 runtime checks](IOS_ANDROID_PLAN.md#current-state) in Hermes. The test used a loopback identity service and a separate entry point. See the signed-in simulator results above. Physical device checks remain. |
| Budget concurrency | One database session posted a $49.02 Family charge while another tried to carry a $100 limit. Copy waited for the first write, then rejected the stale preview. The refreshed preview carried $50.98 and wrote a fixed $150.98 limit once. A private charge left the Family preview unchanged. |
| Bill concurrency | Only one of two requests marking a due date paid succeeded. That mark prevented an outdated stop-tracking request, amount change and hide action. Editing the amount blocked an old date confirmation. Undo with fresh revisions removed the mark. |
| Organization | The local API returned 1,006 test tags. One member saw one use and the other saw two. A shared category with an inaccessible charge or a budget was protected. Reviewed reassignment preserved both dates and amounts. Direct category and group deletion were denied. |
| Family reports | The local API paged through 1,005 personal views and 1,006 publications. A chosen member opened five checking entries. Other accounts stayed outside the view. The service rejected a private account, an outsider and a stale recipient. Only the publisher could withdraw. |
| Spending calendar | Chrome showed December 7–13 with $25.23 in charges, $4.99 in credits and $20.24 in spending. Both supporting entries appeared under the week. The first week stopped at the month boundary and showed no spending. Keyboard focus advanced from December 1 to 2. |
| Balance dates | The chart distinguished the recorded November 20 and December 20 balances from the carried December 21 amount. The one-month view labeled November 21 as carried from November 20. The exact change was $240.35. |
| Plan layout | At 1280px the initial screen showed the $2,441.33 forecast and first low date. Starting from $5.12 produced a December 24 shortfall of $4.37. Checking alone excluded the unassigned bill. At 375px, contribution, account link, editing, projection and history were visible together. |
| Refocusing the browser | Chrome showed Budget with an Accounts address after switching focus. Repeating the sequence after the fix retained the Budget address and an unsaved $55.56 draft. Escape returned to Set monthly cap. Back and Forward restored Budget and Reports. |
| Weekly cap | With two sessions, the cap save waited for a $49.02 charge and rejected the stale preview. The same happened for a change from fixed to flexible. A private charge affected only its reader. A fresh shared review updated $62.00 to $83.33. |
| Family review queue | With one result per page, two assigned entries went to one member and one to the other. Filtering by both reviewer and attribution found the intended row. Completing the review cleared its assignment and preserved attribution. A private account returned to Family with no reviewer. |
| Investment return | Two manual balance observations and a $200 midpoint deposit returned 5.00% for a $55 increase after deposits. The owner could correct a daily total. Repeating the original save was idempotent. A stale correction, duplicate day and partner write were denied. The journal left the partner's archive after a change to Private. |
| Family savings | A $10.13 contribution and a $2.01 addition made $12.14 for both readers. Duplicate requests counted once. Two pages reconciled 27 entries. Removing a contribution, leaving, closing and a concurrent edit affected only the authorized scope. |
| Transfer archive | A paired transfer kept both references for a reader who could see both accounts. The partner with access to just one account saw no identifier for the private counterpart. |
| Time-weighted return | The same balance series from $1,000 to $1,430 with a $200 midpoint deposit showed 20.91% Modified Dietz and 21.00% time-weighted in the local API trial. Moving the deposit to an unvalued date disabled the second result. Correcting the recorded balance invalidated the prior review. |
| Card statements | A $1,313.78 statement with a $39.91 minimum produced one $408.82 payment plan after concurrent saves. A unique paired payment on the chosen account settled it. An ambiguous pair or a different account left it open. Access loss hid the plan. |
| Draft protection | In Chrome, Back, Escape and the editor’s Close action offered a choice for a changed transaction. Keeping the draft restored memo focus and the URL. Discard returned to the Reports calendar. Forward reopened a clean entry. |
| Entry forms | In Chrome, Return on a malformed email kept focus on the offending field in sign-in and reset. A four-character sign-up password focused the password field. Returning from recovery preserved the draft address and cleared the password. |
| Settings search | In Chrome, Return on “dark” focused the chosen theme. Up and Down switched between CSV import and export. With that search open, ⌘K found sign-out and opened Access. Escape returned to the correct action for both Sign out and Switch account. |
| Upgrade | [A populated upgrade test](../tests/populatedUpgradeMigration.test.mjs) applies the branch migrations over the earlier schema, including pending edits, ambiguous rule recovery, existing property values, balances and private goal history. |
| Portfolio | Local API trials covered dated quantities and prices, corrected observations, owner-only writes, private account visibility and export scope. |
| Tagged statement | In Chrome, two overlapping tags returned six USD entries. Income was $2,000 less a $250 reversal. Expenses were $720 plus $280 less a $150 refund. Net was $900. The $2.49 unclassified entry stayed outside totals. The 656-byte CSV matched the reviewed file, including its byte-order mark. |
| Foreign entry in a USD account | Business initially lost the currency switcher. A separate scoped read found a posted CA$600 entry. Switching back to USD restored six rows and $900 net. Both tags stayed selected. The other household member received no currencies for this private account. |
| Split filters | Searching Flooring returned the $1,000 original and the $150 refund. Adding Short stay returned the $720 allocation. The parent tag Workshop and Home & Garden returned $280. Pending and posted daily amounts and CAD and USD were separate. |
| Tag plans | A private $1,000 Workshop cap included $1,002.49 in charges and $150 of credits. Four posted entries explained $852.49 net and $147.51 left. A hidden account stayed in scope. Removing the cap returned focus to the empty state. |
| Keyboard and cents | At 320px, a $350.75 weekly amount produced a $1,553.32 December allowance. Edit target returned to the saved input. A $101.01 quarterly target with $20 already set aside scheduled $27.01, $27 and $27. Later three-month cycles proposed $33.67 per month. |
| Statement validation | A $20 payment remained focused with a range of $39.91 to $1,313.78. Return on $408.82 moved to the funding accounts. Review showed January 12, 2027. Back retained the amount. Cancel and both Close buttons restored the two opening controls without saving. |
| Account visibility | At 320×600 the first account now fits before the navigation bar. Searching Workshop identified a hidden match. Revealing the $897.51 account left net worth at $198,273.15. The account link narrowed Activity to that account. |
| Receipt gallery | The local receipt service returned an existing PDF and two new PNG fixtures. Repeating the same request returned one attachment. Different bytes of the same size and a replay after deletion were rejected. A partner who could read the transaction could not download the owner’s receipt. Storage was simulated. |
| Recovery after bank changes | A synthetic USD split of $35 and $3.57 was set aside after a bank correction to CA$49.26. A reversal restored the original allocation IDs, amounts and memo. Live provider order and timing remain unverified. |
| Investment performance | On recorded balances of $1,000, $1,300 and $1,430 with a $200 midpoint deposit, the local API and return calculation produced 20.91% Modified Dietz and 21.00% time-weighted. |
| Household transitions | Populated database fixtures blocked a join that would remove a private cap for a deleted tag or a creator’s still-open Family goal. Removing the cap or stopping sharing allowed the otherwise eligible join. |
| Statement check | Five posted CAD entries moved an opening $500 to $595. A closing $590 showed a $5 shortfall. $595 matched. The check counted a hidden fee, a split and a linked transfer once each and left out pending activity. A posted USD row paused the result. The API also returned 1,013 entries. Balances and snapshots stayed unchanged. |
| Category suggestion | After three independent corrections at the same merchant, a $17.13 purchase offered Groceries. Discard kept Restaurants. Saving the suggestion updated the category without adding training evidence. A partner could not read that personal suggestion. |
| Bill windows | A synthetic agenda showed $219.98 for seven days, $2,359.98 for 14 and $2,391.96 for 30. The one-time concert had no offer comparison. At 320px the date, amount and bill name remained visible. |
| Offer review | A $20 monthly bill cost $240 a year. Three $10 months followed by $25, plus a $5 fee, cost $260. For an $80 bill, a $60 offer with a $70 fee first broke even on April 30 and stayed ahead. A promotion ending before February 28 moved that date to March 31. |
| Savings and Budget | $40 recorded against a $100 plan left $60 to set aside. The preview reduced $1,198.28 of room to $1,138.28. A $15.25 adjustment left $84.75 and $115.25 of a $200 cash amount. An $85 adjustment was blocked. The next month started with the full $100. |
| Deadline pacing | With $240 saved toward $1,200, moving a February 27 deadline to February 28 added one month-end. The required pace fell from $960 to $480. The projected amount at $100 per month rose from $340 to $440. Removing the date preserved the plan. |
| Alert delivery | On loopback servers, 15 email recipients and 14 push users exercised opt-outs, quiet hours, read state, late access changes and retries. Signed synthetic bounce and complaint events suppressed eligible mail. Transient failures, changed addresses and unrelated messages did not. No real messages left the machine. |
| Manual edits | A negative balance typed with a decimal comma saved as −CA$20.25. Back and Escape protected the draft. Re-entering the identical amount left Save disabled. Discarding a history edit restored focus to History. |
| Stale removal | A second writer changed an entry while removal was open. The app refused the stale review, focused **Review latest details** and returned to Cancel after refreshing. |
| Pasted receipt | A CA$11 receipt accepted two item amounts and explained five excluded lines. The saved split contained CA$4.51 and CA$6.49. The original stayed at −CA$11 and none of the pasted text was stored. |
| Family history | The owner saw 20 changes followed by two older records in Chrome. The archive preview counted all 22 changes, five Family-visible and two Private accounts. |
| Dated rates | A local administrator import loaded 65 ECB publications. Overlapping daily and historical imports added zero duplicate records. A material quote change rolled back the test batch. |
| Combined net worth | The browser and PostgreSQL agreed on US$197,444.73, CA$285,044.23 and €184,458.83 using the December 18 rates. A second member could not see the two private CAD accounts. |

### Follow-up review

| Flow | Observation |
|---|---|
| Explaining net worth | In Chrome the six-month increase was $10,503 across five USD accounts. Assets rose $8,481.99 and debt fell $2,021.01. The auto loan opened at $17,391.64 on June 21 and $15,356 on December 21, carried from December 20. The local API matched all 27 account comparisons in eight visible metric views across three readers. |
| Narrow chart | At 320px all six ranges fit. View values paged from 1–12 to 13–24 and back. Home selected $186,872.64 and Escape returned to $197,375.64. |
| Navigation | The web link callback used to replace Expo Router navigation. In Chrome, closing Family returned to its launcher on Overview and closing Weekly review restored focus in More. |
| Scanned items | On an iOS 27 simulator, Apple Vision read the first letter of Tax as Cyrillic on a synthetic PNG. The calculator treated it as a third purchase. With the fix both PNG and JPEG returned $4.49 and $6.46, three excluded lines and an $11 total. Invalid bytes were refused. |
| Statement import | Synthetic Apple Card headers showed that USD amounts could enter a CAD account. The parser now checks amount header, row and destination currency. Monarch’s Original Statement is also used for matching. |
| Interactive homepage | In the browser, assigning the $86.42 charge reduced planned room to $781.90. A $14.99 bill left the agenda and the $800 monthly choice cut the estimated time to two months. The full preview kept all three edits. Reset cleared the link parameters. Refresh showed the original budget, bill and goal again. |
| Direct links | A fresh visit to `/#how` used to show the top of the page. The section now receives focus when the page mounts and Tab advances to See sample accounts. |
| History dates | A reversed range was refused. Comparing December 20 and 21 identified a shared reading, and the auto loan comparison showed $2,035.64 less owed since June 21. |
| Currency comparison | For November 21 to December 21, Chrome and PostgreSQL showed $196,682.25 to $197,444.73. The $762.48 change consisted of $777.27 in balance changes, −$0.76 from FX and −$14.03 from a newly represented account. Rates came from November 20 and December 18. Both members’ estimates matched separate calculations across all 25 display currencies. One missing closing observation withheld the comparison. |
| Duplicate accounts | Matching manual entries remained separate and bank overlaps counted once. Changing a memo without changing the count blocked an older review. A simulated final disconnect was resumable. |
| Budget target | In a nine-month schedule, January’s reserve stayed separate from February’s $450.01 expense. Two simultaneous checks wrote one record. A partner could set the due date and could not read the other member’s balance. A correction invalidated an older archive preview. |
| Pending import | A synthetic $12 charge previously counted twice after CSV import and bank posting. The preview now sets possible matches aside. A separate review covers posted overlaps when the bank arrives after that wait. |
| Overview actions | At 320px the Weekly review action was cut off. Add, This week and 3 to review now fit in one row. The review shortcut opened the three identified transactions. At 375px and 390px all six chart ranges shared one row. At 1280px the header, chart and monthly summaries fit above the first rows of activity and bills. |
| Dated history corrections | A CAD file contained 19 new dates, two differences and one identical reading. Keeping one stored value and accepting the other saved 20 changes. Returning to the expanded comparison showed a US$756.51 increase. The latest CA$120 reading stayed unchanged. A missing closing observation withheld the total. |
| Budget keyboard flow | A $450.01 target opened from its February calendar item. The saved date was ineligible for a repeat save. Escape returned first to the date field, then to the edit control. Correcting $159.99 to $160.01 kept both records, restored focus and showed $290 still needed. |
| Manual creation | In Chrome, `221.499` showed the cents error and kept focus. `221,49` showed $221.49 and moved to the selected sharing control without saving. Creating and removing the account each returned to Accounts. |
| Private recovery | A $221.49 account was initially visible to a partner. After removal only the owner could review it. A stale revision was rejected. The restored account had two posted transactions, one hidden, one pending transaction and one balance snapshot. Neither the partner nor the unrelated reader could read the private records. Back restored focus to the selected removal. Return on the success link opened the account. Closing it returned focus to the link. |
| Family exit | The local API rejected a stale departure after a new alert and kept the original ledger visible to its owner. A retry returned the same personal workspace. A later deletion originally failed because of former alerts. The migration now retires them and lets the old household and departing sign-in be deleted independently. |
| Family bills | A named recipient could read a $67.35 schedule without access to the owner's bill record. Editing it to $67.80 revoked the old view. A dismissal also invalidated an older sharing review. In Chrome, sharing and withdrawing the original schedule left the 30-day agenda at $2,319.31. |
| Native sample | In the iOS Release app, Groceries reduced available room by $86.42 to $781.90. The $14.99 Radio Wave payment left $1,920.99 expected. Revisiting the sample menu retained both changes. |

At the 145-migration checkpoint, both workspace typechecks, the append-only
migration check, all 1,328 Node tests and a production-format web export passed. Local
PostgreSQL applied 145 migrations through `20261221036000`. The iOS 27
simulator installed and launched a locally signed Release build. These
checks used synthetic data and local providers.

### Earlier test runs

These intermediate checkpoints used synthetic data and local providers.
The checks in the first section cover the current development build.

| Stage | Observed results |
|---|---|
| Before the 145-migration checkpoint | 1,299 tests, 43 integration scenarios, both workspace typechecks and migration validation passed. |
| 134 migrations | 1,234 Node tests, both typechecks, migration validation and a production-format web export passed. |
| 128 migrations | Both typechecks and 328 targeted tests passed. The preceding full run passed 1,099 Node tests, both typechecks and migration validation. |
| 108 migrations | 1,038 tests, 37 integration scenarios, both typechecks, migration validation and a web export passed. Both generated native projects passed the notification dependency checks. |
| 87 to 89 migrations | 868 tests, 28 integration scenarios, both typechecks and a web export passed. After the two bank-correction migrations, 34 focused checks passed. Expo Doctor and both native exports passed at an earlier checkpoint. |

## Follow-up design and interaction review

The 320px and 390px views have a bottom bar. The 768px view keeps a rail
and labels. Compact subscription ranges keep both years visible, and the selected
filter uses a filled surface in both themes. On web, the merchant list
supports arrow keys and returns focus after a choice. Overview announces
loading changes. Programmatic scrolling respects reduced motion when
revealing a validation error, receipt items, historical balances and
investment positions. Use the same account in all three and verify the first task,
the next keyboard action and the full amount together. The Reports calendar
now puts the selected view ahead of the summary. The month fits at 320×600.
A sky-blue credit keeps the same sign and color in the calendar and ledger.

A return to an already visible browser window used to swallow the first
click. The access monitor now distinguishes a visible refocus from a hidden
or expired session. Six consecutive first clicks opened their intended
controls. A hidden page still requires fresh access checks. Verify browser
Back fallback behavior in Safari and Firefox, and repeat with assistive
technology and large text.

## Bugs found during follow-up review

| Finding | Change and regression check |
|---|---|
| The Overview bill preview ended at three rows and opened only one month. | Compare all 30 days across the year boundary. Check a prior seven-day selection, two currencies and a hidden, newly shared or withdrawn account. |
| A retry could report success after a shared contribution was withdrawn. | A removed request now reports the withdrawal. Preserve the original request and amount after an uncertain private contribution until it can be reviewed. |
| A newly published web build could strand a tab with an older page reference. | Give failed downloads a recovery screen, keep unaffected forms mounted and warn that reloading can discard drafts. |
| A filtered hidden split could open a visible allocation. Its own switch could not restore the original. | Open the original when the allocation inherited its visibility. Independently hidden allocations open their own editor. |
| A tag changed between a bulk action and Undo. | The database tests confirmed that renaming keeps the original tag, recreating a name does not transfer its identity and a later removal stays in effect during partial Undo. |
| On iPhone, whole balances could disappear and savings rate text could cover its comparison. | Measure the available width and scale, give date segments explicit rows and reserve room for savings rate and comparison controls. Inspect the rendered screen as well as the announced value. |
| Native currency formatting could drop a sign or throw. | Test exact string amounts and signs in the Hermes runtime. Keep native decimal normalization separate from statement files and reject excess fractional precision in decimal-comma locales. |
| An unsupported reporting zone could stop the reader reaching the fix. | Keep Settings reachable, use the household day for date questions and show a recovery message when the time zone cannot be resolved. |
| Receipt access and merchant selection could fail without a useful recovery action. | Verify file bytes against the expected type, keep a download fallback available where appropriate and offer a retry for merchant data. |
| Account updates replaced the screen while the form was closing. | Keep a completion marker for the verified viewer and route. After a recovery or merge, resolve the destination against current account access before showing the result. |
| A link styled as an account action responded to the mouse and ignored Return. | Give navigation a real destination. Test Enter on the recovery result and the selected access control on the new account form. |
| Inspecting a different month in Reports could silently replace the selected day’s evidence. | Separate keyboard focus from the selected date. Show a new selection only after activation. |
| Business statement monthly totals and their lists treated uncategorized entries differently. | Keep unsupported rows separate in both the calculation and the list. Verify that a month without posted activity has no empty drilldown. |
| A goal and its linked balance could come from different revisions. | Recheck both reads and withhold progress when the current balance cannot be verified. |
| A changed transaction or failed split refresh could mix old and new details or hide Cancel. | Fetch the entry and edit checks together. Preserve the reviewed split and a reachable Cancel during an interrupted request. |
| Following a reminder could drop an unsaved private check. | Retain the check while Budget is covered. Delay navigation until the draft closes, then verify the target, date and current member. |
| Daily and historical ECB feeds used different trailing zeros for the same quote. | Preserve the first publication and compare exact decimal values on replay. Verify that 24.500 equals 24.5 and a change of 0.0000000000000001 still blocks the import. |
| Undoing an added tag could create a new automation suppression. Undoing a review could lose the assignee. | Restore tag state and eligible Family assignments for changed rows. Recheck access and preserve newer changes. Retry the same Undo without a second write. |
| A private savings preview treated unused fixed spending limits as flexible money. | Compare against available flexible room and show a tighter month alongside the weekly pace. |
| The final page of Family history dropped keyboard focus when the load button disappeared. | Move focus to the first new entry unless the person has moved elsewhere. Announce the number added. |
| A failed profile read left Bills retrying only dependent requests. | Retry the profile and keep the open draft through temporary verification. Require a second confirmation after the cancellation date changes. |
| Reports could display a partial total or zero after losing a selected account. | Require an explicit scope change before showing figures again. Keep comparison-only currencies from changing the current default. |
| The Accounts list did not begin until after the entire 320×600 viewport. | Compress the allocation key, summarize hidden and excluded balances by count and move Hidden beside search. At 390px the first two cash accounts and credit card now fit above navigation. |
| A scroll to a focused input could immediately blur it on web. | Limit drag-to-dismiss to native and let the form own Return validation. Test weekly review, repeat review and statement amount corrections with the keyboard. |
| Business could only see the currency already being fetched. | Discover eligible posted currency codes separately from the statement limit. A 20,001-row USD fixture still offered both older CAD entries. |
| Searching an allocation or using a tag and category together could disagree with Reports. | Text search finds the original once. Allocation filters inherit tags and return each matching part once. Test the same two tags on both views. |
| Hiding an account from the list changed private tag spending. | Share the personal report scope. Retain an accessible hidden account, excluding hidden transactions, deleted records and lost access. Compare the CSV before and after hiding the account. |
| The holdings import receipt table was missing the restrictive MFA policy. | Keep the table internal, add the common policy and delete only the former importer’s retry records on identity deletion. A regression fixture preserves holdings after ownership changes. |
| Returning to Chrome could change an open tab’s address to Accounts. | Keep the browser navigator mounted. Hide financial pages, search and navigation counts separately during verification. Check an unsaved draft, the address and browser history. |
| Small forecast changes could look like a balance drop to zero. | Keep a minimum vertical range for positive balances. Draw steps on the projected date and show exact high and low values. |
| At 320px the monthly cap used four lines, and an auto-focused editor could lose its trigger. | Shorten the captions, retain full accessible names and bring focus back after the editor or category picker closes. |
| A savings goal could show 100% before the final contribution. | Only a fully funded goal reaches 100%. Display a positive contribution under 1% explicitly. |
| A bill schedule could be removed after another device updated its due dates. | Refresh the parent revision on each date write and check it on removal. Verify concurrent marks and cancellation edits. |
| The Plan comparison displayed a selected scenario while Chrome exposed every radio option as unchecked. | Pass the web checked, pressed and expanded states explicitly. In the production build, choosing a scenario moved the checked state from No changes to the chosen option. January alone had a pressed chart button. |
| Weekly review could leave an already visited Reports tab loading indefinitely. | Apply the dates on the focused route and load once local selection and access checks pass. Repeated browser visits opened December 15–21, then the prior seven dates and $20.24 without reloading. |
| A saved category appeared as Uncategorized while its name loaded. | Distinguish missing and loading names from an unassigned category. Check the same entry in Overview, Transactions and the editor. |
| A second Android share could remove the first file too soon. | Protect files through the post-share interval, schedule cleanup of abandoned exports after relaunch and distinguish sheet dismissal from a verified save. Unit checks cover the timing. Hardware verification remains open. |
| A cached bank response could be mistaken for a retry of a fresh refresh when the request times were identical. | Order attempts under the connection lock, verify the request type and test a clock that temporarily moves backward. |
| A native session write could drop the previous complete version before saving its replacement. | Serialize operations per key, publish completed chunks together and prevent old plaintext sessions from returning after sign-out. Check interruption and Unicode boundaries. |
| The mobile runtime lacked the browser APIs required for the S256 sign-in challenge. | Provide the missing primitives through Expo Crypto. Verify S256 with the Supabase SDK on a locally signed iOS simulator. |
| Empty screens mixed emoji and icon names rendered as text. | Use typed icons and a common hierarchy. Offer the previous report range when that period has verified matching entries. |
| Native calendar and archive exports depended on a browser-only cancellation method. | Check the abort flag directly and reject an interrupted read. Exercise completion and interruption with a native-style signal lacking that method. |
| Native planning data could outgrow a single keystore item. | Write bounded chunks before publishing the new version and verify an interrupted write preserves the prior plan. |
| A session renewal could discard a draft or plans saved only in memory. | Retain them on verified renewal by the same person. Clear financial state on identity or assurance change. |
| Reopening a tab could resume stale financial screens, and a second focus callback could keep the screen on “Checking account access”. | Recheck access on foreground and navigation, periodically refresh while active, and replace the query cache after a verified change. Tests exercise reentry, blocked loads and retry. Server policies still authorize every read. |
| A view previously filtered to another month or category could disagree with an Overview shortcut. | Scope the destination to the selected card. Verify the entry list and totals after deliberately using another filter. |
| The budget and Overview could show different amounts when a cap, flexible limits and reserves overlapped. | Use one calculation on both screens. Exercise caps below fixed obligations, refunds, irregular targets, and data too large to summarize. |
| A successful household cleanup followed by a failed Auth deletion could strand the user behind the account access gate. | Keep an authenticated, assurance-checked recovery route outside the financial screens. Verify an in-progress deletion and require fresh scope confirmation. |
| Moving focus to a system file chooser could destroy a selected receipt or unfinished report question. | Preserve the draft above the temporary dialog and resume only after access is verified. Recheck and withhold answers if the relevant inputs changed. |
| A budget copy could use a stale balance from another month. | Re-read source plans and shared posted spending before saving. Ask for another review on change and preserve manual amounts. The save now verifies shared history under a database lock. Weekly cap saves now verify category, account, allocation and activity changes under the same lock. |
| The reporting day could stay on yesterday in an open tab. | Refresh date-scoped views in the reporting time zone at minute boundaries and when the app returns to the foreground. |
| Formatting a pasted authenticator code could truncate the final digit. | Normalize the pasted value before applying the six-digit limit. Verify focus after changing preview sections and Enter in the sample limit editor. |
| Very large signed balances could round during addition even when the result fits. | Add whole cents before converting totals for display. Large subtotals can be unavailable independently of an exact net. Test offsetting balances and monthly cash flow. |
| A person could adjust a monthly savings contribution by more than the recorded amount. | Keep the input in focus, explain the maximum, and leave the personal preview and the shared plan unchanged. |
| Reusing a previous statement search could hide new evidence. | Keep search and focus on return from an entry. Clear them for a different statement. Withhold the total when another posted currency appears. |
| A reviewer change could leave a previously opened removal or transfer confirmation valid. | Advance the transaction revision when the assignment changes. Compare related rows at the time of the write. |
| A bulk tag change could include entries that already had the requested tag state. | Undo changes only the rows affected by the operation. Preserve each original tag set. |

## What the baseline browser and API showed

| Observation | Why it matters | Acceptance test |
|---|---|---|
| At desktop width the hero scroll hint intersected the primary action. The small-screen rule also hides Sign in. | Both new and returning visitors need an obvious way in. | Keep signup and sign-in reachable at 320px, short landscape and large desktop widths. Remove overlapping instructions. Provide a useful product preview with reduced motion. |
| A failed account request produced a welcome screen even though five accounts were visible after retry. Accounts surfaced the request failure. | A user might link the same bank twice. | Simulate a failed read, retry without a reload and preserve known balances during a refresh. Show onboarding only after a successful empty read. |
| The dashboard showed three transactions to review. Following it included already-reviewed rows and an unrelated pending charge. | Every check-in required a second filter. | Open the queue on fresh and previously visited tabs. Review one item and verify the count, results and remaining selection. |
| The budget picker offered Paycheck, Transfer and Credit Card Payment. | A plan could include categories that never contribute to expense actuals. | Offer eligible expense categories. Keep old plans removable. Explain unplanned and excluded spending separately. |
| A five-year daily request from Jan 1, 2021 to Jan 1, 2026 returned 1,000 points ending Sep 27, 2023. | A chart labeled as current can end years early. | Check the first day, last day and every boundary across multiple pages. Compare the last point with Accounts for the same day and scope. |
| The signed-in desktop showed a second logo, three layers of chart labels and settings, five equal-weight side cards and an undated activity list. The accessible chart name had a point count but no amount. | The current value, its date and the next decision had weak visual priority. | Lead with a readable figure and dated comparison, keep chart controls compact, expose values without dragging and show dates on activity. |

## Original code review and regression targets

| Priority | Area and evidence | Verification target |
|---|---|---|
| First | [Reporting](../packages/core/src/domain/reports.ts) and [budget reads](../packages/core/src/db/budget.ts) use different credit and pending rules. The existing transfer exclusion is real. | For a $50 grocery purchase, a $10 grocery refund, a pending $5 debit and a paired transfer, posted groceries are $40. The refund adds no income. Check the drilldown, category, merchant, trend and grand total separately. |
| First | [Chart history](../packages/core/src/db/financialCharts.ts), split edits and [transaction writes](../packages/core/src/db/transactions.ts) need lifecycle coverage. | Remove a row, hide a split parent and interrupt a replacement. No removed activity should count and a failed edit must leave the original allocations intact. |
| First | [Household visibility](roadmap/P6-family-accounts.md) must hold across [alerts](roadmap/P11-notifications.md), merchant rules, app caches, exports and historical data. | Compare members, then change visibility, sign out and switch users. An inaccessible balance, description or count must not appear in another view or delayed delivery. Verify this before scheduling. |
| First | [Bank refresh](../apps/mintea/lib/usePlaidConnect.ts) and [sync](../supabase/functions/_shared/sync.ts) distinguish connection success from transaction import incompletely. | Exercise partial failure, concurrent manual/webhook calls, unknown accounts and pending-to-posted changes. A failed delta must be retryable without duplicating rows or losing user edits. |
| Next | [Auth](../apps/mintea/lib/auth.tsx) returns to the marketing origin. Invite intent and recovery need a complete return path. | Exercise email confirmation, resend, expired links, Google return, switch-account and reset. Never expose an invitation in a provider redirect or bypass password recovery. |
| Next | [Transaction filters](../apps/mintea/app/%28tabs%29/transactions.tsx) lack a clear path to hidden rows. Bulk actions depend on long press. | Find and restore a hidden item, search by merchant, clear a custom date and change a filter mid-selection. Only visible selected rows may change. |
| Next | [CSV import](../packages/core/src/db/import.ts) uses staged reads and batched writes. | Import more than one batch, repeat a failed attempt and confirm no split child masks a genuine bank entry. |
| Next | [Budget editing](../apps/mintea/app/%28tabs%29/budget.tsx) and [money input](../packages/core/src/domain/money.ts) need cent-level checks. | Open and save $12.34 unchanged, distinguish blank input from zero and retain a draft after a failed save. |
| Next | [Shared fields](../apps/mintea/components/ui.tsx) and [appearance](../apps/mintea/lib/theme.tsx) need accessible names and contrast. | Verify errors are announced and use at least 4.5:1 for normal text. Baseline light muted ink measured about 4.0:1 on white. |
| Later | [Native release](IOS_ANDROID_PLAN.md) includes prior build evidence, while CI checks JS bundles. | Install a current build for each target. Test file selection, sharing, keyboard, secure storage, auth and sandbox redirects before claiming release readiness. |

## Design direction

Keep the original leaf and wordmark. Use the landing page to demonstrate a concrete task before asking anyone to connect a financial account. Preserve a simple path for people who use manual accounts.

Inside the app, give the most important number the most space. Lead with a date and a clear comparison. Let the person choose the metric, then explore the entries behind it. Put monthly spending and upcoming obligations within reach of the trend. Reserve warning color for a condition someone can act on. Use aligned tabular digits and dates, quiet dividers, distinct hover and focus states, and fewer outlines around unrelated controls.

Desktop needs a persistent sidebar with a clear active destination and independent space for account controls. Tablet needs a narrower rail. A phone needs at most five bottom destinations, safe-area clearance and a predictable way to reach secondary tools. Test at 320, 390, 768, 1024 and 1440 CSS pixels, keyboard only, with large text and in both themes. Preserve functionality with animation disabled.

## Competitive check

[Monarch](https://www.monarch.com/) currently emphasizes flexible budgeting, partner collaboration, goals, subscription detection, custom reports and synchronized web and mobile access. [Rocket Money](https://www.rocketmoney.com/) lists automatic subscription and bill detection, spending tracking and balance alerts among its free features. It distinguishes assisted cancellation and automated savings as premium services. Its site also promotes [Rowan](https://www.rocketmoney.com/rowan), so the older comparison's absence claim for assistants is stale.

The most useful free additions are a calendar backed by real payment history, a budget that explains each amount and scenarios that answer when a goal or debt can be finished. Preserve the ability to inspect a match, correct it, leave the service and export data. A detected payment is an estimate. An account balance alone cannot establish holdings or investment performance.
