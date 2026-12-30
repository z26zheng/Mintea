# Public privacy release checks

Run the signed-out browser rehearsal before approving public Privacy, Help,
Connect terms and Delete Account links for a release. It opens the Metro
export at both public origin names inside an isolated Chromium profile. It fulfills
requests from the local artifact using the repository's Vercel rewrites and
blocks outside network access. Backend replies are synthetic registration
availability results, including an initial outage, a closed response and a
failed recheck.

For each host, the check opens the four routes directly and follows their
links on Home with JavaScript enabled and disabled. It verifies the final
address, readable route-specific content, keyboard-operable links, configured
publisher and support address, and the link to the private deletion review.
For a simulated opening, it checks that no location or age choice is
preselected, that changing locations clears the adult choice and that
unsupported answers stay local. It opens Privacy before email collection.
During an initial outage it follows the direct Delete account link. With
signup on hold, new-account fields and provider buttons must stay hidden.
Help and Privacy must open, and the private deletion review must still ask
existing users to sign in.

The Privacy page shows its revision date, explains material changes, storage
and tracking, and distinguishes bank passwords from the server token. It
explains how to make a privacy request. It also tells readers how to get
written policies and practices for providers outside Canada from the
Privacy and Security Lead. It distinguishes delivery logs from inbox copies
and explains when a reply can include quoted text. The contact notice
recommends a general subject line. Two faulty HTTP 200 fixture responses
fail the check. One redirects to Home and the other renders Home at the
requested address.

## Run against a local export

Use Node 22, the installed workspace dependencies, Playwright Core and
its headless Chromium. Run from a dedicated Mintea worktree. The build
command supplies only fictional contact and client settings and produces a
revision-stamped export.

```sh
export MINTEA_PRIVACY_WEB_REVISION="$(git rev-parse HEAD)"
env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  EXPO_NO_DOTENV=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 \
  NPM_CONFIG_OFFLINE=true NPM_CONFIG_USERCONFIG=/dev/null \
  VERCEL_ENV=production VERCEL_GIT_COMMIT_SHA="$MINTEA_PRIVACY_WEB_REVISION" \
  EXPO_PUBLIC_SUPABASE_URL=https://mintea-privacy-fixture.example.com \
  EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_privacy_fixture \
  EXPO_PUBLIC_MINTEA_SITE_URL=https://mintea-ai.app \
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME='Mintea Privacy Fixture' \
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL=privacy-fixture@example.test \
  EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN=false \
  npm run build:web --workspace=@mintea/app -- --max-workers 1

MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" \
  node --test --test-concurrency=1 tests/publicPrivacyBrowser.test.mjs tests/heldSignInBrowser.test.mjs

MINTEA_WITHDRAWAL_BROWSER_QA=1 \
  MINTEA_WITHDRAWAL_BROWSER_DIST="$PWD/apps/mintea/dist" \
  MINTEA_WITHDRAWAL_BROWSER_PROJECT=https://mintea-privacy-fixture.example.com \
  node --test --test-concurrency=1 tests/optionalEmailWithdrawalBrowser.test.mjs
```

The recovery test checks the email-only build marker and follows the
returning Google and ordinary password options with a keyboard at desktop
and 320-pixel widths. It never submits an address. Set
`MINTEA_EMAIL_WEBKIT_QA=1` to repeat in WebKit and
`MINTEA_EMAIL_WEBKIT` for a non-default executable. Verify actual inbox
and returning-account outcomes separately.

