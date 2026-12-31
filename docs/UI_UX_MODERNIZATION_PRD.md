# Mintea UI/UX Modernization PRD

December 2026 update for the development branch. The July release
notes and original brief are retained for context.
Owner: Product and frontend
Design review updated December 30, 2026
Target: Web, iOS, and Android
Related documents include the [product roadmap](PRODUCT_ROADMAP.md),
[implementation plan](IMPLEMENTATION_PLAN.md) and
[landing page plan](LANDING_PAGE_EVOLUTION_PLAN.md).

## December 2026 review

### Discovering tools before sign-in

The [Ritual feature tour](LANDING_PAGE_EVOLUTION_PLAN.md) pairs nine
interactive examples with a searchable directory. A person bringing over
a statement should be able to search for the name of their previous app,
open import instructions and return to the same link. Someone searching
for credit reporting, automatic savings or cancellation help should see
what is available today before opening any service. Keep this information
in the matching result, including when a search hides other entries.

Before publishing changes to the directory, check the following.

- Verify the count against distinct [tool descriptions](../apps/mintea/components/landing/featureGuide.ts)
  and check that each linked article appears in signed-out Help or Privacy.
- Use the same fixed sample amounts across the feature tour, phone and
  demo. The investing chart includes contributions. Label these as changes
  in balance so readers can tell them apart from investment returns.
- Check both motion settings, narrow screens, 200% type, keyboard navigation
  and touch. Keep illustrations clear of the sample dates and controls.
  Do not advance, scroll or reveal balances without a reader’s action.
- Use the [feature tests](../tests/featureTour.test.mjs) and
  [WebKit exercise](../tests/featureTourBrowser.test.mjs) on a fictional
  release export. Check that Back restores the right link when the same
  page can open from two places.

### Editing categories, tags and accounts

- Keep the currency, reporting type and tag colour identifiable in both themes.
  A keyboard user can tab into each choice set once, move with the arrow keys and
  see which item is selected. Keep the chosen colour name next to the swatches.
- Let long names wrap. Move Edit and Delete together below the name when space
  is tight. Put a duplicate-name error on its field and clear it on correction.
- Keep the cursor in search as the Clear button appears and disappears. After
  clearing a filter, keep a draft or confirmation visible even if the item
  normally appears on a later page. Only show items still in the current list.
- Deleting a populated group needs an explicit destination. Focusing a choice
  keeps the existing assignments intact. When the last group holds categories,
  explain that another group is needed before moving them.
- Keep at least 44 points inside a bordered iOS search field and 48 dp on
  Android. Check the input itself as well as the outline. Let Android use
  Manrope’s native line metrics so the last line of a heading stays legible.
- Read changes in net worth with the period and currency, and keep Budget
  amounts with their qualifying text. A partial net credit and a final posted
  expense must sound different. Keep the actions independently reachable.

The [editor browser checks](../tests/managementControlsBrowser.test.mjs)
use an isolated web export with fictional names, 320 pixels of width and
200% text size in WebKit and Chromium. For device review, measure the input
with and without focus and inspect signed amounts, dates and status labels.

### Small screens and large text

- At 390 × 202, **Show results** must remain reachable after the search
  field loses focus. Leave enough room between fixed navigation and
  filters for the focused transaction. Let the date scroll away when a
  pinned date would cover the transaction.
- Keep comparisons readable in chronological order at 320 pixels.
  Show both saved scores and dates together. Let either date change
  without opening a score editor or requesting another credit report.

- Make the first balance readable before asking for earlier balances.
  On a short landscape screen, drop the redundant **Current total**
  caption before reducing the space for the amount. Keep the recording
  date or partial coverage alongside a dated balance. Show the full date
  to screen readers when the visible date is abbreviated.
- Preserve the sign, currency, thousands groups and cents at 200% text
  size. Let a long negative amount wrap between digit groups. Keep all
  five tab labels in order when navigation needs two rows.
- Keep **Add** and **Actions** next to each other on narrow phones.
  On Activity, group Refresh, Import and Select under Actions. Keep
  Search and Filters usable at 200% text size. A short ledger should
  end with the last entry. A long one should still page to its oldest
  purchase.
- At 200% text size, let transaction types and actions wrap between words.
  Keep **Record** and **Save** reachable. In both the Add and Edit forms,
  leave room for the full date beside a calendar button at least 44 pixels
  wide and tall. Return keyboard focus to the button on Escape.
- Keep Search and Profile within reach when a tablet's sidebar scrolls.
  Page through full rows where they fit. Keep the focused destination
  visible and return focus when an overlay closes.
- On Bills, put the date range and due amount near the top. Let the
  actions wrap at larger text sizes, including **Review bill requests**.
  Keep the shortcut on the same control when a follow-up arrives.
- On Activity, keep Search editable in landscape, leave room for the
  first purchase and group entries under their posting dates. On Budget,
  give a first-time reader a choice of a monthly cap or a category limit.
  Keep a purchase draft intact when the phone rotates and the tools move.
- Distinguish a first visit to Bills from a schedule with no payment in
  the selected dates. Clear amounts and empty-state copy together when a
  household changes or a refresh, offline device or new day invalidates
  the schedule.

See the [small-screen verification results](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25).

### Home and connected accounts

- With few observations, size the net worth card to its contents and
  move cash flow up. Keep the full chart available when history grows.
  On a wide Overview, let each column follow the heights of its own cards
  while preserving the reading order.
- When only linked accounts are available and no transactions have arrived,
  explain the sync wait before offering **Import transactions**. Link
  **Review removed accounts** directly to the recovery dialog and return
  focus to the opener after Cancel.
- Explain which balances could still show older amounts. If the hourly
  limit blocks a retry, keep that warning visible without another immediate
  retry button. Use the qualified date in Bank settings. Show card usage
  percentages only with a verified observation and credit limit.
- An account-specific statement handoff offers one matching destination.
  Require selection and explicit confirmation. Avoid preselecting a
  destination from general bank help or from a mismatched statement.

### Account access and daily use

- Show **Profile & sign out** on the compact shortcut beside Search
  on a 320-pixel phone. Opening the shortcut leaves the session active.
  With larger text, let the shortcuts move below the title and let Settings
  and Help stack in More. Help searches for hiding or showing balances
  should lead to Overview privacy. Keep Help beside Appearance in the
  fixed desktop footer and return focus to Help on close.
- Give the five phone tabs a labeled **Profile** entry. Keep it on Bills,
  Plan, Alerts and Reports. Preserve access during setup, loading and errors.
  On mobile web, announce **More** as the current section when the open page
  is a child of More. Only the exact destination is the current page.
- On every return to Profile, show the email above **Switch account** and
  **Sign out**. Move focus to Switch account without scrolling the identity
  out of view. Never show account details in a locked or unverified state.
  Preserve the Activity query when returning from Profile through its
  visible control or browser Back.
- When the sidebar is too short to show every page, offer a visible
  control to reach the links below and a way back to the top. Keep
  Profile in place. Hide the extra control when every link fits. In a short
  tablet window, prioritize Search, Home, Accounts, Activity and Budget.
- Give fields a visible outline and a distinct focus ring. Keep at least
  3:1 contrast against both the fill and adjacent surface in each theme.
- Give the asset and liability figures room to show their cents. Move
  the account and balance actions below the figures when the card is
  narrow, including when the full sidebar replaces the tablet rail.
- Keep the balance prominent on a phone. Put **Explore chart** and
  **View accounts** below the preview. Tap to expand and leave vertical
  scrolling and pinch zoom alone. A keyboard user can expand the same
  chart, inspect posted and carried values, then collapse it.
- Compare net income and spending on a common scale when both have
  activity. When only one side has movement, show the two amounts and
  entry count without a redundant full-width bar. Keep exact amounts
  in text and let **View report** wrap before splitting a month name.
  Preserve the same period and reporting currency when opening the report.
- On a populated Overview, show recent activity beside net worth when
  both cards have at least 352 pixels. Keep the same reading order as
  the sidebar expands. Show cash flow and spending without an empty
  band beneath a short goal or a long list of bills. Preserve custom
  layouts, setup and the privacy view.
- Place **Switch account** and **Sign out** with the current email. Keep
  the review readable before confirmation and return keyboard focus on
  Cancel or failure. Omit identifying information on a locked screen.
- If a session check is slow, keep the workspace covered and offer an
  exit. After a failed exit, offer **Retry account switch** or **Try
  signing out again**. Keep the household hidden through reload and in
  other tabs sharing this login when browser storage is available.
- Preserve **Switch account** through a retry. When the user opens a
  Family invitation during that interruption, carry it into the next
  sign-in in memory and ask the invited person to review it.
- On a synced goal, distinguish a pending entry from another receipt
  for the same amount. If the balance changed, lead with **Check
  contribution status**. Show the updated balance and preserve the
  amount for review before enabling a new save.
- If a new contribution matches an entry from the past 24 hours, show
  the earlier time and amount. Require an explicit choice to record a
  separate deposit. Pressing Enter twice in the amount field must leave
  the recorded balance unchanged.
