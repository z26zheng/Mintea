# Mintea — Implementation Plan

A personal finance app in the mold of Monarch Money. Universal codebase (web + iOS +
Android), Supabase for data/auth, Plaid for bank aggregation, no separate backend server.

---

> The architecture is current. Sections 2–4 retain the original milestone plan. Use the
> [product roadmap](PRODUCT_ROADMAP.md) and [December audit](PRODUCT_REVIEW.md)
> for current implementation status. Purchases remain off. Verify the
> [pricing and profitability plan](roadmap/P14-pricing.md) before launch.

## December implementation notes

Treat [production access](PRODUCTION_INTEGRATIONS.md) as a release dependency
for each external service. First check the approved product and environment,
then the server's configuration, then a consented end-to-end test. Track
provider approval separately from deployment and store review.

The browser and native clients share financial logic and typed reads. The
database commits each multi-row edit with its dependent records. Retry and
stale-version checks belong at that boundary. A manual transfer, for example,
saves both transactions and the link in one call.

Guard every user-facing read by household, account and user where applicable.
The optional authenticator gate covers REST, RPCs, table policies and Edge
access. Keep server-only jobs scoped to a validated recipient or owner. Treat
additional policies for new tables and end-to-end tests for each new
service-role call as part of implementation. Reset financial caches while a
new identity or sign-in assurance is being established.

The immediate priority is the first week of use. A person must be able to
leave the session, recover access, enter a balance and fix a mistake.
Requests, recovery links and drafts belong to the original reader. If a
save response is lost, check the original operation before offering a new one.

Exercise a committed purchase whose reply never arrives. After the
15-second wait, retry using the original request and check the ledger
after reload. For savings, acknowledge a receipt in another tab and
reload the first tab while its save is still pending. Check that recording
the same amount again requires a separate confirmation. Keep the lookup
scoped to the verified reader, household, goal and revision.

