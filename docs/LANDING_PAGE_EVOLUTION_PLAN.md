# Mintea Landing Page Evolution Plan

Updated January 2, 2027 · [Product review](PRODUCT_REVIEW.md)

## Current implementation

**Ritual (concept 13)** is the selected direction for the web, iOS and
Android release candidate. The current hosted version can differ. The
configured homepage offers the demo, existing account sign-in and signup
status. New registrations are paused. A demo-only build offers the sample
and Help without account actions.

The [sample household](../apps/mintea/lib/sample.ts) is dated June 20,
2026. Its balances, transactions, upcoming bills and goal are fictional.
The preview has no bank or data-writing actions. Resetting or closing the
preview discards its edits.

- The opening scene uses a cup of clear mint tea, warm stone, a notebook
  and a pen. Switch the phone between **Today**, **Budget** and **Bills**
  by tapping or swiping. With a view button focused, Left and Right Arrow
  move both focus and selection, wrapping at either end. The eye hides
  amounts, the trend and the spending bar in all three phone views.
  A fixed leaf replaces the chart so its shape cannot reveal a balance
  change. The phone announces “Phone amounts hidden” once and still says
  when the plan excludes unassigned spending. The control applies only
  to the sample phone.
- The appearance control uses the same device, light and dark preferences
  as the app. The pause button stops the drifting light, steam and rotating
  sun. Ambient motion also stops when the scene scrolls off screen or its
  tab is hidden. Reduced motion removes those effects and the phone entrance.
- **Try a morning check-in** leads to the detailed net-worth chart.
  Move across the line or use arrow keys to inspect a dated balance and
  its change from the first plotted day. Home and End reach the endpoints.
  Escape returns to the latest balance. Touch inspection leaves vertical
  scrolling available. The selected point follows input without a delay.
- **Features** offers nine examples. Switch with the named controls, Previous
  and Next, Left and Right Arrow or a horizontal swipe across the card.
  Home and End select the first and last examples. The page never advances
  to a new topic on a timer.
  - **Budget, Bills and Goals** let a visitor put the $86.42 Cove Market
    purchase into Groceries, mark a bill paid and compare savings dates for
    Lisbon. The three budget rows account for all seven plans. The phone
    reflects the changes to Budget and Bills.
  - **Accounts, Activity and Reports** explain assets and debts, show
    recent purchases, deposits and refunds, and split the same June income
    between spending and money left over. These six examples can continue
    in the demo with the fixed fictional edits.
  - **Investing, Credit and Privacy** show balance changes including
    deposits, manual score entries and a masked household. They link to
    the relevant public instructions. A score example never requests a
    credit file. Hiding balances removes the numbers from the spoken view.