- Keep the manual and CSV setup choices above the bank action when
  linking cannot start. If linking may have succeeded, offer **Review
  bank connections** before suggesting another way to add the account.
- Keep the account picker open through a reading pause. Returning from
  first-day setup should land on Overview when its original action disappears.
- Keep the latest seven-day report action with its date range. Leave
  prior-week figures and their retry action together.
- Label **Add transaction** and **Weekly review** on phones. Keep visibility,
  layout and refresh controls together. When text grows, describe the hidden
  Weekly review action on **Tools** and keep it available by keyboard.
  Give a transaction needing review the direct shortcut when present.
  Show setup first for a new household. Keep the balance action above the
  chart when eligible. Label accounts that still need today’s balance.
- Use one confirmation when the reader corrects a just-recorded purchase.
  Keep the direct link and the appropriate balance action. Give **Undo edit**
  a visible button outline and retire it after use. Leave space for
  Activity filters and results at enlarged text sizes.
- On a narrow net worth card, wrap **Update balance** beside the chart
  options and currency choice. Keep it available before the plot.
- Keep an exit available while a read stalls. **Stop checking** preserves
  the draft. Stopping a file check must prevent a late download or share.
- Ask before removing a saved budget limit or resetting a transaction draft.
  Make **Keep editing** and Escape work as soon as the confirmation opens.
  Animate the transaction confirmation surface independently of keyboard
  handling and honor reduced motion.

