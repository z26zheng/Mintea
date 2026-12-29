# Mintea 🍵

Mintea is a free personal finance app built for web, iOS and Android. One
Expo client uses Supabase for sign-in, storage and data access. Start with a
manual account, review a statement file or open `/preview` to try a fictional
household without a bank login. Plaid connections are optional.

Use Overview to choose which balances, spending, savings and bills to see.
Weekly review compares seven household calendar dates with the preceding
week and shows outstanding bills for the next seven dates. Open a category
to review posted entries and refunds. Plan fixed, flexible
and irregular expenses, check the weekly pace and review a monthly cap
from a seven-day target. Compare two named cash-flow scenarios, explore
possible shortfalls and track a savings goal against an account. Reports includes interactive cash flows
and a set of English questions answered locally with supporting entries.

Household members can keep accounts private. Optional authenticator checks,
private receipts, personal alerts, reviewed statement imports and scoped CSV
and JSON exports are included in the development branch.

The [household pricing plan](docs/roadmap/P14-pricing.md) explains what
stays free, how to test the cost of bank updates and which evidence is
needed before a paid pilot. The current app has no checkout.

## What the development candidate includes

Before publication, verify the [current schema contract and migration counts](docs/RELEASE.md)
and the matching Edge revision.
The [Activity search migration](supabase/migrations/20261225060000_find_activity_by_words.sql)
uses PostgreSQL 17's built-in Unicode support. Hosted verification,
physical-device checks and signed store distribution are pending.
[Verification record](docs/PRODUCT_REVIEW.md#current-release-candidate)

- **[Import](docs/roadmap/P8-connectivity.md#review-a-bank-statement)** accepts
  CSV, OFX, QFX, QuickBooks Web Connect (QBO) and CAMT.053 files. Review the destination and duplicate or pending
  matches before importing posted transactions. SimpleFIN Bridge is a
  disabled-by-default, on-demand preview for users with existing Bridge access.
- **[Bank connections](docs/roadmap/P8-connectivity.md#finish-a-saved-authorization)**
  can finish an eligible saved Plaid authorization in the original sign-in.
  After confirming the connection, use **Refresh banks** to import accounts and activity.
  For missing or unsupported banks, reuse a compatible account from **Import
  statements** and review the suggested destination before saving.
- **[Activity](docs/roadmap/P1-smart-transactions.md#find-a-purchase)** shows
  newer recorded purchases first within each transaction date. Splits keep
  the original purchase’s place in the list. Search for `coffee seattle` to
  match both words in one purchase, including a merchant name and a note.
  Account Activity has its own search.
- **[Credit center](docs/CREDIT_CENTER.md)** keeps manual scores and your
  report-review dates private. Score histories show source, model and age.
  Official U.S. resources handle report requests, disputes and freezes.
  In-app report requests are restricted to fictional test data.
- **[Bills](docs/roadmap/P4-recurring-bills.md)** lets you confirm a single
  eligible posted renewal for a subscription saved from an estimate, inspect
  verified spending by posting month and use cancellation guides. Concierge
  intake starts disabled.
- **[Goals](docs/roadmap/P5-goals.md)** tracks savings against linked balances
  or recorded contributions. Check an interrupted goal save before retrying.
  Record or skip amounts already due before changing a contribution plan.
  Goal activity supports Undo for the latest eligible private contribution.
  Automated schedules are restricted to tests.
- **[Investments](docs/roadmap/P7-investments.md#compare-account-returns)**
  compares time-weighted returns on two eligible accounts using verified
  balance and cash-flow records for the same dates and currency.
- **[Receipt scanning](docs/ANDROID_RECEIPTS.md)** reads prices on the device
  with Apple Vision or the bundled Android English model. Review the items
  and split before saving. Web supports pasted and typed prices.

See the [roadmap](docs/PRODUCT_ROADMAP.md), [product review](docs/PRODUCT_REVIEW.md),
[architecture](docs/IMPLEMENTATION_PLAN.md) and [release procedure](docs/RELEASE.md).
The [mobile checks](docs/IOS_ANDROID_PLAN.md), [store builds](docs/STORE_BUILDS.md)
and [store submission drafts](docs/STORE_SUBMISSION.md) cover distribution readiness.

**Contributing?** [AGENTS.md](AGENTS.md) is the single guide — onboarding, test
accounts (Plaid sandbox), E2E testing, the PR workflow, and how credentials are
stored and accessed. It is the guide for people as well as agents;
[CONTRIBUTING.md](CONTRIBUTING.md) points there.

## Worktree-first development

All feature work and verification — including code, documentation, tests, and
browser E2E testing — must happen in a dedicated Git worktree. Treat the primary
`main` checkout as read-only and keep it clean; use it only to inspect or
synchronize branches. Start each task from the latest remote branch:

```bash
git fetch origin
git worktree add ../mintea-<topic> -b codex/<topic> origin/main
cd ../mintea-<topic>
```

Open the pull request from that worktree and merge through the normal PR flow.

---

## Getting started

### 1. Install

Use the latest Node 22 release and npm to match CI. Tests need Node
22.15 or later for TypeScript loading and module hooks.

```bash
npm install
```

### 2. Get credentials

Two ways. **If you have access to the credentials vault** (a private, invite-only
repository — ask @z26zheng), clone it *beside* this checkout, never inside it, and
run its installer:

```bash
git clone https://github.com/z26zheng/vault.git    # from the PARENT directory
cd vault/Mintea && ./install.sh
```

That writes both `.env.local` files for you, and steps 3 and 4 are already done —
skip to *Run it*.

**Otherwise, set up your own project**, which needs no permission from anyone and
keeps your data entirely separate. Continue with steps 3 and 4.

### 3. Create a Supabase project and apply the schema

```bash
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

`supabase db push` applies the migration history, including the schema, row-level
security, signup trigger and default category tree.

### 4. Point the app at it

```bash
cp apps/mintea/.env.example apps/mintea/.env.local
```

Fill in `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` from
**Project Settings → API**. Both are public client settings. Row-level
security controls access to personal records.

For local web development with a hosted Supabase project, also set
`EXPO_PUBLIC_MINTEA_WEB_ORIGIN=http://localhost:8081` in
`apps/mintea/.env.local`. Use the exact origin shown in your browser,
including its port. In the hosted project's **Authentication → URL
Configuration**, allow the exact loopback origin and required paths
`/auth/callback` and `/reset-password` with the applicable `flow` and
`attempt` values. The [Auth return allowlist](docs/RELEASE.md#auth-return-allowlist)
lists the URL shapes. On the shared development project, ask a maintainer
to verify the matching routes. Keep the hosted **Site URL** at its published
address. Set `EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN=false` for an email-only
web build.
Check [email delivery](#transactional-email) for your test inbox. Restart Expo
after changing the local settings, and open confirmation and recovery links
in the same browser profile and origin that started the request.

Without the public Supabase settings, `npm run web` offers an interactive demo
with fictional records on the developer setup screen. For the full web homepage,
[serve the exported demo](#try-the-web-demo-locally).

### 5. Deploy the Edge Functions

```bash
cp supabase/.env.example supabase/.env.local     # add your Plaid + RentCast keys
supabase secrets set --env-file supabase/.env.local
supabase functions deploy
```

Only for your **own** project. The shared project uses the
[release procedure](docs/RELEASE.md). Check [production availability](docs/PRODUCTION_INTEGRATIONS.md)
before testing an optional service. Keep private provider settings in the
server environment. Address lookup and property estimates also require an
explicit switch per provider in the [Edge template](supabase/.env.example).

Optional at first — you can add manual accounts, transactions and properties
without either key.

Use `PLAID_SECRET_SANDBOX`, not a production secret. Which Plaid environment a call
uses is decided by the household (`households.plaid_environment`), not by anything in
that file, so also set your own household to sandbox before linking anything —
otherwise Link connects a **real bank** and creates a real, billable Item:

```sql
update households set plaid_environment = 'sandbox' where id = '…';
```

### Transactional email

Mintea uses Supabase Auth to create confirmation, recovery, email-change and
security-notification emails. The production plan uses Resend. Custom Auth
SMTP was still off at the December 27 check. Verify delivery to approved
external addresses before opening signup to the public. Product alerts and
[welcome mail](docs/WELCOME_EMAIL.md) have independent controls.

1. Verify Mintea's sending domain in Resend (SPF and DKIM; add DMARC too).
2. In **Supabase → Authentication → SMTP Settings**, enable custom SMTP and use
   Resend's SMTP credentials (`smtp.resend.com`, port `465`, username `resend`,
   and a Resend API key as the password). Set the sender name to **Mintea**
   and use a verified address on the sending domain. Template sync leaves
   these settings unchanged.
3. Publish the version-controlled templates to hosted Supabase. The paths in
   `supabase/config.toml` apply the same templates to local Supabase/Inbucket:

```bash
SUPABASE_PROJECT_REF=YOUR_PROJECT_REF npm run email:templates:push
```

The command uses `SUPABASE_ACCESS_TOKEN`, validates every local template, and
updates only the corresponding subjects, HTML bodies and security-notification
flags through the Supabase Management API. Published security notices use
`https://mintea-ai.app/help` by default. For another deployment, set
`EXPO_PUBLIC_MINTEA_SITE_URL` to its public HTTPS origin when running the command.
Local and self-hosted Auth instances that load the HTML directly use their
configured Site URL.

4. Run the [read-only production check](docs/AUTH_EMAIL.md) to compare all
   six templates, security notices, sender, SMTP and Auth return rules with
   the pinned project. Verify delivery separately. Use a controlled delivery
   to check that the inbox shows **Mintea**, the
   sender address is verified and the action opens the approved origin.
   Check support replies separately. Inbound forwarding alone cannot send a
   reply from the public address. [Release checks](docs/STORE_SUBMISSION.md#sign-in-and-email-display-names)
5. Keep local development and mock E2E in log-only mode:

```bash
EMAIL_DELIVERY_MODE=log
```

This is the default and records delivery metadata without contacting Resend.
The disposable fixture identity `mintea-e2e@example.com` is intentionally
undeliverable by design; log-only mode is not a bounce or suppression list.
Set `EMAIL_DELIVERY_MODE=send` only in a controlled environment that has a
verified sender domain, then add the server-side secrets:

```bash
supabase secrets set EMAIL_DELIVERY_MODE=send
supabase secrets set RESEND_API_KEY=…
supabase secrets set EMAIL_FROM="Mintea <notifications@YOUR_DOMAIN>"
supabase secrets set EMAIL_REPLY_TO="support@YOUR_DOMAIN"
```

Never put the Resend key in `apps/mintea/.env.local` or an `EXPO_PUBLIC_*`
variable. Application emails use `supabase/functions/_shared/email.ts`, which
sends both HTML and plaintext and requires an idempotency key for safe retries.
The welcome message is the only current direct-send exception: it is an account
onboarding message, not a notification about household financial state. Any
future budget, connection-health, import, or other product alert must be generated
from P11's in-app notification store and use email only as a delivery channel.
The authenticated `email-welcome` function accepts POST and resolves the
recipient from the caller’s Supabase account. It checks address suppression
and returns a status of `suppressed`, `log-only` or `accepted`. Provider acceptance
cannot confirm inbox delivery. Delivery logs omit message text, addresses,
provider IDs and retry keys.

Product alerts require email opt-in in Alerts. The dispatcher rechecks
preferences and active conditions before sending. The server uses the durable
`notifications` and `notification_deliveries` tables. The local browser fixture
for the first alert paths is available at `/dev/notifications`: trigger the
over-budget/unallocated-income path, trigger family-member joined and left, then
queue the unread alerts. The page uses mock data and reports the outbox keys in
log-only mode; it does not contact Resend or deliver to Gmail. Real alert email
requires the notification migration and Edge Functions to be deployed in a
controlled environment with `MINTEA_NOTIFICATION_EMAIL_ENABLED=true` and
`EMAIL_DELIVERY_MODE=send` set on the Edge runtime. The live dispatcher returns
a retryable pause and preserves queued alerts when either setting disables
sending. The local mock queue and the live condition evaluator remain
available with delivery paused.

### 6. Run it

```bash
npm run web
```

```bash
npm run ios
```

```bash
npm run android
```

`npm run web` works immediately. The native targets need a development build
(`npx expo prebuild && npx expo run:ios`) because the Plaid SDK ships native code —
Expo Go can't load it. Start EAS in `apps/mintea`. See the [device test
matrix](docs/IOS_ANDROID_PLAN.md#device-acceptance) for the native welcome,
CSV picker, receipt photos, sharing, device lock and mobile sign-in checks.
Keep `ios.enableSceneSupport` enabled with SDK 57 when building for iOS 27.

> **iOS needs Xcode 26 or newer.** Expo SDK 57's `expo-modules-jsi` package declares
> `swift-tools-version: 6.2`, which ships with Xcode 26. On Xcode 16.x the build fails
> during the `Build ExpoModulesJSI xcframework` phase with:
>
> ```
> package 'apple' is using Swift tools version 6.2.0 but the installed version is 6.0.0
> ```
>
> `expo prebuild` and `pod install` both succeed on Xcode 16 — only the compile step
> is blocked.

---

## Architecture

```
apps/mintea/       Expo app — the only place with UI or platform APIs
packages/core/     Domain logic, typed queries, money math. No UI, no platform imports.
supabase/
  migrations/      Schema + RLS
  functions/       Server-side code for Plaid, property data, accounts and alerts
```

**The rule that keeps this portable:** `packages/core` may never import `react-native`,
`expo-*`, or `react-dom`. Platform differences live in `apps/mintea/lib`, or in
`.web.tsx` / `.tsx` file pairs that Metro resolves per target — `components/PlaidLink.tsx`
(native SDK) and `PlaidLink.web.tsx` (Plaid Link JS) are the worked example.

### Why there is any server-side code

Plaid's `client_secret` and per-Item `access_token` cannot ship in a frontend bundle —
they are extractable from any web bundle or decompiled APK, and they grant access to
every connected account. The following Deno functions handle the bank connection. Account deletion can also revoke outstanding connections.

| Function | Does |
|---|---|
| `plaid-link-token` | Creates the Link token (and update-mode tokens for re-auth) |
| `plaid-exchange` | Exchanges the public token, stages the grant, saves the connection and handles reviewed recovery. A normal Link success also attempts initial sync. |
| `plaid-sync` | Syncs transactions and reads cached Production balances. Supports live Sandbox balances. |
| `plaid-webhook` | Syncs transactions and free cached balance snapshots |
| `plaid-remove` | Disconnects an Item |

Reading transactions, editing categories and adding manual accounts go
straight from the app to Postgres over PostgREST, protected by RLS.

New production connections start paused. The [pilot budget](docs/PLAID_PILOT_BUDGET.md)
requires a specific reader, household and server allowance. The legacy hosted
workers predate these safeguards. [Check the installation](docs/RELEASE.md#inspect-the-deployed-integrations)
before relying on them.

Ordinary refreshes use cached Production balances, including for a single
bank. Reconnecting checks consent and syncs activity. The free client has
no live Production balance action. A future request needs specific user
confirmation and [household and service caps](docs/PLAID_BALANCE_COSTS.md)
in addition to the per-Item hourly limit.
Transaction webhooks use the free cached `/accounts/get` endpoint instead, preserving
automatic balance history without turning Plaid's background polling into per-request
Balance charges. If only some balances arrive, Mintea keeps the last recorded
amounts for the other accounts. [Balance refresh checks](docs/roadmap/P8-connectivity.md#when-some-balances-stay-the-same)

For banks that open an external sign-in page, follow the
[Plaid return checklist](docs/RELEASE.md#bank-connection-returns).
The optional web handoff is limited to Sandbox test builds. iOS uses
its own Universal Link and Android uses its registered package name.
The December 27 Plaid review found the expected Android package and an
empty redirect list. Verify both return hosts before registering links.

### Sandbox and production, side by side

**The Plaid environment is a property of the household, never of the deployment
and never of a request.** `households.plaid_environment` decides which
environment a new connection is made in, and each Item stores the environment it
was created in, so every later sync, balance refresh and disconnect uses the same
one. One project therefore serves both at once: a test household can run the full
Plaid Sandbox matrix while real households keep syncing production banks.

To move a household, as the operator:

```sql
update households set plaid_environment = 'sandbox' where id = '…';
```

Clients cannot write that column — the `authenticated` grant covers `name` only —
so a household can neither promote itself into creating real, billable Items nor
demote itself and break its own syncing.

Because it lives on the household, the environment is the same on web, the Android
emulator and the iOS simulator; there is no device-level setting. **Confirm it says
`sandbox` before opening Plaid Link on any of them** — on a production household
Link connects a real bank and creates a real, billable Item, and uninstalling the
app does not undo that. The link token is the second confirmation: sandbox sessions
return `link-sandbox-…`, production ones `link-production-…`.

Set `PLAID_SECRET_SANDBOX` and `PLAID_SECRET_PRODUCTION` as needed;
`PLAID_CLIENT_ID` is shared. The older single `PLAID_SECRET` still works as a
fallback. There is no `PLAID_ENV`: a deployment-wide switch is what made Sandbox
testing impossible, and its `sandbox` default meant one unset secret could point
production access tokens at the wrong host and make every call fail as though the
connection were already gone.

### Security

- Access tokens live in `plaid_item_secrets`: RLS enabled, **zero policies**, so no client
  JWT can read a row. Only the service role, which exists solely as an Edge Function
  secret, can reach it.
- Plaid webhooks verify the ES256 `Plaid-Verification` JWT and check its
  `request_body_sha256` claim against the body actually received, so the one
  publicly-reachable function can't be spoofed. The body is parsed before the
  signature is checked — unavoidably, since the verification key endpoint is
  environment-specific and the Item has to be resolved to know which key to
  ask for — but nothing is trusted or acted on until the check passes, and a
  forged webhook naming a sandbox Item is still checked against sandbox's key.
- Financial records require household membership and, where relevant, account visibility or ownership. Personal preferences and plans also check the current user.
- `households.plaid_environment` is operator-only. RLS cannot express that
  restriction, because the row legitimately belongs to the user, so the
  `authenticated` UPDATE grant is narrowed to the `name` column instead.

### Conventions worth knowing

- **Ledger amounts use integer cents** (`amount_cents bigint`). Holdings
  accept fractional quantities and prices and round the position value to cents.
- **Balances and activity are separate.** Recording manual transactions,
  transfers or importing a statement leaves balances unchanged. Reconcile
  balances from Accounts. Holdings provide a breakdown of an investment
  account and do not increase its net worth a second time.
- **Spending uses posted activity.** Expense-category credits reduce spending.
  Transfers, pending charges and hidden activity stay out. Compare like
  currencies and use USD for the monthly budget.
- **Negative means money left the account.** Plaid's sign is the opposite and is flipped
  once, at ingest.
- **Account balances store their signed contribution to net worth** — a credit card with
  $500 owed stores `-50000` — so net worth is a plain `SUM`. The UI re-derives "owed"
  from `is_asset`.
- **Household data is scoped by membership.** Account visibility also restricts
  which balances and transactions each member can see.

---

## Real estate

A property is an ordinary account of type `real_estate` with a companion
`property_details` row holding its address and valuation state — so it flows
through net worth, the balance history and the accounts list with no special
cases. Its mortgage stays a separate `loan` account, which is what makes equity
visible rather than netted away.

Enter a US address and value in USD to add a property manually. Address
lookup and valuation are optional. A lookup shares the submitted search
with Photon by Komoot and, if needed, the US Census Geocoder. Asking for an
estimate sends the property address and supplied details to RentCast.
Saving manually needs neither provider.

RentCast uses an Edge Function secret for deployments that offer estimates.

```bash
supabase secrets set RENTCAST_API_KEY=…
```

- The owner can request a single estimate or separately allow future monthly
  refreshes. Saving a manual value revokes that permission. Older estimates
  keep their RentCast label and require fresh consent for future refreshes.
  Update older Mintea apps before requesting a new estimate for a saved property.
  The current app lets you review the saved details before sending the address.
- Property creation and valuation changes save the account, valuation details,
  and reporting-date snapshot together. Enter a purchase price and date to
  add an estimated monthly history between purchase and the current value.
- Property details are private by default. Sharing with the household lets
  household members see the stored address, value, and history. The owner
  controls the valuation and sharing.

Coverage is US-only, and note that storing a home address makes the database
meaningfully more sensitive than it was — RLS covers it, but the stakes on that
table are higher.

## Deployment

Follow the [release procedure](docs/RELEASE.md) for an existing project.
The first upgrade temporarily pauses bank workers and legacy writes. Rehearse
the migrations with synthetic data. Ambiguous historical cleanup rules will be paused and historical usage
counts reset. Automatic property refresh needs renewed permission. Confirm
the Authenticator configuration and the PostgREST pre-request check described
in [P0](docs/roadmap/P0-data-trust.md#authenticator-sign-in). Apply the
financial access policy to each new client-readable table.

PRs targeting `main` check the migration history, both workspaces, unit
tests, Edge Functions, web output, generated mobile projects and native
bundles. These checks work without bank credentials. Demo builds can omit
both public client settings.

Configure `SUPABASE_ACCESS_TOKEN` only in the [main-only GitHub environment](docs/RELEASE.md#backend-deployment-credentials)
for Mintea’s backend. On a populated database without a published backend
revision, merging performs a preflight only. The owner authorizes the
[upgrade or retry](docs/RELEASE.md#start-the-initial-upgrade) after checking
recovery. Vercel can publish from its Git integration.
Set both public client values in Vercel's production environment. Keep
system variables enabled for the production check. A separate GitHub
deployment job runs only when all three Vercel credentials are configured.
To enable that job, follow these steps.

1. Create the project once from the repo root:

```bash
npx vercel link
```

2. Read the ids it writes and add them to GitHub:

```bash
gh secret set VERCEL_TOKEN        # from vercel.com/account/tokens
gh secret set VERCEL_ORG_ID       # orgId in .vercel/project.json
gh secret set VERCEL_PROJECT_ID   # projectId in .vercel/project.json
```

3. Add the client config so the deployed app can reach Supabase. These are public
   values — RLS is the security boundary, not the anon key:

```bash
gh secret set EXPO_PUBLIC_SUPABASE_URL
gh secret set EXPO_PUBLIC_SUPABASE_ANON_KEY
```

`vercel.json` already points Vercel at the monorepo build (`apps/mintea/dist`) and
rewrites unknown paths to `index.html`, which an Expo Router SPA needs for deep links
like `/transactions` to survive a hard refresh.

In Supabase → Authentication → URL Configuration, set the production **Site URL**
and allow the deployed origin’s `/auth/callback` (signup confirmation and Google)
and `/reset-password` (password recovery) routes. Use the
[Auth return allowlist](docs/RELEASE.md#auth-return-allowlist) for exact web
origins, native returns, enabled email changes, and the generated query
variants. Open the email link in the same browser profile or app
installation where the request started, since Supabase stores the PKCE
verifier there.

Public metadata, production Family invitations and product email links default
to `https://mintea-ai.app`. Pin `EXPO_PUBLIC_MINTEA_SITE_URL` in Vercel and EAS
and `MINTEA_APP_URL` in Edge Functions to the same approved HTTPS origin. For
an independent deployment, set these values to that deployment's origin.
Check sign-in, password recovery, email change, Family invitations and
email links on that domain before promotion. [Release procedure](docs/RELEASE.md)

## Try the web demo locally

Download `web-dist` from a trusted Mintea pull request's **Typecheck and build
web** CI job. Extract the artifact, then point the script at the directory that
contains `index.html`, `_expo` and `static`. With Node 22.15 or later, the
downloaded build can run without installing npm dependencies.

```sh
node scripts/serve-web-demo.mjs /path/to/extracted/web-dist
```

To build the demo yourself, start in your development worktree with the
workspace dependencies installed.

```sh
sh scripts/build-web-demo.sh
node scripts/serve-web-demo.mjs
```

Open the printed loopback URL for the homepage, or add `/preview` for the
interactive sample. `/help`, `/privacy` and `/delete-account` also open directly.
The demo uses fictional records and the purchase planner keeps inputs in the
open page. Stop the server with Ctrl+C.

## Commands

| Command | Does |
|---|---|
| `npm run web` | Dev server at http://localhost:8081 |
| `npm run ios` / `npm run android` | Native development build |
| `npm run typecheck` | Typechecks both workspaces |
| `npm run db:push` | Applies migrations |
| `npm run db:types` | Regenerates `packages/core/src/types/database.ts` from the live schema |
| `npm run fn:serve` | Runs Edge Functions locally |
| `npm run fn:deploy` | Deploys Edge Functions |
| `npm test` | Unit tests plus executable migration tests (PGlite, no Docker) |

## End-to-end testing

Covered in **[AGENTS.md](AGENTS.md)** — choosing a test identity, the Plaid
sandbox credentials, the fixture lifecycle commands, disposable sandbox users,
and native E2E on the Android emulator and iOS simulator.

It lives there rather than being repeated here so there is exactly one copy to
keep correct.

## Notes

- Local Supabase (`supabase start`) needs Docker. Without it, develop against a hosted
  project — the flow above assumes that.
- If `pod install` fails with `Unicode Normalization not appropriate for ASCII-8BIT`,
  your shell locale isn't UTF-8. Run it as
  `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install`.