- **All features** lists [100 tools](../apps/mintea/components/landing/featureGuide.ts).
  Search by name, file type or familiar terms such as “Rocket Money”,
  “debt payoff” and “switch users”. A result explains any service limits.
  Features and Help recognize the same questions about free access,
  linking a bank and cancelling a subscription. “Do I need a credit card?”
  shows the free plan. “Credit card usage” shows card utilization.
  In Features, “Do you charge for Mintea?” explains the household plan.
  “What is this charge?” opens guidance on unfamiliar transactions.
  “I don’t recognize this charge on my card” opens the same guidance.
  “I have been charged twice” also suggests checking for duplicates.
  “Report a stolen credit card”, “I can’t find my debit card” and
  “Contact my credit card issuer” all point to the issuer. Only the
  bank or issuer can help replace a missing card. For a missing record,
  compare “My manual credit card account is missing” with “My linked
  credit card account is missing”. The first opens Account recovery
  with instructions for Hidden and Recently removed. The second shows
  Bank connections. A missing card payment opens Activity search. A lost phone
  brings up both authenticator recovery and how to end other Mintea sessions.
  “Set up an authenticator app” should open the optional two-factor sign-in
  guide. “Enable Face ID” should explain the separate device lock.
  Compare “I’m having trouble signing into my bank with my email” with
  “I can’t connect my bank”. The first should show how to contact the
  bank safely, with no sign-in or support link. The second should explain
  the pause on new connections and repairs. Repeat the issuer check with
  “Sign in to my credit card” and “Log in to my bank with my username”.
  Try “My bank rejected my username or password”, “Can I send my bank
  password to Mintea support team?” and “Should I email your support
  team the verification code from my bank?” The notice should explain
  how to contact the bank and warn against sending passwords or codes,
  whether the reader names the recipient first or last.
  “Is it safe to send my bank password to support?” and “I already
  shared my bank password with someone” should show the same warning.
  If a question mentions a password, PIN, verification code or card number and
  doesn’t match a guide or a specific service, the directory shows
  **Keep account details private** without suggesting a support link.
  Compare “Should I send my bank password over email?” with “Can I send
  the error code to support?” and “Reset my Mintea password”. The last
  two keep the usual search suggestions and recovery guide respectively.
  “Can I send my Mintea PIN to support?” and “Can I show my Mintea PIN?”
  both show the privacy reminder, even when no recipient is named.
  “Show me how to enable a PIN” and “Change my PIN” point to Device app
  lock and explain where to update the device PIN. “Show password reset”
  opens sign-in help. “Pin bills” keeps the ordinary search suggestions.
  Use these questions as written. Never enter real credentials.
  “Add a credit card” should still explain manual tracking. “Link a
  credit card account” should explain the pause on new links.
  “Access my account” opens sign-in help. “Who can access my account?”
  finds Family settings. “Check my balance” points to saved values in
  Overview. “Refresh my balance” explains the limits on bank updates.
  Searching for “iPhone app” or “Android app” offers the web demo.
  Use Back to return to the same link and question. “Android widgets”
  still finds the widget instructions. Add download links only after
  confirming the public store listings.
  Press Enter to focus the results. Searching for “settings” shows the
  privacy and account tools. For “contact support” or “Where is my data
  stored?”, Enter focuses the support or privacy policy link. A second
  Enter opens the page without sending the query.
  “How do I get in touch?” opens the same support options. “Touch ID”
  finds device app lock. “Contact my bank” points to the bank’s own
  app or official phone number. Opening or closing a checking or savings
  account requires the bank. Compare “Open a checking account” with
  “Add a checking account” for manual tracking and “Link a checking
  account” for connection status. A question about sharing a budget leads to
  Family access and explains the pause on new sharing. A question
  about making a budget leads to monthly limits.
  Open a guide for instructions or jump to the example for that category.
  Each example links to its related tools. When you choose **See the
  budgeting example**, the question updates before keyboard focus
  reaches it. Choosing the current example also returns focus.
  The 54 guide links cover 42 public topics. The other 46 entries give
  directions in the description. To plan a card payment, start in
  Accounts. To compare an account with a benchmark, open Investments.
  A full tool name returns just that entry, including requests like
  “Open Receipt calculator” and “Show me how to use Tag plans”.
  Searching for “CSV” shows two ways to import data and three ways to export it.
  “Switch from Rocket Money” finds the statement import instructions.
  Bring a transaction CSV and check one account at a time. “Move my
  data from Mintea to Monarch” explains how to download your records.
  The directory never asks for a login at another service. When a search
  finds nothing, choose an example to replace the query and focus its
  results without leaving the page.
  “Log in” finds sign-in help. “Log out” explains how to end a session.
  Compare “Reset my password on my phone” with “Reset my bank password
  on my phone”. The first opens Mintea recovery instructions. The second
  directs the reader to their bank. Repeat both questions with “in Safari
  on my iPhone” and “on my iPhone in Safari”. The browser and phone
  should leave the answer unchanged. “Why can’t I link my bank on my
  iPhone?” explains the pause on new connections and repairs.
  “Remove my account from my old phone” should show how to sign out
  other devices without suggesting permanent account deletion.
  “Log in with my email” explains sign-in. “Show my sign-in email”
  and “Show my login email” point to Settings → Access → Sign-in email.
  The public guide explains how to check or change the address.
  “Show my login” and “Show my sign-in email to support” give the
  privacy reminder. If the reader cannot access their inbox, the
  directory offers support without signing in.
  Try the exact prompts “Continue with Google”, “Previously used Google?”
  and “Used Google on the web?” to find recovery instructions. “Choose
  a Google account” explains switching users. Adding a location should
  keep the same guide. Try “Previously used Google in Safari” and
  “Choose a Google account on my phone”. “Sign in with the same
  Apple ID” finds sign-in help. A question about signing into Google
  or Chrome itself should leave Mintea session controls out of the
  results. Compare “Sign out in Safari” with “Sign out on my other PC”
  to check the distinction between this browser and another device.
  “How is my financial data handled?” opens the privacy policy link
  so readers can check what Mintea stores.
  “Recover my account” gives both options. A reader can restore an
  eligible manual account or get help signing into Mintea.
  “Change my name” points to Settings → Profile. “Rename my account”
  explains how to edit the name of a manual account in Accounts.
  “Switch between users” finds the controls in Profile. Signing out
  of all tabs or windows at this address in one browser profile uses
  the local controls. Signing out on another device has its own guide.
  “My phone was stolen in Chrome” should show both sign-in protection
  and the option to sign out other devices. “I lost my bank card in
  Chrome” directs the reader to their bank. Compare “Log out of Mintea
  in this browser profile” with “Sign out of my Chrome profile”.
  Only the first asks about a Mintea session. Repeat the recovery and
  bank questions in a Chrome tab or a private browsing window. The
  answers should stay the same. Removing a Mintea login from this browser
  profile should show local sign-out. An old or different profile should
  show how to sign out other devices. Neither should suggest deletion.
  “Can I use Mintea in Safari on my iPhone?” and “Can I use Mintea on my
  iPhone in Safari?” should both offer the web demo. For “Is Mintea
  available in Safari on my desktop?”, check that the same demo opens
  without instructions for a phone.
  “Remove account” shows separate instructions for removing a manual
  account and deleting a Mintea login. Device app lock, signing out
  other devices and managing a saved SimpleFIN connection have their
  own entries. This keeps them distinct from two-factor sign-in, local
  sign-out and ordinary bank updates.
  Browser Back returns to the originating tool with the same search,
  open categories, selected example, fictional edits and pause setting.
  The filter stays in memory for this visit. Guide links carry only the
  public topic. A direct link to `/#feature-index` opens the directory.
  Filtering or folding a long list brings the first result back into view.
  In the single-column layout each closed category shows its tool count
  and a few examples. Tap the heading or its summary to see every tool
  in the category. **Expand all** shows all descriptions in one list.
  Wide layouts show all the tool names even when the category is closed.
  Click the names or heading to expand the category. Each category is one
  keyboard stop. Descriptions and guide links load only for open categories
  and search results.
  Check “log in”, “log out here” and “remote logout” on the same phone.
  Each should lead to a different guide. “Log out lost phone” should
  explain when the other device loses access.
  Mentioning Mintea, an account or a phone in a login question should
  still lead to sign-in help. Asking to log in as a different user
  should explain how to switch accounts.
  Compare “Log out on my phone” with “Log out on my old phone”. The
  first should show the Profile controls. The second should point to
  Settings → Access and explain when the other session expires.
  Also try “Log out on macOS” and “Sign out of all browser tabs on
  my old Android”. The old phone still needs the remote sign-out
  guide even when the reader mentions browser tabs. Check “Remove
  access on my phone” and “Log out of a device I no longer have” too.
  Neither should suggest deleting the account. Signing out of a
  Windows or Android account is outside Mintea. “Log out of my Windows
  laptop account” should show no Mintea sign-out instructions. “Log out
  of my Mintea account on my Windows laptop” should show the local
  controls. Compare “Sign out of this PC” with “Sign out of all Chrome
  browsers”. The first affects the current session. The second points
  to the other sessions. A request to sign out of Chrome itself should
  show neither instruction.
  Try “Remove my account from my old phone in Chrome” and “Remove my
  account from Chrome on this Mac”. The first should explain how to
  sign out other devices. The second should show local session controls.
  Only “Delete my account in Chrome” should lead to permanent deletion.
  On phones with room for it, the search field stays visible as the categories
  scroll. The result count, keyboard focus and guide links clear the field.
  On short screens and at narrow text widths, the field scrolls with the list.
  When testing Back from Help, check the explanation under the focused link
  as well as its title. Both should be in view on a tall phone. If the reader
  starts scrolling or selects another tool, leave their new position alone.
