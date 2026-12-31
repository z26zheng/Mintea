# Mintea on iOS and Android

Updated December 30, 2026 · [Product roadmap](PRODUCT_ROADMAP.md) · [Verification record](PRODUCT_REVIEW.md) · [August build notes](https://github.com/z26zheng/Mintea/blob/f19c439/docs/IOS_ANDROID_PLAN.md)

## Current state

The [release candidate](LAUNCH_SCOPE.md) keeps existing sign-in, Help,
Privacy, account deletion, manual accounts and statement imports available.
New accounts, Family invitations, expanded sharing, live bank setup and
repair, receipt uploads and scans, push enrollment and purchases are paused.
Earlier simulator and emulator results below cover features that may now
be paused. Test the [held build](STORE_SUBMISSION.md#verify-the-held-release)
before distribution. Neither a bundle export nor Play account verification
establishes store approval.

**Before signing the next candidate**, regenerate both native projects
with Plaid 13.7.0. Verify the iOS FileSystem, LinkKit and SDWebImage
privacy manifests inside the app. Check the source-built image libraries
and confirm existing receipt images still open with uploads paused.
Verify Android has no basic phone-state permission.
Inspect the packaged Plaid image cache and the upgrade from each earlier
build. Exercise both paused bank actions, saved history, disconnect and
statement import. [Package checks](STORE_BUILDS.md) and the
[privacy worksheet](store/privacy-worksheet.md) track the evidence needed
before either store submission.

**Statement picker and recovery.** On Android, open the [review statement](store/apple-review-statement.csv)
from both Recent and Downloads. Repeat from Files on iOS. Select a destination
before and after choosing the file. Let the screen lock during selection.
After returning to the same verified session and account, the file should appear once.
Choosing it must leave Preview and Import to the reader. Confirm the single
account and select **Deposits positive**. Preview should show two purchases
totaling $23.00. Canceling a replacement keeps the original selection.
Switching accounts must discard the pending file.

**Changing Android text size.** Change the system text size from 100% to
150%, then 200% and back while Mintea is visible. Repeat while away from
the app. Compare the text and touch targets with a fresh start at each
size. Read the actual screen as well as the accessibility labels.

- On both **Sign in** and **Switch account**, check the full Mintea name,
  Home, password visibility, sign-in and recovery actions. Both forms
  should stay on the current screen with empty fields.
- With a statement and destination selected, check **Choose another file**,
  **Change account**, **Add manual account**, the explanation and the
  confirmation row. Nothing should clip or require leaving the screen.
  Confirm the same choices remain after access is verified. No statement
  request should run until you tap **Preview import**. Resize after preview
  and verify that no rows are sent again or saved.
- Enter a short fictional account name and leave the keyboard open. During
  a live resize, verify focus, the cursor, the full draft and the keyboard.
  After a background change, verify access before showing the same draft.
  Nothing should create an account. Discard the draft and switch users.
  Neither the draft nor the previous import should appear for the new user.

Android can discard unsaved changes if it terminates the process. Do not
persist statement contents to restore the review. When updating React
Native or Expo, rerun the [paragraph checks](../tests/androidTextScale.test.mjs)
and repeat this installed test. The Android adjustment depends on how the
installed renderer measures text.

**Interrupted import.** With a fictional account, drop the reply after
the server commits. Separately test a timeout on a reused connection and
an interruption before a commit. Compare actions, full requests received
and ledger changes. One approved import must never post a second copy.
Use **Check for imported rows** to send the included details for comparison
again without approving a save. Verify both matches and zero additional
entries. Repeat the check, then open Activity and confirm the same two
purchases. Use Activity alone to inspect the result without sending the
statement rows again.

Repeat with an empty timeout, a rate limit, an oversized statement and
an incomplete success response. A preview failure should explain what
to change. After submitting an approval, an incomplete receipt must leave
the outcome unconfirmed. Compare the included rows or check Activity
before considering another import. Confirm that the app never displays
gateway markup or a success count from an incomplete reply.

**Keyboard recovery.** On the web, reload the
sign-in form and check that Enter still opens the focused recovery action
even when the page finishes loading after the button receives focus.

Local iOS and Android release builds kept device plans private when switching
readers. A lost account deletion reply paused device saving across a cold
launch. Pending, malformed and failed status checks kept it paused. Both
clients resumed saving after verification without repeating the deletion.
These checks used a simulator, an emulator and fictional accounts.
[Recovery test](PRODUCT_REVIEW.md#session-search-device-storage-and-monthly-plans)

A local Android 16 Release test exercised both native email returns against
a disposable GoTrue and PostgREST installation. With the app stopped, the
OS opened the signup link and the app exchanged the one-time code with
PKCE. Profile signed out through the local auth service. With Mintea open,
a reset link reached the new-password form with both fields blank. The
test used a local mail capture and finished before changing a password.
Verify hosted email and the exact store-signed builds separately.
[Return rules](RELEASE.md#auth-return-allowlist)

Component tests for both platforms open a reset link while Mintea restores
a saved sign-in. The reset can finish for that same login, including after
a credential refresh. Switching accounts retires the earlier return.

The optional [Wallet selection review](roadmap/P8-connectivity.md#review-a-wallet-selection-on-iphone)
is limited to eligible iPhones running iOS 18 or later. The picker is
off by default. Signed device validation remains open. The simulator,
Android and web continue to offer the monthly statement file.

Both clients come from [one Expo Router project](../apps/mintea/app.json).
Expo SDK 57, React Native 0.86 and React 19 share the ledger, planning,
reports and account access checks with web. Mintea is free. A visitor
can use a fictional household before signing in. The demo has a reset
action and never requests a bank login.

### Android 8 sign-in and exports

Use fictional accounts on Android 8 (API 26) with and without a WebView
provider, then repeat on the current Android version. Mintea authenticates
Supabase requests with explicit credentials. Its Android API calls should
work without opening the WebView cookie store. Keep browser sign-in and
unrelated network requests on their existing cookie settings.

1. Sign in, open a transaction and a saved receipt, go Home and return.
   Force a cold start. Verify access before showing the ledger. Exercise a
   token refresh separately and confirm that a late response cannot replace
   a newer login. Count WebView lookups separately from failed requests.
2. Preview a statement without approving it. Verify zero additions.
   Switch accounts and check the second household cannot see the first
   household’s rows or file selection. Sign out and reopen the app.
3. Test a CSV export with one eligible app installed and again with two.
   Require a deliberate choice in both cases. Cancel first and verify no
   receiver got the file. Then choose one receiver and verify only that
   receiver gets the reviewed copy. Repeat after leaving and returning to
   Mintea. Closing the chooser alone does not confirm a save.
4. On an emulator, recreate the Android Activity with the chooser open,
   keeping the process alive. Leave the chooser open for over a minute.
   A brief resume beneath it must neither send nor discard the file. Cancel,
   verify zero reads, then preview a new export and select a destination.
   Check that it reads only the new copy. Verify both temporary folders
   disappear after their separate 60-second grace periods.

### Ritual on iOS and Android

Regenerate both projects when adopting [the new typefaces and artwork](design/landing-art.md).
The phones use the same mint tea photograph and headline as the web.
Tapping the balance opens sample accounts directly. The balance card
shrinks slightly under a finger and returns to full size on release or
scroll. Reduce Motion removes that movement. The welcome screen moves
the actions above the photo on short screens and at large text sizes.
Both Home Screen widgets take their panel, tile and icon colors from
the app palette at build time. The widgets show shortcuts only.
The launcher icons and existing release restrictions stay in place.

Repeat these checks on each release build with fictional data.

1. With Mintea open, enlarge system text and then restore it. Check the
   wordmark, **Sign in**, heading and full introductory text at each size.
   Repeat in light and dark mode. With **System** selected, change the
   appearance while Mintea is in the background. After returning, compare
   the screen body with the navigation bar in both directions.
2. Open **Sample net worth**. Check the $76,502.68 balance, then return
   to **Sample household**. Assign the $86.42 Cove Market purchase to
   Groceries. The amount left in category plans should fall from $868.32
   to $781.90. Mark Radio Wave paid. Upcoming bills should fall from
   $1,935.98 to $1,920.99. Exit and reopen the sample to check that the
   original amounts return.
3. With VoiceOver or TalkBack, confirm that amounts and actions have
   clear labels. Check that the decorative photo and icons are skipped.
   Use a fictional login to check Overview, Budget and switching accounts.
   Capture new store images from the final build before submitting.
4. In Reports, open the image preview for a period with activity. Confirm
   that it describes cash flow without revealing totals. Turn on **Include
   exact amounts** and compare all three figures with the report. Dismiss
   the preview and open it again. The amounts should be hidden again.
5. Measure the controls in the installed app. In particular, check **See
   all** under Recent activity, **Choose a month** and its month buttons,
   **Report filters**, **Compare periods** and the exact amounts switch.
   Allow 48 dp on Android and 44 points for iOS buttons. Scroll partially
   visible rows into view before measuring them. NativeWind uses a different
   default rem size on mobile, so the web measurements alone can miss a
   short button.
6. Switch tabs twice and inspect the selected icon after each change.
   Check the search field before, during and after a search in Activity.
   The field should have one outline at rest. A focus indicator appears
   while editing. Check the thumb and track of **Include exact amounts**
   in both appearances. Then choose **Profile** → **Switch account** and
   confirm the next reader starts with empty sign-in fields.

### Starting without a bank connection

On December 27 two local Release builds exercised free setup with fictional
households. The iPhone 17e simulator on iOS 27 at `f678f615` and the Android
API 36 ARM64 emulator at `bf9ad988` exposed account setup and statement import
without a bank login. Each checked unsaved edits, creation and reuse of a
[private manual rule](roadmap/P1-smart-transactions.md#free-rules-for-manual-accounts),
sign-out, switching to another household and a cold start. The second
household saw none of the first household's activity. The tests used local
services and no billing account.

These builds predate the final rule and balance changes and the new pricing
answers in Help. Repeat the [free feature comparison](roadmap/P14-pricing.md#competitive-check)
on the intended release. Include statement posting, a category override,
sharing a household, exporting and checking privacy after switching users.
Store signing and physical device checks remain separate.

### Earlier mobile verification

At `16911846`, local iOS simulator and Android ARM64 Release builds
passed signature and loopback configuration checks. Both clients opened
from their launcher icons, switched between fictional households and
restarted signed out. All eleven Android instrumentation checks passed.
Both platforms read a fictional receipt and retried the original upload
after a simulated lost reply. Apple Vision and the Android reader each
found three prices. The ARM64 APK also passed 16 KiB ELF alignment
checks on all 27 bundled libraries and Android's 16 KiB ZIP alignment
check. Store upload files require separate signing and verification.

At `074ba64f`, Release builds on the iPhone 17e simulator (iOS 27) and
Pixel 8 ARM64 emulator (Android 16, API 36) read the same three prices
with the local API unavailable. Each handled a lost upload response
without attaching a second copy. The reader approved, withdrew and
reapproved a $0.83 adjustment. Each database kept one attachment and
two allocations totaling $11.32.
[Receipt evidence](PRODUCT_REVIEW.md#current-release-candidate)

The iPhone 17e simulator at `077856b5` read three prices on a new
receipt and again after reopening it in the gallery. Both scans worked
with the local backend unavailable. Retrying the interrupted save kept
one attachment. The test began each scan with verified account access.
A longer outage can hide the account at the next access check.
[Receipt evidence](PRODUCT_REVIEW.md#current-release-candidate)

The Android manifest declares camera hardware and autofocus optional.
Check the merged manifest and Play device catalog before publication.
Keep the system picker and manual entry available on devices without
a camera. [Store build checks](STORE_BUILDS.md#verify-before-uploading)

The updated clients use two-slash redirects for signup, confirmation
resend and both password reset flows. On December 26, the three
[native Supabase rules](RELEASE.md#auth-return-allowlist) were verified
after saving on the hosted project. The local Auth rehearsal used the
real client code and simulated link delivery. Check dispatch on signed
builds and verify the destination of each hosted email before distribution.
Keep native provider sign-in and email changes off until their separate
return paths are ready.

On December 27, Expo Production had six verified project settings.
The project ID, publisher, support address, site origin, Supabase URL and
public client key each appeared once after reloading. The public values
passed the local target checks. Signing and distribution remain separate.
No store package was uploaded during setup.

**Store status on December 30, 2026 UTC**

- **iOS.** The publisher confirmed the [original enrollment receipt](STORE_SUBMISSION.md#apple-organization-enrollment).
  Use the submitting Apple Account to check membership and the existing
  support inquiry to resolve any discrepancy. A development signature
  alone cannot qualify the app or widget for TestFlight.
- **Android.** Google Play verified [website ownership](STORE_SUBMISSION.md#verify-the-organization-website)
  and both phones. Continue in the [existing Mintea draft](STORE_SUBMISSION.md#google-play-organization-and-draft).
  Recheck its screenshots, disclosures and private reviewer access against
  the final build before submission.

The development candidate includes Apple Card and other CSV files, OFX,
QFX, QBO and CAMT.053 statement pickers, private Credit center scores and review dates, and
updated phone navigation. At `1448b110`, local Release builds on the iOS
simulator and Android API 36 emulator passed cancellation, switching
between fictional households, sign-out and cold restarts. Verify the
exact candidate on physical devices and in store-signed builds before
distribution. [Candidate verification](PRODUCT_REVIEW.md#current-release-candidate)

Both builds opened the same fictional receipt, through Photos on iOS
and the system file picker on Android. Both readers returned three
prices totaling $10.49 and showed the $0.83 difference. The local fixture
returned an HTTP 503 after saving the receipt. Retrying kept one
attachment. All three items reached the unsaved split draft and the
purchase stayed at $11.32.

At the earlier `aea1251c` checkpoint, all 21 Expo Doctor checks, generated
project checks and both offline bundle validations passed with synthetic
configuration.
The iOS Release simulator app also passed local signature verification.
Its loopback test covered canceling sign-out, switching between fictional
households, restarting and signing out. The signed-out state survived
another cold start. On Android API 36, the local ARM64 release APK passed
signature and permission checks. The emulator kept the first session
after Back and Cancel, opened only the second household after switching
and restarted signed out after logout. Both apps used fictional data.

On December 27 the iPhone 17e simulator and Android API 36 emulator
passed a [private plan and deletion test](PRODUCT_REVIEW.md#current-release-candidate).
Both kept local saving paused after a lost deletion response, including
after restarting. Only a confirmed recovery allowed saving again. Android
used a test-only loopback exception for the fictional service.

Store signing, enrollment, hosted release validation and hardware
verification remain open.

### Daily tasks to verify on both platforms

- Review account deletion with a fictional account. Change **Remove
  device copies first** after typing the confirmation. Only one deletion
  action should be visible and it should require a new confirmation.
  Try a locked device store, a failed review after cleanup and a lost
  server response. Verify that local cleanup and account deletion have
  separate results. On a second login, check that old controls cannot
  change the new reader's plans or sign them out.
  After removing copies first, close the app while waiting for the
  reply. Restart, sign in as the original reader and confirm that new
  device saves are still paused. Try an incomplete or failed status check,
  a deletion in progress and an unreadable secure store. The pause should
  survive each one. Retry deliberately after the server confirms there
  is no active deletion. Check that the last Family owner can save plans
  again even when that role still prevents account deletion.
  Hold a request before it reaches the server. After a successful recovery,
  release the original request and verify it cannot start. Try the same
  steps with an older server. The client must keep saving paused when the
  server cannot confirm that the earlier request has expired.

- Tap the Overview balance plot, then use **Explore chart** with a screen
  reader. Check a day with a recorded value and one that carries a balance
  forward. A vertical swipe on the preview should scroll the page. Open
  **View report** and compare the period, net income and spending.
- Try an unsupported bank as its owner and a Family member. Only the
  owner should get the connection-specific import action. Verify that
  the file picker starts without assuming a destination account.
- Confirm an eligible detected renewal in Bills and remove the match.
  Check that spending changes in the posting month and Activity and the
  account balance stay unchanged. Repeat after a second eligible debit
  posts during review. Verify that confirmation requires fresh, unique
  evidence. [Payment matching](roadmap/P4-recurring-bills.md#confirm-a-posted-payment)
- On the smallest supported device, skip setup and reopen it. At larger
  text sizes, check that the manual, import and bank methods stay readable.
  Try selection and search together in Activity. Open a report image from
  **Tools**, dismiss it and check that focus returns to the same action.
- Try a broken invitation, replace it, then interrupt a confirmed join.
  Check that **Check join status** comes before another attempt. Repeat
  across an account switch and a background return with a screen reader.
- Open the sample and choose **See cash flow**. **Where it went** includes
  the $86.42 unplanned purchase. Assign it to Groceries. Check that Groceries
  changes from $343.16 to $429.58 and June spending stays at $2,763.10.
  Try Back before and after making a change.
- Check actual tap sizes. A utility class based on rem units can shrink
  with the native base font size. The Profile, sign-in, Help, sample and
  shared action controls use explicit minimum heights of 44 points on
  iOS and 48 dp on Android. Verify large type and short screens separately.
- Start account creation and choose **Stop waiting**. Check that the
  password clears and a delayed reply cannot replace a different login.
  Open Help from a verification challenge, then choose **Continue sign-in
  verification**. Check that a pending Family invitation stays with the
  original flow and its token stays out of the Help URL.
- Start editing a savings goal and use Close or Android Back. Choose
  **Keep editing** and check the values. Record a contribution, interrupt
  its reply and relaunch. Verify the receipt against the goal history
  before choosing **Done**.
- Lose a synced goal save reply. Use **Check goal status** and verify one
  goal. Check that **Check later** preserves the request in the same
  login. Stop retrying a checked edit and confirm the draft survives.
  With one contribution due, review the date before changing the plan.
  In the simulator program, lose an activation reply and check the
  current schedule before another action. No live transfer is involved.
- From Overview, open **Profile** beside Search. Expect the full label
  at 320 pixels. Enlarge the text and check that the shortcuts can move
  below the title while **Profile** stays labeled. Choose **Sign out**.
  Check the email, cancel and confirm focus returns to the button.
  Choose **Switch account**, sign in to
  a second fictional household and relaunch. Check the former user's drafts,
  session and cached data are absent. Start with a short display and the
  keyboard open. Repeat through **More → Profile**. In Search try
  “switch account” and “log out of this phone”. Repeat in Settings search.
  Check Profile on Accounts, Activity, Budget, Bills, Plan, Alerts and Reports.
  Try a stalled calendar check. Leave a scrolled Settings screen, then return
  through a different tab and verify the email is still in view.
  Opening a search result should show the controls and wait for a decision.
- In **Settings → Access → Two-factor sign-in**, close a pending change.
  Return to check whether it completed. Repeat while switching accounts.
  Only the original sign-in can receive a verification result. Never include
  QR codes, setup keys or one-time codes in screenshots.
- Start a transaction edit. Choose **Reset form**, then Back or **Keep
  editing**. Verify the values and staged tags remain. Confirm a reset,
  check the editor stays open and compare the saved record. Repeat the
  cancellation check on a saved budget limit and monthly cap.
- On a disposable iPhone, sign in to a fictional household with the
  previous version. Update in place, keeping the app data. Check that
  the same login can resume after the usual access checks. Repeat after
  a fresh login on the new version. Use the same bundle and signing
  identity throughout.
- On the same test phone, delete the app while signed in and reinstall
  without restoring its data. Offloading the app keeps its data and is
  a different test. With the test service unavailable and then available,
  require a new sign-in. Check for the absence of requests to refresh the
  old login. An earlier recovery verifier must not complete a new sign-in.
  Start a new recovery request, check another household and repeat after
  a confirmed sign-out. Keep saved plans, downloaded files, deletion
  receipts and service-side revocation separate from login checks.
  A missing installation record can require another login on an upgrade.
  When the record is temporarily unreadable, retry after unlocking.
- Interrupt a confirmed sign-out with a failed keystore write. Restart
  with the same login. Check that **Try signing out again** is available
  before any household data appears. Check that the saved login cannot
  reopen the private workspace. Repeat with another login.
  Interrupt **Switch account**, restart and choose **Retry account switch**. Only a completed
  removal should open the fresh form for the other account. Simulate
  an unreadable sign-in record during a sign-out notification. Check
  that details remain hidden until storage can be verified.
  Lock the phone after the SDK finds a login and before the final secure
  read. Retry should check that login and its exit warning again. If another
  account signs in while the check is pending, only that account’s own
  recovery and exit state apply. When storage confirms no saved credential,
  a failed warning read must not block a new sign-in. Provider tests simulate
  these cases on both platforms. Repeat on a signed device build.
  If both app storage and the keystore reject writes, the warning can
  survive only in memory. Confirm sign-out before sharing the phone.
- From **Money in**, add the first account and record an expense. Check
  the saved entry without clearing the filter. Open a split allocation,
  choose **Open split editor** and return with the system Back action.
  Increase text size and check the currency, sign and cents in Activity.
- Hold a password reply, choose **Cancel sign-in** and check that the
  password is empty. Hold the following security check and choose
  **Cancel and sign out**. During slow initial household verification,
  review both exits with the financial workspace covered. After signing in
  to a second household, release the old replies and restart the app.
- In Net worth, record two eligible accounts for today, then use
  **Update balance** to correct one. Verify the dated amounts, total
  and return focus on the smallest screen. Remove the last eligible
  manual account, open **Review removed accounts** above setup and
  verify it returns privately after confirmation.
- On an email-only build, choose **Used Google on the web?** and follow
  **Set a Mintea password** for an existing verified Google email. Verify
  that the same household opens. Try **Resend confirmation** for a separate
  unverified test address. Test a pasted invitation from the configured web
  origin and reject a similar host from another deployment.
- Compare a manual card statement with a purchase, refund and payment. Check
  an unchanged balance, a credit, both entries of a transfer, and cancellation
  of the removal review. Verify the recorded balance stays the same.
- Request a reset link. Interrupt the response after the test mail server
  receives the email. Check that Mintea suggests looking in the inbox and
  spam folder. Open the delivered link on the original device.
- Request two reset emails. Try the older link and then the newer one.
  Reopen the newer link while the exchange is pending. Check that the
  original request completes once. If a link is still loading when the
  user leaves, confirm that the next sign-in form stays usable and empty.
- While offline, try to disconnect a test bank or approve a bank change.
  Verify the error leaves sign-out available. Reconnect after switching.
  Check that the bank request never runs and that the device retries any
  pending notification removal for the previous login.
- While a bank refresh is running, open Profile and sign out. For a
  confirmed correction or disconnection, check the waiting message and
  verify that sign-out becomes available when the write finishes.
- Hold the reply to a confirmed Family join. Leave the screen, sign in as
  another person and release the reply. Verify that the new screen and
  balances stay intact. In a separate run, lose the reply and use **Check
  join status** to confirm membership without a second submission.
- From the lock screen, start an unlock and choose **Switch account**.
  The review must show no name, email or balance. Cancel, repeat and confirm.
  Sign in as a second fictional user, then repeat with **Sign out**. A late
  biometric result must leave the old workspace covered. Retry a failed exit
  while locked. On Android, check hardware Tab, Back and Cancel from each
  Profile action. Component checks cover these paths. The updated lock
  screen still needs interactive verification on both platforms.
- With Device app lock on, leave Mintea for the authenticator during setup.
  After unlocking, finish that same setup. Cancel or change accounts and
  verify that the previous key no longer appears. Test an interrupted
  challenge and an offline return separately.
- Interrupt recording an expense after dispatch. Check the result without
  sending it again. Verify that a second login cannot confirm it, even for
  the same owner. Repeat after adding a transfer destination in the form.
- Scan a synthetic receipt, close the review by mistake, keep editing and
  verify the item total. Cancel and confirm the stored transaction did not
  change. Repeat at large text sizes.

In a December 23 Release run, the iPhone 17e simulator and the Android API 36
emulator both showed the signed-in email and the two Profile actions.
Taylor’s $4,321.98 was absent after a switch to Riley’s $1,234.56 account.
Restarting retained Riley alone. Signing out and restarting left the app
signed out. All records were fictional.

An earlier Android sign-in could crash when the device lock revealed
the new session. The native screen stack could attach twice. A stable
parent view now keeps the navigator attached. On the emulator, Back
dismissed a switch review and abandoned a pending password request.
Sign-out during delayed security and account checks survived restart.
Signing out offline, restarting offline and reconnecting kept the former
account signed out. The notification cleanup checks used test adapters.
Delivery and dismissal on physical hardware remain unverified.

In an earlier fixture, the iPhone 17e simulator restored Riley after a cold launch. Cancel kept
Riley signed in. Confirming the switch showed blank fields. After Sam
signed in and the app restarted, Activity showed one $4.75 purchase and
the monthly budget showed $145.25 remaining. Sign out followed by another
restart showed Welcome. On Android API 36, Back dismissed the switch
confirmation, and switching from Taylor to Riley showed $2,476.59 and
three entries to review. These checks used a local test service.

### Sample navigation

The welcome chart opens **Account balances**. The initial six months match
the web sample, from December 20, 2025 to June 20, 2026. The $76,502.68
balance rose by $9,392.27 in that period. On both phone platforms, tests
check that choosing one year and returning to the sample keeps the $19,102.06
change on the overview card. Opening it again preserves the selected year.

Open `mintea://preview?section=review&entry=2` to inspect Maple Coffee.
While the sample is open, try `mintea://preview?section=budget&limit=Groceries`.
Only known sample IDs and category names can select a detail. Moving to a
different example clears unfinished text and keeps saved sample changes.

| Evidence | iOS | Android |
|---|---|---|
| App identity | `com.mintea.app`, iOS 16.4+, phone and tablet | `com.mintea.app`, minimum API 26, compile and target API 36 |
| Expo production export | Hermes bundle generated | Hermes bundle generated |
| Generated project | Swift, UIKit scene delegate, privacy purpose strings, URL scheme | Gradle project, disabled backup, URL scheme, permission exclusions |
| Home screen | WidgetKit extension embedded in a simulator build, static shortcuts | Generated widget receiver, layout and launcher shortcuts |
| Notifications | [New registration and dispatch paused](NATIVE_PUSH_LAUNCH_HOLD.md). Verify existing device removal. | Same pause and removal checks. Verify older installed clients separately. |
| Local native verification | Xcode 27.0 built and installed Debug and Release on an arm64 iPhone 17e simulator running iOS 27.0. A locally signed Hermes test build verified Keychain, local sign-in, ledger totals and Apple Vision receipt text. | An ARM64 Release test APK built locally, passed signature and packaged permission checks, and ran on an Android 16 Pixel 8 emulator. Checked the fictional sample, local sign-in, posted and pending activity, the launcher icon and a home screen widget. |
| Distribution | TestFlight, physical hardware and App Store review outstanding | Play internal testing, physical hardware and Play review outstanding |

At `1448b110`, eleven Android receipt instrumentation tests passed on the
API 36 emulator in a host without Internet permission. Five covered image
recognition and recovery, and six covered PDF rendering, cleanup,
cross-reference validation and retry. The separate purchase receipt
flow used a local storage metadata adapter. After a simulated HTTP 503,
an explicit retry returned the existing attachment. The test verified
three correct prices in the unsaved split draft. Physical capture
and hosted receipt storage need separate checks.
[Android receipts](ANDROID_RECEIPTS.md) · [Candidate verification](PRODUCT_REVIEW.md#current-release-candidate)

The [shared-device checks](PRODUCT_REVIEW.md#shared-device-checks-december-23)
include a compact WebKit viewport and native component tests. Repeat the
new link and keyboard checks in signed apps. Physical capture, assistive
technology and distribution checks are deferred. [Verification log](PRODUCT_REVIEW.md)

On an iPhone 17e simulator the Release app opened the sample household. Assigning the $86.42 Cove Market purchase to Groceries left $781.90 in planned categories. Marking Radio Wave paid reduced expected bills by $14.99 to $1,920.99. Both changes survived navigation between sample screens.

After a simulator startup interruption, a dedicated iPhone 17 running
iOS 27 opened the locally signed Release app in Xcode 27 Device Hub.
An offline launch showed $76,502.68 in sample net worth. A separate build
using the isolated service exposed **Home** on the sign-in form and opened
Overview after the device-lock check. The native builds passed signature,
widget and client configuration checks. Check foreground privacy, the
bill summary and VoiceOver playback on an iPhone before distribution.

### Same ledger across devices

On December 22, an iPhone 17 simulator and an Android 16 emulator opened
the same test household as the browser. With a changed bank repost under
review, both showed $199,232.42 net worth. The three reports agreed on
18 entries, $5,678.64 net cash flow and $5,514.09 for the prior period.
The iPhone accessibility tree exposed the selected More link and labeled
both amounts for each comparison. Three grocery purchases totaled $325.48
on every platform. The separate $22 credit reduced net spending in that
category to $303.48.

On Android, tapping a chart band scrolled to the $2,100 rent entry.
Switching to another test household showed $5,540.59 in net worth.
Two possible duplicate schedules appeared on December 25 and 27. Dismiss
and restore changed the review count from two to zero and back. The
$359.76 annual total stayed intact. A native copy test covers the
email-only account switch after a misleading Google prompt in that run.

### File sharing and private storage

A Business & rental CSV can include an uppercase currency code in its
generated filename. The native filename check now accepts that format.
Leaving Reports before the file is ready cancels the pending share.
Per-user planning storage queues removal after earlier migrations and
multi-part saves so a delayed write cannot restore a deleted plan.
Automated tests used substitute native modules. Repeat with the system
share sheet, Keychain and Android Keystore on devices before distribution.

### Verify which backend the app uses

A cached client once pointed a normal release export at the local test
project. Metro now separates transforms by the public build settings.
The QA, sample-only and ordinary configurations were exported
in sequence on all three platforms without clearing the cache. Across those
nine exports, the QA client used loopback, the sample omitted both projects
and the ordinary client used the configured project. The first native build
also found a web-only focus style in the shared stylesheet. The style now
ships with the web tab component.

A separate incremental Android build reused the previous Hermes output
when only the environment changed. Gradle marked the bundle task up to date,
so Metro never checked the new target. The [Android build plugin](../apps/mintea/plugins/withAndroidBundle.cjs)
now runs Metro for every embedded bundle. With no source changes,
switching from an offline APK to an isolated test client rebuilt the
JavaScript and included the intended test settings. The same switch
worked on iOS. Both offline packages contained the sample data and
omitted the test and production backend settings. Check the actual
installed package again before distribution.

Follow the [client checks](../CONTRIBUTING.md) with the intended public
configuration for each platform. Repeat against the actual package before
release. The EAS production profile now rejects a missing configuration,
a different project, a private key or disabled Expo client values before
Metro bundles the store client. Local development, the offline demo and
CI fixture exports use their own settings. Matching an exported URL and
key does not verify a hosted login.

### Shared-device recovery on December 24

In a configured build, cancel a pending Google or Apple sign-in before
the provider opens. Reopen sign-in and check the email and intended
destination. Test a delayed return from an older attempt. It must leave
the new sign-in alone. iOS can request dismissal of its browser session.
Android controls dismissal of its browser tab. Provider behavior on
physical devices remains unverified.

From Settings, review signing out other devices. After success choose
**Sign out here too**. Confirm that Cancel leaves this sign-in and any
unsaved draft available. A lost reply must leave the outcome unconfirmed.

The current mobile code labels the compact shortcut **Profile & sign out**.
Component tests covered Android Back during confirmation resend and
reopening expired confirmation and recovery links after a switch. A tab
that fails to render offers a retry and a route out to Profile or Help.
Check these newer changes in a signed build. The simulator and emulator
observations below cover the earlier Profile shortcut.

Local Release builds on an iPhone simulator and an Android API 36
emulator switched between two fictional households. On both platforms the
first user opened Profile from Budget and the second from Activity.
Each saw their own email, **Switch account** and **Sign out**. Cancel kept
the first sign-in. The next sign-in form was blank. After a restart, only
the second household appeared. A second restart after sign-out showed
neither household.

With the app stopped, the test harness set the interrupted-exit marker
for a test login. This simulates the saved state of an interrupted exit.
Earlier builds on both platforms hid the name, email and balance on
launch but offered **Continue sign-in**. The current iPhone simulator run
confirmed that the old sign-in stays covered. **Try signing out again**
returned to sign-in, including on a second restart. **Retry account switch**
opened the other-account prompt with empty fields. Android Back dismissed
the confirmation without ending the session.

On Android, canceling a stalled password sign-in previously left the
keyboard on the Home link. The corrected Release build cleared the
password, kept the email and accepted three new characters in the masked
field. After the original reply arrived, restarting still showed sign-in.

The notification controller now ties enrollment errors to the sign-in that
started setup. During the device check, interrupt enrollment and switch
accounts. Only a failed device removal should follow the switch. Verify
**Retry removal** before enabling alerts on the new account. Release a
delayed alert and check that it leaves the new account on the same screen.
These cases passed with a simulated notification adapter. Live delivery and
system permissions still need a configured device build.

The tests used local services and simulator signatures. Repeat with
store-signed builds and hardware before release.

### Signed-in checks on iPhone

The signed Release simulator product used refreshed, signed Hermes bundles.
The build checked for a loopback API
before installation. This was a local synthetic household. No hosted sign-in
or bank connection was used.

- **Overview.** The iPhone 17e initially drew the balance as a dot even though
  accessibility announced the full amount. Sizing the headline to the measured
  width and text scale made $197,375.64 visible. All six date ranges now fit
  on a single row at standard text size. The 5Y selection showed the available
  452 days, up $28,911.65 across five accounts. The 6M change was +$10,503.
- **Activity and Budget.** Two separate daily totals kept −$95.86 posted
  apart from −$6.75 pending. December’s $4,020 limit less $2,821.72 in
  spending left $1,198.28. Ordinary phone widths show category icons.
- **Reports.** Ask Mintea showed $8,523.36 in and $2,843.72 out. Both
  reconcile to the same $5,679.64 surplus as $8,501.36 net income less
  $2,821.72 net spending. A narrow-screen layout previously placed savings
  rate text over the comparison. The corrected view showed 66.81% and
  opened a comparison of December 1–21 with November 1–21. The previous
  surplus was $5,569.08, a difference of $110.56.
- **Planning.** In the local Release bundle, Cash flow
  offered **Test a purchase** on the phone. Repeat the smaller-cost and
  later-date actions on both platforms. The [purchase comparison](PRODUCT_REVIEW.md)
  used a browser.
- **Native formatting.** The tested Hermes runtime lacked `formatToParts`,
  ignored `signDisplay` and refused BigInt currency input. Runtime checks
  covered positive and negative pennies, large exact balances, Canadian
  dollars, the date in Chicago and receipt currency filtering. The app
  handles decimal commas in native drafts and keeps CSV parsing separate.
  Verify comma keyboards and non-default text sizes on physical devices.
- **Reporting day.** The application uses the household time zone for
  reporting and questions. When a runtime cannot resolve the zone, the
  affected screen offers a route to Settings. The reader can correct the
  setting without opening a report with the wrong date.

### Android signed-in checks

On an Android 16 Pixel 8 emulator, a locally signed Release build connected
to the isolated service. The dashboard showed $197,375.64 and a $10,503
increase over the selected six months. At standard text size, Add, This
week and the review count fit. The test widget opened Add, Activity and
Bills. A signed-out launch resumed after local sign-in.

With the number pad open, switching from an $18.42 draft to Activity
offered **Keep editing**. Reopening Add preserved the amount. Switching
to Bills and choosing **Discard changes** restored all five tabs and
the December payments. The previous build could stay on a history check
with no way to switch tabs. On a repeat run that crossed midnight,
reopening Add kept December 21 and offered **Use today**. Choosing the
Bills launcher shortcut and discarding the draft opened December 22.
A second run kept the account selector open until dismissal before asking
whether to leave the transfer draft. With a new investment account open
above the transfer, the Bills widget asked about each draft in order.
Keeping the transfer left it open. Opening Bills again and discarding it
restored the calendar with all five tabs. No account or activity was saved.
Repeat after session expiry.

At 200% system text size the Overview actions stacked. The Budget summary,
calendar grid, estimated and posted markers and navigation stayed usable.
The initial Activity test broke **Assigned** across two lines. A second
build displayed all four filters in a two-by-two group and opened the
correct empty list. A separate compact label fix kept **This week** visible
at default size when the review count arrived.

### Android sample and keyboard

The standalone ARM64 APK launched without a backend connection. The
welcome screen offered the fictional household, Help and Privacy.
Selecting June 22 and marking Radio Wave paid showed one of four paid,
$14.99 paid and $1,920.99 left. July retained that progress. Marking
$1,850 rent paid left $70.99 on the summary after Android Back.
Exiting the sample and opening it again restored $1,935.98.

On Android the Subscriptions preview showed $97.41 against $80.00 after
assigning the $86.42 sample purchase. The budget showed $781.90 left across
all planned categories, matching the iOS total for the same purchase. The
first keyboard check found the limit editor hidden behind the decimal pad.
The follow-up Release test kept the field, action buttons and
preview visible with the keypad open. Typing $10.01 in a fresh sample
showed $0.98 over the limit on $10.99 of spending. Applying the edit left
$798.33 in the June plan. A monthly contribution of $800 shortened the
sample savings projection from four months to two. System Back restored
the sample menu. Reset restored $868.32 in the June plan.

The Android ARM64 Release rebuild passed APK signature and manifest checks. Its Hermes bundle used the local test API. The APK was signed with a local test certificate. Store signing remains outstanding.

The earlier August report records other versions and devices. Each release
needs its own installation and launch test. A successful JavaScript export
does not exercise native startup. The first December iOS binary compiled
but stopped before JavaScript because iOS 27 requires scene-based startup.
Expo's `enableSceneSupport` now generates both the scene delegate and factory
provider. [CI](../.github/workflows/ci.yml) runs a
[generated project check](../scripts/check-native-projects.py). Revisit the
SDK 57 switch when upgrading Expo.

An unsigned simulator launch can reach React Native while Keychain operations
fail. Use Xcode’s local simulator signing identity to exercise SecureStore.
On the simulator, Hermes supplied TextEncoder and base64 support. The
[mobile auth adapter](../apps/mintea/lib/nativeAuth.ts) supplies missing
randomness and SHA-256 operations through Expo Crypto. The Supabase client
selected S256 in a local authorization request. No external provider was
opened.

A separate test entry in a copy of the Release simulator product verified
currency formatting, native digest availability, the recovery URL, Keychain
access, multi-part Unicode plan and session writes, a private file round trip,
JPEG conversion and cache cleanup, calendar formatting, export interruption,
S256, sign-in, visible accounts, membership and assurance, budget spending,
report totals, session renewal and sign-out. Identity and database traffic
stayed on loopback. Use an ordinary build after the test entry. This
exercise leaves system picker interactions, biometrics, screen-reader
navigation and real hosted returns for the device review.

## Experience and platform boundaries

- **Start and navigate.** Native Welcome offers **Explore a sample household**.
  A configured app also offers **Sign in** and **Check signup status**.
  The held build explains that new accounts are paused. Both modes include
  Help, Privacy policy, Connect terms and Delete account. The native sample gives
  direct access to categorizing a purchase, changing a budget limit, marking
  a bill paid, and trying a new savings contribution. The bill summary keeps
  the paid count, paid amount and remaining estimate across both months
  when a single date is selected. Its fictional changes
  stay in memory until exit or reset. Leaving for sign-in or signup closes
  the sample through the same auth routes. Tests cover queued VoiceOver
  confirmations after the destination heading and projected completion
  changes that leave focus on the selected contribution. Check the spoken
  order with VoiceOver on a device. Android Back returns to the
  previous sample section before leaving the preview. Welcome and sample
  respect all four safe-area edges and wrap for large text and wide windows.
  The current app configuration requests portrait orientation.
  Phones use five bottom destinations with More. Tablets have room for a
  rail. Protect safe areas, large text, dark mode, keyboard access and Android
  back throughout forms and sheets. Search opens destinations and tasks
  from the rail or More. An unconfigured build allows the demo and redirects
  private links to the welcome screen before financial components mount.
- **Use a Home Screen shortcut.** Hold the icon for Add transaction, Activity
  or Bills. These open an empty form, cleared activity filters or the bill
  calendar. The [native plugin](../apps/mintea/plugins/withHomeShortcuts.cjs)
  emits iOS static actions and an Android launcher resource. Only the action
  name travels through the shortcut. The [receiver](../apps/mintea/lib/useHomeShortcuts.ts)
  waits for foreground access, sign-in, household verification and unlock.
  Completing an invitation or recovery takes priority. The in-memory request
  expires after five minutes. A change of reader or verified workspace discards
  a bound request. Check cold start, repeat taps, lock
  cancellation, incomplete sign-in and another open transaction draft on
  both platforms. The generated-project check covers the declared targets
  and resources. Launcher behavior still needs interactive verification.
- **Check the numbers.** Overview, the weekly review, Reports and Ask Mintea
  share the same posted activity rules. Ask processes supported questions
  locally. A report shows the source entries behind each answer.
- **Make plans.** Compare up to five saved cash-flow scenarios two at a time.
  Web keeps local plans in memory. Native readers can opt into keeping them
  in device-only SecureStore. Multi-part writes publish a new version after
  all parts succeed. Synced private savings goals are a separate choice.
- **Sign in and return.** Email, confirmation, password resets, invitations,
  sign-out, optional authenticator checks and account deletion have shared
  routes. Native sessions use device-only SecureStore with migration from the
  older unencrypted storage. The app accepts `mintea://` confirmation and
  recovery codes on the device that made the request. A token-only link from
  an older flow needs a new request. Automatic session renewal pauses in
  the background. A downgrade after a storage upgrade can require sign-in.
  A prior Family invitation must not join a household during the pause.
  Test an address change and a second reader before reopening an old link.
  The earlier website offers Google sign-in. Prove [provider-only and
  relay recovery](AUTH_EMAIL.md#before-changing-sign-in-options) before
  moving to email-only clients. Separate native Google and Apple test builds
  require hosted provider settings, redirects and signed return checks.
  An iOS build offering Apple sign-in also requires verified Apple token
  revocation on deletion. [Build settings](STORE_BUILDS.md)
- **Switch readers.** Open **More → Profile**, confirm the current name,
  try **Switch account**, cancel, then repeat and sign in as another person.
  Verify that Back, app switching, notification routes and cold launch
  cannot recover the prior user’s work. Try **Sign out** with the network
  disabled. Check the email reset path under **Settings → Access**.
  For a configured social provider, interrupt the app after choosing a
  different account. Return through a failed callback on a cold start and
  retry. Check that the browser asks which account to use. A regression
  test covers the request for a fresh session. The provider controls its
  actual chooser.
  On Android, try returning through the browser and the app link in both
  orders. A matching callback can arrive just after dismissal. The tests
  also cover a delayed cached link, a canceled attempt and a callback
  arriving beyond the retry window.
- **Record a refund.** Trigger the missing-category warning and choose a
  search result immediately. Confirm the preview, original expense category
  and return focus, then verify the totals after saving.
- **Lock the app.** A reader can require enrolled device authentication to
  return to their signed-in session. The setting belongs to that reader on
  that device. On the iPhone simulator, canceling the system passcode
  prompt kept the setting off. Test successful authentication, unsupported
  credentials, backgrounding, changing identities and a failed keystore
  read on hardware. Local authentication is separate from server MFA.
- **Protect app previews.** The [iOS subscriber](../apps/mintea/modules/app-switcher-privacy/ios/AppSwitcherPrivacyModule.swift)
  covers scene windows before UIKit takes a snapshot, including during
  sign-in. When Device Lock is on and the app returns from the background,
  the cover waits until the lock surface has mounted in the same scene.
  A brief interruption that keeps the app in the foreground can release
  the cover without a new authentication prompt. [Android 13+](../apps/mintea/plugins/withRecentsPrivacy.cjs)
  disables the stored launcher thumbnail and adds a native cover when
  leaving the activity. A blank thumbnail alone left the live task visible
  on the Pixel 8 emulator. Giving the cover its final size before attachment
  and redrawing the window hid Overview and an open account chooser in
  Recents. Returning to Mintea restored the chooser. Repeat across vendors,
  including split-screen panes. Older Android versions wait for capture
  protection before displaying sign-in, authenticator, invitation and
  account deletion screens. A failed request offers Retry and
  keeps those forms covered. Android device lock also protects the signed-in
  workspace from capture. Try switching apps with a modal open. The
  Overview detail switch hides figures on that page only.
- **Bring in a statement.** Pick a UTF-8 CSV up to 10 MiB, map columns and
  review transactions or manual balance snapshots. Verify the optional
  category matches and the discard dialog for unfinished reviews. Try a
  [possible payment card number](STATEMENT_TEXT.md) in each description.
  Preview must wait until the affected rows are skipped or the file is
  corrected. **Keep full text** applies only to other flagged references.
  Change the source and verify the choice clears. Cancel leaves the
  ledger unchanged. Verify the original file stays untouched.
- **Review receipts.** The [held app](RECEIPT_LAUNCH_PRIVACY.md) keeps
  existing owner access, download, removal and manual price entry available.
  Verify that a stale upload or scan shortcut cannot start new processing.
- **Upload rehearsal.** In a separate test build the owner can attach JPEG, PNG or PDF
  files to a posted transaction. Each file can be up to 5 MiB and can
  have a description. The native camera and photo paths render a
  JPEG with a maximum long edge of 2,400 pixels. File selection preserves
  bytes. Android API 26–28 offers photos and files without broad storage
  access. Use physical hardware for camera validation.
- **Recognition rehearsal.** In a test build choose a JPEG or PNG, or open a saved picture in
  **Receipts** on a posted purchase before splitting it. The account owner
  needs current access to open the file. Explicitly request
  [on-device recognition](roadmap/P1-smart-transactions.md#on-device-receipt-prices).
  Apple Vision on the simulator read two items from both formats, excluded
  the tax, heading and total, and rejected invalid bytes. Check skewed and
  low-light photos on hardware. Review the text before applying the draft.
  Reveal every selected price before adding items. To attach a new receipt,
  choose **Save receipt** during review. Adding items alone clears the
  selection without uploading it. Reading a saved picture reuses the
  downloaded file. Android uses bundled offline English recognition. The
  emulator split one $11.32 purchase from a saved PNG and retained one
  attachment. The iOS simulator reopened and read the saved image. Applying
  the split on iOS still needs verification. Check the Play artifact for the model, libraries,
  permissions and declarations. [Android receipts](ANDROID_RECEIPTS.md)
- **Review files.** Import positions from a holdings CSV into one
  investment account. Check the column mapping, invalid rows, duplicates
  and totals before confirming. No account balance changes.
- **Take a copy.** Account, transaction and Business CSVs, the version 2 JSON archive, private
  receipt downloads, cancellation and negotiation templates, credit history
  and calendar files use the system share sheet. Opening
  or dismissing the sheet cannot prove the file was saved. Treat exported
  copies as sensitive. Review [temporary file handling](../apps/mintea/lib/nativeFiles.ts)
  and test cancellation, low disk space, relaunch and delayed reads on Android.
  Android keeps the temporary file for 60 seconds after chooser dismissal.
  Starting another share preserves that window. Startup and later exports
  clean up abandoned folders. A receiving app that waits longer might miss
  the file. Check that path with actual Android document providers.

### Widgets, links and notifications

The small WidgetKit tile opens Add transaction. The larger tile and Android
widget also expose Activity and Bills. Both use the same restricted route
set as the shortcuts. No account data is written into the widget. Test a
cold launch, background return, account switch and locked session for
each action. Check that an email link to `/review` returns to the intended
screen only after the account is verified. Test malformed and external
redirects separately.

Verify the [push hold](NATIVE_PUSH_LAUNCH_HOLD.md) in the candidate and
confirm that no push project remains enabled for older clients. Check removal of a
registered device and verify that dispatch and provider receipt schedules
stay off. A future release requires APNs or FCM credentials, per-device
consent and tests of lock-screen copy and loss of account access. Follow the [push release checks](roadmap/P11-notifications.md#native-push-release-checks).
Provider credentials and registration tokens stay outside test artifacts.

## Local verification

Start in a fresh worktree and follow [Contributing](../CONTRIBUTING.md).
Use Node 22 with npm workspaces. Never put a provider secret, bank credential,
admin link or service-role key in a client environment variable. Use local
synthetic data or a confirmed Sandbox household. A personal Mintea login and
a Plaid Sandbox login are different identities.

```sh
npm ci
npm run typecheck
npm test
cd apps/mintea
npx expo install --check
npx expo-doctor
npx expo export --platform ios --output-dir ../../.artifacts/export-ios
npx expo export --platform android --output-dir ../../.artifacts/export-android
npx expo prebuild --no-install
python3 ../../scripts/check-native-projects.py
```

For a configured export, verify the actual entry referenced by each
`metadata.json` against the client environment used during the build.
The following assumes `apps/mintea/.env.local` supplied both settings.

```sh
node --env-file=.env.local ../../scripts/check-client-export.mjs ios ../../.artifacts/export-ios
node --env-file=.env.local ../../scripts/check-client-export.mjs android ../../.artifacts/export-android
```

When changing build environments, repeat the check after each switch.
For a demo-only build, omit both client settings and verify that the
welcome page opens the sample and private links return to welcome.
The CI mobile bundles use distinct fictional client settings and are
never release artifacts.

Generate projects in a clean worktree. Expo can replace the ignored native
directories on prebuild. Keep configuration changes in the app config and
plugins. Expo Go cannot load the native Plaid module.

- On macOS, install Xcode 26 or newer, the intended simulator runtime and
  CocoaPods. Complete Apple's first-launch setup. From the repository root
  use `npm run ios`. Test from a cold start and after returning from another
  app. An iOS simulator build can run without a distribution certificate.
- For Android, install the licensed Android SDK with platform 36, Build Tools
  36.0.0, NDK 27.1.12297006 and CMake 3.22.1. The local build used JDK 21.
  Start an emulator and use `npm run android`. Check a release variant as
  well as Debug. The local test variant uses the generated debug signing
  key. It must never be distributed.
- For an isolated local backend, use loopback on the iOS simulator and the
  appropriate emulator host mapping on Android. Check the actual bundle's
  public API destination before using a synthetic identity. Stop if a
  shared or production endpoint is selected.

### Check an Android Release build

On an Apple silicon Mac, the local test used an API 36 ARM64 emulator. Export
only the public test configuration intended for that build. Starting in
`apps/mintea/android`, clear host C++ flags for this invocation. Homebrew
include paths can select a different Folly header during NDK compilation.

```sh
(
  unset CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBRARY_PATH
  ./gradlew :app:assembleRelease --no-daemon --max-workers=2 -PreactNativeArchitectures=arm64-v8a
)
apk=app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose "$apk"
manifest=$(mktemp)
"$ANDROID_HOME/cmdline-tools/latest/bin/apkanalyzer" manifest print "$apk" > "$manifest"
python3 ../../../scripts/check-native-projects.py --release-manifest "$manifest"
```

With `-Pandroid.injected.build.abi=arm64-v8a` Gradle places a test-only APK
under `app/build/intermediates/apk/release`. Select the intended emulator
explicitly and use `adb -s "$ANDROID_SERIAL" install -t -r "$apk"` for
that variant. Confirm the package ID and verify the test API destination
before signing in. Debugging, backup and broad gallery, storage, microphone
and overlay permissions must be absent. Reconnect checks use Android's
network status permission. The release check rejects Wi-Fi details access. Receipt selection uses the system
picker. Expo's capture module can otherwise add gallery access on API 33.
The default build excludes ML Kit. Recheck the manifest and store disclosures
when changing SDK dependencies.

## Device acceptance

| Test | Expected result |
|---|---|
| Empty account, demo, manual setup | Demo resets. Failed reads offer retry. An existing user with an empty household can add a manual account without a bank connection. |
| Narrow phone, tablet, large text, both themes | Primary actions, labels and monetary amounts stay reachable. No keyboard, status-bar or tab overlap. |
| Foreground and day changes | Revalidate access first. A reporting-day change refreshes bill dates and month-to-date figures. An unchanged user retains drafts. |
| Account switch and private data | The second reader never sees the first reader's charts, saved questions, receipts or device plans. |
| Files | Import CSV, OFX, QFX, QBO and CAMT.053 files. Cancel the picker, verify account and currency and check interrupted confirmation. Open and remove an existing fictional receipt as its owner and deny a different reader. Verify new uploads and recognition stay unavailable. Reopen saved CSV, JSON and calendar files in a local viewer. |
| Auth | Confirm returning sign-in, resend, recovery, authenticator enrollment and removal, device lock, cold return and expired-link handling. An old Family invitation cannot add a member. |
| Bank | Confirm the test household is assigned to Sandbox before Link. Exercise Sandbox exit, success, retry, update mode and OAuth return. Verify balances, posted changes, privacy and revocation with two members. |
| Partial bank updates | Return one valid balance and omit another, then retry inside the hourly limit. Verify that the warning remains, the retry action goes away, and a full refresh clears it. Confirm the date in Settings is qualified. |
| Statement handoff | Try a missing bank, a linked account in the wrong currency and the correct QBO. Confirm the destination explicitly. Reopen the same statement as OFX and check for a duplicate. |
| Saved bank authorization | In the [held release](PLAID_TRANSPORT.md#bank-connections-during-the-market-review), check an unfinished connection without completing it or expanding access. Confirm refresh of eligible existing accounts and disconnection still work. Test completion and a lost reply only in a confirmed Sandbox household. [Bank recovery](roadmap/P8-connectivity.md#finish-a-saved-authorization) |
| Recovery | Retry interrupted import, export, connection removal and deletion on a disposable test identity. Check that incomplete requests have a clear safe next step. |
| Bill payment review | At large text sizes, open two same-day charges. Verify that the notes, date and amount distinguish them, the action buttons stay reachable, and Back exits a status check. Switch users with a choice pending. Check a saved match and its removal after reopening. |
| Savings corrections | Open **Goal activity** and review Undo on the latest private manual contribution. Repeat for a planned contribution and confirm the next due date stays the same. Check Back or Escape, a lost reply, an intervening goal edit and an account switch. The next user must see no old goal or review. Verify that only an explicit confirmation can change the recorded total. |
| Activity and navigation | Open account Activity from Accounts and keep its search separate from the main Activity filters. Return from Settings to the prior tab. Record two same-day purchases, split the older one and check that it stays below the newer one. |
| Credit center | Add a manual score and confirm a bureau review date. Check score age, edit and clear the date, compare the separate JSON export and switch accounts. Return from an official resource link to the same workspace. Review a future check-in and dismiss the share sheet. Open a saved file in a test calendar and verify a single all-day Personal check-in with no credit or account details. |
| Final bill | Record a cancellation, save a final charge and reopen the cancellation. **Review final charge** should open the saved bill. Close a pending check or switch accounts and verify no late editor opens. |
| Bill request files | Review both request templates. Confirm each plain-text file opens in a receiving app, then test cancellation and account switching during preparation. Check that Mintea made no provider contact or schedule changes. |
| Apple Card file | Use a fictional Wallet CSV with a purchase, refund and payment. Check the clearing dates, totals and privacy message. Confirm the payment stays out of income without a linked withdrawal and the refund reduces spending. Only an owned USD credit card should appear. Review a repeat file and verify that unchanged rows do not post again without a fresh decision. |
| SimpleFIN test | With the default build, check saved status and Forget without setup or preview. With `MINTEA_NATIVE_SIMPLEFIN=true` and approved server access, check the hourly preview, an interrupted setup and provider revocation. Background the app during review and verify the preview clears. A statement row needs explicit approval to reach Activity. |
| Bank corrections | On a private posted purchase, restore the amount and date separately. Verify that Cancel keeps both edits and restoring preserves the note. A concurrent bank update must require a fresh review. |

## Release gates

1. **Backend.** The local populated rehearsal at `663448b1` reached
   257 migrations through `20261226013500`. All 61 API scenarios
   and 29 ledger checks passed with synthetic data. A separate merge
   check confirmed that the older connection reader still worked and a
   mixed Sandbox and Production pair could not be merged. Verify the
   [current contract and migration counts](RELEASE.md) against the
   installation, including the [Family preview history](RELEASE.md#family-preview-history).
   Verify new upload and scan actions stay unavailable while existing
   owners can open and remove saved receipts. Check interrupted removal.
   Verify the authorization cutover, row access,
   authentication assurance, private storage and the matching Edge revision.
   Verify email delivery and suppression in staging before enabling hosted
   delivery. [Release procedure](RELEASE.md)
2. **Authentication.** Confirm the hosted redirect allow-list, including the
   custom scheme and the intended callback, reset and email change paths.
   Check both public sites and the approved inbox with an existing account.
   Verify current SMTP delivery, confirmation, recovery and earlier unexpired
   links before changing a working sign-in provider or publishing templates.
   Keep new registration closed throughout this check.
3. **Bank access.** Test [Free review](STORE_SUBMISSION.md#free-review-on-both-platforms)
   without starting Link. Confirm manual setup, statement review,
   duplicate checks and exports remain available while new enrollment is off.
   For distributed bank recovery or later enrollment, use a separate
   household confirmed as Sandbox before Link. Register
   `com.mintea.app` for Android. Register the dedicated iOS `/link/ios`
   return path. The optional build setting generates the Associated
   Domain and website association for that path. Verify both against the
   signed build and public host. [iOS bank return](STORE_BUILDS.md#ios-bank-return)
   Check `PLAID_ANDROID_PACKAGE_NAME` and `PLAID_IOS_REDIRECT_URI` on the
   server. Test actual provider handoff separately from simulated responses.
4. **Builds.** Run the [mobile source check](STORE_BUILDS.md#check-the-mobile-source)
   at the approved revision before each production job. Confirm available
   free quota, the Expo project, environment, public backend settings,
   signing credentials and version counters. Run EAS from `apps/mintea`.
   The [profiles](../apps/mintea/eas.json) cover Metro development, internal
   preview, a standalone iOS simulator and store builds. Verify the app name
   **Mintea** and the independently verified legal publisher with the
   [store submission check](STORE_SUBMISSION.md). This check requires
   the approved website and backend revision and checks the active
   scripts on the public pages and account returns. Run TestFlight
   and Play internal testing before a public release.
5. **Distribution.** Verify live support, privacy and account deletion URLs,
   publisher contact, permissions, screenshots and accessibility. Complete
   Apple privacy details and Google Play Data safety for each signed build.
   Compare the app-root privacy manifest and SDK declarations with the
   Xcode archive privacy report. On Android verify both the bundle's
   alignment policy and 16 KiB native library offsets in Play-generated
   APKs. Verify that an installed recognition module stays inactive.
   Use authorized synthetic review records. [Store builds](STORE_BUILDS.md) · [Store submission](STORE_SUBMISSION.md)

## References

[Expo monorepos](https://docs.expo.dev/build-reference/build-with-monorepos/) ·
[Expo Build](https://docs.expo.dev/build/introduction/) ·
[Supabase native return links](https://supabase.com/docs/guides/auth/native-mobile-deep-linking) ·
[Plaid Link](https://plaid.com/docs/link/react-native/) ·
[Apple app privacy](https://developer.apple.com/app-store/app-privacy-details/) ·
[Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)

## Mobile lifecycle verification

Synthetic tests exercise these interruptions with the same route, account
and transaction draft kept in memory.

- Cold iOS confirmation and recovery use the Expo scene URL for the auth
  exchange and continuation. A duplicate launch event exchanges once.
  Launcher and widget actions can also arrive through a late initial URL.
  A late initial read cannot replay a consumed action or replace a newer tap.
  A shortcut waits through session refresh, multi-factor authentication,
  the device lock and the account access check. A different verified workspace
  discards it. Repeat with the legacy `mintea://billing` link while signed in,
  and confirm cold and warm sign-in and password recovery still take their
  own routes. A lock preference read must finish before a conflicting save.
- A receipt scan that finishes while the scene is suspended releases its
  busy state. The selected file stays available for a fresh scan, and the
  interrupted scan never applies prices to a draft.
- On iOS, start a second step from Budget options, bulk Activity, a report
  period, Ask Mintea or search. Lock during dismissal. A disconnected scene
  cancels the transition. A one-second fallback also handles a missing
  dismissal while the owner stays mounted. Search discards the destination.
  Editors and choices can reopen. A late callback must leave the next
  attempt alone. The tests simulate these interruptions. Repeat on a device
  with the system animations both enabled and reduced.
- With reduced motion on, open Positions, reveal a past balance or scanned
  receipt items, and submit an incomplete transaction. Check that the new
  content is readable without an animated scroll. Repeat with large type.
- If iOS misses a draft dialog's dismissal callback, the discard choice
  reopens with the draft still protected. A late callback from the old
  dialog cannot dismiss its replacement. The Android Back regression
  covers a nested picker and a draft opened at the root of the stack.
  Native transaction amounts accept decimal-comma keypad input and reject
  extra decimal places on comma-decimal devices.
- Device lock discards verification results after an interrupted prompt.
  Android 10 and earlier can resume once from the separate system
  passcode activity. A later background requires fresh verification.

Recheck cold launches from actual widgets, email returns, external file
pickers, Android IME Back, and app-switcher protection with a native modal
open before release. The synthetic tests retain state during suspension.
An OS-terminated process can still lose an in-memory draft or staged file.

In a separate iOS test build with fixture uploads enabled, enable device lock,
open **Receipts → Choose a file** and send the app to the background with
Files still open. After unlocking, verify that the picker resumes or cancels
cleanly. Open a fictional bank CSV in the same process.
This checks a possible missed dismissal callback when iOS removes a modal
presenter. The interruption still needs a physical device test.