The first-week review covers reloading sign-in, leaving a submitted entry
without confirmation, distinguishing matching account names and undoing a
bill status. Include searches in everyday language, a list emptied by
filters and a local plan opened offline after verifying the calendar. Test the negative cases with two browser tabs, two
logins for one fictional owner and a separate household. [Everyday tasks](PRODUCT_ROADMAP.md#everyday-tasks-come-first)

Search must distinguish an exit on this device from revoking other devices.
Keep both Profile controls above the phone navigation, including after a
short access check. A normal settings save may finish after a switch. Drop
the old result before a different reader can see it. On a locked native
screen, cancel pending biometric results before showing the exit review.

Exercise the combined failure case as well as each delay separately. Hold
the browser storage lock, cancel initial security verification, then finish
verification before the lock expires. Keep the workspace private until
the person retries sign-out, starts a fresh check or changes sign-in.
Repeat during a session renewal and a foreground membership check.
[Recovery evidence](PRODUCT_REVIEW.md#exits-and-recovery-december-23)

Keep a browser PDF inside the signed-in receipt dialog. Load the reader
and matching worker from the same versioned path on the app origin.
Cancel rendering and release the canvas when leaving. Test account changes
both during a load and while a second page is visible.
[Private receipts](roadmap/P1-smart-transactions.md#private-receipts)

For an unchanged manual cash balance, record the household date only after
checking the owner, session, account revision, amount, currency and any
same-day balance. Retry a matching observation safely. For a sign-in return,
check that another tab has not established a newer session before persisting it.

For a corrected bank purchase, show the saved and verified bank values
together. A restore needs both revisions and resumes sync for a single field.
[Bank import](roadmap/P1-smart-transactions.md#reviewing-bank-values)

For a budget limit that already exists, apply the completed month’s carry
to its base. Revalidate the household, source spending and both saved
limits together. If confirmation is lost, check both the new limit and
the carry amount. [Budget](roadmap/P3-budgeting.md)

For a manual credit card, keep a dated balance separate from activity.
Show a credit and an amount owed with opposite signs. A reviewed removal of
a manual transfer retires both entries together. A second device can check
the same request even if an account has since been hidden. A stale bill
cannot start ignoring a payment that is already gone.
[Transfer review](roadmap/P1-smart-transactions.md#remove-a-recorded-transfer)

Apply an explicit currency to the transaction before choosing a page of
results. Keep the same restriction on saved searches, subsequent pages and
archive previews. The previous ledger function retains its original grants.
An older client must require an update to open a currency-specific search.
[Amount lookup](roadmap/P1-smart-transactions.md#search-and-review)

For a lost bulk category response, check the existing operation by its
request ID. Keep the check available within the same Activity session when
the reader changes filters. Reject Undo after access changes or a later edit
to any affected row. Replacing a stored manual description requires a fresh
review of the accounts, entries and Family audience on both sides.
[Recovery checks](PRODUCT_REVIEW.md#category-recovery-and-description-replacement-december-23)

Keep account changes separate from pending work. Check the login before
starting registration, after generating an email verifier and before
publishing the response. A transaction editor that loses access must
discard its private state. A failed read with the same access must leave
unsaved edits available after Retry.

For synced savings, record the revision the reader reviewed and retain
the original request ID for retries. The server records the contribution
and its receipt in the same transaction. Check the exact request, goal
and amount after a lost reply. Acknowledging the receipt leaves the
contribution in history and available for the owner to verify.

Read transaction values and their audience together. Preserve an independent
draft field only after the reader accepts the latest saved values. The save
and Undo paths recheck the reviewed transaction, tags, transfer counterpart
and audience under locks. A changed audience requires a fresh decision.
Never request a new audience while submitting the previous draft.

For [private bill payments](roadmap/P4-recurring-bills.md#confirm-a-posted-payment),
bind the account, original schedule date, current due date, posted debit
and reviewed revisions to the same reader. Recheck evidence before saving.
Keep a payment out of competing dates and preserve the verified payee for
duplicate subscription review. On a lost reply, read the saved association
without repeating the write.

Activity uses transaction date, full recorded timestamp and ID for the page
cursor. A split allocation inherits the original purchase’s effective
recorded time and keeps its own creation time. The earlier RPCs remain
available for older clients. [Activity migration](../supabase/migrations/20261224080000_order_activity_by_recorded_time.sql) · [Split time migration](../supabase/migrations/20261224090000_preserve_purchase_time_for_splits.sql)

Use the same reader, selected account and request ID to confirm a reviewed
OFX, QFX, QBO, CAMT.053 or SimpleFIN statement. The database checks the current scope,
account type, currency and destination identity before applying selected
rows. A status check verifies the original result without adding rows.
SimpleFIN’s Edge function protects access in a separate encrypted store.
Its member-bound claims and reads recheck live session assurance.
Credit review dates are owner-only rows and stale writes require a fresh
review. [Statement import](roadmap/P8-connectivity.md#review-a-bank-statement) · [Credit center](CREDIT_CENTER.md)

For manual OFX, QFX and QBO reviews, the [statement matcher](../supabase/migrations/20261225161000_reassign_manual_statement_matches.sql)
prioritizes same-day matches. It can use a different posting with equally
strong evidence to cover an adjacent-day charge. One posted purchase
can explain only one line. A changed preview requires a fresh review.
Saved receipts still replay.

The [Apple Card statement migration](../supabase/migrations/20261225231000_review_apple_card_statements.sql)
restricts the reviewed file to a USD credit card owned by the reader.
It applies the existing duplicate checks, including repeated manual
purchases and same-request recovery. [Statement review](roadmap/P8-connectivity.md#apple-card-monthly-csv)

[Late card credits](../supabase/migrations/20261226000500_review_late_card_credits.sql)
extend overlap review to a refund or card payment that a bank posts after
an import. Only the owner can review a pair and choose to hide the extra
nonbank entry. The action supports Undo.

[Wallet payment handling](../supabase/migrations/20261226002000_classify_wallet_card_payments.sql)
classifies explicit card payments as transfers. Other positive Wallet
rows use the Refunds & credits expense category until the reader
recategorizes them. Reports exclude an unpaired payment from income.
Receipt recovery checks the original row types before returning a result.

The [Sandbox savings queue](../supabase/migrations/20261226011000_page_sandbox_savings_recovery_queue.sql)
returns up to 50 cases at a time to operators. The command checks the
total, order and snapshot before returning the complete list. If a
pending item changes during review, the operator starts again.
[Operator procedure](AUTOMATED_SAVINGS.md)

The [bank connection check](../supabase/migrations/20261226013500_guard_cross_environment_account_merges.sql)
keeps Sandbox and Production separate. The duplicate review and confirmation
use the saved environment on each connection. The household setting chooses
the environment for future connections. Family access to a shared account
does not reveal the owner’s environment.

[Concierge intake](ASSISTED_BILLS.md) now checks the approved provider scope
and UTC review window again after waiting for a lock. A changed scope or
lapsed approval ends existing staff access. Removing a goal must preserve
[return monitoring](AUTOMATED_SAVINGS.md) while a Dwolla Sandbox check is pending.

A [final charge check](roadmap/P4-recurring-bills.md#record-a-cancellation)
reopens the saved one-time bill after a cancellation. A lost reply still
requires checking the original request. A confirmed duplicate can go
directly to the existing charge.

The [SimpleFIN posting review](roadmap/P8-connectivity.md#preview-through-simplefin-bridge)
compares each posted entry with a private receipt before allowing a save.
Changing the destination or editing or deleting a transaction cannot reopen
a saved posting. Changed provider details require manual comparison.
[The migration](../supabase/migrations/20261226113000_review_simplefin_posting_receipts.sql)
also closes the original statement import path for SimpleFIN.
The [receipt lookup](../supabase/migrations/20261226130500_check_simplefin_import_receipt.sql)
lets the original session confirm the saved count after a preview clears.
It requires current membership and the original destination visibility.
The [session recheck](../supabase/migrations/20261226145500_reverify_simplefin_after_lock.sql)
keeps a preview or replay private if the session expires while another
account change holds the lock.
The [ledger review](../supabase/migrations/20261226160000_serialize_simplefin_ledger_review.sql)
waits for edits to existing transactions before comparing an approved import.
It checks the session and preview expiration again after the wait.

The release gate requires schema contract `20261227100000` with the matching
Edge revision. Expect 291 migrations on a clean database or 294 records after
[upgrading the Family preview](RELEASE.md#family-preview-history).
The [category suggestion check](../supabase/migrations/20261226193000_review_private_purchase_suggestions.sql)
rechecks the private account and the exact purchases behind the suggested
category before saving the edit.
The [checking and savings review](../supabase/migrations/20261226212000_review_late_depository_credits.sql)
compares a single posted bank credit with an earlier nonbank entry on
the same account. It withholds ambiguous pairs. The owner must review
the evidence before hiding an extra copy. The
[follow-up check](../supabase/migrations/20261226225000_review_depository_transfer_evidence.sql)
also rejects ambiguous pending credits and transfer or payment descriptions
with separators.

The service-only [balance receipt](../supabase/migrations/20261225084000_record_plaid_balance_refresh_coverage.sql)
counts the eligible accounts and saved balances in the same transaction.
A retry gets the original counts. A legacy receipt with no expected count
keeps that value unknown. Cached webhook writes keep their existing response.
The [coverage protection](../supabase/migrations/20261225134000_retain_plaid_balance_coverage_loss.sql)
records the two balance endpoints separately. Each needs a current,
complete result to clear its warning. Transaction webhooks keep using the
cached balance endpoint.

The [Activity search upgrade](../supabase/migrations/20261225180000_normalize_activity_search.sql)
uses the same Unicode normalization for literal fragments, references and
plain phrases. Verify direct and saved searches against decomposed bank
descriptions and notes with accents. Preserve punctuation, reader scope
and page boundaries.

The [detected renewal migration](../supabase/migrations/20261225164000_review_detected_subscription_payments.sql)
checks the owner’s current private account, a single exact debit and the
saved payee evidence under the same locks as confirmation. The original
due date selects the historical price. A moved date shifts the posting
window. Renaming a detected plan keeps its payment receipts. A current
receipt can be replayed with the same request after confirmation.

The [receipt upload retry migration](../supabase/migrations/20261225165000_signal_retired_receipt_upload.sql)
separates a removed upload from a lost reply. Retry an uncertain save with
its original request ID. Only an explicit save after confirmed removal uses
a new ID. A different file or an older reservation that still has a receipt
cannot trigger this recovery.

The [desk upgrade](../supabase/migrations/20261225170000_guard_assisted_bill_desk_actions.sql)
keeps shift controls with the verified session and requires provider
contact on the current assignment before publishing a quote. The
[savings upgrade](../supabase/migrations/20261225171000_check_savings_activation_time.sql)
checks the current time after locking the reviewed schedule and its
funding records. The [provider confirmation upgrade](../supabase/migrations/20261225213500_assisted_bill_confirmation_days.sql)
validates each calendar date in the time zone the owner reviewed. Older
clients retain their UTC calendar. The [release probe](../scripts/release/service-consent.mjs)
checks the migration history, callable signatures, execution grants,
function bodies, time zone validation and event timing. It never creates a
case or activates a rule.

At `74314a17`, 61 API scenarios
passed after the populated upgrade. Manual plan edits preserve dates due
for review. Private goal changes verify the signed-in reader, household
and assurance before checking the goal revision. The release checks
rejected 16 altered plan configurations and 21 altered goal configurations.

At `5427dcb8`, the populated local
upgrade preserved all seven accounts and their history. The balance export
returned all 1,002 readings through a gateway capped at 1,000 rows. It
caught a changed balance without relying on the number of dates. The
release checks rejected 25 changes to the export contract.
The hosted cutover, provider checks and signed store review remain pending.
[Database verification](PRODUCT_REVIEW.md#current-release-candidate) · [Release procedure](RELEASE.md) · [Store builds](STORE_BUILDS.md)

## 1. Architecture

### 1.1 Stack

| Layer | Choice | Why |
|---|---|---|
| App | Expo SDK 57, React Native 0.86, React 19.2 | One codebase → web, iOS, Android |
| Routing | Expo Router (file-based) | Same routes on all 3 targets; real URLs on web |
| Styling | NativeWind 4 (Tailwind syntax on RN primitives) | Familiar DX, works on all targets |
| State/cache | TanStack Query v5 | Platform-agnostic, handles sync/refetch/optimistic updates |
| DB + Auth | Supabase (Postgres + RLS + Auth) | Client talks to it directly; RLS is the authorization layer |
| Server code | Supabase Edge Functions (Deno) | Only where secrets are required — see §1.3 |
| Bank data | Plaid (Sandbox → Production) | Transactions, balances, investments, liabilities |
| Charts | `react-native-svg` + `d3-shape` | Renders identically on web/iOS/Android, no Skia dependency |

### 1.2 Repository layout

```
Mintea/
├── apps/
│   └── mintea/              # Expo universal app (web + iOS + Android)
│       ├── app/             # Expo Router routes
│       ├── components/      # UI components (RN primitives, work everywhere)
│       └── lib/             # Platform glue (storage adapter, Plaid Link wrapper)
├── packages/
│   └── core/                # Zero-UI, zero-platform domain layer
│       ├── src/domain/      # Money math, net worth, rules engine, date ranges
│       ├── src/db/          # Typed Supabase queries
│       ├── src/queries/     # TanStack Query definitions
│       └── src/types/       # Generated DB types + domain types
├── supabase/
│   ├── migrations/          # SQL schema + RLS policies
│   └── functions/           # Deno Edge Functions (hold PLAID_SECRET)
└── docs/
```

**The rule that keeps this portable:** `packages/core` may never import from `react-native`,
`expo-*`, or `react-dom`. It is pure TypeScript. Anything platform-specific lives in
`apps/mintea/lib` behind an interface, or in a `.native.tsx` / `.web.tsx` file pair that
Metro resolves per-target.

### 1.3 Why there is server-side code at all

Plaid's `client_secret` cannot ship in a frontend bundle — it is extractable from any web
bundle or decompiled APK, and it grants access to every Item in the account. The same is
true of the per-Item `access_token`.

So a thin server tier is mandatory. It lives inside Supabase as Edge Functions, which means
the app can call a managed runtime for provider operations and delivery. Deploy
the functions with the matching schema. The production publication probe
checks the revision on 15 endpoints by preflight. Verify asynchronous
delivery and provider operations separately. [Readiness probe](../scripts/verify-production-readiness.mjs)

| Function | Responsibility |
|---|---|
| `plaid-link-token` | Create `link_token` (also update-mode for re-auth) |
| `plaid-exchange` | Exchange the public token, stage the access token and attach the Item. Return scoped status and accept an explicit review confirmation in the original live session. Normal Link success can start sync. Reviewed recovery leaves import to **Refresh banks**. [Recovery flow](roadmap/P8-connectivity.md#finish-a-saved-authorization) |
| `plaid-sync` | Transaction sync with cached Production balances. Live Sandbox reads have an hourly limit. |
| `plaid-webhook` | Transactions + free cached balances on Plaid notifications |
| `plaid-remove` | Revoke an Item, retain or archive history, and resume an interrupted disconnect |
| `address-search` | Optional address lookup using Photon and the US Census Geocoder |
| `property-value` | Request a RentCast estimate and honor the owner's refresh permission |
| `transaction-receipt` | Authorize the transaction owner, validate files and manage private storage |
| `notification-evaluate` | Evaluate current conditions in the recipient's scope |
| `notification-dispatch` | Recheck preferences and eligibility before delivery |
| `notification-email-feedback` | Verify signed provider events and suppress product alerts after permanent bounces or complaints |
| `native-push-dispatch` | Check current enrollment and topic preferences, send generic notices and verify receipts |
| `email-welcome` | Send welcome mail for eligible signups |
| `delete-account` | Review scope and pending service cleanup, remove receipts and connections, and resume deletion across database and Auth |
| `credit-report` | Run consent-bound fictional report sessions and recover cleanup for enrolled Sandbox testers. [Credit center](CREDIT_CENTER.md) |
| `savings-transfer-worker` | Process authorized synthetic transfers, reconcile ambiguous outcomes and check returns. [Automated savings](AUTOMATED_SAVINGS.md) |
| `simplefin-connect` | Claim or forget member-scoped Bridge access and read a throttled, on-demand preview. [SimpleFIN flow](roadmap/P8-connectivity.md#preview-through-simplefin-bridge) |

Access tokens live in `plaid_item_secrets`, a table with RLS enabled and **zero policies** —
unreachable from any client JWT, readable only by the service role inside Edge Functions.
During exchange, the staged credential stays in a protected receipt. Attachment
requires current session and household scope and checks for competing exchanges
and Item retirement. Held receipts and unknown outcomes require operator
reconciliation. [Authorization migration](../supabase/migrations/20261225081000_fence_plaid_exchange_cleanup.sql)

Routine ledger, category, budget and goal operations go
straight from the app to Postgres over PostgREST, protected by RLS.
The same boundary serves the private score journal and the advisory bill desk.
Staff work requires a current verified session, shift, assignment and owner
authorization. Intake starts disabled. [Assisted bills](ASSISTED_BILLS.md)

### 1.4 Data conventions

- Store ledger amounts in integer minor units. A debit is negative. Reverse Plaid’s sign once on ingest. Manual holdings use integer millionths for quantity and price and round position values to cents.
- Match time zones and currencies across snapshots, activity, drilldowns and exports. Never add a holding’s value to the account balance again. Posting a manual expense leaves balance reconciliation to the owner.
- Apply household membership, record ownership and account visibility before aggregating data. Shared reports and budgets may have different actuals for different readers. Personal plans, receipts and alerts have narrower access.
- Treat expired or changed access as a reason to stop rendering cached information. On a confirmed change of scope, rebuild query and screen state, retaining only the same reader’s personal plans.

---

## 2. Feature inventory

These are the original proposals. The [capability sequence](CAPABILITY_SEQUENCE.md) tracks actual coverage, including scope changes.

### Accounts — Phase 1
- Link institutions via Plaid Link (banks, cards, loans, investments)
- Manual accounts for assets Plaid can't see (property, vehicles, private holdings)
- Balance + available balance, credit limits, currency
- Account groups: Cash · Credit Cards · Investments · Loans · Real Estate · Other
- Daily balance snapshots → history
- Hide from net worth, hide from budget, custom display order
- Re-authentication flow when an Item breaks; institution status/error surfacing
- Disconnect / delete with cascade

### Transactions — Phase 1
- Infinite-scroll list, grouped by date
- Full-text search over description + merchant + notes
- Filters: date range, account, category, merchant, amount range, tags, review status
- Inline edit: category, merchant, date, amount, notes
- Splits (one transaction → N categorized children)
- Bulk edit and bulk categorize
- Manual transactions
- Review queue (`needs_review` flag, "mark as reviewed")
- Hide from reports
- Pending → posted reconciliation
- Duplicate detection
- CSV import with column mapping; CSV export
- Receipt/attachment upload (Supabase Storage)

### Categories & tags — Phase 1
- System category tree seeded at signup (mirrors Monarch's default set)
- Custom categories and groups, emoji icon + colour
- Rename, reorder, merge, delete-with-reassign
- Free-form tags, many-to-many

### Net worth — Phase 1
- Selectable net worth, cash, assets and liabilities from daily balance snapshots
- Net cash flow from posted transactions, excluding transfers and hidden activity
- Line/bar toggle and range selector (1M · 3M · 6M · YTD · 1Y · All)
- Per-account and per-group contribution breakdown

### Rules engine — Phase 2
- Conditions: merchant / description matches, amount range, account, direction
- Actions: set category, rename merchant, add tag, hide, mark reviewed
- Priority ordering, apply-to-existing, preview before commit

### Transfers — Phase 2
- Auto-match paired transactions across accounts
- Manual link/unlink, exclusion from income/expense totals

### Budgets — Phase 3
- Monthly amount per category; income budgeting
- Planned vs actual vs remaining, with progress bars
- Rollover / carry-over per category
- Copy previous month, budget templates
- Fixed · Flexible · Non-monthly expense grouping
- "Left to budget" zero-based view

### Cash flow & reports — Phase 4
- Income vs expense over time (bar + line)
- Sankey cash-flow diagram
- Spending by category, group, merchant, tag
- Trends, month-over-month and year-over-year comparison
- Custom date ranges, saved report views

### Recurring & bills — Phase 4
- Detect recurring merchant streams from transaction history
- Upcoming bills calendar, expected amount and date
- Subscription list with cancellation tracking and reviewed posted renewals

### Goals — Phase 5
- Savings goals: target amount, target date, linked accounts
- Debt payoff goals with projected payoff date
- Priority ordering, progress and required-monthly-contribution

### Investments — Phase 5
- Holdings, securities, cost basis, unrealised gain/loss
- Allocation breakdown by asset class and account
- Portfolio performance vs benchmark

### Households & sharing — Phase 6
- Invite a partner; shared household data
- Roles: owner · member · read-only advisor
- Per-account visibility controls

### Platform & polish — Phase 6
- Dark mode, multi-currency display
- Push notifications and alerts (large transaction, low balance, budget exceeded)
- Biometric app lock
- Home-screen widgets (iOS/Android)
- Offline read cache

---

## 3. Delivery phases

**Phase 1 — Foundation (this phase).** Auth, schema + RLS, Plaid link and sync, accounts,
transactions with full editing and filtering, categories, net worth chart. Ships as a
usable app on web; runs on iOS/Android simulators from the same source.

**Phase 2** — Rules engine, transfer matching, CSV import/export, review queue polish.

**Phase 3** — Budgets.

**Phase 4** — Cash flow, reports, Sankey, recurring detection.

**Phase 5** — Goals, investments.

**Phase 6** — Households/sharing, notifications, widgets, biometric lock.

---

## 4. Phase 1 task breakdown

1. Monorepo scaffold — npm workspaces, Expo app, `packages/core`, Metro config for workspaces
2. Supabase schema migration — all Phase 1 tables, indexes, sign/currency conventions
3. RLS policies + household bootstrap trigger + default category seed
4. `packages/core` — types, Supabase client factory, domain math (money, net worth, ranges)
5. Auth flow — email/password + magic link, session persistence per platform
6. Edge Functions — link-token, exchange, sync, webhook, remove
7. Plaid Link integration — `.web.tsx` (react-plaid-link) / `.native.tsx` (RN SDK)
8. Accounts UI — list, grouping, detail, manual account CRUD, balances
9. Transactions UI — list, search, filters, detail sheet, edit, split, bulk actions
10. Categories UI — tree management, merge/reassign
11. Financial trends — SVG line/bar charts, metric and range selectors, breakdown
12. Verify: run on web, then iOS simulator, from the same source

---

## 5. Verification

Use the [development review](PRODUCT_REVIEW.md) for current checks and the
[mobile delivery plan](IOS_ANDROID_PLAN.md) for each platform. The
[August verification record](https://github.com/z26zheng/Mintea/blob/f19c439/docs/IMPLEMENTATION_PLAN.md#5-phase-1-verification-status)
covers older artifacts and a different schema.

Run `npm run check:migrations`, `npm run typecheck`, `npm test` and
`npm run build:web --workspace=@mintea/app`. Check Deno handlers separately.
Verify fresh and upgraded databases, the API page limit, two members with
unequal account access and a separate household. Exercise the actual Edge
handlers with synthetic providers before rehearsing Sandbox or hosted flows.
Apply the schema before deploying the matching handlers and clients.

---

## 6. Security posture

- Keep the Plaid secret and per-Item credentials out of client builds, browser storage and logs.
- `plaid_item_secrets` has RLS on and no policies → no client JWT can read it.
- All client access is through RLS-protected PostgREST; the anon key is public by design
  and grants nothing without a valid session.
- Plaid webhooks verify the `Plaid-Verification` JWT against Plaid's JWKS before acting.
- Supabase service-role key exists only as an Edge Function secret, never in the app.
- Native session storage uses SecureStore. Saved device plans and a biometric or passcode lock are opt-in. A persistent offline ledger remains a proposal.
