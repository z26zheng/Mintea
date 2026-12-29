# Launch checklist for existing accounts

**December 29, 2026.** Both proposed markets are closed to new accounts.
Québec is deferred. These instructions describe the candidate. Check the
actual installed version and current operators separately.

## 1. Preserve access while intake is closed

| Area | Keep available | Keep closed and check on earlier clients |
|---|---|---|
| Account | Returning sign-in, recovery, support, export, correction, permission withdrawal and deletion | New accounts through email, phone, social sign-in, anonymous, OTP, SSO or invitations. Test an old client and a direct public signup attempt only in a controlled fixture. |
| Money | Manual balances, reviewed statement imports, budgets, bills, goals and manual credit entries | New paid plans, checkout resumption, live credit pulls, external test enrollments, transfers and staffed bill intake. Preserve management, purchase restore, refunds, payment callbacks, return handling and existing case reviews. |
| Banks | Existing permitted account updates, status, revocation, disconnection and cleanup | Production Plaid setup, exchange, initial load and repair. Block SimpleFIN setup, reads and new posting approvals, including a previously issued preview. Reconcile prior grants with the provider. |
| Family | Members can review access, revoke invitations, make shared accounts private and leave | New invitations, acceptance, joining an existing account audience or making a private account shared. Test an old invitation after sign-out, account recovery and a change of user. |
| Property and receipts | Manual valuations and transaction splits, stop a recurring permission, view and remove existing receipts | External address search, provider estimates, new receipt uploads and on-device recognition. Check pending object writes and older binaries. |
| Communications | In-app alerts, required account actions, security mail, essential access notices under their own controls, existing opt-outs and device removal | New optional email consent, optional sends, standalone welcome, push enrollment and push dispatch. Verify scheduler state and queued work separately. |

## 2. Verify the proposed deployment

- **Release operator** records the approved host, funded Free capacity,
  [verified recovery or the owner's explicit acceptance of backup risk](RELEASE.md#start-the-initial-upgrade),
  candidate revision and repair contacts. A deferral is specific to the
  approved upgrade. It does not establish recovery or open a market. Follow the
  [upgrade procedure](RELEASE.md#what-runs-on-main). Stop new Auth users and
  anonymous creation before the cutover. Keep email sign-in and confirmation
  enabled for existing accounts. In **Supabase → Authentication → Sign In /
  Providers**, turn off **Allow new users to sign up** only after confirming
  the project and testing returning access. Do not disable the providers
  existing customers use. Independently verify anonymous sign-ins are off.
  Repeat the [existing session, sign-in and recovery checks](ACCOUNT_ELIGIBILITY.md#verification)
  immediately afterward. A read-only settings check can confirm configuration.
  Only a controlled returning account can establish actual continuity.
  A password sign-in and renewal need no new signup or reset request.
  Test pending confirmations, provider returns, MFA and mail delivery separately.
  Verify [provider-only and relay recovery](AUTH_EMAIL.md#before-changing-sign-in-options)
  on the current sites and supported installed builds. Rehearse the exact
  candidate in isolation and check signed upgrades before authorizing the
  [web change](RELEASE.md#preserve-provider-only-access-before-changing-sign-in).
  Recheck both real hosts immediately after promotion. Hold dependent
  templates and store releases until recovery and return routes work.
  A failed check requires preserving or restoring the working access path.
- **Database operator** reviews the [hold query](../scripts/release/launch-scope.mjs).
  It reads only settings and returns one Boolean. Verify both registration
  switches off, receipt hold on, no active or future optional sender approval,
  no enabled push project, no active SimpleFIN, property, Plaid pilot or
  concierge switch, no enabled checkout, no active Dwolla program and no
  unexpired Spinwheel approval. Separately verify scheduled jobs, previously
  issued checkout links, bank sessions and pending external commitments.
  An earlier permission to use a test service is insufficient for live use.
  Keep provider callback and withdrawal routes reachable. After publication,
  [repeat the read-only check](RELEASE.md#recheck-launch-settings-after-deployment)
  at the release revision before distribution and after any restore. An
  unverified result is a stop. Reconcile newer withdrawals and suppressions
  before sending.
- **Engineering** [stages the reviewed backend](RELEASE.md#stage-the-exact-backend-before-merging)
  with synthetic records and verifies catalog checks, exact worker versions and both
  status endpoints. The final revision write checks the holds again.
  Signup status alone can hide an open switch when capacity runs out.
  The final distribution check reads all database holds and the published
  revision together. An anonymous caller receives that exact revision or
  no usable result. Verify schedules and older signed clients separately.
- **Support** checks the published role mailbox on Help, Privacy, Delete,
  terms, store listings, consent and replies. Verify a controlled incoming
  request, private handoff, ownership, response, escalation and deletion
  outcome. Preserve the private sender address and account recovery contacts
  separately. No personal address should appear as customer support.
- **Web and mobile** run [public route checks](PUBLIC_PRIVACY_RELEASE_CHECKS.md)
  and [store checks](STORE_SUBMISSION.md) on the exact release. Verify a
  fresh signed-out session on both public domains. Reject redirects or Home
  content at a rights URL. Check deletion after loss of access and the
  [signed-out email stop](OPTIONAL_EMAIL_WITHDRAWAL.md) without payment,
  installed app or sign-in. Check the signed packages against
  [store disclosures](store/privacy-worksheet.md) and actual outbound traffic.

## 3. Decide whether to open one market

The operator and qualified reviewers record separate dated decisions for
each market and feature. Keep supporting agreements, evidence, named
contacts, incident logs and test records in approved private storage.

| Decision | Verification needed |
|---|---|
| Audience and geography | Legal capacity where the person lives, the service's operating and targeting locations, the public distribution area, language obligations and the [pre-signup statement](ACCOUNT_ELIGIBILITY.md). No date of birth or street address is collected for the market check. Québec needs its own review before any expansion. |
| Accountability and security | Operator, privacy and security owners, regulated activities and recipients, approved written safeguards, administrator MFA, encryption, tested recovery, incident triage and notice exercise. Reassess sensitive purchase data and any new inference or marketing use. |
| Processing and retention | Map each purpose to a processor, fields, location, lawful basis or consent, transfer conditions and deletion method. Verify contracts, opt-out propagation and scoped rights for former members and nonmembers. Rehearse [private requests](RIGHTS_OPERATIONS.md), [expired invitations](FAMILY_INVITATION_RETENTION.md), spent signup handles and unconfirmed signups. |
| Optional services | Approve each [integration](PRODUCTION_INTEGRATIONS.md) separately. Verify actual provider permissions, costs, consent, revocation and deletion. Require separate approval for [push](NATIVE_PUSH_LAUNCH_HOLD.md), [receipt intake](RECEIPT_LAUNCH_PRIVACY.md), [property estimates](PROPERTY_ESTIMATE_CONSENT.md), [bank scope](PLAID_TRANSPORT.md), member expansion and optional messages. |

An opening needs reviewed source changes to the release checks, an approved
operator change and a complete rehearsal. Opening one market does not open
the other. If evidence expires, a new processor takes over or the purpose
changes, pause affected intake and repeat the relevant decision. Record
each restriction and its effect on existing users.
