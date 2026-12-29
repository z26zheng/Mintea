# Agent and contributor instructions

**This file is the single source of truth for working on Mintea** — onboarding,
test accounts, testing, E2E, and how to send pull requests. It applies to
everyone, human or agent. `CONTRIBUTING.md` points here; `README.md` covers what
the app is and how it is architected, and is worth reading first.

Keep it that way. When a rule changes, change it here and nowhere else: this
guide was previously split across three files, and the copies drifted until a
hard requirement for E2E access survived only in a script's docstring.

## Rules for agents

Everything below this section applies to agents too. These are the additional
constraints that come from not being the human who owns the accounts:

- **You cannot complete onboarding unaided.** Creating a Supabase account and
  running an interactive `supabase login` belong to the user. Neither vault
  access nor repository access can be granted to yourself.
- **Never place the E2E sign-in link in a commit, PR, issue, chat, screenshot,
  or rendered command output.** This repository is public, so anything written
  to it is disclosed on push, before review. Generate the link only when the
  user has explicitly approved a secure delivery destination; otherwise ask the
  maintainer to run the command and deliver it themselves.
- **Do not run `clone` or `teardown` to get yourself signed in.** If `login`
  reports the identity does not exist, the fixture was torn down — say so and
  stop. Re-creating it is the user's decision.
- **Never handle a production credential.** If a task appears to need one, raise
  it before starting; there is almost always a sandbox path to the same result.

## Worktree-first rule

Every code, documentation, test, and browser E2E task must start in a dedicated
Git worktree. Do not edit files or run feature verification from the primary
`main` checkout; keep it clean and use it only for branch inspection and
synchronization. Create the worktree from the latest remote branch:

```bash
git fetch origin
git worktree add ../mintea-<topic> -b codex/<topic> origin/main
cd ../mintea-<topic>
```

Commit and push from the worktree, open a pull request, and merge through the PR
flow. Remove the worktree after the branch is no longer needed.

## Onboarding

