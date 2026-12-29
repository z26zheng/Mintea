# Optional alert email consent and withdrawal

Optional connection, Budget, Family membership, and weekly-review emails stay
closed until the sender review, provider capacity approval, and matching Edge
configuration are current. Necessary Auth and Family access messages use their
existing independent delivery paths. The standalone welcome worker remains
closed for live sends.

## Reader choices

Alerts → Preferences shows the reviewed sender, postal address, and contact
before the reader turns on an optional topic. The choice is bound to the
verified address and sender. The server compares the address displayed
when choosing with the current verified inbox. The consent record stores a
binding instead of another copy of the address. An address change turns
off all four email topics and retires any open opt-in forms, even for a
topic without a previous setting. Changing back does not restore permission.
Review the topics again in Preferences. In-app settings and quiet hours stay
unchanged. Earlier clients can still opt out. Their saved switches alone
cannot authorize a send.

The [address-change migration](../supabase/migrations/20261229012000_coordinate_optional_email_changes.sql)
updates preferences before closing any remaining consent records. An older
app and the inbox Unsubscribe action can each update several topics, then
create missing choices. Both keep the same address throughout those steps.
If the address changes first, the old link cannot turn off a new choice
on the replacement inbox.

Every new optional alert contains a free signed-out link in its HTML and text
and supports the inbox Unsubscribe action. Opening the link does not read
preferences. The reader confirms on one standalone page. The page keeps the
opaque token in the fragment until it clears the address bar, then submits the
token in the body without sending browser credentials. The browser response
never identifies an account or distinguishes unknown, expired, or used links.
Readers can still open Alerts → Preferences, choose Unsubscribe in their
inbox, or ask the monitored contact for help.

Opening a second email link in the same tab clears its fragment and
requires a new confirmation. An earlier click may already have reached
the server. Its reply cannot replace the new link’s message or move focus.
An invalid replacement, overlapping navigation or a restored page asks
the reader to reopen the original email. Back and Forward cannot submit
a preference change.

Withdrawal stops every continuous optional choice covered by the email and
retires its pending deliveries. It also retires stale opt-in drafts for
topics that are off. A choice made independently after the email stays in
effect. Replaying the link leaves subsequent choices alone. An in-flight
provider request may already have been made when the reader withdraws.

## Timing and cleanup

The [recipient and feedback checks](../supabase/migrations/20261229000500_recheck_optional_email_recipient.sql)
keep a signed-out stop available for 75 continuous days from the latest
authorized attempt or a later matched send, delay or delivery event.
Routine pruning uses this same deadline. An unused link can stay valid
past the ordinary 90-day receipt window. For example, a matched delay
on day 60 moves the deadline to day 135. A matched day-100 delivery or
send report received on day 102 moves it to day 175. A late report
cannot bring an expired or consumed link back into use.

- Creating a queue entry starts no clock. The private handoff records the
  authorized attempt just before the worker contacts the provider. An API
  reply records acceptance. The outbox `sent_at` can reflect reconciliation
  after a lost reply and cannot prove when a message was transmitted.
- Resend’s signed `email.sent` event reports a successful send request.
  Its original event time can extend a live link. It does not prove inbox
  delivery. Signed `email.delivery_delayed` and `email.delivered` events
  can independently extend that link. Neither callback arrival time nor a
  later failure resets the clock. Replays cannot revive a consumed or
  expired link.
- A lost provider reply requires an exact signed delivery tag and the
  original address. A different provider ID cannot replace an existing
  match. A valid optional link keeps that correlation available past day 45.
  The shorter 45-day limit still applies to missing acceptance evidence for
  Family access notices and used links. Known provider matches can still
  support later complaints. Stops and expiration cleanup clear the extension
  times, choice snapshot and token together.
- Before enabling delivery, verify that no actual send can occur more than
  15 days after the latest recorded attempt without a matching event reaching
  Mintea before expiry. Otherwise there is no evidence of 60 full days from
  sending. Keep optional delivery paused until the provider’s retry policy,
  monitoring and signed feedback establish this bound. Keep the endpoint
  available during a pause and investigate unmatched sends privately.

A legacy token already removed by the earlier 45-day policy cannot be restored from remaining
receipt data. Route those requests to the monitored contact or signed-in
preferences.

## Approval and recovery

Keep optional sends closed while reviewing these items.