To follow the complete sign-in path with a fictional provider-only user,
reuse this export and the [local Auth tools](AUTH_EMAIL.md#local-rehearsal).
Use the same local PostgreSQL and PostgREST settings as the mail rehearsal.
The test runs in fresh databases on both simulated sites. It verifies that
the browser can read the same owner, profile and household after recovery
and again in a fresh browser session. Unrelated cards and services stay
offline. Use a real, approved test account separately for hosted proof.

```sh
MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" MINTEA_LOCAL_AUTH_EMAIL_QA=1 \
  MINTEA_LOCAL_AUTH_GOTRUE="$LOCAL_GOTRUE_EXE" MINTEA_EMAIL_WEBKIT_QA=1 \
  node --experimental-strip-types --test --test-concurrency=1 tests/providerRecoveryBrowser.test.mjs
```

For signed-in deletion review, reuse the export and configure the
[local PostgreSQL and PostgREST binaries](../CONTRIBUTING.md#optional-local-ledger-integration-check).
The check prepares a pending request for a fictional Family member in a
disposable database. It also opens a solo review. Both browsers should
open the retention answer, return focus to the original button and leave
confirmation empty. At a 320-pixel width and 200% text size, type again.
Verify all six letters fit at once and the final button wraps between
words. The browser can request previews only.

```sh
MINTEA_PRIVACY_WEB_DIST="$PWD/apps/mintea/dist" MINTEA_LOCAL_LEDGER_QA=1 \
  MINTEA_EMAIL_WEBKIT_QA=1 node --experimental-strip-types --test \
  --test-concurrency=1 tests/deletionReviewBrowser.test.mjs
```

The browser fixtures intercept all navigation and API requests. Use the
fictional HTTPS project above so the standalone page has a valid target.
The separate withdrawal check exercises a keyboard confirmation and a
retry without using a live token or contacting the project.

Reuse an export built with these settings by setting
`MINTEA_PRIVACY_WEB_REVISION` to its full revision. The test reuses the client
configuration, revision, public HTML and asset checks before launching
Chromium. If Playwright Core is installed outside the worktree, set
`MINTEA_PRIVACY_PLAYWRIGHT_CORE` to its package directory. Set
`MINTEA_PRIVACY_CHROMIUM` to an installed headless Chromium executable when
the browser is outside Playwright's default location.

## Verify the approved web deployment

Run these checks after the deployment is approved. Test `https://mintea-ai.app`
and `https://mintea-seven.vercel.app` in clean sessions at desktop and phone
widths. For each host, open `/help`, `/privacy`, `/terms` and `/delete-account` directly,
then from Home. Repeat with JavaScript off. Record the requested URL, final
URL, visible heading, policy revision and contact without recording any
account details. The correct heading and page content must render at the
requested route. HTTP 200 or a correct HTML title alone is insufficient.

In a signed-out JavaScript session, follow **Privacy policy** and **Help**
from signup before supplying an email or choosing a sign-in provider. With
registration held, verify that neither a new-account form nor a signup
provider flow opens. Repeat after a failed availability check against an
approved test deployment. Confirm that an existing user's sign-in and recovery
remain available, that Help links to the public Delete account page, and that
the private deletion review starts with sign-in. For functional checks use
only authorized fictional accounts. Keep the rights and withdrawal paths
available to existing users and visitors regardless of signup availability.

Check that Home and all four pages name the approved publisher and explain
how to request written policies before showing the approved role mailbox.
The email link should open a blank draft. With authorization, send one
fictional request per intake type and verify receipt, assignment,
reply and escalation. Include a locked-out account, a sender using a different
reply address, an authorized representative and a recipient who never created
an account. Verify a request can be scoped to selected data or a permission.
Ask for foreign service provider policies without an account. Confirm that
the Privacy and Security Lead can supply the current policies and practices,
including where and why providers handle information and how to raise a
concern. Check the answer against approved provider agreements and active
locations, including support access. Treat the policy revision as a text
identifier. Verify the effective date and any required notice separately.
Capture sanitized routing and response evidence in the private release record.

Verify the support route separately from automatic sign-in messages. Check the
current [ImprovMX log level and retention](https://improvmx.com/guides/privacy-logging-levels/)
against the policy, including any domain override. The seven days described
in the candidate apply only to incoming delivery logs. Confirm access, retention
and deletion for inboxes, sent items, attachments and the outgoing relay
separately. Check who receives a quoted reply. Verify the public sender and
reply address with a fictional message and remove unnecessary quoted history.
If a provider or setting changes, reconcile the notice before publication.

## Verify the signed apps and store links

On each signed iOS and Android candidate, record its version, build number,
revision and backend binding. Open Privacy and Help from Welcome or sign-in
before supplying an email. Follow **Delete account** from Help and verify the
same intake instructions and publisher contact as on the web. Check large
text, readable email addresses and native email fallback without signing in.
Verify an authorized existing test account can export records, find withdrawal
controls and open the private deletion review. Verify the store's public Help,
Privacy and Delete URLs open the corresponding rendered web pages. Match the
actual enabled SDKs and provider settings to the public statements and store
declarations. [Public URL and store checks](STORE_SUBMISSION.md#public-urls) ·
[Privacy and SDK worksheet](store/privacy-worksheet.md)

## Confirm the policy and rights process

- Record the policy revision shown on each surface, the approved effective
  date, the publisher and privacy owner, the exact published text and the two
  hosted revisions. Preserve approved versions in the release record so
  support can identify the text in effect on a given date. The source revision
  date identifies the checked-in text.
- Before a material change, approve the effective date, publish what changes
  and why, and verify notice to affected accounts through the approved app or
  account email channel. Keep sample text and delivery evidence. Record where
  consent is required and verify the affected processing stays off until the
  required choice is recorded.
- Confirm the initial market scope for the U.S. and Canada outside Québec.
  Keep public registration and new bank enrollment held until their separate
  release checks pass. Record the approved data purposes, processors and
  processing locations. Verify exact SDK and provider behavior, browser
  storage, first- and third-party tracking, and email delivery settings.
- Name the support and privacy case owners. Check how they verify identity or
  authority without requesting secrets by email. Verify restricted handling,
  deadlines and escalation for partial or denied requests and for incidents
  involving others' information. Include exports that omit receipt files and
  private credit entries, cases with no app account, and withdrawal while
  signed out. Confirm any secure intake channel before asking for documents.
- Confirm the retention and disposal schedule for active records, shared
  records and invitations, request cases, logs, backups and provider copies.
  Record exceptions with purpose, owner, duration or disposal trigger and
  restoration handling. Rehearse an access or correction request and a
  completed deletion through final disposition using fictional data. Keep
  independent publisher, operator and privacy approvals with the evidence.
