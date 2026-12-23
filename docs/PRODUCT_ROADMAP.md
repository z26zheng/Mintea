# Mintea product roadmap

Updated December 23, 2026. [Product and design review](PRODUCT_REVIEW.md) · [Competitive comparison](COMPETITIVE_GAP_ANALYSIS.md) · [Delivery order](CAPABILITY_SEQUENCE.md)

## What a household should be able to do

**Mintea is free for now.** A person should be able to try it, track accounts, review a week of spending, plan for bills and export their own history without buying a subscription. No trial, card collection or purchase gate belongs in the current release. P12 and P13 preserve earlier design work in case that decision changes.

The weekly check-in is the test. Can I tell what changed, whether I have room in my plan and what needs attention before the next payday? Can I open the rows behind each answer, correct a mistake and see all affected totals update? Does the answer stay correct for a partner with different account access?

## Everyday tasks come first

Before expanding a service, verify this sequence on a phone and a laptop.
Use two unrelated fictional households and start one of them empty.
The [shared-device checks](PRODUCT_REVIEW.md#shared-device-checks-december-23)
cover three browser tabs, delayed links, a private receipt and a short screen. Repeat them after
changes to sign-in, navigation or saved drafts.

| Task | Development build | Release check |
|---|---|---|
| Leave or switch accounts | Open **Profile** from the sidebar or **More**. Choose **Switch account** or **Sign out** and check the email before confirming. Search and **Settings → Access** offer the same choices. | Cancel with a draft open. Try an offline bank action, then sign out. After switching, try Back, a second tab, a cold start and an outdated page. No earlier household data should appear. |
| Leave a locked phone | On the native lock screen, choose **Switch account** or **Sign out** without revealing the account. | Start a biometric prompt, cancel the exit, then switch. A delayed unlock must leave the previous workspace covered. |
| Check a private PDF | Open **Receipts** in the browser. Change pages, zoom or choose **Show text** when a text layer is available. **Download** saves a separate copy. | Change accounts from another tab during loading. Check Back, malformed files and a scanned receipt without text. |
| Return on a new phone | **Used Google on the web?** lets an existing reader set a Mintea password in an email-only build. **Resend confirmation** is available from sign-in. | Use the same verified email and check the household ID after sign-in. Open an older link, then the latest one. |
| Review the first week | **Weekly review** is available from an empty Overview. A named bill in Cash flow opens the matching due date. **Open Family** helps when nobody can share a goal yet. | Change a due date from a second session. Check the message and return path. Leave a goal draft open when a reader leaves. |
| Reconcile a card | Compare the amount owed with posted activity. Confirm an unchanged manual balance for today. | Check a payment, refund and credit. A comparison must never change the saved balance. |
| Remove a recorded transfer | **Actions → Remove transfer** names both accounts before permanent removal. **View other entry** opens the paired side. | Cancel, retry a lost response and check removal against a simultaneous bill edit. [Review rules](roadmap/P1-smart-transactions.md#remove-a-recorded-transfer) |
| Recover a saved sign-in | Retry the connection or choose **Forget this sign-in** from the locked screen. | Interrupt a refresh, retry and forget during the retry. Release the old response, reload and check a new household. |
| Protect a lost device | On a trusted device, choose **Settings → Access → Sign out other devices**. Other sessions lose renewal and may retain access until expiry. | Verify that the other login cannot renew. This login, tabs sharing it and unrelated accounts should still work. |
| Find a task | Open Search from Overview on a phone or the sidebar on a laptop. The sign-out result opens the controls for review. | Search for “log out of this phone” at 320 pixels with the keyboard open. Reach the result by arrow keys and verify that Cancel returns focus to the opener. |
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
| Review an invitation | Open **Family → Join a family**. Confirm the recipient and choose **Switch account** if needed. | Check a different email, cancel, then sign in as the recipient. Confirm that switching alone leaves membership unchanged. |
| Find an amount | Choose **Find exact amount** after typing a value in Transactions. Include a sign for money in or out. | Compare the original receipt with its category totals in Reports and verify the correct account. |
| Record money once | Add an account manually, choose a CSV or start a bank connection. Activity carries a single eligible account into a new transaction. Both forms guard against unconfirmed saves. | Lose a confirmation, retry the original save and verify a single account or transaction. |
| Restore a bank value | Under **Bank import**, compare and restore one verified date or amount on an eligible edited purchase. The other edits stay in place. | Update the bank value between review and confirmation. Reject the stale review and require a fresh decision. [Scope](roadmap/P1-smart-transactions.md#reviewing-bank-values) |
| Record a refund | Use **Refund** for a new return or **Categorize as refund** on eligible posted money in. Choose the original expense category and check the preview. | Compare income, spending and net cash before and after the correction. Try Undo and verify a new credit against the same category. |
| Explain a deposit | **Review uncategorized inflows** opens the posted credits in the displayed income figure. The category preview explains how a return changes spending. | Check a refund in Overview, Reports and a recent-income estimate. Repeat with a transfer and a budget-excluded category. |
| Read a saved receipt | Open a saved JPEG or PNG in **Receipts** on an eligible purchase you own. Choose **Read item prices on this device**, check items and review the allocation. | Match the purchase to the cent. Verify the original attachment count and check the split in Activity and Reports. |
| Resume a paused savings goal | Choose **Update balance** on an eligible manual account. Confirm an unchanged amount or edit it. **Manage account link** changes the source. | Test two same-day observations and another reader. Verify one observation for the date and no new transaction. |
| Track a private request | Search for cancellation, negotiation or bill requests. Repeated requests on the same day show a time when the other labels match. | Close a fictional request without a provider outcome. The bill should stay scheduled. |
| Check an interrupted save | **Check recording** verifies the original request. Only **Retry recording** in the open form resends the same details. [Recovery rules](roadmap/P1-smart-transactions.md#check-an-interrupted-save) | Lose the response after a commit. Confirm one purchase after reload. A second login for the same owner must not see the first login’s confirmation. |
| Finish a budget copied early | After month-end, open **Budget → Options → Review last month’s limits → Review carry on existing limits**. Choose the limits to adjust and confirm. | Check a $100 base with $40 remaining. Repeat the review, change a source purchase and interrupt a save. The base and other categories should stay intact. |
| Follow an overdue bill | Open the overdue payment from the daily forecast in Plan. Choose **Back to Cash flow** to return to that forecast. | Open the bill from both Upcoming and the daily forecast. Check the return destination and keyboard focus for each. |
| Undo a bill status | **Review payment** opens the matching day with the payment expanded. Undo and return to Upcoming. | Mark paid and skip a one-time bill. Check that Undo restores it to the chosen window without adding a transaction. |
| Find and fix a mistake | Search managed bills across lists. Reveal a newly created category group. Move eligible purchases between private manual accounts. Recover the most recent eligible removal in Activity for up to ten minutes, even after closing the confirmation. The review distinguishes accounts with matching names. | Check a different bill list, a filtered category tree and an ineligible shared transaction. Confirm totals after Undo. |
| Divide a purchase | Switch between amounts and percentages. When a draft is unfinished or rounding would change a cent, review the parts before saving. | Try an incomplete split, a negative offset and a large purchase. Confirm the saved parts still add up to the exact total. |
| Take data with you | Export distinguishes accounts with the same name in the picker and preview. Import, export and archive keep Close within reach on phones. | Select each of two matching names. Check the records in each CSV and that filenames omit account names. |

## What works in the development branch

The starting point was main at `f19c439`. The table describes the local
implementation. The [review and verification log](PRODUCT_REVIEW.md) separates
observed results from planned tests. The local rehearsal upgraded a populated
PostgreSQL 17 database from 19 migrations to 179, including stops on both sides of
the compatibility cutover and a failed worker rollout with a simulated deployment.
All 61 local API scenarios passed, including transfer removals, duplicate
subscriptions, split bill payments, concurrent category imports and cross-household access checks.
The [cleanup rehearsal](PRODUCT_REVIEW.md#cleanup-during-a-family-role-change-december-23) now also covers a concurrent role edit.
The populated upgrade before that lock patch reached
215 migrations through contract `20261222161000`. The iOS simulator and Android
emulator each switched between two fictional households. Hosted rollout,
independent review and signed store builds remain open. Physical device
tests are deferred.

| Area | Implemented locally | Remaining work |
|---|---|---|
| [P0 · Data trust](roadmap/P0-data-trust.md) | Connection health, dated card usage by currency, owner-edited manual limits, statement checks and protected account drafts, per-date CSV corrections, reviewed removal and 30-day private recovery for eligible manual accounts, reviewed merges with optional currency recovery for matching balances, property consent, guarded deletion, optional authenticator verification, CSV and a reviewed version 2 archive | Rehearse provider failures, archive upgrades, recovery after lost factors and merge undo |
| [P1 · Transactions](roadmap/P1-smart-transactions.md) | Keyboard merchant selection, private saved searches across originals and splits, separate posted and pending totals, purchase checks with linked evidence, single-field bank restores, reviewed edits and undo, private receipt galleries, pasted items and reviewed iOS and Android receipt scans | Verify hosted legacy-client behavior and mobile scanning on physical devices. [Android receipts](ANDROID_RECEIPTS.md) |
| [P2 · Reports](roadmap/P2-reports.md) | Cash flow with paired period comparisons, linked posted evidence and bank corrections applied to the original income or expense, day and week calendar, linked trend selection and numbered Sankey drilldowns, private and Family views, Ask Mintea questions about cash movements, changes by category or merchant, purchase counts and days with no recorded purchases that exclude automatic split corrections, personal report images that hide exact amounts by default, and tagged business or rental statements with CSV | Hosted saved-view recovery and withdrawal checks, more supported questions and bookkeeper review of statement exports |
| [P3 · Budget](roadmap/P3-budgeting.md) | First-limit guidance, USD fixed and flexible limits, current-month purchase previews that open the daily cash forecast, an upcoming target calendar, exact deadlines and private funding checks, weekly pacing, cap reviews, carry on new and existing limits, exclusions, history resets, private tag caps, a savings preview, a daily allowance compared with the current plan before spending, a refill calculator and opt-in reminders for funding and due dates | Test reminders across time zones. A personal refill calculation is temporary |
| [P4 · Bills](roadmap/P4-recurring-bills.md) | Agendas, calendar and reviewed payment matches, renewal and duplicate checks, annual comparisons, opt-in Family schedules, direct cancellation options, official provider guides, private templates and outcome records | Imported statements and reminders need hosted verification. Advisory concierge starts disabled pending verified provider handoffs, authorization and staff coverage. [Assisted bills](ASSISTED_BILLS.md) |
| [P5 · Goals](roadmap/P5-goals.md) | Private or shared goals, linked balances, deadline pacing, recurring contribution reviews, private transfer receipts and debt strategy comparisons. Test-only automated schedules use synthetic accounts | Reconcile linked savings across institutions. External Dwolla Sandbox testing and all live transfer approvals remain pending. [Automated savings](AUTOMATED_SAVINGS.md) |
| [P6 · Households](roadmap/P6-family-accounts.md) | Invitation review, roles, shared summaries, withdrawable reports, named readers for eligible bills, participant-only goals, assignments, attribution, reviewed readers on account creation, owner-only visibility history, private recovery of removed accounts and a two-step exit for eligible non-owners without dependent data | Account moves between populated households, ownership transfers and more history of shared changes |
| [P7 · Investments](roadmap/P7-investments.md) | Manual positions, reviewed CSV, cross-account overlap and allocation comparisons, private open purchase lots, statement sales with reviewed lot reconciliation and gains where basis is known, private annual sales CSV, allocation, price and quantity changes, gains on positions with known basis, checked cash-flow history, Modified Dietz and time-weighted returns with a manually entered benchmark | Verified quotes, fund contents, benchmark feeds and provider reconciliation |
| [P8 · Connectivity](roadmap/P8-connectivity.md) | Plaid and manual entry, first-run CSV import with a checklist for each source even before creating a destination, opt-in category matching, masked account labels, a choice before sending flagged descriptions, protected drafts, validation of currency, split and transfer evidence, pending-match holds, late bank and statement overlap review with Undo, balance histories, resumable setup, paged sync, owner review of removed transfer entries, automatic recovery on eligible exact reposts and reviewed split corrections | Rehearse late postings, sync and recovery in Sandbox. Measure connection failures before a second provider |
| [P9 · Planning and usability](roadmap/P9-advanced-planning.md) | Linked sample decisions with Back and focus recovery, reduced-motion scrolling, web pages loaded on demand with per-page recovery, responsive navigation, sign-in return to requested pages, keyboard search and a skip link, Settings with private draft search and conflict review, a configurable Overview with a per-reader detail switch, first-day history guidance and dated changes by account, cash-flow bars and the 30-day bill total by currency, weekly review, purchase tests with a daily shortfall breakdown and alternative amounts and dates against a minimum cash balance, a before-payday low balance, manual pay dates, explicit forecast omissions and custom cash cushions, unlinked bills in Weekly review even without a matching account, five local scenarios, native shortcuts and launcher widgets | Inspect widget links and locked-app behavior on hardware and test with assistive technology |
| [P10 · Currency](roadmap/P10-multi-currency.md) | Optional current and recent net worth in 25 display currencies with source-history links and separate changes for original balances, exchange rates and newly represented accounts | Hosted rate imports, longer history, freshness monitoring and a household planning currency |
| [P11 · Notifications](roadmap/P11-notifications.md) | Recipient-specific alerts that reconcile bank corrections on splits, private preferences, in-app budget deadlines, weekly review reminders, optional email with signed bounce and complaint handling, and separately authorized native push | Hosted schedule, real delivery and suppression checks, and consent on physical devices |
| [P12 · Billing infrastructure](roadmap/P12-subscriptions.md) and [P13 · Billing screens](roadmap/P13-subscription-experience.md) | Deferred | Keep free access independent of purchases |
| [Credit center](CREDIT_CENTER.md) | Private manual score journal, report-review dates, separate credit export and consumer report links. Enrolled testers can authorize one fictional report with MFA | Verify external Sandbox recovery and cleanup. Live bureau access needs provider, disclosure and operational approval |

## Mobile progress

An earlier iPhone 17e simulator run checked local sign-in, reports and Apple
Vision with synthetic receipts. Android now bundles offline English receipt
recognition. Four instrumentation tests passed on an Android API 36 emulator.
Both mobile clients switched users and reopened after sign-out. The Android
emulator also read a saved receipt, applied $0.83 in adjustments and saved two
parts totaling $11.32. Repeat the saved-picture flow with Apple Vision.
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
3. **Check the data services.** Apply the ordered migrations before publishing clients. Follow the [ECB procedure](roadmap/P10-multi-currency.md#p101--rate-source-and-release-procedure) for combined estimates. Verify the bank and chart functions. Keep email in log-only mode and native push disabled until their separate delivery tests pass. The [email dispatch settings](RELEASE.md#delivery-settings) require both `MINTEA_NOTIFICATION_EMAIL_ENABLED=true` and `EMAIL_DELIVERY_MODE=send` before queued mail is processed.
4. **Validate the whole first week.** Repeat the browser checks with disposable test identities on an isolated deployment. Try the [sample household](../apps/mintea/app/preview.tsx). Start with a manual balance, import a statement, review a refund, set a monthly plan and check the next bill. Repeat with a shared account, then hide it from the other member.
5. **Verify service boundaries.** Exercise hosted sign-in, recovery, bank consent, delivery suppression and interrupted deletion on staging. Verify the approved database contract and Edge revision. Keep concierge off and external credit and transfer integrations restricted to authorized tests.
6. **Finish native and store verification.** Test the signed build, receipt capture and sharing, local storage, accessibility and Plaid return paths. Check the public support, privacy and deletion URLs, publisher contact and store declarations. [Mobile plan](IOS_ANDROID_PLAN.md) · [Store builds](STORE_BUILDS.md) · [Submission checklist](STORE_SUBMISSION.md)
7. **Validate the weekly review.** Inspect both entries behind a possible duplicate charge or a purchase above the earlier high. Repeat with too little history, repeated amounts, shared accounts and unequal access.
8. **Check route recovery.** Interrupt a page download and keep a draft open on a different tab. Confirm the other tab still works before reloading. Verify the signed-out homepage, preview, sign-in and private deep links after upgrading a cached deployment.
9. **Check the assumptions behind comparisons.** Try a cost before and after payday with the same cash minimum. Compare a time-weighted return with the same dates and currency. Reopen both to check that temporary inputs clear.

## Upgrade checks

| Existing records | What to confirm before release |
|---|---|
| Partly upgraded database | Repeat the legacy write-guard checks at `20261221046000`, `20261221046400` and `20261221047000`. Keep publication blocked through partial upgrades, including `20261221057000`. Verify contract `20261222161000`, the transfer review permissions and payment guard, the reviewed deletion permissions, the existing-limit carry permissions, the private observation table and restore permissions, the manual balance confirmation permissions, the bill evidence guard and the matching worker revision before publishing. |
| Service records and deletion | Check that unresolved credit cleanup or a pending test transfer blocks deletion before bank and receipt cleanup. Retry after resolution. Change a household member or replace an account without changing the count. Require another review before unlinking a bank. Verify that another reader’s manual subscription survives with matching paused. [Credit center](CREDIT_CENTER.md) · [Assisted bills](ASSISTED_BILLS.md) · [Automated savings](AUTOMATED_SAVINGS.md) |
| Matched bank transfers | With [transfer removal review](../supabase/migrations/20261221057000_review_removed_bank_transfers.sql), remove one side of a matched $12 transfer. Confirm that only the owner can approve, withdraw and retry. An unchanged repost should restore the match and zero both totals. A $13 repost should remain separate for review. |
| Split payments | Divide a posted $140 payment into $85 and $55. Check that Weekly review, the calendar and Before payday still count it as paid. Reject and restore the match, then remove the split. |
| Overlapping bank balances | With the [reviewed merge](../supabase/migrations/20261221055000_review_verified_merge_balances.sql), verify that only approved matching dates gain a missing currency. Change a date before submitting. A fresh preview must require a new choice and leave the conflict unchanged. |
| Corrected bank splits | After the [budget alert update](../supabase/migrations/20261221056000_reconcile_budget_split_adjustments.sql), reduce a $10 split purchase to $9. Confirm that spending falls by $1 and no income alert appears. Reduce a deposit and verify that forecast spending stays unchanged. |
| Removing a kept account | With the [updated removal review](../supabase/migrations/20261221054000_review_balance_currency_before_removal.sql), preview removal in one tab. In a second tab, correct only the currency of a saved balance. The first tab must require a new review. Repeating the same correction must keep the new review valid. |
| Kept bank accounts | Apply the [balance history correction](../supabase/migrations/20261221053000_review_balance_history_currency.sql). Check matching amounts with an unknown or conflicting currency. Confirm one date, retry and compare the chart. Edit the other date on a second device and verify the older review cannot overwrite it. |
| Statement privacy | Try a file with a card suffix, a debit column and an original bank description containing a full card number. The suffix must never become a credit. Before a duplicate check, skip the flagged row or choose to send the full text. Switch accounts and verify a fresh decision is required. |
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
