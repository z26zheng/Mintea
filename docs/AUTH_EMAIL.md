# Verify production Auth email

For a local design review, run this from the repository root with Node 22.
Choose a new output path outside the checkout. The 19 previews cover all ten
Auth templates, including separate previews for the two address-change inboxes,
two Family access notices and six product examples.
Switch between desktop and phone widths for all examples. Family and
product messages also include a plain text view. Auth previews show HTML.
The gallery follows the system appearance. Each email uses the same mint
action color in dark mode and keeps a light layout for inboxes that
remove embedded styles.
In **Compare a week of email**, start with product mail paused. The only
email in this example is a requested reset link. The reader does not finish
the reset. The Family role change stays in Alerts. Compare the same nine
events with Family email available and optional mail off, weekly review
only or all four topics. See which alerts wait for quiet hours or stay in
the app when a limit is reached.
Expand **Financial notices** to review proposed timing, recipient, sender
and copy for 52 events across six delivery channels. These are drafts pending
[delivery verification](FINANCIAL_NOTICES.md). The sample links are inert.
No mail account, credentials or network required.

```sh
node --experimental-strip-types scripts/preview-email.mjs --output /tmp/mintea-email-preview.html
```

Follow the [customer email release plan](roadmap/P11-notifications.md#customer-email-release-plan)
for the delivery schedule, limits and required financial notices.

### Local rehearsal

The December 28 UTC candidate rendered all 19 examples in WebKit. The
209 layout checks included light and dark mode, 280-pixel inboxes with
doubled text and embedded stylesheets removed. All 39 message links
were reachable in keyboard order in each appearance. Text contrast was
at least 4.5:1 and primary actions were at least 44 pixels tall.
The original sample assumed Family email was available. It showed two
messages with optional topics off, three with weekly review and five with
all four topics. The December 29 comparison adds a one-message view with
both product senders paused. No live messages are sent by the preview.

The separate gallery check expands all six proposed channels and all
eight plain text views. It switches among the four delivery choices at
five widths, three text sizes up to 200% and both appearances. It checks
that the expected messages stay visible and that long headings, sender
labels and controls fit without horizontal scrolling. In both preview widths
it checks that the full message, including the contact and opt-out details,
fits inside each sample inbox.

Use an installed Playwright Core and its WebKit browser to repeat the
[offline layout checks](../tests/emailPreviewBrowser.test.mjs). Set
`MINTEA_EMAIL_PLAYWRIGHT_CORE` to the package directory if it is outside
the checkout. Set `MINTEA_EMAIL_WEBKIT` to the Playwright WebKit executable
if it is outside the default browser location.

```sh
MINTEA_EMAIL_WEBKIT_QA=1 node --experimental-strip-types --test tests/emailPreviewBrowser.test.mjs
```

These checks run without network access. Check actual mail clients separately.

Run the [local mail rehearsal](../scripts/test-local-auth-email.mjs) with
Node 22, Python 3, PostgreSQL 17 and PostgREST 16. Follow the [local database
setup](../CONTRIBUTING.md#optional-local-account-deletion-check) and use a
[verified Supabase Auth v2.200.0 release](DELETION_RECEIPTS.md#real-gotrue-rehearsal)
with its `migrations` directory alongside the executable. No hosted keys,
real inbox or mail subscription are needed.

```sh
MINTEA_LOCAL_AUTH_EMAIL_QA=1 \
MINTEA_LOCAL_AUTH_GOTRUE="$LOCAL_GOTRUE_EXE" \
node --experimental-strip-types scripts/test-local-auth-email.mjs
```

Each scenario gets a separate local database, signing key, Auth instance
and loopback SMTP capture. The harness decodes the protected fragment with
the [browser parser](../scripts/auth-email-action.mjs), exercises the local
Auth action and checks which account signed in. The capture checks the SMTP recipient against
the headers, validates the subject, template and links, and compares the
exact message mix per address. It discards links and removes temporary
credentials after the run. In each email-change inbox the protected action
comes first. An independent link goes directly to `/help` for someone who
didn't request the change. The capture checks that exact destination
without following it.
Append one or more scenario names to narrow a local investigation.

| Scenario | Messages | What it checks |
|---|---:|---|
| `HELD_RETURN` | 3 | Pause signup with a confirmation already in flight. Preserve an existing login and renewal without mail. Complete the pending confirmation and requested recovery. |
| `HELD_PROVIDER` | 2 | Preserve one existing provider-only account across the signup pause. Request a recovery link, set a password and return with either method. Reject a new identity. |
| `RESET` | 6 | Separate accounts, four reset requests and two actual password changes |
| `CONFIRM_RESEND` | 2 | Explicit resend on another device without continuing a paused Family invitation |
| `THROTTLE` | 2 | A rejected signup resend and a locally stopped reset retry after a reload, with both original links still usable |
| `LOST_RESPONSE` | 4 | Drop the success reply after signup, an intentional resend and a reset. Reopen, retry and redeem the original links without sending duplicates. |
| `MFA` | 4 | Signup, discarded setup, verified enrollment and verified removal |
| `INVITATION` | 3 | An Auth invitation, an intentional reset and one password change |
| `EMAIL_CHANGE` | 8 | Two readers, both confirmation orders, one notice to each old address |
| `NATIVE` | 16 | Signup, resend and recovery in both native client harnesses |
| `IDENTITY` | 3 | Signup, linking and unlinking a local identity provider |
| `EXPIRY` | 2 | An expired signup link and its working replacement |

For the cutover rehearsal, `HELD_RETURN` and `HELD_PROVIDER` sign in
fictional users before switching off upstream signup. Before applying the
enrollment migrations, both verify that a new account is refused and the
existing session still works, renews and can sign in again without mail.
The renewed session must survive the migration. Check both registration
status functions afterward. The email case also finishes a pending
confirmation. The provider case checks the original identity and household.
This uses the isolated pre-enrollment schema, not a snapshot of a hosted project.

The December 28 UTC rehearsal verified all 55 messages across twelve
scenarios with fictional recipients. In `HELD_RETURN`, Auth refused
new users and both signup checks were closed. Only the pending address
received mail, in the order confirmation, requested recovery and password
change notice.

In `HELD_PROVIDER`, the local OAuth provider used a fictional alias. The
same existing user and household remained accessible before and after
password setup. Only the requested link and the password-change notice
were sent. The simulation cannot prove Google account eligibility, Apple
private relay forwarding, delivery to a real mailbox or signed-app returns.

The [browser rehearsal](PUBLIC_PRIVACY_RELEASE_CHECKS.md#run-against-a-local-export)
also runs the compiled email-only client in Chromium and WebKit on each
simulated site. A local GitLab identity stands in for a provider-only
user. The test chooses **Previously used Google?** and requests a link.
The captured message must pass the protected-link parser. The exported
confirmation page uses a dummy action, intercepted before any outside
request. After the reader confirms, local Auth redeems the captured link.
The app completes the exchange, sets a password and opens Overview.
A new browser session signs in with that password. Both sessions read the
original profile, membership and household through local PostgREST. The
original provider login must still work. This checks the candidate flow
without contacting Google or sending an external message.

A two-second lifetime on an isolated instance confirmed that an
expired signup link could not create a session. Accepting an invitation
led to instructions for a fresh password reset. Reusing the invitation
failed. Check hosted domain authentication, inbox placement, real provider
callbacks and signed-device behavior separately.

### Before changing sign-in options

Preserve returning access during a change to email-only sign-in. Treat
sender setup, working recovery and template publication as separate checks.

1. Record the current providers, return rules and compatible recovery
   template. Keep old callbacks usable. Verify authenticated SMTP delivery
   from the public role mailbox to an authorized external test inbox,
   tracking off, with the existing link format and the live provider still
   available. Run the [sender check](#production-configuration) independently
   of the template comparison.
   A missing protected page or mismatched template must still fail the full
   production check.
2. Use a controlled, pre-existing account for each provider-only path in
   use. Check whether any older build ever accepted a private relay address.
   For an Apple-only identity, verify sender registration and relay forwarding.
   Preserve the working session and use **Forgot your password?** in a separate
   browser with the exact stored alias. Signed-in setup for a Google account
   does not establish Apple recovery. Start recovery on each supported
   browser and signed client. Follow the newest message in the initiating
   client, complete the change and MFA, sign out and return. Verify the
   same user, membership and private history and no second account. Record
   pass or fail privately without storing the address, codes or links.
3. If the currently served sites or installed apps cannot recover the
   account, keep provider access and stop promotion. A compatibility build
   that retains Google needs a separate reviewed release or staging path.
   The official production check for this candidate requires email-only
   sign-in. Preserve the current templates and existing return rules.
4. Before approving a web change, use the [isolated Auth rehearsal](#local-rehearsal)
   with the exact candidate. Test fresh confirmation and recovery requests
   on both simulated hosts and each supported client version, separately
   from links issued earlier. Test the signed app upgrade on a controlled
   track. A redirect allowlist cannot prove that a client finishes.
   If any supported version still requires a return with no attempt, an
   unprefixed attempt or three native slashes, keep its compatible templates
   and access. See [earlier returns](RELEASE.md#auth-return-allowlist).
5. Follow the [web promotion order](RELEASE.md#preserve-provider-only-access-before-changing-sign-in).
   Immediately after the sites change, verify both real hosts with current
   messages, previous unexpired links and MFA. Check the [protected page](#protect-one-time-links)
   and active return routes before publishing dependent templates or
   releasing a signed app. After approved template publication, repeat the
   full delivery and return checks with new mail. Stop on a failed return.

**Upgrades in progress.** The [local client tests](../tests/authProvider.test.mjs)
cover a matching Google return started before the change on either web
origin. The initiating browser can finish it. The email-only iOS and
Android apps do not exchange a pending provider code after an upgrade.
A signed-out reader with a matching, unexpired attempt and a valid return
sees guidance to sign in by email or reset their password. An existing
session or a newer reset stays in place. Test these outcomes with actual
signed builds and controlled provider and relay accounts before distribution.

### Protect one-time links

Deploy the isolated `https://mintea-ai.app/auth/confirm` page **before**
publishing production templates. Four action emails place the encoded
verification URL after `#`. A normal HTTP preview fetches only the page.
The browser clears the fragment, checks the pinned Auth endpoint, action
and return path, then waits for a deliberate button press. A signup or
recovery must finish with the verifier for that request. Follow the latest
link in the browser profile, private window or app that requested it. After
switching devices, choose **Resend confirmation** on the new device and
use the replacement there. Stay signed in for a reset started from Settings.
After accepting an account invitation, choose **Set a Mintea password**
or **Forgot your password?** on the sign-in screen. Request a reset link
using the invited address. This is separate from Family sharing. New Family
invitations and acceptance are paused.
The six security notices link directly to Help.

The page rejects framing, has no tracking or remote assets and only runs
the scripts and styles whose hashes match the document. Check the exact
HTML and the `no-store`, `no-referrer`, `nosniff`, `DENY` and
`frame-ancestors 'none'` responses. Keep host-side rewriting, analytics
and click tracking off. The page works only on its canonical URL. A
preview host, missing JavaScript or a damaged link should offer guidance
without consuming the action. Leave the page available through the full
lifetime of every issued link, including on rollback.

Run [the action checks](../tests/authEmailAction.test.mjs) with the
WebKit settings above and `MINTEA_PRIVACY_CHROMIUM` set to an installed
Chromium executable. They intercept every request and exercise keyboard
activation, same-tab replacement, invalid links and history traversal.
Also run the [password reset browser check](../tests/authRecoveryBrowser.test.mjs)
against the [isolated web export](PUBLIC_PRIVACY_RELEASE_CHECKS.md). Set
the same browser settings and supply the fixture export path and revision.
Verify that both Enter and the button preserve the initial request across
tabs and reloads. Entering another address can clear an address-specific
wait. It cannot clear an explicit provider limit.

Test the actual receiving clients separately. A scanner can still read the
message itself or activate a button in a browser. Never capture an actual
action link in a screenshot, request log, ticket or chat.

On web, iOS and Android an explicit rate limit on signup, confirmation
resend or password reset starts a 60-second wait for that action. The app
keeps this limit in memory across screen changes. It never retries
automatically or promises an email after rejection.

Password resets also have a local one-minute wait. The isolated GoTrue
v2.200.0 rehearsal showed why. A duplicate reset returned HTTP 429 but
still left the original link unable to complete verification. Mintea
stops that repeat before it reaches Auth. A deadline and an opaque
address check tied to the request survive reopening the app or a second
tab. The check includes the initiating login for a Settings request.
Settings checks the address again before sending. After a confirmed
address change, it discards the old inbox prompt. A lost signup or
resend reply also starts a one-minute wait for that address. The
remaining time survives reopening the app. Changing the address does
not start another wait. A new request from
another device, a longer provider limit or lost local state can still
require a fresh link.

When a retry is definitively rejected, keep the earlier unexpired
request and its eligible return task only for the same action, address
and applicable login. Discard stale Family invitations during the pause.
An earlier link opened during a
matching retry waits at most 20 seconds for the result. Closing the
requesting page can interrupt this step. A lost reply can mean the new
message already left, so preserve its own verifier. Test the keyboard
and button, a second tab and a reset from Settings. Verify the hosted
Auth interval and enforce the provider's limits independently.

### Check the sending domain

On December 28 UTC both Vercel nameservers, Google Public DNS and
Cloudflare returned a single `v=DMARC1; p=none;` policy. It requests
neither enforcement nor reports. All ten public DNS checks passed.
Received headers and actual inbox delivery still need verification.

Run `node scripts/check-email-dns.mjs` to compare the public DNS records
for the [production host](../scripts/production-identity.json) with the
reviewed ImprovMX routes, SPF policies, Resend aliases, return paths, DKIM
key format and DMARC policy. This is a read-only check. It sends no email,
requires no account or token and prints no DNS values beyond a recognized
policy mode.

An exit code of 1 means review the reported items. A resolver outage is
different from a missing record. Compare changes with the current provider
instructions, including after a key rotation. The check recognizes a simple
DMARC policy. Inspect policies with extra tags manually. A `none` policy
lets receivers evaluate alignment without requesting quarantine or rejection.
Verify ownership and the actual signing key with the provider. Inspect
authentication results in received messages to verify alignment, signed
unsubscribe headers and inbox delivery.

Check transport on both hops. Supabase's encrypted SMTP connection to
Resend does not establish how Resend delivers to an inbox. Before sending
links, confirm the domain requires encrypted delivery to receiving servers.
Opportunistic TLS can fall back to cleartext. Rehearse a destination
without TLS using a controlled test address, verify the failure reaches
the operator and provide signed-out support for a reader who never gets
the link. Keep tracking off and never forward a working login link.

### Production configuration

Use the pinned production Supabase project from `scripts/production-supabase.json`.
In a private operator process, set `SUPABASE_PROJECT_REF`,
`SUPABASE_ACCESS_TOKEN`, `EXPO_PUBLIC_SUPABASE_URL`, and
`EXPO_PUBLIC_SUPABASE_ANON_KEY`. Use the production client's public key
and the approved published HTTPS origin for `EXPO_PUBLIC_MINTEA_SITE_URL`.
Keep the Management API token out of shell history and deployment logs.

```sh
node scripts/sync-auth-email-templates.mjs --check-transport
```

Before switching providers or templates, these two read-only requests check
the configured Resend endpoint, sender, email sign-in and confirmation
settings. They work while the previous templates, site and signup settings
are still in place. A passing result says nothing about actual delivery.
Use the [controlled return checks](#before-changing-sign-in-options) above.
After the rollout, check the whole configuration separately.

```sh
node scripts/sync-auth-email-templates.mjs --check-production
```

The command makes three GET requests. It compares the public confirmation
page and privacy headers without credentials, reads the pinned project's Auth
configuration from the Supabase Management API and checks its public Auth
settings. Require `protectedActionPage` to be true. The output compares the ten subjects and
HTML bodies and reports all six security notice flags, the planned Resend SMTP
host, port and username, the exact sender `Mintea <support@mintea-ai.app>`, the canonical Site URL,
and the signup and recovery return rules for both web origins and signed
apps. When `EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE=true`, it also
requires email change rules for all three destinations. Secure Email Change is required even with the
client switch off, since confirmation links may still be in use. The current
candidate requires signup and anonymous creation disabled. Check both
database signup responses with the [public diagnostic](RELEASE.md#inspect-the-deployed-integrations).
Review any additional redirect entries separately.

Exit 0 means the observed configuration matches these checks. Exit 1 means a
setting differs, required data is missing, or the check was unconfirmed.
Requests reject redirects and have a 10-second deadline and bounded replies.
The command prints only comparison results and fixed errors. SMTP credential
validity, DNS, provider tracking, email links and inbox delivery require the
separate rehearsal below. A different mailbox, alias or subdomain fails the
production check. Verify the actual From address and reply path in a received
message and confirm support can respond from the public role mailbox. Local
mail captures continue to use fictional addresses.

### Signed-out support and inbox delivery

Before sending customer mail or opening Free signup, verify the site
even if neither mobile app is ready. Every security notice links to
`/help`. The canonical Mintea site requires a verified contact even before
store enrollment. Rehearse the [signed-out links](PUBLIC_PRIVACY_RELEASE_CHECKS.md), then use the
[approved publisher, support address and public settings](STORE_SUBMISSION.md#public-urls)
for this check against the exact deployed web and backend revision.

```sh
node scripts/check-client-export.mjs store-site --revision "$APPROVED_BACKEND_REVISION"
```

Follow the link in a security notice while signed out. Check **Account
support**, the correct publisher and the private email link on phone and
desktop, including with JavaScript off. Verify that a controlled support
request reaches the assigned responder and that the reply arrives. Keep
account details out of public issues. If a mail app previews sign-in
links, check that a preview cannot complete the action or leave a person
without a working way to request another link. Exercise the newest link
in the browser or app that initiated the request.

Before opening public signup, complete a controlled delivery rehearsal with
an external test mailbox outside the Supabase project team. Verify the
sender, exact link origin, browser or signed-app return, and inbox delivery
for signup, password recovery, invitation, all six security notices, and email
change if enabled. Keep Resend click and open tracking off for Auth messages.

Verify one security notice per actual password or sign-in email change,
authenticator setup or removal, and sign-in provider link or unlink. Confirm
the email change notice goes to the old inbox. A routine sign-in or repeat
MFA challenge should never produce another setup email. Supabase Auth
v2.200.0 can send a removal notice for a discarded unfinished factor.
That message covers both cases and makes no claim about whether a second
factor remains. Exercise both cases separately. These notices contain a
static support link and no provider, address, device or financial details.

Run `npm run email:templates:push` only after the page and installed clients
are verified. For production the command checks the pinned project, exact
confirmation page, sender, site, sign-in, signup hold and return settings
before writing. Existing template and notice differences are expected at
this step. Other projects and directly loaded HTML templates keep
the standard Auth verification URL. Use the selected project's own origin.
Append `-- --dry-run` to validate the local templates without credentials or
network access. Sync writes the template fields and six notice flags. If a
sync response is unconfirmed, recheck the current templates before repeating
the write. [Auth return rules](RELEASE.md#auth-return-allowlist) · [Supabase Auth configuration API](https://supabase.com/docs/reference/api/v1-get-auth-config)
