# Mintea product roadmap

Updated December 31, 2026 UTC. [Product and design review](PRODUCT_REVIEW.md) · [Competitive comparison](COMPETITIVE_GAP_ANALYSIS.md) · [Delivery order](CAPABILITY_SEQUENCE.md) · [Production integrations](PRODUCTION_INTEGRATIONS.md)

## What a household should be able to do

**Mintea is free for now.** A household should be able to import statements, track accounts, set budgets, share a plan and export its history for free. The current release collects no card and starts no trial. [Pricing and profitability](roadmap/P14-pricing.md) is an active production requirement.

The weekly check-in is the test. Can I tell what changed, whether I have room in my plan and what needs attention before the next payday? Can I open the rows behind each answer, correct a mistake and see all affected totals update? Does the answer stay correct for a partner with different account access?

## Ritual design rollout

The next web, iOS and Android builds use [concept 13, Ritual](LANDING_PAGE_EVOLUTION_PLAN.md).
The release candidate shares the mint-tea artwork at entry, a warm light
palette, a forest dark palette and common typography. Keep exact balances,
warning colors, review actions and account access legible at large text
sizes. Before release, repeat the [cross-platform review](UI_UX_MODERNIZATION_PRD.md#ritual-across-web-ios-and-android)
on the final builds, including keyboard, screen-reader and reduced-motion
checks. The design change leaves registration and provider availability
under the existing launch controls.

The web candidate has nine interactive examples and a searchable
[feature directory](roadmap/P9-advanced-planning.md#first-visit-and-weekly-review).
Before publishing, follow a result into Help and back on a phone. Confirm
the title and opening lines are visible, including when the
search field stays at the top. Check the closing mint tea scene with
motion on and off. The demo must remain usable if the image fails to load.

## Market and privacy clearance

**This candidate keeps registration closed in the United States and Canada.**
The existing service runs an earlier release. Verify the [hosted signup
setting and returning access](LAUNCH_SCOPE.md#2-verify-the-proposed-deployment)
before relying on the pause. Québec remains outside the proposed initial
scope. An app-store country choice or a declared residence alone cannot
establish that scope.

1. **Existing accounts first.** Verify signed-out support and privacy,
   recovery, withdrawal, export and deletion on both hosts and signed clients.
   Check [what remains after removal](RIGHTS_OPERATIONS.md#distinguish-removal-from-erasure)
   when an undo or restore window ends. Verify linked statement records,
   deletion totals and the surviving Family's history.
   Preserve records and existing access while [new processing is paused](LAUNCH_SCOPE.md).
2. **Review each market separately.** Record the operating entity, audience,
   applicable rules, service providers, retention decisions and complaint
   owner. Complete the rights and incident rehearsals. Test an opening with
   fictional data before collecting account details. Keep unresolved markets
   closed. [Account eligibility](ACCOUNT_ELIGIBILITY.md)
3. **Open Free only after approval.** Check operating costs, support capacity,
   hosting permission, recovery, notice delivery, signed builds and dated
   disclosures. A later reviewed release must explicitly change the hold.
   Family expansion, receipt capture, phone notifications, optional emails
   and external services each need separate proof. Record the actual release
   revision and recheck after a provider, market or purpose changes.

### Protect statement text before opening Free

P0 includes the [statement text checks](STATEMENT_TEXT.md) on web, iOS,
Android and the backend. Give people a way to leave out a row or correct
their file before matching. Verify that a likely full payment card number
in either description stays off the network and a rejected older write
adds no entry or receipt. Keep ordinary references and manual records usable.
Confirm the storage provider's written terms, historical data handling and
signed client behavior separately. These changes are under review.

## Engineering order for the first public release

The first release covers **manual accounts, reviewed file imports and the
Free planning tools**. New bank enrollment, paid plans, bureau pulls,
automatic transfers and staff-assisted bill work each need a separate
release decision. Their implementation and testing can proceed in parallel.

| Order | Deliverable | Evidence needed to proceed |
|---|---|---|
| 1 | Fund and protect Free | Confirm business hosting eligibility, a funded signup limit and deployment permissions. [Stage each release](RELEASE.md#stage-the-exact-backend-before-merging) with fictional records, including the populated Family upgrade, withdrawal, returning access, interrupted saves and deletion. Record the [recovery decision](RELEASE.md#start-the-initial-upgrade) separately. An accepted backup deferral provides no proof of recovery. |
| 2 | Upgrade the backend | Run the authorized worker drain and write hold. Verify migration history, access controls, the release marker and all 20 workers against one revision. Keep new paid and restricted operations off. Recheck the revision and live settings together before distributing web or mobile builds. [Backend checks](RELEASE.md#inspect-the-deployed-integrations) |
| 3 | Publish and verify web | First prove existing sign-in and recovery. Verify both hosts, Help, Privacy, Terms, deletion, support replies and email returns after promotion. Test closed signup, a reviewed import, exports, logout, switching and deletion. Rehearse signup at capacity in isolation. [Public URLs](STORE_SUBMISSION.md#public-urls) |
| 4 | Test and submit iOS and Android independently | Resolve Apple membership and verify the Play listing under the existing organization. Check the signed app and widget, TestFlight and Play internal testing, device behavior, declarations, synthetic review access and the verified web and backend deployment. [Mobile plan](IOS_ANDROID_PLAN.md#release-gates) |
| 5 | Open optional services individually | Verify each partner, price, consent, retention, support, recovery and reversal path. Before the first sale, prove purchase, entitlement, renewal, refund and payout reconciliation for that channel. [Integration evidence](PRODUCTION_INTEGRATIONS.md) |

The December 27 hosted preflight left production unchanged. The installed
database and site still predate the release contract. A successful merge
or local rehearsal alone cannot qualify a client for distribution.

## Before release · Customer email

**Local verification, December 29 UTC. Hosted delivery pending.** Give
each person one clear explanation of important account or money changes.
Keep the details behind sign-in. Free works without routine emails.
Imported purchases stay in the app. New optional email must offer a
[free signed-out stop](OPTIONAL_EMAIL_WITHDRAWAL.md) for at least 60 full
days from sending. Local checks cover a lost provider reply, cleanup on
day 46 before a signed report and a day-100 delivery after an earlier
delay. Both allow withdrawal 60 days after the reported event.
Changing the destination turns optional email off, even if the previous
address returns. Verify the [actual send window](OPTIONAL_EMAIL_WITHDRAWAL.md#timing-and-cleanup),
sender identity, monitored contact, consent evidence and real inbox results
before enabling delivery.

In the [sample week](AUTH_EMAIL.md#local-rehearsal), a reader requests
a password reset and their Family role changes. **With both product senders
paused, the only email in this example is the requested link.** The role
change appears in Alerts. Completing the reset would add a security notice.

After Family email is verified and enabled, the same week would have two
messages with optional topics off, three with weekly review alone, or five
with all four topics selected. The last case adds one bank alert and one
budget alert to the weekly reminder. Another budget warning and a routine
membership change stay in the app. Requested links and account security
notices have separate safeguards and do not count toward the optional limit.

| When | Engineering work | Exit check |
|---|---|---|
| Current release candidate | Review the [19 examples](AUTH_EMAIL.md), the opt-out on web, iOS and Android and the shared limit across all four topics, including weekly review. Mintea can start one new optional email per 24 hours and three per seven days. Messages already on their way can arrive later. | Narrow and desktop previews, 55 local Auth messages across twelve scenarios, [native opt-out and quiet hours](roadmap/P11-notifications.md#personal-quiet-hours), simultaneous dispatch, priority, lost replies, signed feedback and renewed consent passed locally. Repeat in real inboxes. |
| Before opening Free signup | Verify sign-in, recovery, account changes, invitations, deletion and support. Review role changes and new readers of shared Family accounts separately from ordinary membership alerts. | Use controlled inboxes to prove each required notice reaches the right person. Check signed-in recovery, permanent bounce handling, receipt cleanup, the protected Family schedule and in-app history with routine emails off. |
| Before enabling optional delivery | Verify fresh opt-in, weekly timing, [personal Quiet hours](roadmap/P11-notifications.md#personal-quiet-hours), expiry, one-click unsubscribe, complaints and delayed provider replies. [Check Monday peak demand](roadmap/P11-notifications.md#size-a-free-pilot) after reserving recovery, security and Family capacity. | Verify that handled items stop pending reminders, a bank warning can become urgent once and the queue cannot cause a burst. Check the [mail health report](roadmap/P11-notifications.md#check-mail-volume) daily during the first week. Keep product sending paused until these checks pass. |
| Before each paid or financial service opens | Assign one sender and a support owner per required notice for Mintea via Stripe, Apple, Google, transfers, credit and assisted bills. | [Reconcile actual deliveries](FINANCIAL_NOTICES.md) to authoritative events and recipients. For each purchase channel, pair receipts with sales, refunds and settlement. All six examples correctly block release without real evidence. |

**Release order for email.** Keep working sign-in providers available.
Check the [sender settings](AUTH_EMAIL.md#production-configuration) and verify
authenticated delivery with the current compatible return links. Prove [provider-only and relay recovery](AUTH_EMAIL.md#before-changing-sign-in-options)
on the current sites and installed apps. A failed return requires a
separately reviewed path that preserves existing access. Rehearse the
candidate in isolation, including fresh requests, earlier unexpired links
and signed app upgrades. Follow the [web promotion order](RELEASE.md#preserve-provider-only-access-before-changing-sign-in).
Immediately recheck both newly served sites and the [confirmation page](AUTH_EMAIL.md#protect-one-time-links)
before publishing dependent templates or store builds. Recheck delivery after each change. Test a mailbox
preview, expired action and a rate-limited resend on each client. Require
a deliberate confirmation. Test a rejected signup resend, a lost reply
after signup or resend and a reset retry after reloading. Confirm that
each original link still works and that a retry creates no duplicate mail.
Verify that both email-change inboxes reach Help without confirming a
change. After the change, only the new address can request a reset from
Settings. Authorize time-limited Family capacity before
enabling Family dispatch. Start optional mail at zero. After verifying
Auth headroom and the support response, rehearse a final-slot race,
a [provider pause](roadmap/P11-notifications.md#recover-from-a-dispatch-429)
and a retry with the same key. Confirm both queues respect daily and
monthly limits. Check each channel's encrypted delivery, sender
authentication and test inbox before raising any limit. Keep delivery
evidence private.

Before release, repeat these interruption checks.

- Completing a [direct review](roadmap/P11-notifications.md#weekly-review-reminders)
  stops a redundant reminder. A [bank permission change](PLAID_PERMISSIONS.md)
  uses the same priority in Alerts, email and push, including during a snooze.
- A verified address change permits a fresh lookup only before the first
  handoff. Never redirect an uncertain delivery.
- Turning off all email topics blocks an older opt-in from another device.
  Repeat with a previously absent topic and an installed older client.
- Opening a one-click link in a browser offers Preferences and leaves
  consent intact. Verify that an inbox's explicit unsubscribe stops the
  eligible topics and a replay leaves any later opt-in intact.
- Clear a budget alert with a refund while the dispatcher waits for the
  address or for capacity. Keep the slot for a still-current warning.
- Trigger an urgent bank warning while routine Family email waits for
  capacity. Give the eligible warning the slot. Count one provider request.
- Match each refund to its exact seller adjustment and customer tax.
  Check same-day refunds of equal totals, including a split-tax refund.
- Lose a deletion reply and verify the [same-device receipt](DELETION_RECEIPTS.md)
  after sign-out. Retry device cleanup without repeating deletion. A
  different login must never inherit the receipt after a restart.
- A reader leaving a Family or entering quiet hours during a capacity wait
  stops a stale delivery. Rejoining never revives old roster reminders.
  Check a repeated clock hour and a forward jump on email and phone.
- Follow a Family access or membership email to **Family → People**.
  Check the member list with an active session and after reloading during
  sign-in. A link must never change a role or sharing choice.
- Request a fresh confirmation on a replacement device. Complete it there.
  Check a separate account invitation through **Set a Mintea password**
  and verify that the final password change produces one security notice.

Test [Help while signed out](PUBLIC_PRIVACY_RELEASE_CHECKS.md) on both
published hosts and confirm a support reply from the approved mailbox.

See the [message inventory, frequency policy and acceptance tests](roadmap/P11-notifications.md#customer-email-release-plan).
Verify [Auth delivery](AUTH_EMAIL.md), the [Family access schedule](roadmap/P11-notifications.md#family-access-notices)
and optional alerts independently. Leave welcome mail and campaigns off.

## Before release · Verify pricing on web, iOS, Android and server

Use the [household strategy and cost scenarios](CONNECT_STRATEGY.md) to
decide whether the optional plan can launch. Keep sales off while evidence
is missing. The [billing implementation](CONNECT_BILLING.md) spans the
shared household plan, Stripe web checkout, native App Store and Play
purchases, and verified server-side bank access. The release candidate
must demonstrate these outcomes.

- Free households can import, budget, share and export without a card or bank login.
- One purchase covers one household. All clients show the same verified
  coverage. Each billing source supports cancellation and recovery.
- Automatic updates use cached balances. One completed check on a chosen
  bank counts each UTC month. Fund up to two provider attempts per household,
  including failures, and enforce a service-wide limit. No paid refresh packs.
- Run `--check-connect` with actual commitments, first-month exposure,
  measured demand and an approved cash reserve, then verify the agreed
  offer against [two closed months](PRICING_ACTUALS.md) before expansion.
- Review [the opening budget](CONNECT_BILLING.md#approve-the-first-cohort)
  for the exact households and provider windows. Include potential renewals
  and late native approvals in [the daily review](CONNECT_RENEWALS.md).
  Verify departure and [bank retirement](CONNECT_PLAID_RETIREMENT.md)
  operations with new sales paused.

**Current estimate for the proposed bundle.** At the illustrative rates,
1,000 payers among 10,000 households produce $560.36 in monthly operating
profit at expected use, a $610.03 loss under stress and a $1,410.03 loss
under a simultaneous opening. The [operating budget](OPERATING_COSTS.md)
includes commercial hosting, Supabase, delivery, security, staffing and overhead.
The steady-state model needs 2,200 payers
to meet both margin targets. Actual provider prices, store commissions
and demand remain unverified. Keep sales closed.

## Release priority · Fund the free tier

Keep manual accounts, imports, rules, splits, custom budgets, goals, net
worth, Family sharing and exports free. Preserve earlier connections during
review. Public checkout, paid gates and trials remain off.

Test **Connect at $4.99 monthly or $49.99 annually per household**. With the
fictional costs in [P14](roadmap/P14-pricing.md), start by testing two bank
logins with automatic transaction updates, cached balances and one completed
balance check per UTC month. Compare demand for a second request and a third
login before choosing an allowance. Keep existing purchases on their
verified terms if a future offer changes.

### Earlier one-attempt comparisons

The figures below compare alternatives with the earlier cost assumptions.
Use the [current two-attempt figures](CONNECT_STRATEGY.md#model-decisions)
for the launch decision.

Before choosing the price, [compare $4.49 with $4.99 monthly](roadmap/P14-pricing.md#test-a-lower-monthly-price)
at the same $49.99 annual price and bank limits. At the example costs, the
lower price needs 56 more paying households per 10,000 to preserve profit.
Verify conversion, annual billing share, support costs and cash at the new
volume. Keep the comparison separate from the rollout decision.

Test [direct US web pricing](roadmap/P14-pricing.md#compare-direct-web-pricing)
at **$4.49 monthly or $44.99 yearly**. In the fictional example, app store
fees exceed the bank bill. The web offer earns $351.72 more per month at
1,000 payers before extra costs. If both stores charge 15%, it earns $45.45
less. Verify fees, tax, refunds, support, conversion and payout timing before
selecting the channel and price. Keep checkout disabled during research.

[Model the actual Apple, Google Play and web mix](roadmap/P14-pricing.md#combine-web-and-store-subscriptions)
before offering a discount. At a fictional $250 of extra monthly expense,
a 50% web share earns $74.14 less than stores alone. Preserving profit
requires at least 71.08% on web if both billing periods have the same
share. Check half the expected adoption, all-store and all-web sales, and
no paid sales. At 500 subscribers split evenly across web and stores, a full-use
28-day month would lose $477.91. Verify the timing of web fees before
committing that cost.

Check [which households switch to web](roadmap/P14-pricing.md#which-subscribers-would-switch).
At $100 in example monthly web costs, a 50% web share could gain $75.86
or lose $56.53 per month depending on the store mix left behind. Measure
refunds, acquisition costs and turnover separately before offering a discount.
Fund the costlier whole-household split and both routes at full capacity.

Before selling Connect, [fund uncertain bank charges](roadmap/P14-pricing.md#fund-new-bank-connections).
Verify both logins can be completed and confirm the cost of starting and
finishing a connection. At the example rates, 118 possible additional
charges fit both margin targets. The 2,000 extra charges possible if
everyone connects at once would produce a loss. Keep paid enrollment
closed until the cost and the server limits are verified.
Run the [opening cost check](roadmap/P14-pricing.md#check-the-first-provider-month)
for a simultaneous start. With 10,000 households and the example costs,
the two margin targets take 955 paying households in ordinary use and
4,041 if every login starts together with a second possible charge.

The [private pilot guard](PLAID_PILOT_BUDGET.md#rehearse-the-private-connect-seat-guard)
reserves one of two slots per bank start and requires a signed match to
complete it. It starts off. Verify Link event access, timely confirmation,
invoice matching, purchase and renewal before offering the plan.

Set the [free signup limit](roadmap/P14-pricing.md#how-many-free-households-can-we-support)
from three months of cash before counting any subscription sales. At the
example costs with no bank charges, $2,100 funds 2,500 free households.
Count existing households, possible Family separations and outstanding
commitments before opening new places. Recheck support, storage and hosting.
For a fixed number of free households, [estimate how many additional bank
charges fit](roadmap/P14-pricing.md#how-many-extra-bank-logins-can-a-fixed-free-cohort-fund).
A new connection can take two requests. Apply the provider and request
limits before promising any free connections.

Size the first paid group from [available funding](roadmap/P14-pricing.md#start-with-a-funded-group).
With the illustrative $600 monthly overhead, the 100-household case loses
money even with everyone paying. At 10% adoption the 5,000-household case
earns money in an average month and loses money in the short month.
Track [subscriber turnover](roadmap/P14-pricing.md#pay-for-subscriber-turnover)
even when enrollment is steady. Replacing 8% of 1,000 payers monthly in
the example costs $320 a month and leaves $951.55 of expected profit.
At 10% replacement, the plan misses both margin targets. Measure paid
starts, acquisition spend and support time before expanding.

Count replacements within the monthly billed login limit. Show the next
available date before someone gives up a slot. The [calculator](roadmap/P14-pricing.md#what-the-numbers-mean)
finds affordable bank rates and annual prices at a 20% expected margin
and a 5% margin under heavy use. Confirm the paid connection limits and
the cost of [receipts](RECEIPT_CAPACITY.md), [property estimates](PROPERTY_ESTIMATE_COSTS.md)
and hosting before rollout. Verify that [free rules](roadmap/P1-smart-transactions.md#free-rules-for-manual-accounts)
work without a bank login.

| Milestone | Evidence needed |
|---|---|
| [Competitive value](roadmap/P14-pricing.md#competitive-check) | Recheck US list prices and offers. Demonstrate the free workflows on web, iOS and Android. Spell out differences in bank connectivity. |
| [Fund the free service](roadmap/P14-pricing.md#fund-the-free-launch) | Compare a private inventory snapshot with approved funding. Include Family exits, the [signup limit](BANK_COST_RECONCILIATION.md#activate-a-funded-pilot), [receipt uploads and downloads](BANK_COST_RECONCILIATION.md#budget-for-receipts), removed but billable connections, overlapping provider periods and early invoices. Verify three months of coverage at enforced limits. |
| [Select a price and channel](roadmap/P14-pricing.md#compare-direct-web-pricing) | Compare fees at each billing period, test affordable price points with volunteers and verify cash at the actual volume. Prevent double subscriptions. |
| [Model the paid pilot](roadmap/P14-pricing.md#release-criteria) | Require 20% operating margin at expected use and 5% with full bills, 28 days of earnings, higher fees and deductions, and at most 12 paid months. Cover the larger of zero-sales and full-use costs for at least three months and through the first payout. |
| [Prove profitability](PRICING_ACTUALS.md) | Reconcile both latest closed UTC months at 20% or better before credits in each. Fund current obligations and the [largest cash draw between payouts](PRICING_ACTUALS.md#compare-reconciled-cash-draw). Reconcile separate free and paid service costs, match invoices to billed quantities and test both margins at each month's observed adoption, replacement starts, paid seconds, cadence mix, commissions and losses for the exact offer. Verify renewal and retention when due. |

## Release priority · Verify every production integration

Start with the services every reader needs. Verify recovery, hosting
eligibility, sign-in and email delivery, support and account deletion on
the exact release. Check each bank, bureau, payment processor and bill
partner separately before making a customer promise.

| Milestone | Exit condition |
|---|---|
| [Shared services](PRODUCTION_INTEGRATIONS.md#services-shared-by-web-and-mobile) | The public pages, auth returns, private storage, email and deployed APIs work together on the intended build. Verify each optional channel before turning it on. |
| [Account access](PRODUCTION_INTEGRATIONS.md#financial-services) | The provider confirms the commercial use, specific production products, geography, permissions and pricing. Record which institutions and account types actually work. |
| [Customer pilot](PRODUCTION_INTEGRATIONS.md#order-of-work) | A consenting participant can connect, review, correct, revoke and delete. Confirm service-specific failures, costs, support, reconciliation and a safe stop before widening access. |

## Everyday tasks come first

**What is ready to try?** The development build supports manual credit
scores, statement imports, savings plans and self-service cancellation
and negotiation. On December 27 we verified Spinwheel and Dwolla
Sandbox access and read one fictional checking account through Mastercard.
No credit pull, money movement or bank import took place.
Dwolla verified a fictional customer. Its [Open Banking check](AUTOMATED_SAVINGS.md#verify-open-banking-access)
found that the account still needs permission to verify banks and check
available funds.
The bill partner acknowledged an inquiry. No staffed service is active.
Plaid remains the only automatic bank feed. [Coverage checks](INSTITUTION_COVERAGE.md)

**What happens when live bank setup is paused?** Use **Import statements**
or enter a balance manually. Check an earlier attempt in **Bank connections**.
The [updated workers](PLAID_TRANSPORT.md#bank-connections-during-the-market-review)
keep authorized updates, saved history and disconnection available. They
pause new Production connections, completion of a saved authorization
and repair, which could expand the accounts Mintea can read. The
[pilot budget](PLAID_PILOT_BUDGET.md) cannot lift that pause.
Ordinary refreshes use cached balances. A future [live balance request](PLAID_BALANCE_COSTS.md)
needs per-bank confirmation and both monthly budgets.

**Can Mintea connect a real bank through Mastercard?** No. On December 27,
the Open Finance project showed **Sandbox ready** and **Production not
requested**. Mastercard accepted the company details. The submitted due
diligence application shows **Pending Mastercard review**. Production
product approval is a separate step. The [bank rollout](PRODUCTION_INTEGRATIONS.md#mastercard-and-other-bank-connections)
covers verified coverage gaps, consent, data accuracy and revocation.

**When can I install it?** As of December 30, 2026 UTC, neither store has
released Mintea. The publisher received an [Apple enrollment receipt](STORE_SUBMISSION.md#apple-organization-enrollment).
Organization membership still needs confirmation. Google Play has an
[existing Mintea draft](STORE_SUBMISSION.md#google-play-organization-and-draft)
with phone and tablet screenshots. Each platform still needs a signed
distribution build, tested reviewer access and store approval.
Track device checks separately in the [mobile plan](IOS_ANDROID_PLAN.md).

**Where did a fully refunded purchase go?** Open **Overview → Top spending**.
One category with a zero balance appears as **Offset by credits**.
Open it to check the original purchases and refunds. Use **Reports** to
see all categories. Refunds that exceed purchases show a net credit.

**Can I continue after trying the demo?** On a narrow screen with sign-in
enabled, **Check signup availability** and **Sign in** appear before the sample tasks.
The web app checks registration status and eligibility before asking
for new credentials. When new accounts
are paused, you can still sign in, resend a confirmation or use the demo.
Browser Back restores focus to the link you used. Your sample changes
stay separate from a new account.

**Before sending anyone a store link**, verify the signed-out website
on both domains with and without JavaScript. On December 29 the initial HTML
at Help, Privacy, Terms, Delete account and the confirmation page still
matched Home. The signed-out unsubscribe page returned 404. Test each
destination after publication, including the visible page, contact and
return path. A successful HTTP response alone can still open the wrong page.
[Public listing checks](STORE_SUBMISSION.md#public-urls)

**Where do I start without linking a bank?** In the updated Overview,
choose **Add manual account** to enter a balance or **Import statements**
to bring in activity. You can add a destination even before choosing a
file. On wide screens, you can start a budget alongside account setup.
Look for **Download transactions** or **Export** at your bank. A PDF
statement requires manual entry in Activity.
The [SimpleFIN pause](SIMPLEFIN_ACTIVITY.md) covers new setup, previews and
saving an earlier preview. Readers can check or forget a saved connection.
[Bank coverage](INSTITUTION_COVERAGE.md)

**Where do I sign out?** In the earlier public build, open **Settings →
Session**. In the development build, the compact shortcut reads **Profile
& sign out**. Open Profile from a main tab or the sidebar, check the email,
then choose **Switch account** or **Sign out**. Wait for sign-in to appear
before handing over the device. A browser signs out all Mintea tabs at
that web address. If you also signed in at another address, sign out there
separately. On a build that offers Google, choose **Cancel sign-in**
if the browser stalls at **Opening Google…**.

**What about my old phone?** Search for “sign out on another phone” to
review other sessions. Confirming keeps this session open. Search for
“log out just this phone” to sign out here. Search alone never revokes access.

**Can I try a different monthly plan?** Open Plan → Cash flow → Monthly
scenarios. Enter usual income and spending, then choose a time frame.
Add changes or a one-time cost to see the effect on the projected total.
[Monthly scenarios](roadmap/P9-advanced-planning.md#monthly-scenarios-and-debt)

**Does recording an expense change the balance I typed?** A manual
balance is the amount you last checked with your bank. Adding a purchase
updates Activity, cash flow and eligible budget totals. If your balance
already includes that purchase, leave it as it is. To record a new
balance, choose **Review balance** after saving or open the account in
**Accounts**. [First account check](PRODUCT_REVIEW.md#current-release-candidate)

**What happens to plans on my phone when I delete my account?** The
default is to clear saved copies on this phone after Mintea confirms
account deletion. If the reply is lost, check **Delete account → Check a
recent deletion** on the same device before signing in again. When a
receipt was saved, you have up to seven days to confirm the result and
retry device cleanup. Mintea warns if it cannot check older copies. Turn on
**Remove device copies first** to clear them before sending the request.
They stay removed even if account deletion fails. Changing this choice
clears the typed confirmation. After a lost reply, connect to the internet
and choose **Check deletion status**. If you chose to remove device copies
first, Mintea remembers the pending check across a restart.
If deletion has not started, the check stops the old request from
starting later and lets you save plans again. If it has started, follow
the recovery steps before saving. Other people who use the phone can still save their plans.
Signing out alone does not prove deletion.

**Did my scheduled deposit go through?** If the answer to Record or Skip
didn’t arrive, choose **Check current plan** before leaving the goal.
Mintea checks the original amount and date. It can show a deposit, a
skipped date, an Undo, an open date or a changed plan. This is a check of
your savings records. It does not transfer money.
[Planned deposits](roadmap/P5-goals.md)

**How do I split the tax on a receipt?** In a posted purchase, choose
**Calculate from receipt**. Enter each item’s price after discounts.
Check the subtotal against the posted amount, then review each category.
If the difference is tax or a shared charge, select **Apply proportional
adjustment** before saving. If the difference comes from a missing item,
go back and add it. [Receipt example](roadmap/P1-smart-transactions.md#categorize-a-receipt)

**What if the text is too small?** Increase the browser text size. On a
narrow phone in the development build, transaction types stack, the full
date stays beside the calendar control and **Record** and **Save** remain
reachable. In a narrow account editor, **Save** moves below the title so
the form still fits. When adding an account, the opening balance and
privacy choices stack as needed. **Only me** stays selected by default.
In **More**, Search, Settings and Help use the available width.
On a wide display, Overview cards follow the height of the card above
them in each column. The selected control keeps focus as the cards reflow.
[Browser checks](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25)

**Where is Import on my phone?** Open **Activity**. An empty ledger
offers **Import transactions** directly once Mintea verifies access.
On a narrow phone with existing activity, open **Actions → Import
transactions**. Use a CSV, OFX, QFX, QBO or CAMT.053 statement.

**Why does Plaid remember another person?** After switching Mintea
accounts, Plaid may still recognize a previous profile. If you have no
bank connected, choose **Use a different Plaid profile** during setup.
Enter the phone number for that profile. Your Mintea sign-in stays the same.

**Where are my subscriptions?** Choose **Subscriptions** in Search.
The link opens that section in Bills, even when you need to sign in first.
Search **Active** or **Ended** by name or account. With two or more
active schedules, **Highest charge** sorts the next charges within each
currency. **Annual cost** highlights the estimated yearly total in the
original currency. Each row shows how many payments make up that amount,
the charge and its due date when available. To follow up on a cancellation or negotiation, search for
“check the status of my cancellation request” and open **Bill requests**.
[Subscription review](roadmap/P4-recurring-bills.md)

**What changed in my spending?** In a personal report with two complete
periods, choose **Explain spending change**. Check which categories
contributed to the difference and open the posted entries from either
period. On the web, Back returns to the transaction that opened the
details when it’s still available, or to the report control that led there.
[Comparing periods](roadmap/P2-reports.md#coverage-and-comparisons)

**Can I be over budget with money left this month?** A category can be
over its limit while the monthly cap still has room. Overview now counts
the categories over their limits. Open Budget to check each one. When a
smaller flexible plan sets the limit, the phone summary explains which
uncategorized purchases count and how much remains under the cap. In the
sample household, the overage stays beside the category after you finish
editing. [Monthly budgeting](roadmap/P3-budgeting.md)

**Can I use the keyboard?** The search field and Clear button show
focus independently. When you load another page in Activity, focus
follows the new transactions unless you have already moved elsewhere.

**How do I find help quickly?** Try “cancel my Netflix subscription,”
“negotiate my internet bill” or “what’s my credit score” in Search or
Help. These open guides. Opening a guide never contacts a biller or
requests a credit report.

**Can I bring in Apple Card purchases?** In the development build, use
the monthly CSV from Wallet. Review the purchases, credits and payments
against a USD credit card you own. Check whether the card is private or
shared. Payments count as transfers and refunds reduce spending. Link
the payment to its withdrawal in Activity when both appear. Import
a new file for each month. [Apple Card guide](roadmap/P8-connectivity.md#apple-card-monthly-csv)

**Can I check a few Wallet transactions first?** An optional iPhone test
build can [review a selection](roadmap/P8-connectivity.md#review-a-wallet-selection-on-iphone)
on the device. It keeps credits and debits separate. The picker stays off
in ordinary builds pending signed device checks. Automatic Wallet sync
and a second live bank feed remain open.

**What if a deposit appears twice?** First compare the transactions in
Activity. If the bank posted a second copy, the account owner can use
[Review overlaps](roadmap/P8-connectivity.md#review-late-bank-postings) to
compare eligible entries and hide the extra one. Undo restores it.
If a matching deposit is still pending, wait for the bank to finish
posting it before you decide which copy to keep.

**Do I have to connect a bank?** Choose **Skip for now** in account
setup. On phones with larger text, look below the setup card.
**Show account setup** stays above
Budget so you can come back. Manual balances and file imports remain available. With a linked
account and no activity, Home offers **Import transactions**. Check the
last sync before importing the same dates. When the only account was
removed, **Review removed accounts** opens the recovery dialog.
If the accounts are hidden, **Review accounts** opens the existing list.
The cash forecast starts in an available account currency and respects
a currency you choose.

**Why can’t I choose my account?** For a bank or card statement, Mintea
shows accounts with the right currency and account type. If none match,
choose **Add manual account**. Check the suggested type and currency,
name the account and enter its opening balance. Back in Import, select
the new account and confirm the destination. Changing files requires
a new confirmation. [Statement guide](roadmap/P8-connectivity.md#review-a-bank-statement)

**Why does a hidden entry count on my statement?** A hidden fee still
affects your bank balance. When comparing a manual account, open
**Hidden** and check the posted entry against the statement. If you
find a duplicate, choose **Review as duplicate** and then **Exclude this
duplicate**. **Undo duplicate exclusion** counts it again. This only
changes the current comparison. Refreshing drops an exclusion if the
entry changed or disappeared. The ledger and saved balance stay intact.

**Have I recorded this deposit already?** Review the due contribution.
Mintea checks the last 24 hours for an active deposit of the same amount,
even when the history is long. If it’s the same deposit, skip that due date.
To undo a planned entry, check its original due date in contribution
history. An older app can still read the entry but cannot undo it as an
ordinary manual deposit.
[Contribution plans](roadmap/P5-goals.md)

**Can I check my statement while entering a credit score?** On the web,
switch tabs briefly and come back within two minutes. Mintea checks
your access and history before showing unfinished fields again. Each
score with a prior entry shows the point change and the earlier score
and date for that bureau and model. **Add another score** keeps that
bureau and model and clears the score and date. **Add for another bureau
or model** starts with all fields blank. **Other or unknown** prevents
saving a score under an incompatible model and keeps the open draft.
Choose **Compare scores** for the
latest pair or select any two dates in that history. Reloading
or switching accounts clears unfinished fields. **Today** updates with the reporting
time zone while the editor keeps your chosen date. [Credit center](CREDIT_CENTER.md)

**What if the app stops responding after I save a transfer receipt?**
Use **Check transfer receipts** to see the latest list before trying
again. A receipt documents money already moved between your accounts.
[Transfer receipts](roadmap/P5-goals.md#transfer-receipts)

**How do I find an imported purchase?** Search Activity for a merchant,
reference or note. For example, `café` finds `Café-43` even if the bank
encoded the accent separately. Keep punctuation in a reference. The
same rules apply to saved searches. [Search and filters](roadmap/P1-smart-transactions.md)

**Which account paid for this?** Open a purchase and choose
**View account**. When two accounts have the same name, the link still
opens the one on the saved entry. Return to the purchase to keep reviewing.
[Finding a purchase](roadmap/P1-smart-transactions.md#find-a-purchase)

**Is this balance from today?** On Overview, tap the plot or choose
**Explore chart**. Select a day to see whether Mintea recorded a balance
or carried one forward. If the range starts before your first balance,
the expanded chart explains why the comparison covers fewer days.
Open **View values** for the dates and amounts.
Choose **View report** on the cash flow card to check the posted entries.
A [partial bank update](roadmap/P8-connectivity.md#when-some-balances-stay-the-same)
keeps the previous amounts on missing accounts. Open the individual
account history to verify its date.

**Why is my bill missing from Upcoming?** Check the dates on **Due soon**.
An annual renewal may sit outside the next 30 days. Use **Manage** for the
full schedule. If Mintea asks you to reconnect or retry, wait for an
updated schedule before treating the window as clear.

**Where should I start with a budget?** Open **Budget** and choose **Set
monthly cap** for an overall spending limit or **Category limit** for one
category. On phones, the plan sits above the other tools. Test both
choices at enlarged text sizes and check that changing orientation keeps
your draft. [Small-screen checks](PRODUCT_REVIEW.md#daily-use-on-small-screens-december-25)

**What would bring a card below my target?** In the development build,
open **Accounts → Card usage → Payment estimate**. Or choose **Estimate
a card payment** in Credit center and enter your own balance and limit.
The [calculator](CREDIT_CENTER.md#estimate-a-card-payment) shows how much
would reach the target without making a payment or predicting a score.

**Why does a card payment appear twice?** A bank can post a payment after
you import a file. Open **Import transactions → Review transaction overlaps**
and check the account and dates. Compare both entries before hiding an extra
copy. The bank entry stays visible, and you can undo the change.
[How the review works](roadmap/P8-connectivity.md#review-late-bank-postings)

**What if the bank stopped syncing?** Check **Accounts** or the bank
in Settings. If the connection is unsupported, its owner can choose
**Import statements** and review a file against the existing account.
The original bank connection stays in place. For a **Balance refresh
unavailable** warning, check the current amount at your bank. Use
**Review bank connection** from account details to check whether consent
also needs renewal. A statement import leaves the saved balance unchanged.

**Where are the report actions?** On a small phone, open **Tools** for
Refresh, Share image and Saved reports. Closing a preview keeps the
menu open and returns keyboard focus to the action you chose.

**Did I join the right Family?** Check the current sign-in before
joining. A broken link offers a replacement. If the connection drops
after confirming, use **Check join status** to verify membership.

**Where is Weekly review on a phone?** With recent purchases, look at
the bottom of **Recent activity**. In wide landscape, **Weekly review**
can sit beside **Activity** and the number of transactions waiting for
review. With no transactions to display, look on the toolbar or in
**Tools**. Profile and privacy remain directly accessible. Use
**Open latest 7 days in Reports** beside the current week to see the
same dates and currency.

**What happens when I return from my bank?** If the result is unclear,
choose **Review bank connections → Check bank connections**. Check the
saved list before another attempt. If you recognize a
[saved authorization](roadmap/P8-connectivity.md#finish-a-saved-authorization)
and the connection is missing, finish it and use **Refresh banks** to import
accounts and activity. A connection can still appear later. Use **Continue
to connect a different bank** only for a different institution. An
unconfirmed connection hides alternative setup actions to reduce the
chance of a duplicate. You can still reach **More → Your data → Import
statements**. Check the latest sync before importing overlapping dates.

If Plaid finds no eligible accounts or cannot connect a supported product,
choose **Import statements** in the recovery panel. File imports are free.
New users can add a manual account and returning users can record activity.
After a retryable connection failure, **Other ways to add activity**
keeps the alternatives available. Where available, SimpleFIN Bridge
requires its own paid subscription. Plaid remains the automatic feed.
The [Finicity Sandbox check](roadmap/P8-connectivity.md#mastercard-open-finance-us)
read seven posted credits from one fictional account. [MX](MX_INTEGRATION.md)
access is pending. Neither check establishes new coverage for a real bank.
[Connection alternatives](roadmap/P8-connectivity.md#preview-through-simplefin-bridge)

An expired [web Sandbox return](roadmap/P8-connectivity.md#returning-from-bank-sign-in)
can offer a blank statement import after a scoped check finds no exchange.
The optional iOS Universal Link, provider handoff and signed builds still
need verification.

**What if I left Mintea open somewhere else?** Search for **Sign out
other devices** from a device you trust. Review the account and confirm.
The current sign-in stays active. To finish here as well, choose **Sign out
here too**, then review and confirm this sign-out separately. Access on
other devices may continue until their current access expires.

Follow the [launch checklist](LAUNCH_SCOPE.md) first. A paused feature
should stay unavailable on the candidate, including after an upgrade.
Use an isolated test build for later feature rehearsals. Verify the
following tasks with two unrelated fictional households on a phone and
a laptop. Start one household empty.
Repeat the [first-session checks](PRODUCT_REVIEW.md#profile-and-first-balance-december-23),
[shared-device checks](PRODUCT_REVIEW.md#shared-device-checks-december-23),
[exit and recovery checks](PRODUCT_REVIEW.md#exits-and-recovery-december-23)
and [December 24 checks](PRODUCT_REVIEW.md#everyday-checks-december-24)
after changes to sign-in, navigation or saved drafts.

| Task | Development build | Release check |
|---|---|---|
| Start a monthly plan | From Home, choose **Set your first monthly cap**. Review carry-forward separately from amount changes. Plan offers the first savings goal when the list is empty. | Go Back with an unsaved amount, keep editing and save it once. Change only carry-forward and compare the amount. |
| See the latest purchases | On a phone with verified comparable balances, **Explore chart** expands the compact net worth chart. **See all** opens Activity. | Verify the full chart when the preview would leave out a warning. [Screen widths and return paths](PRODUCT_REVIEW.md#getting-back-to-a-task-december-25) |
| Search a single account | **Accounts → account → Activity** has its own search. Returning to the main Activity list restores the earlier search and filters. | Try a search with no results. Return to the account and reopen the main list. |
| Return from Settings | On phones, closing Settings returns to the previous tab. | Search in Activity, open Settings and close it. Repeat with browser Back and check that the Activity query remains. |
| Leave or switch accounts | On a phone, open **Profile** from Home, Accounts, Activity, Budget or More. On larger screens use the pinned Profile link. Check the email, choose **Switch account** or **Sign out** and confirm. **Settings → Access** also offers both exits. | Cancel with a draft open. Try an offline bank action, then sign out. After switching, try Back, a second tab, a cold start and an outdated page. No earlier household data should appear. |
| Recognize the active account | Opening Profile again brings the name, email and both exit choices into view. Profile stays available when an account list or the household calendar cannot load. | Scroll down in Settings, leave, then reopen Profile from a different tab. Repeat with an empty account list, a failed calendar check and a short tablet window. |
| Leave a slow authenticator change | Close **Authenticator app** while a request is pending. Reopen to check the result. | Switch during setup. Check that the old reply cannot reveal a setup key, recheck the new login or bring back the old one. |
| Finish an interrupted exit | Cancel before confirmation to keep the workspace. After confirmation, a warning covers the household until **Retry account switch** or **Try signing out again** succeeds. Keep the device until the sign-in form appears. | Repeat [both startup checks](IOS_ANDROID_PLAN.md#shared-device-recovery-on-december-24) with a store build. Test new and restored tabs, and a browser that refuses both warning writes. Only the current page can enforce the warning if both stores refuse it. |
| Check a purchase after signing back in | Choose **Review recent Activity** in the transaction form. This opens unfiltered Activity because only the earlier session can check its original recording request. | Drop a successful reply, switch accounts, return as the original owner and look for the entry. A review should never submit another transaction. |
| Record balances for several accounts | On Overview, choose **Update balance** or **Update today’s balance**. The [account picker](roadmap/P0-data-trust.md#reviewed-account-edits-and-removal) puts **Needs balance** before **Recorded today**. | Confirm two accounts, return between saves, and check a failed status read. Verify that selecting an account never saves an amount. |
| Start the next month | In [Budget](roadmap/P3-budgeting.md#p32--rollover-and-flexible-planning), use the previous month’s cap as an editable starting amount. Review the saved amount and month before removing a cap or category limit. | Edit the proposed amount and cancel. Keep a draft during a removal review. Confirm a removal and verify the other month is unchanged. |
| Reset a transaction draft | **Reset form** asks before clearing edits. **Keep editing** preserves the description, memo and staged tags. | Try quick Escape, Back and explicit reset. Verify that the editor stays open and no ledger write occurs. |
| Check a slow balance save | After 15 seconds, **Check saved balance** compares the original account, reporting date and balance history. The editor can close while a refresh is waiting. | Hold a response before and after saving. A check must never write a balance. Retry only if the original record and observation are unchanged. Verify one amount per account and day. |
| Switch after notification setup fails | The new sign-in sees its own setup status. An outstanding device removal still offers **Retry removal**. | Fail token registration, then switch. Repeat with a failed removal. Check that a delayed alert cannot navigate the new user away from their screen. |
| Use the intended account | Activity carries a single eligible account into a new transaction. If that account is hidden or unavailable, the form asks you to choose one. | Keep only Savings visible. Open Activity for hidden Checking and start an expense. Confirm no amount can post to Savings without a choice. |
| Keep a private file on the right device | Web downloads recheck the original sign-in before the browser takes the file. | Pause a prepared download, switch in another tab and release the request. Verify that no file downloads. Repeat after closing Export and after refreshing the original login. |
| Find pages in a short window | Use **More links** above Profile to reveal more destinations. Enter or Space moves keyboard focus into the new links. | Reach the last link and return to the top. Resize and verify that Profile remains visible. |
| Start or return to Welcome | The sample household, existing sign-in and signup status are separate choices. Closed or unavailable signup must keep new credentials out of the form. | At 320 pixels and enlarged text, try each choice. Check wrapping, keyboard order and focus after Back. [Pre-release checks](PRODUCT_REVIEW.md#first-use-and-account-comparison) |
| Recover a statement import | Choose a CSV, OFX, QFX, QBO or CAMT.053 file, confirm the destination and review the eligible postings. **Check for imported rows** checks the last selection after a missing reply. A bank authorization date can flag a duplicate. | Drop the reply after saving and check the original request. Repeat after a destination or audience change. Verify the approved purchase appears once. [Statement review](roadmap/P8-connectivity.md#review-a-bank-statement) |
| Check whether two balances represent the same account | In **Duplicate accounts**, choose a manual account and a compatible linked account you own. The comparison shows possible overlap from recent posted purchases and opens both activity lists for review. | Change access during the read and exercise a partial history. Verify the comparison leaves balances and activity as recorded. [Comparison limits](roadmap/P0-data-trust.md#compare-a-manual-and-linked-account) |
| Correct a due date | Use **Review moved date** to reach a bill that left Upcoming. **Review move** also works on settled or skipped dates. | Restore the original date. Verify the mark or bank posting and return to the previous Upcoming window. |
| Plan around payday | Add multiple expected paychecks, or adjust a specific estimate in **Review estimates**. Changes belong to the current forecast. | Replace one deposit. Check that the chart, **Before payday** and the purchase preview all count it once. Remove the adjustment and verify the original date. |
| Verify a bill mark | If a payment update stalls, use **Check payment status** for that bill and date. | Delay the response after saving. Check the mark, open **Review payment** and undo once. Change the due date in a second session while the first request is waiting. Verify that the old date is unavailable unless the calendar kept a marked occurrence. |
| Leave a shared Family | Use the [separation review](roadmap/P6-family-accounts.md) to check eligibility and keep eligible personal plans. | Change sign-ins before a delayed departure reply. Verify that the new sign-in stays on its current page. |
| Return from sign-in help | During verification, open Help and choose **Continue sign-in verification**. | Check the Help address for private data. An old Family link must not enroll the reader. Test a delayed reply after a different login. |
| Open a reset email after a connection problem | Check the inbox and spam folder. Open the newest link in the requesting browser profile or private window, or on the phone that requested it. Stay signed in after a request from Settings. | Drop the reply after accepting the email and test the delivered link. Reject a repeat request for the same address and check the earlier link. A different action, address or login must never inherit it. |
| [Find a purchase](roadmap/P1-smart-transactions.md#find-a-purchase) | Activity puts the latest recorded entry first within a transaction date. Ordinary lists and saved searches use the same order. Split allocations retain the original purchase’s position when entered later. | Enter two purchases on the same date. Check both sides of the page boundary with a text filter and a saved search. A backdated purchase belongs under its transaction date. |
| Find everyday numbers | On phones, **Add transaction** and **Weekly review** are labeled. An eligible balance update is above the chart. On larger screens recent activity sits beside net worth when both fit. Help stays beside Appearance in the fixed desktop sidebar. | Resize across the tablet and desktop layouts. Check that Profile remains visible, that long bill names leave room for cents and currency, and that closing Help returns keyboard focus. |
| Record the right entry | Search for “record income”, “record a refund” or “record a transfer”. Check the selected type before entering the amount. | Close each untouched form. Verify no discard prompt or ledger change. Change an amount and try again. |
| Recover an edit | **Review latest changes** can keep independent edits. Review the result, then save separately. **Undo edit** remains available in Activity after closing a reversible edit. | Change the memo and description in separate tabs. Verify each saved value, then change who can see the account. An earlier Undo must not restore private text. |
| Find a recorded purchase | The selected account explains the balance effect before Record. A receipt attachment returns to the exact saved entry even when Activity filters exclude it. | Record an expense from a filtered view. Open the receipt, return to Activity, correct the purchase and check that one confirmation and the right balance action remain. |
| Keep a draft | **Keep editing** returns to a changed goal. If a transaction check fails, retry the read to recover the editor. | Try Cancel, Escape and Android Back. Change the saved transaction elsewhere. Check the draft stays available and Save waits for a new review. |
| Check a contribution | A receipt can belong to another tab. Review it and choose **Done**, then **Check contribution status** for the pending entry. If the goal changed, review the updated balance and amount before saving. | Submit equal amounts in two tabs. Drop the first request and save the second. Verify the pending amount survives. Repeat with a lost reply and a receipt already reviewed elsewhere. |
| Get help before setup | Help separates finding a credit score from getting a free U.S. credit report. The cancellation and negotiation guides offer downloadable requests and an optional **Personal check-in** calendar file without a saved bill. | Check the official links, directory, and templates signed out and from Bills. Confirm that opening Help sends no report or provider request. Review a future date, then explicitly download or share one generic all-day event with no bill details or alarm. Interrupt preparation with a route, foreground, session, or lock change. [Guide follow-up](ASSISTED_BILLS.md#choose-a-calendar-follow-up) |
| Start without a bank | Manual account and statement import options stay above the optional bank action if Plaid cannot open. | At 320 pixels wide, verify that each choice remains visible and opens its own form. If the connection may have been saved, review it first. |
| Check a delayed purchase | After 15 seconds without a reply, **Retry recording** reuses the original details. **Close** leaves a check in Activity when recovery was enabled. | Hold a successful response. Retry, release the first response and reload. Verify a single expense. |
| Avoid a duplicate deposit | A synced goal checks for the same amount in the last 24 hours. Review the recorded time. Choose **Cancel** or explicitly record another deposit. | Acknowledge a receipt elsewhere while the first tab waits. Reload that tab. Enter and Cancel must leave one entry. Deliberately recording a second deposit should produce exactly two. |
| Stop a slow sign-in | Choose **Cancel sign-in** during a password request, **Cancel and sign out** during a slow security check, or **Switch account** while waiting for account access or session renewal. | Hold each response in turn. Cancel and sign in to a different household before releasing it. Block browser storage and verify the retry. Continuing sign-in should require a fresh security check. |
| Leave a locked phone | On the native lock screen, choose **Switch account** or **Sign out** without revealing the account. | Start a biometric prompt, cancel the exit, then switch. A delayed unlock must leave the previous workspace covered. |
| Record and correct balances | In Overview, choose **Update today’s balance** and pick an eligible manual account. Record the existing amount or change it. After setup, use **Update balance**. | Record two accounts separately. Check the total after each step. Correct one amount, reload and verify one observation per account and date. |
| Find the first expense | From filtered Activity, choose **Add manual account**, **Record activity** and **Done**. **View transaction** opens the saved purchase even when the current filter excludes it. | Start in Money in. Record an expense and confirm the filter stays selected. Change users and check that the search and confirmation are gone. |
| Check a manual balance after recording activity | The receipt explains that manual balances are separate. **Review balance** opens the selected cash or card account for review. | Give two accounts the same name. Verify the account in the editor. Close it without saving and check that recording a purchase left both balances alone. |
| Fix one part of a split | From an allocation, choose **Open split editor**. **Remove original transaction** applies to all parts. | Open a part from a category search. Go Back with a draft, then change the split in a second view. Check that the outdated draft cannot overwrite the change. |
| Read the exact charge | Activity can put a long amount on its own line. Each row’s accessible name includes the date. | At 320 pixels and at enlarged text sizes, check the sign, currency and cents. Compare two otherwise identical monthly charges. |
| Get a removed account back | With no accounts left, open **Review removed accounts** above setup. In Accounts, review the counts and choose **Restore privately**. | Try Escape, then restore. Delay the account list. The confirmation should stay visible until the account can be opened. Check the audience and history after reload. |
| Check a transfer before recording | Choose the source and destination, switch to Expense and return to Transfer. | Use a different purchase account in the same currency. Verify both original selections before recording. Check the two signed entries and confirm the purchase account stayed untouched. |
| Check the next 30 days | Sample Bills lists every charge in the total, grouped by month. On a phone, **View calendar** filters the list and **Show 30 days** brings it back. | Mark July rent paid. Confirm that the July subtotal and 30-day total fall by the rent amount and June stays unchanged. Clear the mark and verify both totals recover. |
| Try the sample | Cash flow shows spending after refunds by category. **Review unplanned purchase** opens the same charge from Budget and Cash flow. Returning to the sample Overview keeps sample edits. | Check Back and exit on a short phone. Categorize a charge, then reopen it and choose **Restore original category**. Check that total spending, other edits and paid bills stay the same. |
| Check a private PDF | Open **Receipts** to preview a saved PDF. On web, change pages, zoom or choose **Show text** when available. Downloading or sharing is a separate action. | Change accounts during loading. Check Back, a failed page retry and a scanned receipt without text. |
| Return on a new phone | **Used Google on the web?** lets an existing reader set a Mintea password in an email-only build. **Resend confirmation** is available from sign-in. | Use the same verified email and check the household ID after sign-in. Open an older link, then the latest one. |
| Review the first week | Before adding an account or tracking a bill, find **Weekly review** in Overview search or under **More → Money**. A named bill in Cash flow opens the matching due date. **Open Family** helps when nobody can share a goal yet. | Change a due date from a second session. Check the message and return path. Leave a goal draft open when a reader leaves. |
| Reconcile a card | Compare the amount owed with posted activity. Confirm an unchanged manual balance for today. | Check a payment, refund and credit. A comparison must never change the saved balance. |
| Remove a recorded transfer | **Actions → Remove transfer** names both accounts before permanent removal. **View other entry** opens the paired side. | Cancel, retry a lost response and check removal against a simultaneous bill edit. [Review rules](roadmap/P1-smart-transactions.md#remove-a-recorded-transfer) |
| Recover a saved sign-in | Retry the connection or choose **Forget this sign-in** from the locked screen. After a failed account-access check, **Switch account** and **Sign out** stay available during Retry while financial details are hidden. | Interrupt a refresh, try the exit and cancel, then release the old response. Reload and check that only the current household appears. |
| Protect a lost device | On a trusted device, choose **Settings → Access → Sign out other devices**. Other sessions lose renewal and may retain access until expiry. | Verify that the other login cannot renew. This login, tabs sharing it and unrelated accounts should still work. |
| Find a task | Use Search on Overview, in the desktop sidebar or in Settings. The sign-out result opens the controls for review. | Search for “log out of this phone” at 320 pixels with the keyboard open. Reach the result by arrow keys and verify that Cancel returns focus to the opener. |
| Find the first bill or savings goal | Search for “track a bill”, “add a subscription” or “create a savings goal”. Each opens its own setup path. | Open the subscription shortcut during a bill edit. Finish or cancel that draft and verify the new form starts as a subscription. |
| Find a missing account | An empty filtered list explains when **Hidden** or **Show zero balances** will reveal a saved account. | Hide the only account. Repeat with a zero opening balance and both filters. Verify the balance was never removed. |
| Check the balance chart | A partial balance shows the available account coverage beside the figure. Recent activity groups a verified transfer under one heading with separate **From** and **To** links. | Use two currencies and incomplete balance history. Open each side of a transfer and verify a single unmatched entry stays visible. |
| Customize Overview | Choose **Edit overview**. Hide a card or restore it under **Hidden cards**. The layout belongs to this account on this device. | Reopen the editor after saving, check the order, turn privacy on and switch users. |
| Resume a task | Web sign-in can return to a blank account, transaction or import form, the requested budget month or the review queue. | Reload the same sign-in page, try a different tab, then cancel, switch accounts or use a reset link. No record identifiers or drafts should cross sessions. |
| Start with a budget | Overview shows the current budget before the first account exists. **Skip for now** hides account setup until reopened or the view remounts. | Set the first limit, revisit Overview, add a manual account and check the first purchase against the plan. |
| Check a sign-in email | **Settings → Access → Sign-in email** shows the current address. Builds with verified two-inbox confirmation can offer an address change for eligible email accounts. | Verify both link orders, sign-in with the new address, unchanged household, MFA and a switch during a pending request. Hosted activation remains gated. |
| Get back in | A signed-in reader can choose password settings or switch accounts when a link no longer applies. An expired signup link offers a fresh confirmation email. Email users can request a reset from **Password and sign-in** or the sign-in screen. Native social providers are opt-in build choices. | Open an older link after requesting a new one. Open the latest link twice. Check the requesting device, MFA, an account change and a lost connection. |
| Choose a bank connection | Accounts, Settings and disconnect review distinguish repeated institution names. Owners see unique phone endings where available. Other matches have numbered labels. Search finds visible accounts across currencies without changing the net-worth currency. | Try two connections at one institution, matching account masks and a second reader. Verify the selected connection before removing it. |
| Check a saved entry | Use **Record activity** in the account. Confirm the signed amount, date and account on a direct save. Activity links to the saved entry and eligible balances. **View moved transaction** opens the entry even when the original account filter excludes it. | Use two accounts with the same name. Try a transfer, a refund and a session change during a save. |
| Find a first purchase | After recording the first purchase from an empty Review queue, choose **View Activity** to see it. | Open Review from Search, create a manual account and record one expense. After Done, find it in Activity and verify it was saved once. |
| Review an invitation | Existing members can review access. Owners can revoke a pending invitation. Joining and issuing new invitations stay paused. | Check an old invitation after account switching, a lost reply and password recovery. Verify no new member or reader is added. |
| Find a purchase from anywhere | Open **Search**. Type a merchant or amount and choose **Search transactions**. Enter opens the highlighted option. | Delay access by more than five seconds. The original search should arrive once and stay out of the address bar. Repeat after switching users. |
| Check a transaction edit | Choose **Check saved transaction** after a lost response. **View updated transaction** opens a corrected entry that left the current filter. | Drop a request before the server receives it, then drop a response after a save. Verify that checking never sends a second edit. |
| Find a balance on a phone | Search appears directly above account groups. Credit center and card usage follow the balances. | At 320 × 530, check that the whole first row responds to taps with and without a card. |
| Choose a Budget category | Search or Return moves focus into the filtered results. Activate a result separately. | Filter, move with arrows, change the selection and cancel without saving. |
| Follow a due reminder | Open the alert to reach the scheduled charge in Bills while the inbox refreshes. | Move one of two same-day bills, change its next price and settle the previous occurrence. Check the date, amount, focus and return to Alerts. |
| Check an interrupted category change | **Check update** survives a new Activity filter in the same session. A confirmed batch can offer **Undo**. | Switch to a saved search after losing the save response. Check the original request. Change a row from a second session and confirm that Undo does not overwrite it. |
| Find an amount | Choose **Find exact amount** after typing a value in Transactions. Include a sign for money in or out. Paste `−CA$24.83` to match a CAD expense. | Compare equal amounts in two currencies, save the filter and try it from an older client. Verify the account, the original receipt and its totals in Reports. |
| Record money once | Add an account manually, choose a CSV or start a bank connection. Activity carries a single eligible account into a new transaction. Both forms guard against unconfirmed saves. | Lose a confirmation, retry the original save and verify a single account or transaction. |
| Restore a bank value | Under **Bank import**, compare and restore one verified date or amount on an eligible edited purchase. The other edits stay in place. | Update the bank value between review and confirmation. Reject the stale review and require a fresh decision. [Scope](roadmap/P1-smart-transactions.md#reviewing-bank-values) |
| Record a refund | Use **Refund** for a new return or **Categorize as refund** on eligible posted money in. Choose the original expense category and check the preview. | Compare income, spending and net cash before and after the correction. Try Undo and verify a new credit against the same category. |
| Explain a deposit | **Review uncategorized inflows** opens the posted credits in the displayed income figure. The category preview explains how a return changes spending. | Check a refund in Overview, Reports and a recent-income estimate. Repeat with a transfer and a budget-excluded category. |
| Split a purchase | Type or paste prices, check the items and assign categories. | Verify the parts match the total in Activity and Reports. A stale attachment link must not start an upload. |
| Review a saved receipt | The owner can open, download or remove a saved file. [Scanning is paused](RECEIPT_LAUNCH_PRIVACY.md). | Verify access after a reader change and removal after an interrupted reply. Check that neither new nor saved pictures start recognition. |
| Recover an interrupted goal edit | **Check goal status** verifies a private save or removal. **Check later** keeps a new goal’s request for the same session. | Lose the reply after saving. Confirm one goal. Switch households before saving an edit and verify the new household is unchanged. |
| Change recurring savings | Review the oldest due contribution before changing the plan. Stopping the plan preserves the history. | Try changing the amount just after midnight. Record one due date, skip the next and verify one addition. |
| Resume a paused savings goal | Choose **Update balance** on an eligible manual account. Confirm an unchanged amount or edit it. **Manage account link** changes the source. | Test two same-day observations and another reader. Verify one observation for the date and no new transaction. |
| Track a private request | **Review bill requests** finds owner-only follow-ups behind closed cases. **Show all requests** restores history and both templates. Repeated requests show the time when other labels match. | Place an offer behind 20 closed cases. Check privacy with a second member. Close the request without a provider outcome and confirm the bill stays scheduled. |
| Verify the first charge after a rate change | [Track a confirmed rate](roadmap/P4-recurring-bills.md#track-a-confirmed-rate) separately from the schedule. Review the first posted debit, open it from its month and optionally use the reviewed price to compare another offer. | Retry an interrupted save. Verify one payment, the unchanged schedule and the keyboard return path. Edit the debit, add a duplicate or reclassify it as a transfer and verify that unsupported savings disappear. |
| Compare a quote | **Compare prices** uses a shared first year. Check whether later charges fall on the same day or at month-end. Confirm what you still owe before a delayed offer starts. **Prepare to negotiate** uses those costs in its price target. | Verify that keeping two equal monthly prices produces no savings. Check a waiver, unknown costs, a moved charge and the next regular date. Verify keyboard and screen reader access, and confirm provider guidance separately. |
| Plan the last payment | **Review final charge** opens a one-time bill after recording a [cancellation](roadmap/P4-recurring-bills.md#record-a-cancellation). | End a subscription on January 15 and save one last payment due January 20. Check the forecast, Back, an unconfirmed earlier bill save and a household change. |
| Review a subscription charge | **Bills → Subscriptions → Review** can show separate posted debits after cancellation and a possible charge above twice the scheduled price. Both open the original transaction for review. | Check two eligible equal debits on one canceled date, a debit claimed elsewhere, and a debit above twice the active price. Repeat with incomplete history and another reader. [Review rules](roadmap/P4-recurring-bills.md#review-an-unusually-high-charge) |
| Correct a savings entry | In **Goal activity**, review the latest eligible private contribution and resulting balance before choosing Undo. The history retains the correction. | Cancel, lose a reply, change the goal from a second device and switch users in a second tab. Verify the amount changes at most once and only for its owner. |
| Plan recurring savings | Search for **Plan recurring savings** for contribution and receipt guidance. **Test savings transfers** opens information for eligible enrolled workspaces. | Verify setup and transfer history on rebuilt clients, including the fallback to the recurring savings guide. Confirm external Sandbox separately. |
| Check an interrupted save | **Check recording** verifies the original request. Only **Retry recording** in the open form resends the same details. [Recovery rules](roadmap/P1-smart-transactions.md#check-an-interrupted-save) | Lose the response after a commit. Confirm one purchase after reload. A second login for the same owner must not see the first login’s confirmation. |
| Finish a budget copied early | After month-end, open **Budget → Options → Review last month’s limits → Review carry on existing limits**. Choose the limits to adjust and confirm. | Check a $100 base with $40 remaining. Repeat the review, change a source purchase and interrupt a save. The base and other categories should stay intact. |
| Follow an overdue bill | Open the overdue payment from the daily forecast in Plan. Choose **Back to Cash flow** to return to that forecast. | Open the bill from both Upcoming and the daily forecast. Check the return destination and keyboard focus for each. |
| Match a posted bill payment | In [Bills](roadmap/P4-recurring-bills.md#confirm-a-posted-payment), review an exact debit for a private due date. A detected renewal requires a single eligible debit. **Remove match** reopens that date and remembers the rejected payment. | Distinguish equal charges in the manual chooser. Post a second exact debit during a detected renewal review and verify the stale confirmation fails. Confirm and remove an eligible match. Check Activity, the balance, forecast, reminder and a second household. |
| Undo a bill status | **Review payment** opens the matching day with the payment expanded. Undo and return to Upcoming. | Mark paid and skip a one-time bill. Check that Undo restores it to the chosen window without adding a transaction. |
| Find and fix a mistake | Search managed bills across lists. Reveal a newly created category group. Move eligible purchases between private manual accounts. Recover the most recent eligible removal in Activity for up to ten minutes, even after closing the confirmation. The review distinguishes accounts with matching names. | Check a different bill list, a filtered category tree and an ineligible shared transaction. Confirm totals after Undo. |
| Divide a purchase | Switch between amounts and percentages. When a draft is unfinished or rounding would change a cent, review the parts before saving. | Try an incomplete split, a negative offset and a large purchase. Confirm the saved parts still add up to the exact total. |
| Export dated balances | **Balance history** exports all snapshots for one account with exact cents. Unknown currencies stay blank. One database snapshot checks the final file. | Change a value without adding a row. Verify that the old CSV is blocked. Close during verification and check that no file appears. Try again with an amount owed and an overpayment. Verify signs and household privacy. |
| Take data with you | CSV rechecks the prepared rows, their labels and their tag assignments. The archive also checks for new Family attributions on included transactions. | Select each of two matching account names. Change a tag or a Family attribution after preview and verify that the stale file cannot be saved. |
| Manage phone reminders | In-app Alerts stay available. Existing users can remove a registered device while [push is paused](NATIVE_PUSH_LAUNCH_HOLD.md). | Check removal after a lost reply. Verify no new permission prompt, registration, dispatch or receipt check. |

## What works in the development branch

If bank setup or repair is unavailable, choose **Import statements**.
Starting from an eligible bank or credit card account suggests that account.
Starting from Bank connections leaves the choice open. The new
[institution comparison](INSTITUTION_COVERAGE.md) checks which account
types a second provider could reach using approved catalog samples. Plaid
remains the only automatic feed. The [Mastercard Sandbox check](roadmap/P8-connectivity.md#mastercard-open-finance-us)
verified a mock checking account and posted credits. Verify debits, page
boundaries and real account coverage before offering a provider choice.
Keep Teller testing separate until developer access is verified.

[Sign-in tests](PRODUCT_REVIEW.md#december-26-browser-and-sign-in-checks)
cover a locked device, a replaced login and a browser reload during a
deletion request. A restored deletion request opens the review page.
The user still has to confirm deletion.

The [assisted bills report](ASSISTED_BILLS.md#operator-readiness-review)
checks active staff, provider procedures and expiring consent against
authorized operator records. Keep intake closed until the service has
verified coverage and a working handoff.

**First production upgrade.** A merge runs the database checks. The existing
site and original database stay in place until the owner starts the
[upgrade](RELEASE.md#start-the-initial-upgrade) after a verified restore.
The free hosted project currently has no scheduled recovery copy. If an
interrupted deployment leaves the backend without a published revision,
the owner reviews recovery again before starting a retry. Confirm that
Vercel can publish the chosen Git revision before taking the database
through the upgrade. [Release checks](PRODUCT_REVIEW.md#december-26-release-and-recovery-checks)

**Public sign-up and recovery.** The hosted project still uses the restricted
sender. Incoming support forwarding works separately. Verify the sending
domain, [custom SMTP and account templates](../README.md#transactional-email),
then test sign-up, reset, address changes and support replies outside the
project team. The client now points to Help when the sender rejects delivery.

**Bank exports with a statement heading.** When a bank puts its statement
details before the column names, review the proposed header line before
choosing the source and destination. Mintea keeps the original file line
numbers. [Supported files](roadmap/P8-connectivity.md#multi-account-statement-import)

**Avoid counting a deposit twice.** A scheduled contribution now checks
the previous 24 hours for a matching amount. Review the time and choose
**Skip this due date** if you already tracked the deposit. If the amount
represents a second deposit, record it separately. This updates goal
progress without moving money. To fix a mistaken recording, open
**Goal activity → Undo planned contribution**. Check the new balance
before confirming. The planned date stays resolved and the next due
date stays the same. [Contribution review](roadmap/P5-goals.md)

**Consent and recovery.** Test savings setup requires distinct checking
account names. After an unconfirmed SimpleFIN setup, check the provider and
revoke any access from the failed attempt. Enabled builds ask you to confirm
that step before entering another token. [SimpleFIN recovery](roadmap/P8-connectivity.md#preview-through-simplefin-bridge)

Signed-out Help now links directly to the three U.S. bureaus for disputes,
freezes and fraud alerts. A simulator review cannot authorize a verification
text when the credit test provider changes. In-app bureau pulls remain
restricted to fictional tests. [Credit center](CREDIT_CENTER.md)

**Check the last bill after cancellation.** A detected monthly payment that
doesn’t renew stays available for 14 days as **Renewal unconfirmed**. Open
**Find cancellation steps** to identify the biller, check the last payment
or prepare a request. A final charge linked to a recorded cancellation
stays a one-time bill even when edited elsewhere. [Bills and subscriptions](roadmap/P4-recurring-bills.md#record-a-cancellation)

**Keep service permissions current.** [Concierge requests](ASSISTED_BILLS.md)
require current provider approval and separate owner consent. Removing
a goal waits for outstanding [Dwolla Sandbox return checks](AUTOMATED_SAVINGS.md).
Both services remain restricted to workspaces with explicit access.

**Start with your first statement.** An approved SimpleFIN subscriber can
preview a source before creating its manual bank or credit card account. Confirm the currency
and who can see the account before importing. A CSV with a pending or
currency warning above a recognizable header requires a fresh export.
[Statement import](roadmap/P8-connectivity.md#review-a-bank-statement)

**Keep bank imports unique.** A [SimpleFIN review](roadmap/P8-connectivity.md#preview-through-simplefin-bridge)
can approve new transactions for up to two hours. A [service pause](SIMPLEFIN_ACTIVITY.md)
expires unsaved reviews. Private receipts prevent
a second import of a saved posting, including after an edit or deletion.
If the bank changes the date, amount, currency or displayed description,
compare the change with Activity before correcting the saved transaction.
Older imports without receipts still rely on transaction matching.
If your preview closes during a save, choose **Check import receipt**
in the open Import screen. The original session can check the count
without contacting the bank. If the result is unclear, check Activity
before importing again.
The [Teller rehearsal](roadmap/P8-connectivity.md) now separates preview,
confirmation and read-only recovery. It uses fictional responses.

Check the [current release counts](RELEASE.md) for a fresh installation or
an upgrade from the Family preview. In an earlier rehearsal, a local database restored an encrypted
22-record Family fixture and upgraded it to 272 records. The local checks
passed 35 ledger and six account-deletion scenarios. Both preview and
replay withheld SimpleFIN details after the test session expired under lock. The previous PostgreSQL
17.12 rehearsal reached 262 records. It preserved balances, transactions, property
details, household membership and Family history. The earlier 258-migration
rehearsal passed 25 schema checks, 29 ledger checks and 61 local API scenarios.
In WebKit, retrying a lost upload reply reused its original request. A
confirmed removal required a fresh request. Both paths saved exactly one
receipt per purchase. Credit bureau scores, additional automatic bank feeds,
live transfers and staffed bill services still need provider approval or an
operating team. [Release verification](RELEASE.md#rehearsal-and-verification)

At `663448b1`, the populated database reached `20261226013500` after
257 migrations. All 61 local API scenarios and 29 ledger checks passed.
The same account at an institution can appear in both a test connection
and a live connection. Mintea now excludes those pairs from suggestions
and rejects a merge even if the environment changed after review.
[Upgrade evidence](PRODUCT_REVIEW.md#current-release-candidate)

In the December 26 development build, **Try the demo** is visible at
667 × 375 with double text size. The Overview balance has a date, and
**Activity** and **Weekly review** have separate actions. Search for
“get my free credit score” to find score sources or “review my credit
report” for the official report guide. **Credit center** holds the
scores and review dates you entered.

A confirmed cancellation can still need a separate schedule update.
After a lost response, **Check cancellation status** reads the saved
date without repeating the write. For a negotiated offer, compare the
current schedule with the accepted terms and check the first charge
date separately. These flows were tested with fictional data.
[Browser and sign-in checks](PRODUCT_REVIEW.md#december-26-browser-and-sign-in-checks)

The December 25 [combined upgrade](PRODUCT_REVIEW.md#current-release-candidate)
at `594b6e55` reached `20261225213500` after 251 migrations. All 61 API
scenarios and 25 ledger checks passed. In Los Angeles and Kiritimati,
the provider confirmation kept the owner’s chosen date. Recovering a lost
reply returned the same receipt and left the recurring schedule unchanged.
In WebKit, Activity found accented text in both Unicode forms. A saved
search matched the exact punctuation after reopening and stayed within
the reader’s access. Owners can recover an interrupted concierge request
and review the provider if coverage changes. Test savings
schedules reject approvals that expire while waiting. Credit, bill assistance
and savings used simulated providers. Live services, store distribution and
production rollout remain open.

WebKit at `d5f3ddea` checked the one-row phone controls, the Bills shortcut,
interrupted purchase moves, SimpleFIN review and subscription matches.
The first differing-price renewal check timed out waiting for the posted
spending control. A fresh run completed the confirmation and removal.
[Current verification](PRODUCT_REVIEW.md#current-release-candidate)

### Earlier local checks

The December 25 local upgrade at `49751662` reached contract
`20261225164000` after 244 migrations. All 61 API scenarios and 17 ledger
checks passed. WebKit confirmed one detected subscription renewal in its
posting month and removed the match without changing the ledger or
provider state. [Verification log](PRODUCT_REVIEW.md#current-release-candidate)

The December 25 local upgrade at `d986bac6` reached contract
`20261225161000` after 243 migrations. The fixture kept seven accounts,
303 transactions and 2,708 balance observations. All 61 API scenarios
passed. The release gate rejected 58 changes to balance coverage,
44 to purchase move recovery and 26 to the statement contract. Separate simulations exercised
credit, bills and savings.
An earlier check at `74314a17` also verified 15 authenticated bank callbacks.

The [custom site](https://mintea-ai.app/) serves the earlier production
project. The hosted release check still fails on the database contract,
worker versions and public page metadata. Verify the worker drain and
deployment, authentication returns, public pages and signed store builds
before release. Physical testing is deferred.
[Verification log](PRODUCT_REVIEW.md#current-release-candidate)

| Area | Implemented locally | Remaining work |
|---|---|---|
| [P0 · Data trust](roadmap/P0-data-trust.md) | Connection health, dated card usage by currency, owner-edited manual limits, statement checks and protected account drafts, per-date CSV corrections, reviewed removal and 30-day private recovery for eligible manual accounts, read-only manual-to-linked account comparison, reviewed linked-account merges with optional currency recovery for matching balances, property consent, guarded deletion, optional authenticator verification, CSV and a reviewed version 2 archive | Verify comparison on configured clients. Rehearse provider failures, archive upgrades, recovery after lost factors and merge undo |
| [P1 · Transactions](roadmap/P1-smart-transactions.md) | Keyboard merchant selection, account-scoped and private saved searches, same-day recorded-time order for purchases and splits, separate posted and pending totals, purchase checks with linked evidence, single-field bank restores, reviewed edits and Undo, reversible bulk categorization with a read-only update check, existing private receipt galleries and manual splits. Uploads and scans are paused. | Verify older clients, receipt removal and bulk Undo focus. Treat recognition as a separate [release decision](RECEIPT_LAUNCH_PRIVACY.md). [Bulk categorization](roadmap/P1-smart-transactions.md#change-categories-for-selected-transactions) · [Android receipts](ANDROID_RECEIPTS.md) |
| [P2 · Reports](roadmap/P2-reports.md) | Cash flow with paired period comparisons, linked posted evidence and bank corrections applied to the original income or expense, day and week calendar, linked trend selection and numbered Sankey drilldowns, private and Family views, Ask Mintea questions about cash movements, changes by category or merchant, purchase counts and days with no recorded purchases that exclude automatic split corrections, personal report images that hide exact amounts by default, and tagged business or rental statements with CSV | Hosted saved-view recovery and withdrawal checks, more supported questions and bookkeeper review of statement exports |
| [P3 · Budget](roadmap/P3-budgeting.md) | First-limit guidance, USD fixed and flexible limits, current-month purchase previews that open the daily cash forecast, an upcoming target calendar, exact deadlines and private funding checks, weekly pacing, cap reviews, carry on new and existing limits, exclusions, history resets, private tag caps, a savings preview, a daily allowance compared with the current plan before spending, a refill calculator and opt-in reminders for funding and due dates | Test reminders across time zones. A personal refill calculation is temporary |
| [P4 · Bills](roadmap/P4-recurring-bills.md) | Agendas with a preview count and separate currency totals, calendar and reviewed private payment matches for manual bills and unambiguous detected renewals, monthly posted subscription spending, renewal and duplicate checks, an optional final one-time bill that reopens from the cancellation, read-only review of post-cancellation and unusually high charges, first-year cost comparisons with separate charge dates, opt-in Family schedules, cancellation and negotiation guides with a generic calendar follow-up, and private request history | Verify posted history with changed prices, removed matches, and canceled renewals on the release environment. Check browser download, native sharing, and manual calendar import. Verify scheduled reminders on staging separately. Advisory concierge starts disabled pending provider and operator approval. [Assisted bills](ASSISTED_BILLS.md) |
| [P5 · Goals](roadmap/P5-goals.md) | Private or shared goals, linked balances, deadline pacing, interrupted save recovery, due-date checks, contribution receipts and reviewed Undo of the latest eligible private manual or planned contribution, private transfer receipts and debt strategy comparisons. Test-only automated schedules use synthetic accounts. Dwolla Sandbox verified a fictional customer | Obtain Open Banking and balance access, verify two synthetic funding sources and test the transfer lifecycle. Reconcile linked savings across institutions and obtain live transfer approval. [Automated savings](AUTOMATED_SAVINGS.md) |
| [P6 · Households](roadmap/P6-family-accounts.md) | Existing member roles, invitation revocation, shared summaries, withdrawable reports, named readers for eligible bills, participant-only goals, assignments, attribution, reviewed readers on account creation, owner-only visibility history, private recovery of removed accounts and a two-step exit for eligible non-owners without dependent data | Keep invitations, joining and audience expansion paused. Check revocation and exit with older clients. Review account moves and the history of shared changes separately. |
| [P7 · Investments](roadmap/P7-investments.md) | Manual positions, reviewed CSV, cross-account overlap and allocation comparisons, private open purchase lots, statement sales with reviewed lot reconciliation and gains where basis is known, private annual sales CSV, allocation, price and quantity changes, gains on positions with known basis, checked cash-flow history, Modified Dietz, time-weighted account returns with a manually entered benchmark, and a same-currency comparison of two accounts over common verified dates | Verify partial results and access changes. Verified quotes, fund contents, benchmark feeds and provider reconciliation |
| [P8 · Connectivity](roadmap/P8-connectivity.md) | Existing authorized Plaid updates and manual entry, first-run CSV import, partial balance warnings, reviewed Apple Card CSV, OFX, QFX, QBO and CAMT.053 files, paused SimpleFIN Bridge imports with prior posting receipts, opt-in category matching, masked account labels, a choice before sending flagged descriptions, protected drafts, validation of currency, split and transfer evidence, pending-match holds, late purchase, refund and card payment review with Undo, balance histories, resumable setup, paged sync, owner review of removed transfer entries, automatic recovery on eligible exact reposts and reviewed split corrections | Verify late postings and connection recovery in Plaid Sandbox. Keep live setup and repair paused. Validate SimpleFIN setup, preview, cooldown and revocation in a separate approved test. Use the [institution snapshot](INSTITUTION_RELIABILITY.md) and missing-bank feedback to evaluate another automatic aggregator |
| [P9 · Planning and usability](roadmap/P9-advanced-planning.md) | Linked sample decisions with Back and focus recovery, reduced-motion scrolling, web pages loaded on demand with per-page recovery, responsive navigation, sign-in return to requested pages, keyboard search and a skip link, Settings with private draft search and conflict review, a configurable Overview with a per-reader detail switch, first-day history guidance and dated changes by account, cash-flow bars and the 30-day bill total by currency, weekly review, purchase tests with a daily shortfall breakdown and alternative amounts and dates against a minimum cash balance, a before-payday low balance, manual pay dates, explicit forecast omissions and custom cash cushions, unlinked bills in Weekly review even without a matching account, five local scenarios, native shortcuts and launcher widgets | Inspect widget links and locked-app behavior on hardware and test with assistive technology |
| [P10 · Currency](roadmap/P10-multi-currency.md) | Optional current and recent net worth in 25 display currencies with source-history links and separate changes for original balances, exchange rates and newly represented accounts | Hosted rate imports, longer history, freshness monitoring and a household planning currency |
| [P11 · Notifications](roadmap/P11-notifications.md) | Private Alerts, Family access changes, weekly review, shared limits on four optional email topics, signed-out unsubscribe and provider feedback | Keep optional mail, standalone welcome and [push](NATIVE_PUSH_LAUNCH_HOLD.md) off. Verify each sender, schedule, real delivery, suppression, retention and consent separately. |
| [P14 · Pricing and profitability](roadmap/P14-pricing.md) | Free workflows, US pricing research, cost simulator, [checkout and bank limits](CONNECT_BILLING.md), opening and renewal funding checks | Commission the three channels, verify contracts, funding and adoption, then reconcile [actuals](PRICING_ACTUALS.md) before expansion |
| [P12 · Billing infrastructure](roadmap/P12-subscriptions.md) and [P13 · Billing screens](roadmap/P13-subscription-experience.md) | Charging remains off | Verify entitlement, renewal, restore, cancellation and free access after lapse before enabling purchases |
| [Credit center](CREDIT_CENTER.md) | Private manual scores with a date, bureau and model, report review dates, JSON export and links to official U.S. report, dispute, freeze and fraud resources. [Free card check-ins](CREDIT_CENTER.md#plan-card-check-ins) export a year of personal calendar events. Mintea sends no notifications or payments for them. New external test reports are paused. | Verify actual calendar import, sharing on signed iOS and Android builds, and external Sandbox recovery and cleanup when available. Live reports, supplied scores and ongoing monitoring require provider and operational approval. |

## Mobile progress

Local Release builds at `f643d794` passed cancellation, household
switching, sign-out and cold restarts on the iOS simulator and Android API 36
emulator. Eleven offline Android instrumentation tests passed, including
six for private PDF previews. The Android receipt retry used a local
storage metadata adapter and kept three prices in an unsaved split draft,
with one active receipt after a simulated HTTP 503.
[Mobile verification](IOS_ANDROID_PLAN.md#current-state)

At `89ac1b18`, the Android 16 emulator read three prices while the
test backend was unavailable. The first upload happened only after
**Save receipt**. Retrying a lost reply left one attachment. The
[iPhone simulator check](PRODUCT_REVIEW.md#current-release-candidate)
at `077856b5` also read the same three prices from a saved picture
without a new upload. The Play build checks now require camera and
autofocus hardware to be optional for people who use file import.

An earlier iPhone 17e simulator run checked local sign-in, reports and Apple
Vision with synthetic receipts. An earlier Android run read a saved
receipt, applied $0.83 in adjustments and saved two parts totaling $11.32.
At `1448b110`, iOS Photos and the Android file picker both led to the
same three prices in an unsaved split draft. On both platforms, retrying
an interrupted save left one attachment. Both local Release builds
passed switching households and restarting signed out. Physical devices
and store-signed builds still need checks.
[Android receipts](ANDROID_RECEIPTS.md)
The Android 16 emulator ran a locally signed ARM64 Release test build.
Its budget matched the selected category preview and overall sample total.
In the signed-in app, the balance and six-month gain matched the iPhone
results. Widget actions respected an unsaved draft, and Bills showed the
expected December payments after the user discarded it.
A packaged manifest check now guards media access and backup settings. Both
clients have the native welcome screen, demo, device lock, CSV picker,
share sheet, receipt photos and reports with local questions. Both generated
projects include shortcuts and a static home-screen widget. These actions
expose no balances. The iOS simulator build included the WidgetKit
extension. A signed iPhone 17 simulator build opened the same synthetic
ledger as Android and web. All three reported the same $5,678.64 monthly
cash flow and $325.48 in grocery purchases. Android and web both kept the
24 scheduled charges in the 12-month total after a duplicate alert was
dismissed. Opt-in push requires a configured build, device permission and
a verified session. The [mobile verification matrix](IOS_ANDROID_PLAN.md)
tracks launcher and lock transitions, remaining hardware checks and
distribution requirements.

## Next release decisions

1. **Verify the [everyday tasks](#everyday-tasks-come-first).** Repeat the access, correction and retry checks after each sign-in or navigation change.
2. **Prepare the hosted upgrade.** Confirm the recovery plan, follow the [release procedure](RELEASE.md) and recheck the [upgrade cases](#upgrade-checks). Verify the served schema and worker revision against the approved Git commit.
3. **Check the data services.** Apply the ordered migrations before publishing clients. Follow the [ECB procedure](roadmap/P10-multi-currency.md#p101--rate-source-and-release-procedure) for combined estimates. Verify the bank and chart functions. Keep push and both email schedules disabled until each passes its [delivery checks](RELEASE.md#delivery-settings). Exercise cleanup while sending is off.
4. **Validate the whole first week.** Repeat the browser checks with disposable test identities on an isolated deployment. Try the [sample household](../apps/mintea/app/preview.tsx). Start with a manual balance, import a statement, review a refund, set a monthly plan and check the next bill. Repeat with a shared account, then hide it from the other member.
5. **Verify service boundaries.** Rehearse sign-in, recovery, withdrawal and interrupted deletion on an isolated deployment. Check both public domains and repeat approved returning-user checks on the actual release. Confirm new Family invitations, welcome mail, optional sends, SimpleFIN imports, live credit reports, transfers and concierge intake stay unavailable.
6. **Finish native and store verification.** Test signed upgrades, sharing, local storage, accessibility, approved sign-in returns and access to existing receipts. On Android, change text size during statement review and after returning to the app. Require readable controls, preserved selections and no automatic request. [Check Android 8 sign-in and exports](IOS_ANDROID_PLAN.md#android-8-sign-in-and-exports) with and without WebView. Confirm a single eligible app never receives a file without a destination choice. Verify new uploads, scans and live bank repair remain paused. Check the public support, privacy and deletion URLs, publisher contact and store declarations. [Mobile plan](IOS_ANDROID_PLAN.md) · [Store builds](STORE_BUILDS.md) · [Submission checklist](STORE_SUBMISSION.md)
7. **Validate the weekly review.** Inspect both entries behind a possible duplicate charge or a purchase above the earlier high. Repeat with too little history, repeated amounts, shared accounts and unequal access.
8. **Check route recovery.** Interrupt a page download and keep a draft open on a different tab. Confirm the other tab still works before reloading. Verify the signed-out homepage, preview, sign-in and private deep links after upgrading a cached deployment.
9. **Check the assumptions behind comparisons.** Try a cost before and after payday with the same cash minimum. Compare two time-weighted returns over the same dates and currency. Verify that missing or changed evidence clears an earlier result.
10. **Fund free access and validate the proposed price.** Apply the [economic release checks](roadmap/P14-pricing.md#release-criteria). Keep any provider operation without a verified budget closed. Check the free workflows with no subscription and after cancellation.

## Upgrade checks

| Existing records | What to confirm before release |
|---|---|
| Family preview | Verify the [three historical versions](RELEASE.md#family-preview-history), function signatures, permissions, triggers, policies and archive keys before maintenance. Check the private archive and test owner-only writes. A second Family member must retain read access to a shared balance. |
| Partly upgraded database | Repeat the legacy write-guard checks at `20261221046000`, `20261221046400` and `20261221047000`. Keep publication blocked through partial upgrades, including `20261221057000`. Verify the [current contract](RELEASE.md), [receipt upload retries](ANDROID_RECEIPTS.md), [service consent checks](ASSISTED_BILLS.md#concierge-procedure), [Activity paging](roadmap/P1-smart-transactions.md#find-a-purchase), [private bill payment evidence](roadmap/P4-recurring-bills.md#confirm-a-posted-payment), [reviewed transaction edits](roadmap/P1-smart-transactions.md), [contribution receipts and corrections](roadmap/P5-goals.md), reviewed descriptions and bulk category recovery, [currency search permissions](RELEASE.md#rehearsal-and-verification), transfer and deletion permissions, carry, private balance observations and restoration, manual confirmations, the bill evidence guard and the matching worker revision before publishing. |
| Incomplete bank balances | Run a paid refresh with a valid zero, a missing amount, a currency mismatch and an omitted account. Check one new observation and the original count on replay. Refresh during the cooldown, then after it. [Balance checks](RELEASE.md#partial-balance-refreshes) |
| Interrupted bank authorization | Rehearse the four-worker drain on a published installation before the fence. Check the full eleven-worker drain on an unpublished retry on either side of the fence. Confirm that legacy receipts are held and that a stale scope, expired review or retired Item blocks attachment. Drop a successful finish reply and check the saved connection before refreshing. [Release checks](RELEASE.md#saved-bank-authorization-checks) |
| Statement and credit upgrade | Verify the owner, type, currency and sharing scope on each reviewed statement confirmation. Drop a successful reply and check the same request. Try requesting a SimpleFIN preview from another member’s session. Add, edit and clear one bureau review date while keeping the other bureaus intact. Try a stale date edit and a second household member. [Statement review](roadmap/P8-connectivity.md#review-a-bank-statement) · [Credit center](CREDIT_CENTER.md) |
| Service records and deletion | Check that unresolved credit cleanup or a pending test transfer blocks deletion before bank and receipt cleanup. Retry after resolution. Change a household member or replace an account without changing the count. Require another review before unlinking a bank. Verify that another reader’s manual subscription survives with matching paused. [Credit center](CREDIT_CENTER.md) · [Assisted bills](ASSISTED_BILLS.md) · [Automated savings](AUTOMATED_SAVINGS.md) |
| Matched bank transfers | With [transfer removal review](../supabase/migrations/20261221057000_review_removed_bank_transfers.sql), remove one side of a matched $12 transfer. Confirm that only the owner can approve, withdraw and retry. An unchanged repost should restore the match and zero both totals. A $13 repost should remain separate for review. |
| Split payments | Divide a posted $140 payment into $85 and $55. Check that Weekly review, the calendar and Before payday still count it as paid. Reject and restore the match, then remove the split. |
| Overlapping bank balances | With the [reviewed merge](../supabase/migrations/20261221055000_review_verified_merge_balances.sql), verify that only approved matching dates gain a missing currency. Change a date before submitting. A fresh preview must require a new choice and leave the conflict unchanged. |
| Corrected bank splits | After the [budget alert update](../supabase/migrations/20261221056000_reconcile_budget_split_adjustments.sql), reduce a $10 split purchase to $9. Confirm that spending falls by $1 and no income alert appears. Reduce a deposit and verify that forecast spending stays unchanged. |
| Removing a kept account | With the [updated removal review](../supabase/migrations/20261221054000_review_balance_currency_before_removal.sql), preview removal in one tab. In a second tab, correct only the currency of a saved balance. The first tab must require a new review. Repeating the same correction must keep the new review valid. |
| Kept bank accounts | Apply the [balance history correction](../supabase/migrations/20261221053000_review_balance_history_currency.sql). Check matching amounts with an unknown or conflicting currency. Confirm one date, retry and compare the chart. Edit the other date on a second device and verify the older review cannot overwrite it. |
| Statement privacy | Use a synthetic statement with a card suffix, a debit column and a possible full card number in the bank description. The suffix must never become a credit. Confirm that the flagged row stays out of Preview, Import and Check. Skip the row or correct the file. **Keep full text** must never bypass the [payment card check](STATEMENT_TEXT.md). Switch accounts and verify a fresh decision is required. |
| International CSV files | Open an invalid UTF-8 file, then choose a corrected export. Check the two readings of `12,375`, the result of a decimal-comma purchase and the explanation for an ambiguous century. Replacing a holdings file requires another account choice when several accounts are eligible. |
| Manual card limits | With `20261221049000`, change just a limit and confirm the balance history is unchanged. Check stale writes, a non-owner edit, clearing a limit and returning to the same currency. |
| Moving a ledger | Apply [reviewed categories](../supabase/migrations/20261221051000_review_csv_import_categories.sql) and [active household checks](../supabase/migrations/20261221052000_scope_csv_imports_to_active_household.sql). Change a category or switch households after previewing. Neither stale review may post. Repeat a valid confirmation twice and check for one copy, including refunds and review flags. |
| Removed accounts | With `20261221050000`, check a removed Family card as its owner and as a previous reader. The live API returns no account or snapshot. Restore as the owner and confirm the original limit and balance return privately. |
| Family calendars | After `20261221048000`, compare opening and closing balances on household days 89 and 0. Repeat with a member who joined from a time zone on the other side of the date line. Reject day 90 and tomorrow. |
| Older clients | Apply `20261221045100` through `20261221046200` in sequence. Retry unreviewed writes from a cached tab against a newer account name, privacy choice, budget, invite, rule, split, disconnect and removal. Reopen the latest review before saving. |
| Subscription history | With `20261221046300`, accept a new price after two payments at the old price. Verify that the older dates remain settled, then change one earlier payment and check for a new review. |
| New Family accounts | With `20261221046400`, add and remove a Family member between review and creation. Check that the new account or property cannot be shared from that older review. Repeat an accepted save and verify a single account. |
| Bank accounts and property | A monthly valuation requires consent. Bank corrections preserve earlier user choices. Account removal detects changed records, including private receipt metadata. |
| Manual accounts | With `20261221027000`, try an eligible removal, recovery and a stale retry. Check the original hidden entries, surviving transfer and private ownership. Older removals remain unavailable. |
| Existing bank splits | Apply `20261221042000` and `20261221042100`. Check a split whose bank amount already changed. A single generated adjustment reconciles the original. Hide, restore, undo and resync it. Confirm the user’s allocations stay intact. |
| Historic balances | Apply `20261221043000`, `20261221044000`, `20261221044500` and `20261221044600`. Compare a date with unknown bank currency against a newer observation in Overview, account history, forecasts, exports and merge review. A matching refresh verifies only the date it covers. A mismatch must leave the prior amount untouched. |
| Statements and late postings | `20261221020400` and `20261221020500` separate possible pending matches. Apply `20261221026000` and `20261221026010` together. Try repeated purchases, a late posting, the reviewed hide and Undo. The bank entry stays visible. |
| Rules and category edits | Rules with ambiguous source accounts pause. Legacy usage counts reset. Review the exact effects of currency and flag changes after `20261221021000` and `20261221021010`. Reopen older reviews. |
| Transactions | Apply `20261221030000` for the authorized edit snapshot before updating clients. Use [revision checks](roadmap/P1-smart-transactions.md#editing-saved-activity) when replacing a split. Exercise mixed undo, saved searches, reassignment, tag rules, assignments and removal with older clients. |
| Budgets and planning | Check history resets, weekly caps, exact due dates, repeating targets, private funding, bill edits, card statements, savings evidence and investment journals. |
| Alerts | Apply `20261221028000`. Check both opt-ins off by default. Follow a reminder on two devices, reschedule the cost, and verify a private funding check affects only its owner’s inbox. |
| Family | Apply `20261221025000`, `20261221026100` and `20261221033000` for reviewed exit, retry records and alert cleanup. Check both households after a retry, a blocked departure, and a new invitation. Confirm that a snooze in the original household does not silence alerts in the new one. |
| Family savings | Apply `20261221041000`. Retry a recorded contribution, then remove it and retry again. A removed amount must stay removed. Verify the total and receipt from both members’ views. |
| Settings | Apply `20261221040000` for reviewed name, reporting zone and phone label writes. Race two devices and try reconnecting with a draft after a household or connection change. |
| Family bills | Apply `20261221032000` and `20261221036000`. Choose two readers, dismiss one copy and try to share from an older review. Check the new audience, edit the bill and verify reader access closes. |
| Sales and lots | Apply `20261221035000`. Check quantity and basis against a statement. Exercise undo with an unchanged journal and release after a later edit. Confirm private archive scope. |
| History and merging | Install `20261221023000` for two-date currency comparison. After `20261221024000` open a new merge review. An outdated client cannot confirm. Check overlapping imports, unmatched holds, split details, and final disconnect. |
| Portability | Compare the version 2 archive with the older export, including holdings, private lots and sales, savings, tag caps, searches and receipt metadata. Verify it again after a sharing change. |

## Release evidence

- Use synthetic households and disposable Sandbox identities only. Check permissions with two members who see different account sets and a user in another household. Keep live financial data, bank credentials and authentication links out of QA artifacts.
- Verify one cent, refund-only activity, split families, transfers, deleted records, month boundaries, mixed currencies and histories longer than the API page size. A fresh account, an empty range and an unavailable request need different states.
- Check compact, tablet and desktop widths, both appearance modes, keyboard access, reduced motion, retry and account switching. Test the controls that change a number and then revisit the other screens that should reflect it.
- Run the [contribution checks](../CONTRIBUTING.md), including native exports after shared changes. Exercise changes end to end on an isolated populated database. Record hosted deployment, provider and signed-device results separately when observed.

Before enabling live services, verify provider agreements, disclosures, explicit authorization, staffing and recovery. Release evidence currently covers local fixtures and restricted test paths. [Verification log](PRODUCT_REVIEW.md)