- This release rejects an active or future optional sender review. Opening
  optional delivery requires a separately approved change to the
  [launch checks](LAUNCH_SCOPE.md). Never apply an approval during this hold.
- Confirm the legal sender, approved From address, monitored Reply-To mailbox,
  and complete current postal address. Verify that the mailbox accepts replies
  and that support staff can record withdrawals without asking for banking or
  sign-in credentials.
- Verify the reviewed disclosure in the release clients and compare the
  rendered HTML and text against the approved identity and contact. Confirm
  content classification for the US and Canada. Record the reviewer, evidence
  and scope privately.
- Test the actual supported public origin and matching project. Open both
  email links without a login, confirm withdrawal with a keyboard and an
  inbox one-click action, and verify the private saved state and suppression
  before a later optional dispatch. Recheck bounced and complained deliveries
  and independent security and access messages. Disable provider link
  rewriting or tracking for these links and bound delivery delay to the
  retained window even if feedback is late.
- Enter the current private record in `mintea_mail.optional_sender_review` as
  the database operator, with an opaque evidence reference and a time limit
  of at most 31 days. Use a new review ID on replacement and retain the
  stable sender identity only while the same legal sender remains approved.
  Match the reviewed From, Reply-To, app origin, and project origin in the
  Edge configuration. Pin the current review ID with
  `MINTEA_OPTIONAL_EMAIL_REVIEW_ID`. The operator must approve the independent
  capacity policy before enabling optional dispatch.
- Keep the optional switch and review pin cleared on restored or cloned
  environments. Before reopening after a real recovery, verify replay of
  newer recipient opt-outs and address suppression, using private evidence.
  Require a new review and pin for the recovered environment. A data backup
  cannot recover a withdrawal made after its snapshot.

## Website release check

The production export contains a standalone page at
`/static/email/withdrawal`. The prebuilt check compares its complete HTML
with the reviewed script, project origin and support mailbox. Web promotion
and the official store check request that exact address on the canonical
site without a token. Both reject a redirect, Home fallback, disabled
destination, altered content, or missing cache, referrer, framing or content
type safeguards. They never send a preference change. The separate Auth
template check stays independent of this page.

Preview and local demo builds serve an inert document with a Help link. A
configured production-style fixture is required to test the confirmation
button. A passing static check cannot prove provider delivery or a saved
preference change.

## Local rehearsal

The synthetic tests run without a hosted database, real address or mail
provider. The database cases check fresh and stale approvals, verified
address changes and restorations, role isolation, a later choice, exact
retries, a revoked login, days 44, 45, 46, 59 and 60, the expiry margin and
signed delayed delivery after pruning. The loopback test also drops the
API response, prunes at day 46, applies a signed event from day 40 and
checks the saved setting at day 100. A separate day-46 event is checked
at day 106. The longer case applies a day-60 delay and a day-100 send or
delivery after cleanup. Both the page and the inbox action exercise the
updated deadline. A separate concurrency test holds a preference change
during an address update. Check the current app, an older app and
one-click opt-out. All three must leave every optional topic off.

```sh
node --experimental-strip-types --test --test-concurrency=1 tests/optionalEmailWithdrawal.test.mjs
MINTEA_LOCAL_LEDGER_QA=1 node --experimental-strip-types --test --test-concurrency=1 tests/optionalAddressLocal.test.mjs
MINTEA_LOCAL_OPTIONAL_WITHDRAWAL=1 MINTEA_LOCAL_MAIL_WORKERS=1 \
  node --experimental-strip-types --test --test-concurrency=1 \
  tests/optionalEmailWithdrawalLocal.test.mjs tests/notificationWorkersLocal.test.mjs
MINTEA_WITHDRAWAL_BROWSER_QA=1 \
  node --experimental-strip-types --test tests/optionalEmailWithdrawalBrowser.test.mjs
```

The PostgreSQL tests use the existing [local email delivery fixture](../CONTRIBUTING.md#optional-local-email-delivery-checks).
Set the Chromium and Playwright paths when running the optional browser
test with separately installed binaries. To test an export instead of an
in-memory page, point `MINTEA_WITHDRAWAL_BROWSER_DIST` to its dist folder and
`MINTEA_WITHDRAWAL_BROWSER_PROJECT` to its fictional HTTPS project origin.
