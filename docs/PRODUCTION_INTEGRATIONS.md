# Production integrations

December 29, 2026 UTC · [Roadmap](PRODUCT_ROADMAP.md) · [Release procedure](RELEASE.md) · [Store disclosures](store/privacy-worksheet.md)

Before selling bank automation, apply [the Connect cost review](CONNECT_STRATEGY.md)
and [commission each payment channel](CONNECT_BILLING.md).
Record the billing unit, minimum, overlap, fan-out and retry charges for
each service privately. Rehearse competing requests, loss of confirmation,
revocation, restored purchases and cancellation on all three clients.

## Can a customer use these services today?

Plaid is the only automatic bank feed in Mintea. The [held candidate](LAUNCH_SCOPE.md)
preserves scoped refresh and disconnection of existing authorized Items.
New Production connections and repair are paused, including with pilot
flags set. SimpleFIN setup and previews are also paused. The existing
site uses an earlier release. The current candidate has no production Mastercard, MX,
credit bureau, automated savings or staffed bill service. A reader can
still track balances, import statements, record scores, plan savings and
prepare a bill request in the development build.

**Mastercard Open Finance US cannot fetch real customer data for Mintea.**
The project showed **Sandbox ready** and **Production not requested**.
Mastercard accepted the company details. The submitted compliance and due
diligence application shows **Pending Mastercard review**. The project’s
production request was disabled at the last project check. Company approval,
product access and each customer’s consent are three separate decisions.

## Order of work

1. **Verify the operator and the product.** The business owner confirms the
   organization, approved use case, audience, data sources, countries, pricing
   and support contacts with each provider. Record product-level production
   approval, scope and renewal dates privately. Keep test and live credentials
   separate. Only the server that needs a live secret should receive it.
2. **Prepare the release.** Engineering verifies the hosting terms, deployment
   permissions, recovery procedure, site, Auth returns, delivery and deletion.
   Check the exact deployed revision before enabling a capability. Keep the
   public experience usable with each optional integration off.
3. **Demonstrate the full lifecycle with fictional data.** Exercise denied
   consent, expired credentials, revocation during a request, a provider
   outage, a lost reply and a second reader. Verify amounts, dates, ownership,
   duplicate prevention and the outcome after account deletion. Test both
   signed clients and web for every surface that will offer the feature.
4. **Run a limited pilot only after approval.** Restrict the first release
   to an approved account, market and product. Show the provider, cost,
   information disclosed, purpose, retention and stop instructions before
   asking for consent. Use a separately authorized participant and the
   minimum data needed. A commercial agreement alone grants no user consent.
5. **Expand one service at a time.** Verify alerts, rate limits and a spend
   ceiling that preserves free access. Rehearse disabling new work while
   continuing cleanup, revocation and reconciliation. Record the release
   owner, tested revision, date, redacted evidence and rollback result.
   Repeat after credentials, provider terms, scopes or client behavior change.

## Financial services