1. **Prerequisites** include a current Node 22 release (22.15 or later), npm, and the
   [Supabase CLI](https://supabase.com/docs/guides/cli). Python 3 as well if you'll
   run the E2E fixture scripts in `scripts/` — macOS and most Linux distributions
   ship it. For iOS builds you also need
   Xcode 26+ (see the README's toolchain note); Docker only if you want a fully local
   database via `supabase start`. You need your own free
   [Supabase](https://supabase.com) account only if you're taking the self-serve path
   in step 2.
2. **Get credentials.** Shared development credentials live in a private, invite-only
   vault repository. Ask Ziyou (@z26zheng) for access with your GitHub username, then
   clone the vault **beside your Mintea checkout, not inside it**, and run its
   installer:

   ```bash
   npm install                                        # in the Mintea checkout
   cd ..                                              # the PARENT directory
   git clone https://github.com/z26zheng/vault.git
   cd vault/Mintea && ./install.sh
   ```

   That writes `apps/mintea/.env.local` and `supabase/.env.local`, both gitignored.
   In practice only the first matters: it carries the Supabase URL and anon key,
   which is everything normal feature work needs.

   **You almost certainly don't need Plaid or RentCast credentials.** The app
   never sees one — every Plaid call goes through an Edge Function that holds the
   secret server-side. The hosted workers can lag the development branch.
   [Check the deployment](docs/RELEASE.md#inspect-the-deployed-integrations)
   before testing behavior that depends on a particular version. `supabase/.env.local`
   feeds only `npm run fn:serve`, which runs the functions locally and needs
   Docker. So it matters just if you're editing an Edge Function locally, or
   deploying functions to your own Supabase project. Expect it to be empty.

   The location matters: the vault's files are named `*.env`, which the Mintea
   `.gitignore` patterns for `.env*` do not match. `vault/` is ignored as a safety
   net, but keeping it outside the checkout entirely is the habit worth having.

   Prefer to stay independent, or waiting on access? You can run entirely on your own
   free Supabase and Plaid sandbox accounts instead; see
   *[Credentials and secrets](#credentials-and-secrets)* below.
3. **Verify the toolchain** before touching code:

   ```bash
   npm run typecheck && npm test && npm run web
   ```

   The welcome screen and demo work without a backend. For local signup,
   password recovery or Google sign-in against hosted Supabase, follow the
   [local web setup](README.md#4-point-the-app-at-it). Verify both public
   Supabase values, the exact loopback `EXPO_PUBLIC_MINTEA_WEB_ORIGIN`, and
   the matching callback and recovery rules on the hosted project. On an
   additional origin, the rule must match the submitted query as well as
   the path. Copy the [Auth return rules](docs/RELEASE.md#auth-return-allowlist)
   for your origin. Keep `[?]` before `flow` and the full `attempt` pattern.
   Supabase URL Configuration rejects backslashes. Restart Expo
   after changing `apps/mintea/.env.local`.

## Test accounts

### App account (Supabase auth)

There is no shared **password-based** developer account. For normal feature work,
create your own account through the app's **Sign up** screen — a plus-address like
`you+mintea-dev@gmail.com` keeps it distinguishable from your real accounts. That
account gets its own household and cannot see another household's data, including the
shared E2E fixture, because RLS keeps them isolated.

The shared fixture `mintea-e2e@example.com` has no password. Use a
[fresh Sandbox user](#fresh-disposable-sandbox-users) for a browser or
mobile sign-in. A standalone admin link lacks the code verifier created by
a Mintea sign-in attempt. The web client rejects unbound token returns.

If the confirmation email doesn't arrive: on **your own** project, confirm the user
yourself in the Supabase dashboard under **Authentication → Users**. On the **shared
dev** project, vault access does not include dashboard access, so ask Ziyou to confirm
it (or to add you to the Supabase project if you'll be doing this often).

Two rules that matter more than they look: **never use real financial credentials or
real bank logins in development**, and **never put real personal financial data into
the shared dev project** — everyone with vault access can read it.

### Bank accounts (Plaid sandbox)

Development runs against **Plaid sandbox**, which never touches real banks.

Which environment you get is a property of your **household**, not of a secret or a
setting you control: `households.plaid_environment` decides it, each connection is
stamped with the environment it was created in, and clients cannot write that column
by design. So before you link anything, ask Ziyou to flag your test household as
`sandbox` — otherwise a Link flow would connect a **real bank** and create a real,
billable Item. The shared E2E fixture is already sandbox; a newly created personal
household is not guaranteed to be.

Once your household is on sandbox: when the app opens Plaid Link, pick any
institution and sign in with Plaid's public sandbox test account:

| Field | Value |
|---|---|
| Username | `user_good` |
| Password | `pass_good` |
| MFA code (if asked) | `1234` |

This yields a full set of fake accounts (checking, savings, credit card) with
generated transactions — enough to exercise sync, categorization, and net worth end
to end. Other sandbox personas (error states, MFA variants) are listed in
[Plaid's sandbox docs](https://plaid.com/docs/sandbox/test-credentials/).

### Property valuations (RentCast)

Optional. Without a key, properties are valued by hand and everything else works.
The free tier needs no card — see the README's *Real estate* section.

## Testing

### Unit tests

```bash
npm test
```

The full suite runs two files at a time because many tests start an isolated
PostgreSQL database in memory. To run a single file, use
`node --experimental-strip-types --test tests/overviewLayout.test.mjs`.
The tests import
TypeScript source directly. That imposes one non-obvious constraint: **a module
imported by a test may not have relative *runtime* imports** — Node's ESM resolver
wants file extensions the type-stripper doesn't add, so they fail with
`ERR_MODULE_NOT_FOUND` on an extensionless path. `import type` is fine (it's stripped
entirely), and package imports (`date-fns`, …) are fine. In practice: keep pure,
testable logic in `packages/core/src/domain/*` free of relative runtime imports, and
re-export it from wrapper modules that need runtime wiring.

### Optional local authentication integration check

Use a disposable GoTrue database and loopback SMTP capture for this check.
Configure GoTrue with email autoconfirm, a fresh signing key, and the loopback
origin as its site URL. If the fixture uses a separate return origin, allow its
exact password recovery rules from the [Auth return allowlist](docs/RELEASE.md#auth-return-allowlist).
Expose the GoTrue API under `/auth/v1`. The mail capture fixture must return
`{"link":"<local verification URL>"}` from its operator-selected HTTP endpoint
when a message is available, or HTTP 404 while it waits. The fixture keeps all
mail local. Use a freshly generated anon key for this instance, stored in a
private local file.

```sh
MINTEA_LOCAL_AUTH_QA=1 \
  MINTEA_LOCAL_AUTH_URL="$LOCAL_AUTH_ORIGIN" \
  MINTEA_LOCAL_AUTH_MAIL_URL="$LOCAL_MAIL_CAPTURE_ENDPOINT" \
  MINTEA_LOCAL_AUTH_ANON_KEY_FILE="$LOCAL_ANON_KEY_FILE" \
  node --experimental-strip-types scripts/test-local-auth.mjs
```

The script uses the real Supabase SDK and Mintea auth provider with an in-process
browser harness. It checks password sign-in, rejects a stale reader after an
account switch, completes a signed-in PKCE password reset through the captured
email, and changes the signed-in reader during a second password update. It
checks that signing out other devices revokes a second login for the same
account while retaining the requesting browser, its shared tab and an
unrelated account. It verifies that only the initiating account’s password
changed, that online sign-out invalidates the original refresh token and
that offline sign-out clears the device. It creates fictional accounts in the
disposable database and prints status messages. Credential files and captured
messages belong outside version control.

For a separate authenticator run, start with an empty local mail queue.
Require email confirmation, turn off email autoconfirm and enable TOTP
enrollment and verification on the disposable GoTrue instance. This fixture
can submit a bare loopback `/auth/callback` in addition to Mintea's
query-bearing signup return. Run the same command with
`MINTEA_LOCAL_AUTH_MFA=1`. This checks enrollment, sign-in, renewal and
sign-out during a delayed challenge. Keep the authenticator seed, codes
and all links inside the fixture. Stop and remove the fixture after each
mode, including its database and temporary credentials.

For an email address change, use a disposable local instance with signup
confirmation enabled, email autoconfirm off, Secure Email Change on and
an empty SMTP capture queue. Allow the return path `/auth/email-change`.
The fixture must return both `link` and `to` for each captured message.
Add `MINTEA_LOCAL_AUTH_EMAIL_CHANGE=1` to the command above. The test
checks both link orders, continued access after a refresh and the original
account ID. Never print captured links or use a hosted mail service.

For the native email-return rehearsal, require signup confirmation with
email autoconfirm off, start with an empty SMTP capture queue, and set the
fixture's minimum SMTP interval to one second or less. Add the two-slash
native signup and recovery rules from the
[Auth return allowlist](docs/RELEASE.md#auth-return-allowlist) to the
disposable GoTrue instance. Run from the repository root with the
existing Node workspace dependencies installed:

```sh
MINTEA_LOCAL_AUTH_QA=1 \
  MINTEA_LOCAL_AUTH_NATIVE=1 \
  MINTEA_LOCAL_AUTH_URL="$LOCAL_AUTH_ORIGIN" \
  MINTEA_LOCAL_AUTH_MAIL_URL="$LOCAL_MAIL_CAPTURE_ENDPOINT" \
  MINTEA_LOCAL_AUTH_ANON_KEY_FILE="$LOCAL_ANON_KEY_FILE" \
  node --experimental-strip-types scripts/test-local-auth.mjs
```

The Node harness uses the real Supabase SDK, Expo's standalone URL builder
and the native provider and session storage adapters. It supplies in-memory
keystore and legacy storage and delivers the captured return URL through
simulated iOS and Android launch and live-link events. It verifies signup,
confirmation resend, signed-out and signed-in password recovery, rejection of
stale and reused links, and continuation of a deletion review for the verified
reader. The review check does not delete accounts. The harness verifies the
application logic in Node.
Use a simulator or emulator separately to exercise OS link dispatch and secure
storage, and repeat on signed physical devices with the intended hosted Auth
configuration before release.

To verify a signup confirmation from a different device, switch off email
autoconfirm **only in the disposable fixture**. Use the loopback signup and
confirmation resend return rule, empty the local mail queue and set the
fixture’s SMTP minimum interval to one second or less. Run the same command with
`MINTEA_LOCAL_AUTH_CONFIRM_RESEND=1`. The check requests a replacement
email, redeems the fresh link from separate client storage and verifies
that the family invitation survives. Never print the verification links.
Stop the fixture and remove its database and credentials after the checks.

### Optional local account deletion check

On macOS or Linux, install the workspace dependencies and make PostgreSQL 17
(`initdb`, `postgres`, and `psql`, with `pgcrypto` and `pg_trgm`) and PostgREST 16
available on `PATH`. Run as a regular user from the repository root.

```sh
MINTEA_LOCAL_DELETION_QA=1 node --experimental-strip-types scripts/test-local-account-deletion.mjs
```

If the binaries are elsewhere, set `MINTEA_LOCAL_LEDGER_PG_BIN` to the
directory containing the PostgreSQL binaries and `MINTEA_LOCAL_LEDGER_POSTGREST`
to the PostgREST executable. Set `MINTEA_LOCAL_LEDGER_PSQL` to the `psql` executable
if it is installed separately. The script starts a disposable database on
private Unix sockets, applies migrations and creates fictional household
members. It removes its temporary files on completion, SIGINT or SIGTERM.

Separate sessions hold records during review and final cleanup. The check
also races a Family role change against deletion, repeats a partially
completed cleanup and verifies the remaining member’s ledger and subscriptions.
It simulates connection acknowledgements and authentication. It never
contacts a hosted account, a bank or an identity provider.

### Optional local ledger integration check

Use the same local database binaries for the ledger check.

```sh
MINTEA_LOCAL_LEDGER_QA=1 node --experimental-strip-types scripts/test-local-ledger.mjs
```

The check uses Mintea's ledger queries through the real Supabase SDK and
PostgREST. It discards successful HTTP replies to verify that a category
update can be checked and undone from a second session for the same editor.
It also checks household and account visibility through direct REST reads,
stale Family reviews, exact description replacement retries, invalidation of
an earlier category Undo and paired transfer descriptions with unchanged
balances. Change the account from Private to Family and back in separate
cases. The original owner still has access, but neither Check nor Undo
may accept an old receipt while the audience differs. The fixture supplies
synthetic session claims and exercises the database and client queries.

For private purchase moves, the fixture holds a write open, starts a
second client's outcome check, and drops the original reply. The check
must find one committed move. A review that expires while waiting for
a database lock must fail. Changing the destination to Family during
a move must leave the purchase in its private account.

For CAMT.053, the fixture parses one fictional XML statement locally. It
previews the private purchase, drops a successful reply and checks the
receipt before retrying. The same request must save only one purchase.
Changing its format must fail. Verify that neither a Family member nor
an unrelated account can read the private transaction.

For plain and categorized CSV imports, move a matching posting to the other
adjacent day while a separate save waits on the database lock. The row
remains a possible match, but the old approval must add no transactions.
After fresh review, discard the successful reply. A second client must find
both imported rows through a read-only preview. Repeating the approval must
leave the ledger unchanged.

For a subscription cancellation, check the final charge before and after a
save with a lost reply. A second attempt must find the exact one-time bill.
Recheck after a duplicate, a changed cancellation, hiding each linked
account and deleting the bill. A different reader must never receive its ID.
The receipt table stays private.

The same run drops replies after recording and acknowledging private savings
contributions. It reopens the receipt with another client for the owner, checks
that a Family member cannot see or acknowledge it, and races two equal
amounts from the same goal revision. Only one request should change the
balance. Only its request and amount should match the receipt. A delayed
acknowledgement for the first receipt must leave the next one unread.

The correction scenario races two owner sessions against the same private
contribution and discards a successful Undo reply. Check the retained entry,
the reduced balance and the single revision change. Replaying the original
addition or looking it up must return `MT410`. A new deposit of the same
amount gets its own receipt. No bank transfer occurs.

For a private plan, record two equal weekly contributions. Drop the second
reply and replay it. Race that replay with two Undo calls and drop one
successful Undo reply. The original decision stays in the journal. The
plan has one active deposit and its next due date stays unchanged.
A later replay of the second Record returns `MT410`. Check that the
recent deposit lookup returns the first entry and another household
member cannot read the plan decisions.

For [private payment matches](docs/roadmap/P4-recurring-bills.md#confirm-a-posted-payment),
race two choices for the same bill and day. Check the winning match from
a second owner session and discard a successful reply. Confirm that reading
the result sends no new write. Remove the match and verify the ignored
debit, reopened date, unchanged ledger and unchanged balance. Share the
account and verify a stale private review cannot be applied.

For a detected subscription, post a second exact debit after preview and
verify both stale and refreshed confirmations fail while both debits qualify.
Hide the competing debit, then confirm and replay the remaining match. The
receipt stays private and confirmation leaves the ledger and balance unchanged.

For SimpleFIN Bridge, compare selected rows with repeated purchases in the
reader’s other bank and credit card accounts. The local ledger suite checks
per-account counts, posted rows, and reader and household boundaries through
PostgREST. It uses fictional ledger entries and never connects to a bank.

The disposable ledger must pass the same schema checks as the deployment
before any test data is loaded. In the backend release tests, change the
desk action default or replace the savings verification function and confirm
both the release check and local startup reject the change.

For [test savings schedules](docs/AUTOMATED_SAVINGS.md), hold an activation
on the preview row until either the review or source account verification
expires. Confirm both attempts leave the rule and event tables unchanged.
Renew verification, issue a fresh review and check exact replay. The local
ledger case observes PostgreSQL lock waits and uses synthetic accounts.

### E2E testing

There is no automated E2E harness yet (Playwright for web is the likely first
addition — talk to the maintainer before building one). E2E verification is manual,
against whichever project you set up in onboarding — the shared dev one or your own —
and always Plaid sandbox:

Choose the identity that matches the test:

- **Fresh, isolated data:** sign in with your personal Mintea account, have its
  household confirmed as `sandbox`, then link with Plaid's `user_good` / `pass_good`.
  Plaid generates fake accounts and transactions for that household only.
- **Shared fixture data:** use only a harness that supports an admin
  link and follow the [private delivery procedure](#e2e-fixture-lifecycle-maintainers).
  Never paste a link or token into the app, console, PR, issue, chat,
  screenshot or log — this repository is public, so anything committed or
  commented is world-readable immediately, before anyone reviews it. Creating or
  destroying a fixture requires a separate maintenance decision.

  **Only a maintainer can produce an admin link, and vault access is not enough.**
  `scripts/e2e_household.py` reads the project's `service_role` key through
  `supabase projects api-keys`, so it needs a linked project (`supabase link`) and
  a Supabase CLI logged into an account with access to the shared project itself.
  If you have the vault but not the Supabase project, the command fails at the CLI
  rather than in the script — that is expected, not a misconfiguration on your side.

  If `login` exits with `does not exist — run clone first`, the fixture has been
  torn down. Re-creating it is the separate maintenance decision referred to
  above, not a step on the way to signing in.

In both cases, `user_good` / `pass_good` belong inside Plaid Link. They are not
Mintea sign-in credentials.

### E2E fixture lifecycle (maintainers)

Use fictional data in a disposable development project. The legacy copy
tool duplicates a household, including financial rows. Only run it for
explicitly authorized fixture maintenance. Keep real household data out
of the shared development project.

```bash
python3 scripts/e2e_household.py clone      # create the test user and copy into it
python3 scripts/e2e_household.py login      # write an approved private link
python3 scripts/e2e_household.py status     # what exists right now
python3 scripts/e2e_household.py teardown   # remove the user and its household
```

Only use `login` for a compatible test harness. It uses the linked
Supabase project and CLI credentials. Get explicit approval for the
secure delivery destination before generating a link. Set
`E2E_LOGIN_LINK_FILE` to the canonical absolute path of a new file in
a private local directory owned by you (mode 0700) outside repositories
and synced folders. On macOS, resolve any directory symlinks first.
The command writes the link once with owner-only permissions. Read it
directly from the file in the approved harness and remove it after use.
Keep links, token hashes and credentials out of commits, PRs, issues,
chat, screenshots and logs.

`plaid_item_secrets` is deliberately not copied. It holds Plaid access tokens under RLS
with no policies, so copying it would let the test household drive real syncs against
live Items. The copied `plaid_items` therefore carry no secret and any sync fails
cleanly. Two columns are prefixed rather than copied — `plaid_items.plaid_item_id` and
`transactions.plaid_transaction_id` are unique across the whole table rather than per
household, so a verbatim copy collides.

Linking a new institution with Plaid's sandbox credentials later creates a new
sandbox Item and access token normally; the no-token rule applies only to Items copied
from the source fixture.

Run `teardown` when you are done. `clone` refuses to run while a test user already
exists, and `teardown` refuses to touch a household shared with another user.

### Fresh disposable Sandbox users

Use a fresh Sandbox user when the test needs to exercise authentication, RLS,
Plaid Link, account exchange, sync, or any flow that creates data. The clone
fixture above contains realistic copied rows but deliberately has no Plaid access
tokens, so it cannot test a new Plaid connection.

The general fixture script creates one or more confirmed Mintea users with empty
households, marks every household as `sandbox`, and prints the emails and
household IDs without printing the password:

```bash
export E2E_SANDBOX_PASSWORD="$(openssl rand -base64 24)"
python3 scripts/e2e_sandbox.py create --run-id smoke-20260809 --count 2
python3 scripts/e2e_sandbox.py status --run-id smoke-20260809 --count 2
```

Keep `E2E_SANDBOX_PASSWORD` in the local shell only. Never commit it, put it in
the vault, or paste it into chat or logs. The script uses the Supabase CLI's
service-role access internally and never prints that key. Run it only against a
disposable development project.

Start the app with `npm run web`, sign in to one of the printed users with the
local password, and open Plaid Link. In Plaid Sandbox, `user_good` / `pass_good`
(and MFA `1234` if requested) belong inside Link, not in the Mintea sign-in form.
A direct Sandbox institution such as **First Platypus Bank** is easiest for
browser testing; OAuth institutions may open a separate provider handoff. Plaid
then creates fake checking, savings, credit, investment, loan, and transaction
data for that household. Sign in to additional users when the scenario needs
multiple isolated identities; all users created by one run use the local
`E2E_SANDBOX_PASSWORD`.

Before cleanup, disconnect every Plaid institution from the app so Plaid Items
are revoked externally. Then remove the disposable records:

```bash
python3 scripts/e2e_sandbox.py teardown --run-id smoke-20260809 --count 2
```

Teardown refuses to remove a household that still has Plaid Items or members
outside the requested run. It deletes households before auth users because
account ownership is intentionally protected by a foreign key. If a test is
interrupted, use `status` first and do not reuse the run ID until teardown has
reported zero remaining users.

### Native E2E: Android emulator and iOS simulator

> **Confirm your household is on the sandbox environment before you open Plaid Link
> on a device.** This is the one step in this guide that costs real money to get
> wrong: on a production household, Link connects a **real bank** and creates a
> real, billable Plaid Item. Uninstalling the app does not undo it — the Item lives
> at Plaid until someone calls `/item/remove`.

The environment is a property of the household, so it is the same on emulator,
simulator and web — there is no device-level setting and nothing you can toggle
from inside the app. Check it before linking, not after:

```sql
select id, name, plaid_environment from households where id = '…';
```

It must say `sandbox`. If it says `production`, stop and ask Ziyou — clients cannot
change this column by design. A second, independent confirmation is the link token
itself: sandbox sessions return a token starting `link-sandbox-…`, production ones
`link-production-…`.

Then link with Plaid's sandbox credentials (`user_good` / `pass_good`, MFA `1234`)
and run the same flow as the web checklist above: accounts import, transactions
sync with the right signs, balances refresh, disconnect.

Two emulator-specific traps, both of which look like app bugs and are not:

- **Disable stylus handwriting first**, or text input silently goes to a
  handwriting panel instead of the field:
  `adb shell settings put secure stylus_handwriting_enabled 0`
- **Don't drive the emulator while Gradle is building.** It produces
  `System UI isn't responding` dialogs that look like crashes.

### What CI runs (run it yourself before pushing)

```bash
npm run typecheck
npm test
npm run build:web --workspace=@mintea/app
```

For a configured export, verify the bundled public client settings before
installing or sharing it. From the root, run
`node --env-file=apps/mintea/.env.local scripts/check-client-export.mjs web apps/mintea/dist`.
Use the same environment as the export. Omit `--env-file` if the shell already
supplies both values. The checker reads the entry files referenced by the
export and never prints either value. Demo-only builds omit both settings.
Restart a running development server after changing project or push settings.

If you touched anything the mobile targets compile — components, styles, or
`global.css` — also run the native exports, from `apps/mintea` (they fail from the
repo root):

```bash
cd apps/mintea && npx --yes expo-doctor
cd apps/mintea && npx expo export --platform ios --output-dir /tmp/export-ios
cd apps/mintea && npx expo export --platform android --output-dir /tmp/export-android
```

These exist because a green web build is **not** evidence the mobile apps still
bundle: NativeWind compiles `global.css` for native too, and a stylesheet the web
path never touches once broke both native exports for several commits while
typecheck, tests, and the web build all stayed green.

### Migrations are append-only

An applied migration is immutable — never edit or delete one, add a new migration
instead. CI enforces this by diffing against `origin/main`, because merging a
rewritten migration leaves the hosted database with a schema that matches no file
in the repo.

## Sending pull requests

`main` is protected: **direct pushes are rejected; every change lands through a PR**
with green CI. Force-pushes and deletion of `main` are blocked too.

1. Branch from the latest `origin/main` in a dedicated worktree, even when you are
   working alone. Never make changes or run feature verification from the primary
   `main` checkout:

   ```bash
   git worktree add ../mintea-<topic> -b codex/<topic> origin/main
   cd ../mintea-<topic>
   ```

2. Keep the PR focused — one concern per PR.
3. **Rebase onto `origin/main` immediately before pushing** — not just when you
   start. `main` moves quickly here, and when you resolve conflicts, read what
   actually changed on `main` rather than resolving textually; semantic breaks
   (a convention added mid-flight, a helper moved) pass typecheck and still break
   things.
4. After rebasing, re-run typecheck, tests, and the web build from your branch.
5. Open the PR with a description of *why*, not just *what*. All CI checks must pass
   before merging.

**Merging to `main` starts release checks.** Follow the [release procedure](docs/RELEASE.md).
For a populated database, merges deploy automatically only while a backend
revision is recorded. The first upgrade and any retry that starts without
a published revision need a separate owner run on the current revision after
verifying recovery. The initial upgrade pauses legacy workers, protects old
writes and applies the ordered migrations. The web production build checks the compiled client,
schema and Edge endpoints before promotion. Use the deployment workflow for
the shared installation. A standalone database push would skip the drain.

## Credentials and secrets

### Where credentials live

| What | Where | Sensitivity |
|---|---|---|
| Supabase URL + anon key | The vault → `apps/mintea/.env.local` (local), GitHub Actions secrets (CI/deploy) | Public by design — RLS is the security boundary, not the key |
| `PLAID_CLIENT_ID`, `PLAID_SECRET_SANDBOX`, RentCast key | Supabase Edge Function secrets (hosted, and where they normally live). Handed out per person for local `fn:serve` only | **Secret**, but low blast radius — sandbox touches no real bank |
| `PLAID_SECRET_PRODUCTION` | Supabase Edge Function secrets only. Never the vault, never a laptop | **Secret** — reaches real banks |
| Supabase service-role key | Injected automatically into hosted Edge Functions; `supabase/.env.local` only for local `fn:serve` | **Secret** — bypasses RLS |
| Vercel token / org / project IDs | GitHub Actions secrets | **Secret** |
| Plaid bank access tokens | `plaid_item_secrets` table (RLS enabled, zero policies — unreadable by any client) | **Secret** |

Shared **development** credentials live in a separate private, invite-only repository
(the vault) — never in this one. **No real secret ever appears in this repo, in a PR,
in an issue, or in CI logs.** `.gitignore` excludes `.env` and `.env.*` (except the
`.env.example` templates); if you add a new secret, extend the relevant `.env.example`
with an empty placeholder and a comment, never the value — then add the real value to
the vault.

### Getting access for E2E testing

**The vault (recommended).** Ask Ziyou (@z26zheng) for access with your GitHub
username. It carries the shared dev Supabase project, which is everything the E2E
flow needs — the Plaid and RentCast secrets stay server-side in the deployed Edge
Functions, so you never handle them. Its README covers the rules and the
rotation process. Note that the shared dev database is visible to everyone with
access, so it holds fake data only.

**Or go fully self-serve.** You don't need anyone's credentials, including the
vault's — every service in the dev loop has a free self-signup, and running your own
project means you can't break anyone else's data:

- **Supabase:** create a free project, `supabase db push`, then take the URL and anon
  key from **Project Settings → API**.
- **Plaid sandbox:** free account at [dashboard.plaid.com](https://dashboard.plaid.com);
  sandbox keys are issued immediately, no approval needed. Put the sandbox secret in
  `supabase/.env.local` as `PLAID_SECRET_SANDBOX` and run
  `supabase secrets set --env-file supabase/.env.local` to push it to your project's
  Edge Functions. On your own project, set your household to `sandbox`:
  `update households set plaid_environment = 'sandbox' where id = '…';`
- **RentCast:** free key at [app.rentcast.io/app/api](https://app.rentcast.io/app/api),
  optional.

**Production credentials are not shared with anyone** — not the Supabase service-role
key, not Plaid production keys, not the Vercel token. They are not in the vault
either, and adding them to it would defeat its purpose. If you believe a task requires
one, raise it before starting; there is almost always a sandbox path to the same
result.
