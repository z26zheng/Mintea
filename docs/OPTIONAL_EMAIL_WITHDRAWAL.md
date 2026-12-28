# Optional alert email consent and withdrawal

Optional connection, Budget, Family membership, and weekly-review emails stay
closed until the sender review, provider capacity approval, and matching Edge
configuration are current. Necessary Auth and Family access messages use their
existing independent delivery paths. The standalone welcome worker remains
closed for live sends.

## Reader choices

Alerts → Preferences shows the reviewed sender, postal address, and contact
before the reader turns on an optional topic. The choice is bound to the
verified address and sender. Changing the address, including changing it
back, ends authorization for that grant. To receive that topic again, turn it
off and make a fresh choice. Choices saved by an earlier app remain
withdrawable and need a reviewed choice before delivery.

Every new optional alert contains a free signed-out link in its HTML and text
and supports the inbox Unsubscribe action. Opening the link does not read
preferences. The reader confirms on one standalone page. The page keeps the
opaque token in the fragment until it clears the address bar, then submits the
token in the body without sending browser credentials. The browser response
never identifies an account or distinguishes unknown, expired, or used links.
Readers can still open Alerts → Preferences, choose Unsubscribe in their
inbox, or ask the monitored contact for help.

Withdrawal stops every continuous optional choice covered by the email and
retires its pending deliveries. It also retires stale opt-in drafts for
topics that are off. A choice made independently after the email stays in
effect. Replaying the link leaves subsequent choices alone. An in-flight
provider request may already have been made when the reader withdraws.

The receipt lasts 75 continuous days from the most recent authorized attempt.
A later signed delivery or delay associated with the same receipt can extend
the deadline. Routine pruning uses the same deadline. A legacy token already
removed by the earlier 45-day policy cannot be restored from remaining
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
signed delayed delivery after pruning.

```sh
node --experimental-strip-types --test --test-concurrency=1 tests/optionalEmailWithdrawal.test.mjs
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