- The introduction draws in the headline and sets the phone on the desk.
  The tour fans out a stack of cards behind an interactive example, with
  an engraved ribbon and two gold coins carrying the Mintea mark. Charts
  draw as their values appear. In browsers with scroll timelines, a
  pocket ledger opens as you browse the categories. On large screens it
  stays beside the list. On phones with room beside the heading, the
  smaller book opens as the heading comes into view. The gold mark on
  the cover gives way to the inside pocket and a ring chart, then to a
  list and a line chart. Scroll back to close it. Filtering hides the
  book without moving the search field. Short or narrow screens omit it.
  Pausing the tour or choosing reduced motion keeps the cover closed.
  Decorative movement stops off screen and in hidden tabs.
- **How it works** illustrates a checking balance, a receipt and the net
  cash flow. Each illustration links to the corresponding activity in the
  fictional household. The drawings use CSS and SVG with sample values.
  The call to action and description remain readable without motion.
- The closing scene at `/#ritual` frames a glass cup of golden mint tea
  beside the final action on wide screens and below it on phones.
  A single image stays visible while steam rises, light catches the glass
  and a drop lands in the tea. Move the pointer over the glass to catch
  the light on the rim. Tap the tea, bowl or handle, or activate **Ripple
  the mint tea** with the keyboard. Up to three ripples can overlap.
  When a wave reaches the glass, the corresponding ribs send a pulse of
  light across the saucer. A pause button stops motion.
  Motion also stops offscreen and in hidden tabs. Reduced motion and
  data saving keep the still. A manual pause survives changes to device
  motion settings, canvas resets and a round trip to the demo. Browser
  Back returns keyboard focus to the link that opened the demo. The link
  remains available even if both sizes of the photograph fail to load.