See the [current WebKit checks](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25)
and the [earlier session checks](PRODUCT_REVIEW.md#everyday-checks-december-24).

### Findings from the second pass

- **From a number to an answer.** Put the current and previous amounts
  together for each metric. Selecting an outflow should reveal its
  payments. A refund belongs with credits in a cash-movement chart and
  reduces its category in net spending. Verify both views with one ledger.
- **Reviewing duplicates.** Count affected schedules consistently across
  Upcoming and Subscriptions. Show the accounts, dates and prices. Dismissing
  a suggestion keeps every scheduled amount in the forecast. Offer Restore.
- **Finding the right entry.** Expose a single page heading with sections
  beneath it. Preserve the last four account digits and the full amount at
  large text sizes. On web, Up and Down move from a search field into
  available results. Enter or Space confirms a focused result.
- **First visit.** Keep the same selected example across the homepage,
  demo and browser Back. Focus the new heading and name only sign-in
  options that are available on the current platform.

- **First balance.** A single reading needs a clear next action. Explain
  what adding an earlier balance enables. Once a range is available,
  show one main amount with its source date, selection and change. Keep
  the chart, account breakdown and transaction evidence in agreement.
- **Inspecting a chart.** Keep the date and amount together. Arrow keys
  and the Values list should reach the same observations. Preserve the
  selection during refresh, cancel a touch when the reader starts scrolling
  and return focus after clearing a selection.
- **Page changes.** Expose one active main landmark. If a slow page finishes
  loading after navigation, focus the destination only while the reader is
  still waiting for it. After a dialog closes, prefer its opening control.
  If saving removed that control, use the active page.
- **Moving a ledger.** Put Import next to Add in Transactions. Keep the
  source, destination, signs, optional categories and exact posting total
  visible during review. Distinguish a duplicate-only file from an
  unfinished import. A canceled file picker must preserve the prior work.
- **Decision support.** Link a category preview to daily cash flow. Show
  the minimum to keep, every affected date and a smaller cost when one
  fits. Avoid suggesting that the user submitted a transaction or payment.
- **Native layout.** Verify line breaks using the rendered app. A compact
  Overview row that fit in the browser clipped the review count on Android.
  Measure the available row width and stack controls as text size grows.
  Reserve enough text width for **This week** when a late review count
  adds a third action. At large type sizes, use two rows of Activity
  filters for a Family household so **Assigned** stays on one line.
- **State recovery.** Test a keyboard, a modal and an external shortcut
  together. A suspended screen can miss a focus or keyboard event. On
  return, restore the tab bar and recheck payment history before reporting
  that an agenda is empty. Preserve the ability to retry.
- **Bills and service desk.** Offer **Cancellation options** from eligible
  expanded rows. Keep payment actions first and restore focus to the opener
  or the surviving row. Return from concierge review to the provider or
  request row. Use arrow navigation for quote choices and stack fields at
  larger text sizes. Confirm provider outcomes explicitly. Concierge intake
  starts disabled. [Assisted bills](ASSISTED_BILLS.md)
- **Public support and deletion.** Keep Help, Privacy and the deletion request
  accessible while signed out. Return from authentication to the private
  deletion review, which requires explicit typed confirmation. Verify the live
  URLs and publisher contact before submission. [Store submission](STORE_SUBMISSION.md)
- **Credit and receipts.** Keep manual scores private with a separate
  export. Label fictional report sessions and test transfers at the decision.
  Review receipt prices on-device before saving split totals. Attach an
  image through a separate action. [Credit center](CREDIT_CENTER.md) · [Android receipts](ANDROID_RECEIPTS.md)

### Design principles

Prioritize the first session, a useful weekly check-in and explicit consent
before financial data becomes visible to Family. A reader should be able to
try the product, add one balance or set a limit, and open the records behind
each number. Keep access verification, focus return and failed reads in the
design review. Check shared interactions on web before platform-specific
verification. [Product and design review](PRODUCT_REVIEW.md)

### Ritual across web, iOS and Android

The team selected concept 13 for the next release. The [artwork and type
notes](design/landing-art.md) describe the shared assets. Use the
[semantic palette](../apps/mintea/lib/palette.json) for navigation, cards,
forms and chart colors. Warm ivory, forest green and a light leaf accent
carry through the signed-in experience. Preserve distinct warning, loss
and category colors. The dark appearance uses deep green surfaces with
light type.

Use Manrope for headings and primary actions. Reserve Instrument Serif
Italic for short editorial emphasis on welcome and entry pages. Keep
tabular figures, native text scaling and operating-system fallbacks for
transactions and financial tables. Only use decorative images where
they leave the text and controls clear.

The web welcome screen includes a pause control and a reduced-motion
layout. Its sample phone, interactive examples and preview refer to the
same fictional household. The selected view stays highlighted during
keyboard, swipe and tap navigation. On iOS and Android, the balance
card opens sample accounts on release, with optional press feedback.
Verify large text, short screens, theme changes and sign-out recovery
before rollout.

Budget, Activity, Bills and Reports use the same selected state for
switching views. It stays distinct from hover and keyboard focus. Budget
switches to a vertical list when the labels need more room. On Android
each option has a minimum touch area of 48 × 48 dp.

Cash, spending and credit consent controls follow the active appearance.
The [shareable report image](roadmap/P2-reports.md#follow-on-slices)
uses a fixed ivory and green palette to match the saved picture to the
preview. It contains only local artwork and system type. The switch to
include exact totals starts off each time the preview opens.

Confirmation and optional email preference links open self-contained
pages that use the same light and dark colors. Keep the system font and
inline leaf on these pages so opening a link does not fetch brand assets.
The sign-in, Help and support links have individual keyboard focus rings
and touch targets.

The December 30 local web review used a fictional household with five
accounts. With balance history and no transactions, the wide Overview
showed the import action, budget setup and cash flow beside the chart.
Adding 18 transactions restored the recent activity list without changing
the order of the cards for keyboard users. With a pending review, the
375 and 390 pixel layouts fit **Add transaction** on one line. At 320
pixels and at double text size the toolbar wrapped without losing actions.

At 390 pixels, hiding Overview details removed the figures and merchant
names from both the screen and the accessibility tree. Focus stayed on
the control to show them again. Opening Profile focused **Switch account**
next to **Sign out**. Confirming the switch returned to sign-in with
empty email and password fields. A transaction amount dialog opened
at desktop width still fit at 320 pixels, and Escape returned focus to
the amount filter.

The report review covered 15 window widths from 320 to 1440 pixels with
browser text at 200%. Cash flow, Trends with an expanded purchase and
the spending calendar fit the available width. Check two-digit dates
visually as well as measuring overflow. A clipped date can still pass
a width check. Tab reached **Download PNG** and Escape returned focus
to **Share image**. Opening the preview again hid the three totals.
With a masked preview open, a WebKit accessibility snapshot once exposed
the cash-flow buttons behind it. The report now stays out of keyboard
navigation and the accessibility tree until the preview closes. A local
check at 320, 390 and 1232 pixels covered Escape, the Close button and
the downloaded 1680 × 1200 PNG. In both WebKit and Chromium, a second
check changed every total as well as the viewport and appearance. With
the dates, currency, activity and flow direction held constant, each
browser produced two byte-for-byte identical private images.

During a delayed account check the preview stayed open with sharing
paused. After the check, the reader could choose to show totals again.

The first Bills visit now has a single setup message, an **Add bill**
action and access to the calendar. The review also covered Reports,
Budget, Accounts and Transactions. In the web accessibility tree, each
budget category exposed its activity and edit controls without the
decorative arrow or pencil characters. Verify speech and focus with
VoiceOver and TalkBack on the final builds.

On the iPhone 17 simulator with iOS 27, raising Dynamic Type while the
welcome screen was open clipped **Sign in**, the wordmark and the
introduction. The welcome content now measures again at the new text
size. A second run showed the full introduction, wordmark and button at
Accessibility Large. Returning to the original size brought the balance
card back above the sample action. The live light and dark switches also
worked on this screen. The [mobile checklist](IOS_ANDROID_PLAN.md#ritual-on-ios-and-android)
separately covers changing appearance while the app is in the background.

### Current design decisions

- Let people practice on the signed-out web page. Categorize a sample
  purchase, mark a bill paid or change a savings contribution and see the
  result. The resettable preview uses the same fictional household.
  Keep the original 30-day window while the reader browses dates. Show
  the number and value of paid bills alongside the remaining amount.
  Label each payment in text so the segmented meter is optional.
  [Landing page plan](LANDING_PAGE_EVOLUTION_PLAN.md)
- Offer manual entry and Plaid as distinct ways to add an account. Budget can
  start with a monthly cap or category limit before any account exists.
  A first statement can also start from Overview, Accounts or Transactions.
  Keep the file through account setup and ask the reader to choose the
  destination and check its currency before previewing.
- Keep the active destination visible on desktop, collapse to a rail on
  tablets and use five phone tabs with More for occasional tasks.
- Give the dated balance visual priority. Pair its change with the same
  interval as the chart. Provide exact values by keyboard and tapping.
- Keep the budget and upcoming bills close to the trend. Link the review
  count to the exact activity that needs attention. Keep the recovery path
  visible when a user hides an account or transaction.
- **Hide overview details** conceals amounts and identifying ledger text on
  Overview while keeping summary context and navigation available. Account
  access is enforced independently.
- Use one primary action per decision, clear financial consequences before a
  destructive action, and a retry after a failed read. Reserve empty states
  for successful requests.

The [homepage examples](LANDING_PAGE_EVOLUTION_PLAN.md) share one fictional
household. A demonstration has a change the visitor can make and an amount
they can check. The keyboard sequence goes through the feature selector,
the active example and a link into that same part of the demo. Reserve
the illustrated tour for three useful actions. Give sample and real data
different destinations.

### Financial decisions at phone width

- In Bills, put each due date beside the amount and name. Keep the time
  window visible when switching between a week and a month. Show optional
  fees and promotions when they apply. Return advances through the terms.
- In statement review, lead with the signed difference. Opening an entry
  should preserve the search on return. Choosing a different period starts a
  fresh search. Explain a currency mismatch before showing a total.
- In Budget, label posted spending and limits in USD and link other currencies
  to Reports for the selected period. Keep the personal savings calculation
  separate from household limits. Explain what is left to set aside and what
  cash would remain. On invalid input, keep focus on the relevant field.
- In Ask Mintea, label the dates on each side of a comparison and give
  each period its own supporting transactions. Never silently shorten a
  requested period to fit the data.

### Comparisons and first visits

- Show monthly flexible room first. The amount per day includes today.
  Compare it with the same plan before posted activity and disclose
  reserves. A projected amount can differ from a bank balance.
- The Overview bill total and its list cover the same 30 days, even at
  year end. Keep currencies separate. Each row can open its calendar day.
- Show recorded balances and eligible **Account return** in Investments
  before positions exist. Setup actions belong to eligible owners. Show an
  account or currency selector when the reader has choices.
- On a goal card, pair the progress bar with the amount left and the next
  useful action. Keep recurring setup collapsed until requested. A due
  contribution should offer a review, with its original amount on retry.
- When testing a purchase, consider every projected closing balance after
  the selected date. Only offer a smaller cost or later date if the original
  forecast meets the minimum and the change meets it throughout.

### Recovery and large amounts

A filled form protects an actual edit. Keep formatting-only changes clean
and return focus to the control that launched a picker. Account detail
groups the signed balance with Activity, History and Reconcile. Visibility
and inclusion in net worth remain independent. The compact sharing control
shows the current state and opens a review before any change. New manual
accounts and properties start private. Choosing Family displays the current
audience and requires confirmation that future members will also have access.
[Family privacy and sharing](roadmap/P6-family-accounts.md#p61--family-sharing-and-account-privacy)

When more than one currency is present, **All currencies** is optional.
Keep the native balances on screen, identify the estimate and its currency,
and expose the source and publication date. Currency search returns focus to
the selector. A failed check must withhold the estimate. The bank and type
groups must still use separate currencies.

Recent currency comparisons separate the effect of moving a balance,
the effect of a different exchange rate and the first available observation
for an account. Show both publication dates and original amounts on request.
Withhold a closing total if a current account has no reading by the end date.

**Show more** should put the next keyboard action on the first newly revealed
item. A refresh failure should retain any entries whose scope is still verified.
Appearance, focus and selected state must survive ordinary layout changes.
An off switch needs a visible outline or track in both themes.

### Browser review and responsive behavior

In the browser, the manual account type grid used three columns at wide
width, two at 390px and one at 320px. It uses the available space inside the
form and the effective text size. Browser checks confirmed the private default,
named Family consent and removal of the sharing confirmation on switching back
to **Only me**. Returning from a purchase in Overview’s Recent activity, Weekly
review, the category picker or the tag picker restored focus to the opener.

At default text size the six chart ranges fit in one row at 320px. Calendar
controls allow keyboard navigation. The sample budget accepts Enter, and the
preview restores focus after navigation.
Account checks cover financial views temporarily while preserving active
drafts for an unchanged viewer. A verified access change clears stale views.
On web, the selected tab stays registered during the check. Returning to a
deep link must preserve the browser address and the selected page together.
At 320px the cap row and category toolbar each fit on a line with default
text sizing. The monthly cap, category limit and weekly target use distinct
forms. Escape restores focus to the originating control.
See the [browser evidence](PRODUCT_REVIEW.md#verification-in-the-development-branch)
for the dates, amounts and links used in the review.

On a wide Overview, Cash flow follows Net worth in one column while
Recent activity, Budget and Upcoming bills stack in the other. The columns
respond to their own card heights while keeping the reading order. The layout
uses available space inside navigation and honors the saved card order for
custom layouts. See the [Overview layout checks](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25).
Cash flow shows the posted entry count when the savings rate is
unavailable. Changing theme or opening Accounts and returning preserves
the chart style and date range. The [mobile plan](IOS_ANDROID_PLAN.md) tracks
the native welcome, device lock, picker and share sheet checks.

**What changed?** opens the balances behind the first and last chart
dates. Separate a new balance from a change in an existing one. An account
opens its source dates in History, with the actual recorded date for a
carried balance. The loan view states amounts owed. In net worth, paying
down that loan increases the total. **View values** shows twelve dated
readings per page. Page Up and Page Down move through the plot itself.

Investments and Family have direct workspace links on wide web layouts and
open as sheets on native. On phones, More groups these destinations with
occasional tasks. Opening a dialog must keep the previous page and its
launcher available for the return trip.
On web, track the launcher on the child pressable so Expo Router can still
handle the link.

The signed-in workspace has a page and task search. Open it with ⌘K or
Ctrl+K, from the desktop rail, or from More. It lists existing destinations,
including review, importing, export and Settings sections. The catalog
contains no amounts, account identifiers or merchant names. The search
opens the chosen screen for review. Escape returns focus to the launcher.
Settings search supports the same arrow and Return interaction. Choosing
a task such as Sign out or Appearance through the global search replaces
a stale Settings query. Return lands on the current theme, the editable
time zone or the session controls. An account action opens a confirmation
with Escape returning to the exact button used to start it.

Opening a Reports total reveals the posted entries behind the number.
Chart selection and the period shown in the detail list share one state.
In Budget, selecting a future expense opens its month with the schedule
expanded. A funding check always uses today's household date. Changing
the target or latest check during a correction requires another review.

The Reports calendar keeps the selected view, date and totals ahead of the
grid. Credits use a visible plus sign and a consistent color. Transaction
drafts survive a cancelled return to a report. Validate browser Back,
Forward, the editor’s Close button and Escape separately.

Chrome’s accessibility tree exposed an unreported selection on the
scenario controls. The web components now publish checked, pressed and
expanded state alongside the native properties.

Empty states now use the same icon library as the navigation. A quiet
Reports period can lead to the last comparable range with posted entries.
With no accounts, Reports directs the household to Accounts. A reader
can also start a statement from Overview or Transactions.

The calendar next to an editable date opens on the selected date or the
household’s reporting day. Arrow keys move the cursor, Enter selects, and
Escape closes the calendar before the enclosing form. Date limits disable
out-of-range days. People who prefer typing can still enter `YYYY-MM-DD`.
Overview and Transactions use a common category icon. A category still
loading no longer makes an assigned purchase appear uncategorized.

### First-screen findings

On desktop, the original Overview placed its add and review actions on a
separate line with a wide gap before the queue. They now sit beside the title
at the same height as edit and refresh. On a phone the three actions use one
row, with a full-width fallback for larger type. The 320px review exposed the
clipped Weekly review action. Activating **This week** now opens that review
and the separate count opens exactly the transactions needing attention.

The change beside net worth gives one date range and a separate last-reading
date when needed. At 375px and 390px the six period choices fit in one row
with touch targets at least 44 points tall. At 1280px the income and spending
bars share a scale, and the first recent purchase and next bill are visible
without scrolling. Check that a net credit, income reversal or missing amount
remains understandable without color.

### Welcome and compact account forms

The pre-release web Welcome page wraps its account links and sample net worth
period buttons as space tightens. In ordinary sign-in and signup below 480 CSS
pixels, the email and password fields lead and the configured provider action
follows the primary button. The layout uses width, so a keyboard shrinking the
available height keeps the control order. Large action labels can wrap, and the
busy indicator can stop animating for reduced motion.

Returning to the same Welcome history entry after a sample, sign-in, or signup
visit restores focus to the initiating link when it still matches, including
after a page remount. Check narrow and short screens, text enlargement,
keyboard focus and assistive technology on the release build. [Pre-release checks](PRODUCT_REVIEW.md#first-use-and-account-comparison)

### Account and activity density

On a 320×600 viewport, the original summary and two rows of controls used
the full height above navigation. Compact totals, a single-line allocation
key for two groups and a counted Hidden control beside search now leave
room for the first complete account. The accessible account name omits
its decorative icon. A hidden match has a path to reveal it. Filtering
changes list subtotals while net worth keeps every included balance.

Activity keeps the search, active scope, filters and selection tools
together. A day separates pending charges from posted entries and labels
each currency. Choosing a tag and category can reveal an allocation.
Searching by the same description without those filters returns the whole
purchase. Both views must explain which amount the user is editing.

### Form review

At 320px, Return can move from a weekly amount into a review. Edit returns
to the same amount. Escape restores the originating button. In the card
planner, an amount outside the minimum and statement balance shows the
allowed range and retains focus. A valid correction moves to the payment
account. Bringing a field into view must keep the keyboard active.
Native forms retain their platform’s scroll-to-dismiss behavior.

In **Add manual account**, a valid balance moves to the selected privacy
option. An invalid balance keeps focus and explains the allowed precision.
In **Recently removed**, review counts line up with their labels. Focus moves
to the review heading, back to the chosen removal or to the verified
confirmation after restoration. A result links to the currently authorized
account. Both pointer activation and Return must open the same editor.

### Planning and charts

The large introduction in Plan pushed the forecast below the fold. The
current layout puts the tool selector beside the desktop title, moves
storage details into the subtitle and makes the starting balance editable
in place. At 1280px the chart and the first shortfall now fit in the
initial view. At 375px the goal amount, contribution action and history
control fit together. Explain an incomplete estimate beside its number.

The Overview chart labels carried balances, marks the source dates and
shows exact high and low amounts. Reports now includes a spending calendar.
The calendar follows the active filters and currency. Weekly details show
the charges and credits behind the net amount.

### Interaction review

| User task | Current direction | Keep checking |
|---|---|---|
| Check balances | A dated value and change lead Overview. Eight cards can be reordered, hidden and reset per reader. | Verify the earlier-balance action with multiple manual accounts. A shortcut must open the same month, currency and entries. |
| Correct a charge | Show filters and selection controls. Review split totals and the rows affected by bulk edits. | Preserve typed values through a failed request. Make hidden activity and supported undo paths reachable. |
| Plan spending | Show the tighter constraint first and the full monthly cap separately. Use the same labels and numbers in Budget and Overview. | Test a narrow screen with a long category, an irregular target, a refund and a negative result. |
| Inspect cash flow | Put the report figures above the visualization. Expose each Sankey group through a labeled control and transaction list. | Verify small touch targets, incomplete periods, credit-only groups, deficits and neutral totals. |
| Track a renewal | Keep due dates, paid dates and cancellation dates distinct. Let the user select a day or browse a list. | Test keyboard month changes, a missed bill and an unexpected post-cancellation debit. |
| Manage access | Name the audience and records before inviting, sharing, exporting, disconnecting or deleting. | Recheck permissions after a tab resumes. Keep retry available without rendering cached financial data. |

### Remaining usability checks

Exercise the first week on a short phone, a tablet and a large monitor.
Compare a solo household, a partner with fewer accounts and a member with
only manual activity. Check focus order, text enlargement, reduced motion,
both appearances and how much space a software keyboard leaves each editor.
Verify that busy states preserve drafts and a switch of identity clears them.
The desktop and phone browser observations above leave native keyboard,
assistive technology and app-switcher behavior for platform verification.

## Original executive summary

Mintea now has enough real product depth that its interface should stop feeling
like a well-organized engineering prototype and start feeling like a polished,
trustworthy financial product.

This initiative gives Mintea a distinctive visual identity, clearer information
hierarchy, more resilient responsive layouts, and purposeful motion. The desired
experience is calm, premium, and data-forward. It should feel satisfying without
turning money into a game or using animation as decoration.

The first release concentrates on the shared design foundation and the three
most-used surfaces:

1. application shell and navigation;
2. dashboard;
3. transactions;
4. accounts.

Later slices extend the system to reports, detail and editing flows, settings,
authentication, and empty/error/loading states.

This is primarily a frontend initiative. It does not depend on a new financial
data model, new Plaid products, or new reporting calculations.

## Shipped implementation status — July 30, 2026

This section records the July release. PR #16 shipped five signed-in-product
passes, PRs #17 and #18 shipped the cinematic landing page and its Mintea
brand story, and PR #19 separated the public landing route from the
authenticated dashboard. Production then served the merged `main` commit
`9b946d2`.

| Area | Status | Production scope | Remaining scope |
|---|---|---|---|
| **P0 — Foundation** | **Substantially shipped** | Original brand assets; semantic light/dark foundations; responsive shell and page headers; shared money, card, field, button, row, icon-button, reveal, and skeleton primitives; focus, hover, pressed, selected, and reduced-motion states | Global toast/live-region and safe Undo; visual-regression and automated accessibility harnesses; native smoke builds; formal single-source token documentation |
| **P1 — Dashboard and transactions** | **Substantially shipped** | Responsive financial overview; chart metric/range/type controls; designed sparse history; review/report actions; transaction search, responsive filters, dense rows, selection, editing, and searchable pickers | Persistent desktop contextual detail panel; optimistic save/Undo feedback; complete offline/partial/error coverage; preserved list context audit across every edit path |
| **P2 — Accounts, reports, settings, and forms** | **Substantially shipped** | Balance-sheet account hierarchy; zero-balance visibility; connection and duplicate workflows; reports; settings; theme selection; category, tag, rule, import/export, property, manual-account, and manual-transaction workspaces | Shared dirty-form/discard behavior; removal of remaining one-off state treatments; full native and assistive-technology verification |
| **P3 — Delight and refinement** | **Partially started** | Reduced-motion-aware reveals, responsive transitions, richer chart and picker feedback, and the cinematic public landing experience | Number-change motion; richer chart interpolation; reliable merchant/institution identity; optional desktop density; polished first-run experience |
| **Landing evolution** | **Phase 1 shipped** | Distinctive campaign language, 3D financial universe, tea cues, three-step ritual, responsive metadata, authenticated landing CTAs, and a stable `/dashboard` route | Guided demo and recordings; verifiable customer/institution/privacy proof; deep product stories; conversion analytics; performance budgets and lazy mounting; reusable launch assets |

The July release was verified with 177 passing automated
tests, a clean TypeScript workspace check, a successful Expo web export, and
the successful `main` CI run for `9b946d2`. Browser verification covered the
public landing page and authenticated dashboard in production, plus signed-out
route protection, desktop and 390×844 mobile layouts, CTA routing, first-paint
animation state, and horizontal overflow.

### Implementation passes included in PR #16

The first implementation pass now covers the highest-leverage P0 foundation and
primary surfaces:

- original Mintea mark, wordmark, favicon, app icon, adaptive Android layers,
  splash treatment, and branded sign-in;
- warmer semantic light/dark foundations and matching runtime chart colours;
- shared `PageHeader`, reduced-motion-aware reveal, and layout-matched skeleton
  primitives;
- consistent money sizing, cards, fields, buttons, rows, focus, hover, pressed,
  selected, and accessibility states;
- a responsive dashboard composition with designed sparse-history, line/bar,
  metric, range, loading, review, reports, and recent-activity states;
- a clearer account balance-sheet hierarchy, net-worth hero, duplicate review,
  account metadata, and reversible zero-balance visibility;
- polished transaction search and rows, a mobile filter-overflow cue,
  full-screen phone filters, and anchored desktop multi-select filters.

The second implementation pass extends that system through the most important
secondary financial workflows:

- a persistent branded desktop/tablet sidebar with reliable light/dark
  layering across tab transitions, while phones retain the bottom tab bar;
- a wide, responsive transaction editor with an amount hero, clearer form
  hierarchy, vector picker affordances, contextual automation and status cards,
  and an unmistakable destructive action;
- responsive report summaries, ranked breakdown bars, category/group
  switching, drill-down affordances, largest-segment context, methodology, and
  designed loading and empty states;
- reorganized settings with profile and organization sections, per-institution
  connection cards, sync/profile context, responsive one/two-column
  composition, and explicit disconnect confirmation;
- a shared secondary-screen header, icon badge, and wider `Screen` canvas
  options used across those routes;
- a repaired reduced-motion-aware reveal primitive whose responsive utility
  classes now apply correctly on React Native Web.

The third implementation pass modernizes the organization layer reached from
Settings:

- responsive category management with a reporting-structure summary,
  desktop group grid, category counts and classifications, 44-point icon
  actions, clearer inline category/group editors, and guarded reassignment and
  deletion states;
- a responsive tag workspace with a focused creation panel, accessible colour
  selection, assignment coverage, stronger tag identity, validation, editing,
  and in-place deletion confirmation;
- a transaction-rules workspace with active/paused summaries, exact-match
  guidance, structured merchant/category actions, application history, and
  safer pause and deletion controls;
- a reusable accessible `IconButton` primitive that standardizes neutral,
  accent, and destructive actions across dense management surfaces.

The fourth implementation pass brings the same quality to data portability,
account integrity, and real-estate workflows:

- a guided CSV import workspace with progressive file, destination, date,
  duplicate-check, and confirmation states; manual-account guidance; clearer
  skipped-row feedback; and explicit safeguards before any write;
- a responsive export workspace with richer data-set choices, practical
  privacy guidance, compact date-range controls, an exact download summary,
  progress, and accessible completion feedback;
- a duplicate-account review workspace with confidence-led hierarchy,
  candidate summaries, responsive side-by-side connection choices, a clearer
  impact preview, and stronger separation between preview and irreversible
  merge;
- a property setup workspace with address-first guidance, selected-address
  feedback, a market-value hero, responsive detail and purchase fields,
  deliberate manual-override language, and validation that stays visible at
  phone widths;
- an upgraded property detail card with valuation provenance, automatic/manual
  status, clearer range and gain context, and a full-size refresh action.

The fifth implementation pass modernizes appearance and the two most common
manual-entry flows:

- a persistent per-device appearance preference with System, Light, and Dark
  choices, immediate updates across the app, automatic operating-system changes
  while System is selected, and safe fallback when local persistence fails;
- a responsive manual-account workspace with asset/liability previews,
  accessible account-type cards, explicit net-worth impact, inline validation,
  and a dedicated real-estate path;
- a responsive manual-transaction workspace with a signed amount preview,
  clearer reporting context, local validation, and a deliberate desktop
  two-column composition;
- a searchable account picker that keeps 46-account households manageable,
  shows type, mask, and balance context, and uses a centered dialog on larger
  screens and a full-screen picker on phones;
- a matching searchable category picker with clearer selection, search,
  empty-state, hover, focus, and responsive dialog behavior.

Verification completed against a disposable copy of the production-shaped
household containing 46 accounts, 96 balance records, 2,501 transactions, and 3
properties. Browser checks across all five passes covered 320×800, 390×844,
820×1180, and 1440×900 in light and dark themes, including sign-in/sign-out, chart
interactions, account visibility, transaction filter apply/clear behavior,
report periods and grouping, transaction picker open/cancel behavior, settings
connection safety, tab-shell transitions, and horizontal-overflow checks. Each
pass used an isolated disposable user and household that was deleted afterward.
Organization-workflow checks additionally covered 320×800, form
validation/open/cancel states, reversible rule pause/resume, populated tag/rule
fixtures, and category-group management from the latest `main` baseline. The
data-management pass additionally exercised a real account CSV download,
data-set and date-range changes, populated duplicate-account selection and
preview/cancel, Census address search, RentCast valuation, property-form
validation, property-detail provenance, the CSV chooser, and every new empty or
progressive state available without committing a destructive action. The fifth
pass additionally covered persisted and operating-system-following appearance
changes, keyboard activation, picker Escape/focus-return behavior,
manual-account and manual-transaction validation and saves, category and account
search/selection, centered desktop/tablet dialogs, full-screen phone pickers,
and a 720×450 CSS-pixel reflow check equivalent to a 1440×900 browser at 200%
zoom.

The automated suite passes 177 tests, the TypeScript workspace check, whitespace
validation, and the production Expo web export. The P0–P2 web release is
deployed, but the modernization program remains open for native-device smoke
builds, a visual-regression harness, automated accessibility coverage, global
feedback/Undo, remaining authentication and first-run states, and the P3 work
listed below.

## Why now

Mintea already supports connected and manual accounts, transaction cleanup,
account deduplication, transfer matching, tags, rules, CSV export, connection
health, historical charts, and period reporting. Those capabilities are useful,
but their presentation is still visually conservative and occasionally brittle.

A code and production-browser audit of the July 29, 2026 `main` baseline found:

- a coherent mint-and-ink palette, responsive side/bottom navigation, shared
  primitives, dark-mode styles, and accessible roles already exist;
- the app icon and favicon still use the Expo starter artwork, while sign-in
  relies on a tea emoji instead of a Mintea identity;
- most desktop pages are constrained to the same narrow `max-w-3xl` column,
  leaving large displays underused even on data-heavy screens;
- the interface relies heavily on white cards, grey borders, and nearly
  identical row treatments, so primary, secondary, and supporting information
  compete at similar visual weight;
- typography uses a small set of system-font sizes with no formal display,
  metric, label, or dense-data scale;
- large amounts can wrap digit-by-digit inside mobile summary cards;
- mobile transaction filters continue beyond the viewport without an obvious
  scroll affordance or compact summary;
- category emoji, vector navigation icons, text chevrons, and status dots form
  several different icon languages;
- animation is largely limited to the platform's default modal slide and fade;
  list updates, navigation, chart changes, saved edits, and refreshed values
  have little or no visual continuity;
- loading treatment is mostly a centered spinner, with skeletons present only
  in isolated workflows;
- success and failure feedback varies by screen and can cause content to jump;
- the dark theme follows the operating system but cannot be selected manually;
- visible keyboard focus, reduced-motion behavior, and motion accessibility are
  not yet defined as a system.

The result is usable but not yet memorable. More importantly, visual polish is
now a trust feature: a financial product should make state, hierarchy, and
consequences feel deliberate.

## Product vision

Mintea should feel like a calm financial workspace:

- **Clear:** the most important number and next action are immediately obvious.
- **Trustworthy:** totals do not jump unexpectedly, destructive actions are
  unmistakable, and sync freshness is visible without being alarming.
- **Warm:** mint and tea-inspired details make the product approachable without
  weakening its financial seriousness.
- **Responsive:** phone, tablet, and desktop use compositions designed for each
  form factor rather than merely stretching the same column.
- **Alive:** motion explains where content came from, what changed, and what the
  system is doing.
- **Quietly premium:** strong typography, precise spacing, restrained depth, and
  excellent transitions do more work than gradients, glass, or ornament.

The interface should not resemble a trading terminal, a crypto casino, or a
children's budgeting game.

## Goals

### Product goals

- Give Mintea a recognizable identity independent of Expo and emoji.
- Make dashboard totals, account groups, and transaction activity faster to
  scan.
- Increase perceived quality without reducing information density.
- Make every mutation communicate pending, success, failure, and recovery.
- Make transitions preserve context between lists and detail/editing surfaces.
- Remove avoidable overflow, wrapping, truncation, and layout-shift defects.
- Establish reusable visual and motion primitives so future roadmap features do
  not invent their own presentation.
- Preserve one implementation model across React Native, React Native Web, iOS,
  and Android.

### User goals

- Understand current financial position within a few seconds.
- See which numbers changed and why without hunting.
- Find, filter, and edit a transaction with minimal interruption.
- Distinguish accounts, institutions, categories, merchants, statuses, and tags
  at a glance.
- Feel confident that an action completed and know how to recover if it did not.
- Use the product comfortably with touch, mouse, keyboard, screen reader, dark
  mode, and reduced motion.

### Engineering goals

- Move color, typography, radius, spacing, elevation, and motion values into a
  documented token system.
- Eliminate hand-maintained drift between Tailwind tokens and runtime chart or
  navigation colors.
- Prefer composable primitives over screen-specific style duplication.
- Keep interaction animations smooth on representative mid-range phones.
- Add visual-regression coverage for the core responsive states.

## Non-goals

- Rebuilding the backend or changing financial calculations.
- Adding budgeting, recurring bills, goals, investments, or other product
  roadmap packages as part of this initiative.
- Replacing Expo Router, React Native, NativeWind, or TanStack Query.
- A fully customizable dashboard in the first release.
- Decorative 3D charts, confetti for routine financial actions, parallax-heavy
  pages, or autoplaying illustration.
- Hiding important financial details to create a superficially minimal screen.
- Animating every element.

## Success measures

### Usability and quality

- At least 90% of test participants can identify net worth, available cash,
  recent spending, and the path to transactions within 30 seconds.
- At least 90% can apply and clear a transaction filter without assistance.
- No currency value breaks between digits at supported viewport widths.
- No primary action, filter, status, or account identity is hidden only because
  a label is long.
- All core flows work at 320, 390, 768, 1024, and 1440 CSS pixels wide.
- All interactive controls have a visible keyboard focus state.
- All required text and controls meet WCAG 2.2 AA contrast.
- All tap targets are at least 44 by 44 points, except tightly grouped desktop
  controls with an equivalent accessible hit area.
- Reduced-motion mode removes nonessential movement and replaces spatial
  transitions with short fades or instant state changes.

### Performance

- Routine transitions target 60 frames per second on a representative mid-range
  iOS and Android device.
- No standard transition lasts longer than 320 milliseconds.
- Loading placeholders reserve their final layout and avoid cumulative layout
  shift.
- Long transaction and account lists remain virtualized and responsive.
- Decorative assets do not delay first meaningful financial content.

### Product signals

Measure changes against the four weeks before release:

- dashboard-to-transaction and dashboard-to-report click-through;
- successful filter use and filter-clear rate;
- transaction edit completion and abandonment;
- account refresh completion and retry rate;
- frequency of immediate back-navigation from detail screens;
- user-reported visual or responsive defects;
- qualitative trust and polish rating in usability interviews.

Analytics must never contain raw transaction descriptions, amounts, account
masks, email addresses, or other financial content.

## Experience principles

### 1. Data is the hero

Every screen gets one primary focal point. Decoration must support that focal
point rather than compete with it.

### 2. Calm confidence

Mint is an accent, not wallpaper. Red is reserved for errors, destructive
actions, and genuinely unfavorable states. Normal spending remains neutral.

### 3. Motion explains

Animation should answer at least one question:

- Where did this surface come from?
- What changed?
- Is the product still working?
- Can I undo what happened?

If motion does not answer one of those questions, it should probably be removed.

### 4. Responsive composition, not responsive shrinking

Phone uses stacked cards, bottom navigation, sheets, and thumb-reachable
actions. Desktop uses a wider content canvas, stable sidebar, denser rows,
anchored menus, and contextual panels. Tablet gets an intentional intermediate
composition.

### 5. Financial truth over visual drama

Charts keep honest scales, labels, and units. Count-up animations never imply
precision that does not exist. Positive green and negative red are not the only
way to communicate direction.

### 6. Familiar controls, distinctive finish

Navigation, filtering, forms, confirmation, and selection should behave as users
expect. Mintea's identity comes from type, color, illustration, depth, and
microinteraction—not surprising control behavior.

## Visual identity

### Brand concept

The design direction is **calm financial clarity**. The visual metaphor is not a
literal cup of tea on every screen. It is the feeling of stepping back, seeing
the whole financial picture, and making one measured decision.

### Required identity work

- Create an original Mintea app icon, favicon, wordmark, and monochrome mark.
- Replace the Expo starter assets on web, iOS, Android, splash, and adaptive
  icon surfaces.
- Replace the sign-in tea emoji with the Mintea mark and a small branded
  composition.
- Define a compact brand guide covering clear space, minimum size, background
  use, and light/dark variants.
- Validate icon recognition at 16, 32, 64, 180, 512, and 1024 pixels.

### Color

Keep mint as the core accent, but formalize the palette into semantic roles:

- canvas;
- elevated canvas;
- surface;
- raised surface;
- border subtle;
- border strong;
- text primary;
- text secondary;
- text tertiary;
- accent;
- accent hover/pressed;
- accent soft;
- positive;
- warning;
- critical;
- information;
- chart series colors.

Large areas should use neutral or very lightly tinted surfaces. Gradients may
appear in the brand mark, chart area fills, or one dashboard hero surface, but
not as a default card treatment.

Color must never be the only indicator of income/spending, selected state,
connection health, validation, or chart series.

### Typography

Define and implement a cross-platform type ramp:

- display metric;
- page title;
- section title;
- card title;
- body;
- dense body;
- label;
- metadata;
- microcopy.

Requirements:

- financial amounts use tabular numerals;
- metric components support responsive sizes and a deliberate compact fallback;
- amounts never wrap between digits or between a currency sign and its value;
- long merchant, account, and institution names truncate predictably with the
  full value available to assistive technology and, on desktop, hover/focus;
- line height, weight, and letter spacing are tokenized;
- evaluate a distinctive but highly readable typeface such as Inter, Geist, or
  Manrope, including loading behavior and native packaging, before replacing
  system fonts.

### Iconography and imagery

- Use one vector icon family for navigation, actions, status, and utility
  controls.
- Replace text chevrons with vector icons.
- Replace category emoji in dense financial lists with a coherent icon-badge
  system. Existing emoji can remain as user-selectable category personality,
  but the default set must feel intentional.
- Show institution logos only when sourced reliably and with a monogram fallback.
- Show merchant logos only when they improve recognition and have a stable
  fallback; never leave broken or visually inconsistent image holes.
- Avoid stock photography inside the signed-in product.

### Shape, border, and depth

- Use no more than three primary radius tokens.
- Reduce the number of visible borders by using spacing, background contrast,
  and restrained elevation to define groups.
- Use a subtle shadow/elevation scale for floating menus, sheets, sticky bars,
  and selected cards.
- Avoid nested cards when a section, divider, or background change communicates
  the same hierarchy.

## Layout and navigation

### Responsive ranges

Use these product ranges even if implementation breakpoints differ slightly:

| Range         |     Width | Composition                                                |
| ------------- | --------: | ---------------------------------------------------------- |
| Small phone   |   320–374 | Single column, compact type, horizontal overflow resolved  |
| Phone         |   375–767 | Single column, bottom navigation, sheets                   |
| Tablet        |  768–1023 | Sidebar or rail, wider cards, selective two-column layout  |
| Desktop       | 1024–1439 | Full sidebar, 12-column content canvas, contextual panels  |
| Large desktop |     1440+ | Maximum readable canvas around 1200px, denser data regions |

The 768-pixel content cap may remain for forms and prose, but it must not be the
global maximum for dashboards, transaction exploration, accounts, or reports.

### Application shell

Desktop:

- show the Mintea mark and wordmark at the top of the sidebar;
- use a compact active-nav treatment with clear focus and hover states;
- reserve a footer region for profile, theme, sync state, and Settings;
- allow the primary content canvas to expand independently of the sidebar;
- keep page headers aligned across routes;
- keep the source page in place when a detail dialog opens, and restore the
  originating control on return.

Mobile:

- keep a maximum of five primary destinations in bottom navigation;
- respect safe-area insets and keyboard visibility;
- use a small top app bar only where a screen needs context or actions;
- prevent content and snackbars from sitting behind the bottom bar.

The phone bar keeps Home, Accounts, Activity, Budget and More. More gives
access to Bills, Plan, Reports, Investments, Family and Settings. Wide web
layouts list the destinations in the sidebar. Workspace search opens pages
and tasks from fixed labels and omits account names and ledger values.

### Page header

Create one responsive `PageHeader` pattern with:

- title and optional supporting text;
- optional primary action;
- optional secondary actions or overflow menu;
- optional status or last-updated context;
- sticky behavior only on dense list screens;
- consistent spacing at every breakpoint.

Icon-only actions require a tooltip on desktop and an accessible label everywhere.

## Motion system

### Motion tokens

| Token      |  Duration | Typical use                                 |
| ---------- | --------: | ------------------------------------------- |
| Instant    |  80–100ms | Press feedback, hover color                 |
| Fast       | 140–180ms | Chip selection, toggle, tooltip             |
| Standard   | 200–240ms | Menu, toast, small state transition         |
| Emphasized | 280–320ms | Sheet, contextual panel, first chart reveal |

Use a standard ease-out curve for entrances, ease-in for exits, and a restrained
spring only for direct-manipulation or selection feedback. Bouncy financial
totals and elastic navigation are out of scope.

### Required transitions

- Page content fades or translates subtly when changing primary destinations;
  the navigation shell stays stable.
- Desktop transaction/account details open in a side panel from the selected
  row; phone details rise as a sheet or navigate with a platform-native push.
- Filter menus scale/fade from their anchor on desktop and rise from the bottom
  on mobile.
- Selected chips animate background, border, and check state without changing
  surrounding layout.
- Charts crossfade or interpolate when metric, range, or chart type changes.
- Newly refreshed values highlight briefly, then settle; unchanged values do
  not animate.
- Bulk-selection bars enter from the nearest edge and keep the list anchored.
- Rows removed from a filtered result collapse smoothly when motion is enabled.
- Toasts enter without moving page content.
- Skeletons crossfade into real content.

### Reduced motion

When the operating system requests reduced motion:

- remove parallax, count-up, path drawing, spring, and spatial travel;
- replace navigation and sheet movement with a short fade or immediate update;
- keep progress indicators and focus movement understandable;
- never make task completion depend on seeing an animation.

## Interaction feedback

### Global feedback pattern

Introduce a cross-platform notice system:

- non-blocking toast/snackbar for success and reversible actions;
- inline notice for errors tied to a particular field or section;
- banner for persistent account/sync conditions;
- modal confirmation only for consequential or destructive actions.

Examples:

- “Transaction updated” with Undo when reversal is safe.
- “3 transactions tagged” with View.
- “Accounts refreshed” with a concise freshness detail.
- “Connection needs attention” as a persistent banner, not a disappearing toast.

Notices must avoid exposing sensitive financial content on a locked device.

### Loading

- Use layout-matched skeletons for dashboard cards, account groups, transaction
  rows, report tiles, and detail panels.
- Use a spinner only for a local action whose surrounding content can remain
  visible.
- Preserve the previous valid view during background refresh.
- Distinguish initial load, background refresh, pagination, and mutation states.
- Disable only the control affected by a mutation unless the entire surface is
  genuinely unsafe to use.

### Optimistic and destructive actions

- Optimistically update low-risk edits when rollback is reliable.
- Use Undo for reversible hiding, review state, category/tag changes, and other
  safe mutations.
- Keep explicit confirmation for account disconnection, permanent removal,
  merge, tag deletion with usage, and other consequential actions.
- Confirmation copy states exactly what is removed, preserved, or reversible.

## Screen requirements

### Authentication and first-run

- Keep sign-in and account creation focused on a single clear form. Preserve
  entered values across ordinary layout changes, expose password visibility
  and keep field errors next to the affected input.
- Offer the same fictional household from the public web page and native
  welcome. The native sample can return to its original sign-in or signup flow.
- Give confirmation, password-reset, offline and configuration-missing states
  a recovery action. Restore only supported destinations after sign-in.
- After sign-in, offer an opening balance, bank linking or a spending limit.
  Explain any account eligibility requirements at the point of action.

### Overview

Overview should answer three questions in order:

1. Where do I stand?
2. What changed?
3. What needs my attention?

Requirements:

- Use a responsive hero region for the selected metric, period change, chart,
  range, and metric controls.
- Preserve tabular digits and keep the primary amount on one line where
  possible; use a tested compact formatter only when space truly requires it.
- Put the dated trend first with Budget and cash-flow summaries close by.
  Keep the reader’s saved card order on phones.
- Make review, sync, and duplicate-account alerts visually distinct by severity
  and actionability.
- Give recent activity a stronger relationship to the transaction list.
- Use chart animation only when data has at least two meaningful points.
- Give single-point and empty chart states a compact, designed composition
  instead of leaving a large visually empty plot.
- On desktop, use the wider canvas for a two-column composition when data
  supports it; do not stretch the chart solely to fill space.
- On phone, ensure all range controls fit or scroll with an explicit affordance.

### Accounts

Requirements:

- Treat net worth and refresh state as a unified summary header.
- Show account-group totals in a sticky or easily scannable group header.
- Use a consistent account avatar: institution mark or monogram plus account
  type indicator.
- Keep account name, institution, mask, Plaid profile, health, and balance in a
  stable hierarchy.
- De-emphasize repeated “Plaid phone not recorded” metadata; expose it as
  connection context without letting it dominate every row.
- Persist the user's hide-zero-balance preference.
- Animate hiding/showing zero-balance rows while preserving the scroll position.
- Give duplicate-account and connection-health banners distinct semantics and
  visual treatments.
- Keep one stable default density. Group the connect and add actions clearly.
- Show the opening balance’s contribution to net worth and keep sharing
  independent of inclusion in net worth. Leave new accounts private until
  Family access is explicitly reviewed.

### Activity

Requirements:

- Keep search and active filters accessible while scanning a long list.
- On phone, show the most important filter chips and a “Filters” summary control;
  horizontal overflow must have a fade, partial next chip, or equivalent cue.
- On desktop, use anchored multi-select menus and a denser list/table
  composition; never open the mobile bottom sheet.
- Make active filters visually obvious and clearable individually.
- Preserve date-group totals but reduce their competition with transaction
  amounts.
- Use a coherent merchant/category visual badge instead of unstyled emoji.
- Clarify pending, needs-review, transfer, split, hidden, and tagged states
  without relying on tiny dots.
- Give row hover, focus, pressed, and selected states separate treatments.
- Keep amount alignment stable regardless of merchant-name length.
- Show selection count and bulk actions in a sticky contextual toolbar.
- Open detail in a dialog or sheet while preserving list position and filters.
  Return focus to the row or control that opened it.
- Animate edits back into the row so the user can see what changed.
- Provide loading skeletons that match date headers and transaction rows.

### Reports

Requirements:

- Elevate report summaries from plain tiles into a consistent metric-card
  system with period comparison.
- Keep the selected report interval, chart and supporting ledger rows aligned.
- Use accessible chart colors and direct labels.
- Keep drilldown visually obvious for interactive rows and absent for
  non-interactive group rows.
- Make period and grouping controls responsive without crowding the title.
- Keep explanatory methodology available without permanently consuming primary
  space.

### Detail and editing surfaces

Requirements:

- Desktop uses a bounded dialog. Mobile uses a sheet or route. Escape and Back
  step through the active picker or discard review before closing the editor.
- Header, amount, merchant/account identity, editable fields, and dangerous
  actions follow a consistent hierarchy.
- Keep Save visible when a long form is dirty.
- Indicate unsaved changes and confirm before discarding them.
- Use anchored menus for desktop filters. Searchable editor pickers return
  focus to the exact control that opened them.
- Show mutation progress locally and preserve entered values on failure.
- Move secondary metadata and rare actions into progressive disclosure.

### Settings

Requirements:

- On desktop, use a settings sub-navigation or two-column master/detail layout
  once sections no longer fit comfortably in one scan.
- On mobile, retain grouped cards with clearer icons and section hierarchy.
- Consolidate connection identity, health, freshness, phone context, reconnect,
  and disconnect into a repeatable connection card.
- Separate safe preferences from security and destructive account actions.
- Add a theme preference with System, Light, and Dark.
- Ensure long time-zone, institution, and email values never collide with labels.
- Keep version and diagnostic information visually quiet but copyable where
  useful.

### Empty, error, offline, and partial states

Every core surface must specify:

- first-use empty state;
- filtered empty state;
- loading state;
- recoverable error;
- partial/stale data;
- offline state;
- permission or authentication failure;
- success after retry.

Illustration may add warmth to first-use empty states. Operational failures use
clear iconography and actionable copy, not playful artwork.

## Design-system requirements

### Token architecture

Create one source of truth for:

- semantic colors;
- type styles;
- spacing;
- radius;
- border width;
- elevation/shadow;
- opacity;
- icon sizes;
- content widths;
- breakpoints;
- motion duration and easing;
- z-index/layer order.

Generate or map both NativeWind classes and runtime values from that source so
charts, status bars, native navigation, and components cannot silently drift.

### Foundation components

The first slice should deliver or revise:

- `AppShell`
- `Sidebar` and `BottomNavigation`
- `PageHeader`
- `Surface` / `Card`
- `Metric` and `StatCard`
- `MoneyText`
- `Button` and `IconButton`
- `Field`, `SelectField`, and form message
- `Chip` and `FilterChip`
- `Badge` and `StatusBadge`
- `AccountAvatar` / `MerchantAvatar`
- `DataRow`
- `ActionBanner`
- `ToastProvider`
- `Skeleton`
- `EmptyState`
- `ErrorState`
- `Dialog`, `Sheet`, `Popover`, and `ContextPanel`
- `SegmentedControl`
- `Tooltip`

Each component documents:

- supported variants;
- interaction states;
- keyboard and screen-reader behavior;
- reduced-motion behavior;
- responsive behavior;
- light and dark examples;
- content limits and truncation rules.

### State coverage

Every interactive primitive must define:

- default;
- hover where applicable;
- focus-visible;
- pressed;
- selected;
- disabled;
- loading;
- error;
- success where applicable.

## Accessibility requirements

- Meet WCAG 2.2 AA for the web experience.
- Preserve logical reading and focus order across responsive rearrangements.
- Trap focus in dialogs, restore it to the invoking control, and close with
  Escape on desktop.
- Give popovers and sheets correct names and roles.
- Announce mutation success and failure through a polite live region.
- Expose chart summaries and data-point values to screen readers.
- Support Dynamic Type/font scaling without clipping critical controls.
- Never rely only on color, animation, or position to communicate state.
- Respect reduced motion and increased-contrast preferences where the platform
  exposes them.
- Test keyboard-only operation for all desktop primary flows.

## Performance and implementation guardrails

- Stay within React Native-compatible APIs for shared surfaces.
- Use platform-specific files only when interaction conventions genuinely differ.
- Prefer transforms and opacity for animation; avoid animating layout properties
  across large trees.
- Choose the lightest Expo-compatible motion approach that satisfies the
  requirements. Add a library such as Reanimated only after validating web
  export, native builds, bundle cost, and reduced-motion support.
- Avoid one animation controller per transaction row in long lists.
- Keep list virtualization and pagination intact.
- Lazy-load noncritical logos and illustrations with stable placeholders.
- Avoid expensive blur on scrolling surfaces and low-end Android devices.
- Do not block rendering on custom-font download; package native fonts and use a
  metric-compatible web fallback.
- Keep charts readable without animation and without pointer interaction.

## Delivery plan

### P0 — Foundation and critical responsive polish

Purpose: remove visible quality defects and create the system future slices use.

The shared foundation shipped in July. The current release checks focus on
320px layouts, large text, visible focus, contrast and layout changes.
Visual-regression automation, accessibility automation and native checks
remain open.

Scope:

- original icon, favicon, splash treatment, mark, and wordmark;
- semantic design tokens and documented type scale;
- responsive `MoneyText` with nonbreaking financial values;
- consistent focus, hover, pressed, disabled, loading, and selected states;
- reduced-motion support;
- global toast/snackbar and live-region foundation;
- layout-matched skeleton primitives;
- revised app shell and page header;
- wider desktop canvas rules;
- mobile transaction-filter overflow treatment;
- removal of default text chevrons and starter artwork;
- visual-regression harness and viewport matrix.

Exit criteria:

- all core screens render correctly at every required viewport in light and dark;
- the mobile dashboard does not break large currency values;
- filters are discoverable and usable at 320 pixels;
- keyboard focus is visible across primary navigation and shared controls;
- no Expo starter identity remains in production.

### P1 — Overview and Activity experience

Purpose: apply the foundation to the highest-frequency financial workflows.

The development branch uses Overview and Activity dialogs, with Undo for
eligible reviewed actions. Prioritize the first transaction, weekly check-in
and reliable recovery from failed or stale reads. Continue auditing list
context and focus return across editing routes.

Scope:

- dashboard hero, metric grid, alert hierarchy, chart transitions, and designed
  sparse-history state;
- transaction search/filter bar, active filters, mobile Filters summary,
  desktop density, row states, merchant/category badges, and bulk toolbar;
- bounded detail dialogs on desktop and sheet or route transitions on mobile;
- optimistic edit feedback and Undo where safe;
- skeleton, empty, partial, error, and offline states for both screens.

Exit criteria:

- the dashboard hierarchy answers position, change, and attention in that order;
- transaction selection, filtering, editing, and return-to-list preserve context;
- animation remains smooth with at least 2,500 transactions in the test household;
- every key flow passes keyboard, touch, screen-reader, reduced-motion, light,
  and dark checks.

### P2 — Accounts, reports, settings, and forms

Purpose: make the remainder of the signed-in product feel like one system.

Shared discard protection and account consent review are part of the current
experience. Verify retained drafts, changed access, and retry before expanding
the native and assistive-technology matrix.

Scope:

- account summary, group headers, avatars, metadata hierarchy, zero-balance
  transition, connection/duplicate banners, and add-account action;
- report metric cards, breakdown rows, control hierarchy, and chart-ready
  composition;
- detail/editing panels and shared dirty-form behavior;
- settings organization, connection cards, and manual theme preference;
- category, tag, rule, export, duplicate, and property flows.

Exit criteria:

- no screen uses a one-off modal, card, button, picker, loading, or error
  treatment without an explicit documented reason;
- long names, large amounts, and dense connection sets remain usable at all
  supported widths;
- all signed-in routes pass the visual and accessibility regression matrix.

### P3 — Delight and refinement

Purpose: add memorable polish only after the core system is stable.

The public page now leads with interactive product examples. Keep motion
secondary to controls, labels and totals. The refinements below follow the
first-session, access and recovery work.

Candidate scope:

- restrained number-change animation;
- refined chart interpolation and touch exploration;
- merchant and institution identity enhancements;
- optional compact density on desktop;
- subtle seasonal or brand moments that never obscure financial content.

P3 items ship individually only when they preserve accessibility and performance.

## Historical first implementation slice

The first slice was **P0 foundation plus the dashboard**. It had the highest
visual leverage and exposed the hardest primitives: large money, responsive
composition, charts, segmented controls, alerts, skeletons, navigation, and
sparse-data states.

| Acceptance criterion | Result |
|---|---|
| Original icon, favicon, splash, sign-in mark, and sidebar mark | **Shipped** |
| Design tokens power NativeWind and runtime chart/navigation colors from one source | **Partial** — semantic foundations and runtime colors are aligned, but the formal single-source token architecture remains |
| Dashboard uses the new shell, header, type scale, surfaces, metric cards, and motion primitives | **Shipped** |
| Large supported amounts do not break between digits from phone through desktop widths | **Shipped and browser-tested** |
| One-point, empty, loading, error, and populated chart states are designed | **Shipped** |
| Light, dark, and reduced-motion modes work | **Shipped and browser-tested** |
| Required responsive browser matrix | **Substantially complete** — 320×800, 390×844, 820×1180, 1440×900, and 720×450 reflow were exercised; exact 320×568, 768×1024, and 1024×768 snapshots are not yet automated |
| iOS and Android smoke builds | **Not complete** |
| Tests, TypeScript, production web build, accessibility automation, and visual regression | **Partial** — 177 tests, TypeScript, and web export pass; automated accessibility and visual regression remain |
| Deployed production dashboard verified without modifying real financial data | **Shipped and verified** |

## Verification strategy

### Automated

- Unit tests for formatting, compact-money fallback, token selection, and
  reduced-motion decisions.
- Component tests for interaction states and accessible names.
- Screenshot/visual regression for shared primitives and core screens.
- TypeScript checks and production web export.
- Native smoke builds after any font, icon, or motion dependency change.
- Accessibility automation for color contrast, roles, names, focus traps, and
  common keyboard paths.

### Browser and device matrix

| Surface | Required configurations |
| --- | --- |
| Web phone | 320×568 and 390×844. Check short height, wrapping, focus return and the one- to two-column account type grid. |
| Web tablet | 768×1024 and 820×1180. Check the rail, three-column grid where it fits, and dialog size. |
| Web desktop | 1024×768 and 1440×900. Check the sidebar, keyboard order and how the form adapts beside the net worth preview. |
| iOS | Current supported iPhone size plus one small device. Check VoiceOver, keyboard insets, app lock and return with a modal open. |
| Android | Current supported Pixel size plus one mid-range physical or emulated device. Check TalkBack, Back, keyboard insets and recents privacy. |

Run each core flow in:

- light;
- dark;
- reduced motion;
- keyboard-only on desktop;
- 200% browser zoom where applicable;
- large system text on native.

### Data scenarios

- no accounts;
- one account and one chart point;
- many institutions and at least 46 accounts;
- at least 2,500 transactions;
- zero, negative, eight-digit, and foreign-currency amounts;
- long merchant, category, account, institution, address, tag, and time-zone
  labels;
- healthy, stale, expiring, and broken connections;
- empty, loading, error, partial, and offline query states;
- selected, pending, hidden, split, transferred, tagged, and needs-review
  transactions.

### Critical flow checklist

- change a category, bill or contribution in the sample and reset it;
- sign in, sign up, confirm and reset, including returning to a supported destination;
- start Budget before adding an account, then record activity in the intended account;
- choose an account type and currency, review net worth contribution and confirm
  Family visibility with the current named audience;
- switch the Overview metric, range or chart and inspect an exact reading;
- open and close a recent purchase, Weekly review and category and tag pickers
  using both keyboard and pointer, then confirm focus return;
- refresh accounts and understand cooldown feedback;
- hide/show zero-balance accounts;
- review duplicate-account and connection-health banners;
- search, filter, clear, select, bulk-edit, and open a transaction;
- edit and save transaction details, then return without losing list context;
- open reports and drill into a category;
- manage categories, tags, rules, export, and connection phone context;
- use every core flow with keyboard and reduced motion.

## Rollout

Exercise the current client with a solo reader, two members with different
account access and a reader in a separate household. Verify that a membership
change requires a fresh sharing review before saving, and rehearse client and
schema compatibility. The browser results above cover development interactions.
Track hosted, native and performance checks in the
[product review](PRODUCT_REVIEW.md) and [release guide](RELEASE.md).

## Open decisions

| Decision | Current status |
|---|---|
| Final mark/wordmark direction | **Resolved for this release:** the shipped mark and one-word “Mintea” lockup are the production identity |
| Typeface | Ritual uses Manrope for headings and primary actions, Instrument Serif Italic for short accents and tabular figures for money. |
| Reports in primary navigation | Reports is in the wide sidebar and in More on phones. |
| Desktop compact/comfortable density | **Open:** ship one stable default before adding a preference |
| Merchant and institution logos | **Open:** require reliable sourcing and monogram fallbacks |
| Desktop detail presentation | Use bounded dialogs and prioritize reliable return to the source page. |

Open decisions should be resolved with focused prototypes and the verification
matrix above. They no longer block the shipped foundation or brand system.