| Integration | Evidence on December 27 | What unlocks production |
|---|---|---|
| **Stripe web billing** | Hosted Checkout, portal, signed notifications and recovery run against local fixtures. Live products, portal and settlement are unverified. | Verify prices, US tax setup, address collection, cancellation, refunds, disputes, payment evidence and the exact web return. Reconcile payment and payout before admitting households. |
| **App Store and Google Play billing** | The native client and RevenueCat server verification are implemented. Store-approved products and live transaction evidence are unverified. | Verify the publisher, signed store installs, both cadences, pending approvals, restore, grace, expiry and cancellation on each platform. Check [funding for renewals](CONNECT_RENEWALS.md) and a sales pause. |
| **Plaid** | The existing workspace has an individual [Trial](https://plaid.com/docs/account/billing/#trial-plans) that can access real banks. Removing an Item does not restore the trial slot. [Transport checks](PLAID_TRANSPORT.md) use fictional responses. | Verify business eligibility, branding, product approval, cost of existing Items, redirects, Android package and webhooks before expanding access. Verify explicit secrets per environment. Exercise a signed web and mobile return, reconnect, correction, removal and account deletion. Preserve the original Item environment for cleanup. |
| **Mastercard Open Finance US / Finicity** | [One fictional FinBank checking account](INSTITUTION_COVERAGE.md#verify-mastercard-testing-access) returned seven posted credits in 30 days. [Selected-row rehearsal](FINBANK_REVIEW.md) uses a disposable ledger. | Finish due diligence, request the exact production products and obtain approval for the planned data use. Follow the [bank checks below](#mastercard-and-other-bank-connections). |
| **MX** | A developer inquiry was sent. Access to an approved Integration tenant remains unconfirmed. [The reader](MX_INTEGRATION.md) has simulated coverage. | Obtain Integration access and any IP allowlisting. Verify catalog entries against actual test account types, consent, freshness and price. Obtain separate production product approval before a pilot. |
| **SimpleFIN Bridge** | [Reviewed imports](roadmap/P8-connectivity.md#preview-through-simplefin-bridge) are gated. Bridge has its own paid subscription. Local fixtures cover preview, overlap, posting receipts and a [pause during review](SIMPLEFIN_ACTIVITY.md). | Verify an authorized Bridge account, setup code exchange, retention, cooldown, disconnect and provider-side revocation. Rehearse the database and worker pause together. A pilot user or a beta hostname can still reach real data. Keep free file imports available. |
| **Teller** | Offline enrollment and ledger rehearsals only. Developer access remains unconfirmed. | Verify onboarding, environment and certificates, supported institutions, signed callbacks, retention and cost. Development can access real banks. Use Sandbox for fictional tests. |
| **Spinwheel and credit bureaus** | Sandbox application access passed. The [credit flow](CREDIT_CENTER.md#test-reports) is restricted to the simulator for new tests. The Spinwheel worker permits cleanup only. Manual credit history is separate. | Obtain written product and bureau access. Confirm permissible purpose, disclosures, consumer authorization, identity checks, model and inquiry type, disputes, retention and deletion with the provider and compliance reviewer. Verify recovery with an authorized test recipient first. Implement and review a separate live adapter. |
| **Dwolla** | Sandbox application and fictional customer checks passed. New Dwolla test transfers are paused. [Open Banking](AUTOMATED_SAVINGS.md#verify-open-banking-access) is disabled. Plaid and MX both returned `InvalidScope` for exchange sessions. Only the offline rehearsal covered a lost transfer response and both legs of settlement. | Obtain Sandbox verification and balance access and a [separate quote](AUTOMATED_SAVINGS.md#price-automated-savings-separately). Test two distinct same-owner funding sources, balance eligibility, returns and no duplicate debit after an interrupted reply. Confirm production program approval, KYC, limits, authorization records, fraud controls, reconciliation and dispute handling. Add a separate live processor only after approval. |
| **ApexEdge and bill concierge** | Partner inquiry acknowledged. Self-service guides and the private case workflow exist. Staffed service is closed. | Confirm contracted services, merchant coverage, fees, cancellation authority, quote terms, revocation and escalation. [Verify staffing and approved procedures](ASSISTED_BILLS.md#operator-readiness-review) and complete a test handoff through to owner confirmation before opening intake. |

### Plaid trial and cost controls

The matching account showed individual Trial access and a pay-as-you-go
estimate. No plan change was made. The Android package matched the app.
The redirect list was empty. Verify business eligibility, product branding,
web and iOS returns and webhook delivery before broadening coverage.
Use [pricing and profitability](roadmap/P14-pricing.md) to review the
cost of current connections and a worst-case month before expanding access.

1. Compare the [inventory snapshot](BANK_COST_RECONCILIATION.md) to the
   provider records. Include setup, error and disconnect cases. Subscription
   charges can continue while sync is idle or broken.
2. Deploy Link, exchange and webhook workers with the [pilot budget](PLAID_PILOT_BUDGET.md)
   disabled. Rehearse resume, cleanup, expired sessions and concurrent
   reservation attempts first. Before private Connect opt-in, verify that
   Plaid has enabled [signed session results](https://plaid.com/docs/api/link/#session_finished)
   for standard Link. Check a single result, late and repeated delivery,
   a missing callback, billing reconciliation and disposal after settlement.
   Verify account-wide key verification limits, rotation and costs across
   workers. Rehearse [an unfinished authorization](PLAID_PILOT_BUDGET.md#resolve-an-interrupted-link)
   through provider confirmation, removal and a second deletion review.
   Older workers can bypass new controls.
3. Keep [paid balances](PLAID_BALANCE_COSTS.md) disabled. Verify ordinary
   refreshes and repairs spend no Production allowance even when a test
   policy would authorize a request. A future live action needs per-bank
   confirmation, a contractual rate and both limits. Verify the cached notice,
   last balance date, exhausted allowances, timeouts and late replies.

### Mastercard and other bank connections

1. Check the existing [company verification](https://developer.mastercard.com/platform/documentation/account-management/company-verification/)
   request for a decision or an information request. The Open Banking
   Recipient application has been submitted. Resolve any outstanding questions
   on that request before applying for production on the existing project.
2. Capture approval for the exact US Connect, account and transaction products
   needed. Verify the distinction between testing and active customers against
   the [Open Finance US guide](https://developer.mastercard.com/open-finance-us/documentation/quick-start-guide/).
   A shared host or working partner token alone cannot identify a live grant.
   Keep the existing testing reader restricted to fictional identities.
3. Compare actual accounts at named institutions against a documented
   [Plaid gap](INSTITUTION_COVERAGE.md). Check at least one known withdrawal
   and credit, a page boundary, pending-to-posted changes, later corrections
   and an interrupted refresh. Compare balances and transaction dates against
   independently verified source records. An observed window supplies no
   reliable synchronization checkpoint.
4. Before offering an alternate provider, bind the connection and consent to
   the reader and household. Recheck permission on every refresh. Give each
   provider its own account and posting identities. Detect existing links,
   preserve manual edits, and hold ambiguous duplicates for review. Confirm
   saved counts after a lost reply. Test reconnect, remote revocation, local
   removal, retention and account deletion before expanding the pilot.

Use the [bank partner evidence check](BANK_PARTNER_EVIDENCE.md) to compare
Finicity or MX with a documented Plaid gap. A catalog result only suggests
where to test. Match the actual product grant, observed data, withdrawal,
deletion and invoice to one production project before an independent
review. A passing offline record cannot activate a connector. SimpleFIN
remains a separately reviewed import.

## Release checks for provider data

- Rehearse [bank permission changes](PLAID_PERMISSIONS.md) before enabling
  bank reads. Verify a delayed repair, a withdrawn account and which
  balances and transactions remain eligible. Check that the owner’s
  alert matches the connection screen. Preserve saved history.
- Verify [invitation retention](FAMILY_INVITATION_RETENTION.md) against a
  reviewed cutoff and a concurrent acceptance. The release adds no
  automatic cleanup schedule. The privacy owner must review the policy
  and any holds before a hosted batch.
- Require [versioned permission for monthly estimates](PROPERTY_ESTIMATE_CONSENT.md).
  Existing timestamps cannot authorize recurring address sharing. Keep
  new opt-ins hidden until all clients can show the exact disclosure and
  verify the saved permission. Preserve one-time estimates, manual
  valuations and the ability to stop an existing schedule.

## Services shared by web and mobile

The [deployment diagnostic](RELEASE.md#inspect-the-deployed-integrations)
compares all 20 worker revisions and the database marker with one Git
commit. It reports public Auth flags even on an older installation.
Confirm delivery and each provider's access independently.

For each seller, transfers, credit and assisted bills, follow the
[required financial notice review](FINANCIAL_NOTICES.md). The offline
check compares verified transitions to delivery evidence, including the
original payer or authorizing customer. Review any delivery gap with the
provider before assigning Mintea as sender. Never resend on an uncertain
outcome. Keep each service closed until its delivery checks pass.

The [Auth check](AUTH_EMAIL.md) compares hosted settings using GET requests
with a scoped operator login. It cannot verify delivery. The optional
[static hosting package](STATIC_HOSTING.md) provides an alternative to
evaluate before a commercial launch. DNS, default Auth origin and active
deployment stay unchanged during the offline rehearsal.

| Integration | Latest recorded evidence | Release check and fallback |
|---|---|---|
| **Supabase Database, Auth and Storage** | The earlier hosted backend is active. The candidate passed local upgrade, visibility, receipt and deletion rehearsals. | [Verify recovery and the hosted cutover](RELEASE.md#before-the-first-upgrade), restricted deployment access, all worker revisions, server-side household isolation, file access, retention and deletion. Keep the previous client active until the new contract is confirmed. |
| **Google and Apple sign-in** | The hosted project had email confirmation and Google sign-in enabled. Apple sign-in was off. The Google consent screen was still in Testing and lacked the approved public support identity. Six custom-site and three native email return rules were checked. The older site remains the Auth default. | Verify the public support identity, consent screens, audience and [provider-only recovery](AUTH_EMAIL.md#before-changing-sign-in-options) on the approved hosts and signed builds before hiding a working provider. Check account switching, MFA and stale returns. Gate iOS social sign-in on [Apple token revocation](STORE_BUILDS.md#native-provider-sign-in). Preserve email sign-in. |
| **ImprovMX support** | Both named incoming addresses received tests. Review forwarding through ImprovMX to Gmail, retention and responder access. | Verify replies from an approved sender reach an external inbox and incoming support messages reach the assigned responder. |
| **Auth SMTP** | Resend shows the sending domain verified. All ten [public DNS checks](AUTH_EMAIL.md#check-the-sending-domain) passed December 28 UTC, including non-enforcing DMARC. Custom Auth SMTP was off at the last hosted check. Twelve local scenarios checked 55 messages, including an existing provider-only identity during a signup pause. Publish and verify the [protected confirmation page](AUTH_EMAIL.md#protect-one-time-links) before syncing templates. | Repeat the DNS check and test the [ten Auth templates](AUTH_EMAIL.md), sender authentication, return links, support and security flags with controlled external recipients. |
| **Resend access notices and optional alerts** | The December 28 check confirmed the [free sending limits](roadmap/P11-notifications.md#size-a-free-pilot), opportunistic TLS and no hosted feedback webhook. The release engineer verified the role mailbox for both From and Reply-To. Local workers recovered signed feedback after both provider responses were lost. A fresh destination lookup is allowed only before the first handoff. No schedule is active here. | Verify the transport policy and delivery to controlled inboxes. Approve [time-limited capacity](roadmap/P11-notifications.md#protect-sign-in-and-recovery-capacity) with Auth and Family reserves. Prove the [two dispatch paths](RELEASE.md#delivery-settings), suppression, retention, signed feedback and one-click headers. Check Family notices before Free. Verify the [optional cadence](roadmap/P11-notifications.md#optional-mail-budget) before scheduling it. Keep [welcome mail](WELCOME_EMAIL.md) off. |
| **Expo push, APNs and FCM** | The [push hold](NATIVE_PUSH_LAUNCH_HOLD.md) keeps new enrollment and dispatch off. Existing devices can still be removed. Verify older installations separately. | Verify [project and device binding](roadmap/P11-notifications.md#native-push-release-checks), consent, token replacement, scheduler and receipt handling. Keep in-app alerts available when delivery is off. |
| **Photon, US Census and RentCast** | [Address search and all provider estimates are paused](PROPERTY_ESTIMATE_CONSENT.md#property-lookups-during-the-market-review). The [monthly budget](PROPERTY_ESTIMATE_COSTS.md) stays closed. Owners can still stop an earlier permission. | Confirm usage rights, privacy terms, upstream query logging, budget and global quotas. Test consent withdrawal, timeout and throttling. Keep manual addresses and values available. |
| **ECB reference rates and investments** | The FX importer uses public data. Holdings and prices use manual entries or files. | Confirm reuse rights, backfill, update cadence and stale-rate alerts before relying on combined values. Obtain separate approval and verify corrections before adding live quotes or a holdings feed. |
| **Receipts and Apple Wallet** | [New uploads and on-device receipt recognition are paused](RECEIPT_LAUNCH_PRIVACY.md). Saved files retain owner access. The optional on-device Wallet picker starts off. | Validate access after a reader change, deletion, offline behavior and signed file pickers. Verify the optional entitlement and user-selected data on a supported iPhone before enabling Wallet. Physical tests remain deferred. |
| **Search and diagnostics** | Workspace search and Ask Mintea run locally. Activity search sends text and filters to Supabase. | Verify log retention, signed application traffic and SDK disclosures against the [privacy worksheet](store/privacy-worksheet.md). Exclude search text, identifiers and financial values from diagnostics. |
| **Vercel, DNS and public pages** | Search Console and Play verified the domain. Both public hosts still serve the older client. | Confirm [hosting eligibility](RELEASE.md) for business use. Verify [both hosts while signed out](PUBLIC_PRIVACY_RELEASE_CHECKS.md), monitored support, privacy, deletion, auth returns and the exact published revision. Preserve mail and ownership records. |
| **Expo EAS, Apple and Google Play** | All six EAS production settings matched after reload. As of December 30, 2026 UTC the publisher confirmed the Apple enrollment receipt. Membership remains unconfirmed. Google Play has a saved Mintea draft under the verified organization. | [Check the original Apple enrollment](STORE_SUBMISSION.md#apple-organization-enrollment) and [continue in the Play draft](STORE_SUBMISSION.md#google-play-organization-and-draft). Verify the seller, signing, privacy and financial declarations, reviewer access and exact artifacts before submission. |

## Evidence and operating limits

Record only the capability, scope, decision, date and next check here. Keep
provider references, credentials, business records, verification links,
customer consent receipts and any raw responses in the appropriate private
system. Do not store production provider secrets in the mobile build, website,
repository or test fixtures.

When an integration fails, stop new enrollment and high-risk operations.
Preserve read-only history and required cleanup. Reconcile unknown outcomes
before another attempt. Keep file import, manual tracking and self-service
guides available while the service is paused. Recheck support and deletion
paths after every change.