- The homepage describes manual entry and bank linking separately and says
  exactly what a bill reminder does. No fictional testimonial, bank-coverage
  figure, plan purchase, or store link is used.

### Verification and next steps

On December 31, Chromium and WebKit each displayed all 100 tools.
Separate checks covered 58 searches and nine layouts. At 390 × 844,
the shorter summaries left six categories visible instead of three.
The closed directory rendered 153 elements instead of 642. Opening all
nine categories still showed all 100 descriptions and 54 guide links.
In both browsers, the notebook showed the gold cover, then the ring
chart, then the list and the line chart. Scrolling back closed it.

When testing a guide, check the address bar as well as the open article.
Use the keyboard to jump from a category to a different example and then
back to the same one. Check the region’s full question as soon as it
receives focus, including the space between the two lines.

In a rapid automated run, WebKit rejected a history update on the 50th
visit after 100 history writes in ten seconds. The article appeared
with the previous URL. With 770 ms on each article, WebKit completed
all 54 visits in one tab, restoring the search and focus after every
return. The browser limit still applies. Repeat a keyboard return on
the deployed site and verify that the search stays out of the URL.

The December 30 local review covered the demo and a configured export
with fictional data. At 320 and 390 pixels the demo action appeared
before the interactive phone. In landscape the action stayed visible at
620 × 360 and 667 × 375 even with double text size. The compact menu can
scroll independently. A keyboard user can open a question without the
focus ring obscuring the answer. The company and support columns stack
when enlarging text leaves too little room. The tea stayed in frame in portrait
and landscape tablet layouts. Light and dark appearances retained the
balance, budget and bill controls.

The closing scene fit 22 Chromium layouts and 11 WebKit layouts from 320
to 2560 pixels wide, including 200% text. Both browsers stopped rendering
when the cup left the viewport. In each browser, blocking the large photo
loaded the smaller version. Blocking both left a centred link. Disabling
canvas or blocking the animation script kept the photograph visible.
With data saving enabled each browser fetched just the smaller photograph
for the scene. With reduced motion enabled neither requested the animation.

The interactive phone now keeps its three tab targets inside the frame
on short landscape screens. At 620 × 360 the former layout clipped the
right edge of **Bills**. The corrected layout left each tab at least
44 × 44 pixels across 19 sizes. In WebKit with reduced motion, all three
views fit the frame at seven sizes from 320 × 568 to 1440 × 860. Hiding
amounts also removed the chart and budget bar after a category edit.
The budget bars and the cash-flow illustration now use darker fills
against the light tracks. The [palette tests](../tests/palette.test.mjs)
check contrast for both appearances and the keyboard focus ring.
On tall tablets, the headline and actions now come before the mint tea
photograph. With signup paused, WebKit kept both entry actions in the
top half and all phone tabs visible without scrolling at six portrait
sizes from 768 × 1024 through 1024 × 1366.
The shared-link preview uses the [same photograph and headline](design/landing-art.md#shared-links).

On the six-month chart, Home reached December 20, 2025, Right Arrow
reached December 21, and End returned to June 20, 2026. In the purchase
planner, $5,250 take-home pay, $3,925 costs and a $2,100 purchase left
$625 with three months to save and a $775 shortfall with one month.
Component tests cover pausing ambient motion, hiding amounts and
removing the interactive preview during interrupted sign-out.

Repeat keyboard and screen-reader checks on the deployed release, including
reduced motion, large text, sign-in and the path to finish signing out.

For a local layout check, build the [fictional web export](PUBLIC_PRIVACY_RELEASE_CHECKS.md#run-against-a-local-export)
and use the same Playwright Core installation with WebKit. From the repository
root, keep `MINTEA_PRIVACY_WEB_REVISION` set to the revision used for the export.

```sh
MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" MINTEA_EMAIL_WEBKIT_QA=1 \
  node --experimental-strip-types --test --test-concurrency=1 \
  tests/ritualWelcomeBrowser.test.mjs tests/featureTourBrowser.test.mjs \
  tests/reportImageBrowser.test.mjs
```

This checks the usable area of the phone controls, keyboard navigation,
the effect of categorizing a purchase, privacy mode, the pause control
and changes to the system motion preference while Mintea is open. The
tour check also covers filtering an expanded directory, following an
article and returning to the exact tool with the keyboard.
The [report test](roadmap/P2-reports.md#verification) checks the file
that a reader can share. Set `MINTEA_PRIVACY_CHROMIUM` to the path of
an installed headless Chromium executable to repeat that test there.
Requests stay within the test fixture. No account is needed.

### Earlier checks

On December 26, local WebKit at `fe9c4e46` checked 21 viewport sizes at
normal and double text size. The chart grew to fit its period buttons. At
620 × 360 and 667 × 375, **Try the demo** stayed on screen even with
double text size. Keyboard checks covered menu focus, inspecting a chart
date, changing periods, expanding a question, returning from sign-in and
opening the demo.
The saved light and dark settings each overrode the opposite device theme.
These checks used reduced motion and blocked external requests.

An earlier development build was reviewed in Chrome using synthetic data on desktop
and phone layouts. The 320px signup link opened account creation. Assigning the
$86.42 sample purchase reduced planned room by $86.42 while net cash flow stayed
the same. Editing the limit, changing savings dates, recording a bill paid and
resetting the demo were exercised in independent sample sessions.

A second Chrome session combined all three homepage actions. The preview
showed $781.90 left, skipped the paid $14.99 subscription and projected
two months for an $800 contribution. Reset restored $868.32, the bill
and four months. Refresh kept the original sample. A fresh visit to
`/#how` now opens the tour after the session check, and Tab reaches the
first illustration.

The December 26 web build used Expo Router links with real destinations for the
demo, tour, sign-in and support pages. In a keyboard check, the $800 choice
moved the estimate from October 31 to August 31, 2026. Enter opened the
matching **Savings goal** heading. Back returned to the Goals section at
the same contribution. Enter on **Sign in** opened the form and Tab reached
**Email address**. The iOS and Android sample chart shortcut moves to the
first account without a scrolling animation.

Before release, repeat the [review checklist](PRODUCT_REVIEW.md) on a deployed
build, measure cold-load performance, and have first-time users explain what
will be shared before inviting a partner. Only publish testimonials, supported
institutions, privacy commitments and app-store links after verification.

### Web startup and page recovery

Production web builds request the selected page on demand. The closing
animation loads a small Canvas 2D module once the photograph is ready
and at least 18% of the scene is visible. It needs no WebGL or 3D model.
In the December 30 demo exports the deferred animation script shrank
from 917,587 to 6,535 bytes, or from 217,822 to 2,979 bytes with gzip.
The WebP images are separate. The new desktop photograph is 198,372 bytes
and the smaller one is 39,140 bytes. The previous poster was 29,980 bytes.
Repeat these measurements after artwork or renderer changes by comparing
the exported `finalTeaRuntime-*.js` file and `static/landing/tea-still*`.

Check signed-out home, the resettable preview and a direct private link.
A failed initial script leaves a visible reload path. If one page fails
later, other tabs retain their mounted forms until a full reload.

In local production-format exports before and after deferred page loading,
JavaScript referenced by `index.html` fell from 5,457,630 to 2,744,404 bytes.
Compressing each file with gzip level 6 gave totals of
1,415,592 and 713,754 bytes respectively. The December 22 build has 50
deferred scripts and loads one icon font, down from 19. These measurements
exclude additional page downloads, images, fonts and styles. Measure the
full visit on a throttled connection after deployment.

### Native handoff

The [mobile sample](../apps/mintea/app/preview.native.tsx) uses the same
fictional household. Its welcome screen offers a hands-on preview, existing
account sign-in and signup status. The photo is anchored on the right,
with an upright sample card that opens Accounts. At large text sizes and
on short displays the actions come first. The web tour can put sample choices in the preview URL.
The native sample starts from the original figures and keeps edits in memory.
Test reset, leaving for sign-in and large-text task navigation separately
on each mobile platform.

### Preview without a backend

Release previews use the full homepage, sample balance chart, interactive
features and tour. Only the configured app offers sign-in and shows the
current registration status. Help, the sample and a demo FAQ stay available.
Private routes return to welcome. A local Expo development build with no
configuration offers setup instructions.

#### Earlier preview checks before the registration pause

At 1,440, 390 and 320 pixels the preview stayed within the viewport.
**Take a tour** opened the three sample tasks. Choosing the receipt opened
the correct $86.42 purchase. Adding it to Groceries left $781.90 in June.
Exit returned to the homepage. In the calendar, marking Radio Wave paid
changed the June 22 marker and reduced the 30-day total from $1,935.98 to
$1,920.99. Returning from July kept the paid state. Clearing the check
and resetting the demo each restored the original total.

Within the demo, Back and Forward kept the payment. **Exit demo** cleared
it even when Back reopened a retained preview page. In the configured
build, **Start free** opened account creation and pressing Enter on
**Sign in** opened the sign-in form. Both returned to zero of four paid
when going back. Opening an account link in a new tab keeps the original
sample open.

### Artwork

The [mint tea still life](../apps/mintea/public/static/landing/ritual-mint-tea-v1.webp)
is shared across the three clients. The application renders all text,
amounts, charts and controls. See the [asset and font notes](design/landing-art.md).

## July 2026 release history


- **PR #17:** cinematic animated landing page and responsive WebGL/scroll
  experience.
- **PR #18:** Mintea-specific brand story, campaign language, tea ritual, and
  production metadata.
- **PR #19:** public `/` for signed-in and signed-out visitors, authenticated
  `/dashboard`, session-aware CTAs, and a clean first paint without stacked
  animation scenes.
- **July release baseline:** merged `main` commit `9b946d2`.
