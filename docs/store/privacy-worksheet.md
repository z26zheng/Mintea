# Apple App Privacy and Google Play Data safety

Working declarations for the closed-registration Mintea candidate. Verify
the exact signed binary, approved backend, SDKs, published policy and every
distributed track before completing either console. Play's declaration can
cover versions and regions beyond this candidate. Historical collection
and existing-account processing still need review. [Apple App Privacy](https://developer.apple.com/app-store/app-privacy-details/) · [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

## Release scope

New registration is closed in the United States and Canada. Québec is
deferred. Maintain the hold on new Family invitations, joining and sharing,
new live bank enrollment and repair, SimpleFIN setup and activity, external
property search and estimates, Connect checkout, external credit reports,
automated transfers, staffed bill assistance, receipt upload and scanning,
native push, and optional and welcome email. Review any queued or previously
authorized processing during cutover. The fictional sample uses bundled data
and resets on exit. [Store release checks](../STORE_SUBMISSION.md#verify-the-held-release)

If a later manual-account release opens, preflight takes a coarse residence
choice, confirmation of age 18 and local age of majority, and the notice
version before showing credential fields. It uses no birth date, postal
code or precise location. Self-declaration alone cannot establish legal
jurisdiction, and store country controls cannot exclude Québec. Allowed
preflights store a digest and minimal declaration for 15 minutes of use.
The next eligible preflight, a policy change or authorized maintenance
can clear expired pending rows. Verify disposal even during quiet periods
and after restore.

Completed declarations are linked to the Auth account. A spent signup
reference appeared in user and identity metadata and the returning Auth
response in the local rehearsal. It has no signup authority after use.
Verify supported Auth cleanup, unconfirmed accounts, copies in sessions and
logs, and backups separately from the pending-table sweep. **Settings →
Access → Signup declaration** records withdrawal and allows a reader to
review the result. Handle moves and corrections through the Privacy contact.
Withdrawal preserves access and rights and does not assign a new market or
change other permissions. A completed hard Auth delete removes the private
declaration. [Account eligibility and retention](../ACCOUNT_ELIGIBILITY.md)

## Data and purposes

Treat account- and household-linked flows as linked data when reviewing
Apple's form. Use **App Functionality** on Apple and **App functionality**
on Play for the relevant features. Review Play **Account management** for
sign-in and maintenance, **Developer communications** for relevant notices,
security and fraud-prevention purposes, and Apple's **Product
Personalization** where justified by actual use. Confirm optionality by
feature. Core sign-in details are required for account use. The sample
does not need an account. [Apple purpose and collection definitions](https://developer.apple.com/app-store/app-privacy-details/) · [Play purpose and collection definitions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

| Remaining or retained data flow | Apple categories to review | Google Play categories to review |
| --- | --- | --- |
| Returning account access via Supabase Auth. Email, display name, account/household IDs, roles, optional authenticator state and legacy signup data. Sessions use OS secure storage on mobile. The iOS store configuration is email/password. If the Android configuration allows returning Google users, Google processes the system-browser login and passes identifiers, email and available profile details to Auth. | Contact Info → Email Address, Name, Identifiers → User ID. Check Auth request and SDK data. | Personal info → Email address, Name, User IDs and applicable authentication or device data. |
| Public support, privacy and deletion intake. A person can send an email to the monitored public mailbox, supplying their address and what they choose to include. Review the support processor, separate verification workflow and retention. | Email Address, User Content → Customer Support as applicable. | Email address, Messages → Emails as applicable. Optional. |
| Manual activity and finances. Account labels, notes, transactions, bills, budgets, goals, credit journal scores and report-review dates, holdings, net worth and reports can sync. Mintea parses statement files on the device. Before final approval, preview sends the selected account, currency and included rows to the server for matching. Rows include dates, amounts, display and original descriptions when present, and applicable hidden, transfer and card payment flags. Import resends the included rows with the selection. Each **Check for imported rows** resends the details for matching without posting. Only approved entries are added to Activity. Manual property details can include a full address and value. Public U.S. credit-report links pass no Mintea ID or journal fields. | Other Financial Info, Purchases → Purchase History, Credit Info, Contact Info → Physical Address where identifying, User Content → Other User Content. | Other financial info, Purchase history, Credit score, Personal info → Address and App activity → Other user-generated content. Review optionality for entries and imports. |
| Retained property coordinates. Older versions could save latitude and longitude returned by a property provider. Existing property reads still return those columns to people with access to the property. Review records, exports and backups for any remaining coordinates. Current address and estimate adapters discard provider coordinates, and current manual property creation sends no coordinates. | Review Location → Precise Location if the retained property coordinates describe a user or device location under Apple's definition. | Review Location → Precise location against Play's definition and the actual retained data. Distinguish property coordinates from device location. |
| Existing bank connections. Approved scoped sync, saved bank and account names, bank/account identifiers and masks, balances, activity, and server-held Plaid access tokens. Plaid and the institution handle bank authentication. Owners can review incomplete attempts, disconnect and delete. **Settings → Banks → Edit phone** edits an optional private label in Mintea. | Other Financial Info, Purchase History, Phone Number, User ID as applicable. Review Payment Info against actual account data. | Other financial info, Purchase history, User payment info as applicable, User IDs, optional Phone number. Review sharing by flow. |
| Existing Family membership and previously shared accounts, history and views remain available under their existing audience rules. Existing members can leave and owners can withdraw sharing or remove eligible members. Invitation records can hold a non-user's address and token digest after expiry, revocation or account deletion. | Email Address, User ID and applicable content and financial types. | Email address, User IDs and applicable content and financial types. Review Contacts or Other info if applicable to retained invite metadata. |
| Existing paid accounts. Payer-specific status, provider, purchase, entitlement, verification and event records remain. Management and eligible native restore are available to the verified reader with the applicable provider. RevenueCat uses a pseudonymous billing identifier and store purchase data. Stripe closure and payment reconciliation can process previously issued web records. | Purchase History, User ID, Payment Info under the console definition. Review SDK and provider uses. | Purchase history, User payment info, User IDs, applicable contact data and Device or other IDs. Verify sharing and purposes for existing flows. |
| Prior receipts. Owners can open, download and remove private images and PDFs. Saved files may contain purchases, names, addresses, payment details and embedded metadata. Storage metadata includes associated records, type, size, dates and optional labels. A stale installed app may still perform offline recognition. | User Content → Photos or Videos and Other User Content, plus financial categories as applicable. | Photos and videos → Photos, Files and docs as applicable. Check installed builds separately. |
| Activity search and in-app alerts. Signed-in transaction searches send query text to Supabase, and saved searches store it and their filters. Ask Mintea and Help search operate on device. Per-reader alert opening/read state, marking unread, snoozing and dismissal can sync with delivery off. Review historical push open, installation and delivery records independently. | Search History and Usage Data → Product Interaction. Check unsaved query retention. | In-app search history and App interactions. Verify request and log retention before declaring any collection ephemeral. |
| Necessary account and access mail. Auth-requested and security messages and Family access safety notices use their own delivery paths. SMTP and, where configured, Resend process recipient addresses, content and delivery status. A proposed address may be processed during an email change. For previously sent optional mail, review retained topics, consent, receipts, suppressions and delivery references. | Email Address. Review delivery identifiers and related user data. | Email address. Review Account management, Developer communications and security purposes according to the type of mail. |
| Service and SDK logs. Auth, hosting, infrastructure and packaged SDKs may retain IP addresses, other network/device identifiers, interactions and diagnostics. | Diagnostics, Device ID, Usage Data and applicable inferred location. | App info and performance, Device or other IDs, and applicable Location or App activity categories. |

## Providers and SDK checks

- **Permission before sharing.** For each enabled service and market,
  record the publisher's eligibility and any applicable license. Separately
  verify what the reader sees and agrees to before personal data goes to a
  third party. Check returning accounts, statement previews, subsequent
  comparisons and any enabled AI service. Document the recipient, purpose,
  details sent, withdrawal path and behavior after a reader declines.
  [Apple App Review Guidelines, 3.2.1(viii), 5.1.1(ix) and 5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/)
- **Card number checks.** Use a fictional number in each description and in
  a destination, group or category label. Verify the current app sends
  neither the affected row nor a substitute when you omit it. Repeat for
  **Import** and **Check for imported rows**. A refusal at the database on
  an older client cannot rule out transmission or logs. Review the
  [guarded fields and remaining copies](../STATEMENT_TEXT.md), including
  previously saved receipts, with the provider and publisher before
  making a collection or retention claim.
- **Statement preview.** Use a fictional file to check file selection,
  preview, cancellation, failed requests, retries and a partial import.
  Check the account ID and currency, row numbers, dates, amounts, display
  and original descriptions, hidden status and any transfer or card payment
  markers. Apple Card includes transaction and clearing dates. Bank and
  card statements also include format, reader and request IDs and destination
  details (name, owner, household, visibility, type, manual status and any
  linked bank identifiers). Compare the preview to the save request, which
  resends reviewed rows and records approved lines and any review choices.
  Check rows omitted before preview separately from those skipped afterward.
  After a lost save response, compare each **Check for imported rows** with
  the original preview. The check sends the included row details again
  without an approval. Opening Activity instead should send no import rows.
  Distinguish a SimpleFIN receipt lookup by request ID from comparing a file.
  Count user actions, complete body transmissions, requests received and
  rows inserted separately, including on a reused Android connection.
  A second request can send the original rows even when it adds nothing.
  Trace any unsaved previews through request bodies,
  server and processor logs, diagnostics, retention and backup settings.
  Check access, deletion and restore behavior before claiming that preview
  processing is ephemeral. Review import receipts and saved Activity
  entries separately. [Preview and approval requests](../../packages/core/src/db/import.ts)
- **Banks.** Production repair and new Production Link are held with the
  release workers in place. Sandbox new and repair flows remain for
  operator-marked test households. An allowed new or repair Link sends the
  signed-in Mintea user's ID to Plaid as `client_user_id`. Optional phone
  entry in returning-user **new** Link setup sends `phone_number` to Plaid
  and can save a label in Mintea. Editing a private label on an existing
  connection changes the Mintea record only. Check retained provider
  access, product scope, bank-return routes, device/network data and exact
  Link SDK behavior even while intake is closed. Compare LinkKit's linked
  User ID declaration and FileSystem's required API reasons with the
  archived iOS privacy report. On Play, confirm the old basic phone-state
  permission is absent. Check the non-exported Plaid image provider, its
  cache scope, temporary grants, deletion and actual file use separately
  from Mintea receipt capture. [Signed package checks](../STORE_BUILDS.md)
  Owners can check or
  forget existing SimpleFIN access where supported. Local credential
  removal and provider-side revocation need separate verification.
  [Bank hold and transport](../PLAID_TRANSPORT.md#bank-connections-during-the-market-review) · [Plaid Link request](../../supabase/functions/plaid-link-token/index.ts) · [SimpleFIN activity](../SIMPLEFIN_ACTIVITY.md)
- **Billing.** Verify payer-only details, correct provider management,
  store restore, Stripe closure and evidence retention. Inspect RevenueCat
  and the packaged store frameworks when native management or restore
  remains available. In the Free build verify the absence of billing
  keys in the signed bundles and confirm that the SDK stays inactive
  during startup, account switching and restore attempts. Opening the
  store's subscription manager does not require SDK setup.
  If a build enables RevenueCat, check iOS Device ID separately from push.
  In RevenueCat 5.105.0, turning automatic identifier collection off selects
  functional mode, which can still send an available identifier for vendor
  (IDFV). Check actual initialization and traffic, including prior purchases
  and restores. Verify the purpose, linkage and retention beyond the request
  with the provider before deciding the App Privacy answers. Reconcile the
  app and SDK manifests with that evidence before submission. An IDFV alone
  does not establish tracking. Keep optional diagnostics off. Bank sign-in
  credentials, Plaid access tokens, balances and ledger history belong
  outside billing payloads. [Billing controls](../CONNECT_BILLING.md)
- **Existing optional records.** Keep the property address and values
  editable without external calls. Verify older clients cannot dispatch
  Photon, Census Geocoder or RentCast, including prior estimate consent
  and queued work, and that stop stays available. Verify the staff desk,
  Spinwheel and Dwolla execution paths are held. Include residual history,
  revocation and cleanup in the rights inventory. [Property consent](../PROPERTY_ESTIMATE_CONSENT.md) · [Credit](../CREDIT_CENTER.md) · [Transfers](../AUTOMATED_SAVINGS.md) · [Assisted bills](../ASSISTED_BILLS.md)
- **Receipts and devices.** Verify both legacy and current receipt uploads
  are held at the backend. Older installed binaries can retain offline
  OCR. Compare SDWebImage's bundled file timestamp reason with the
  archived iOS report and verify that viewing an existing receipt works
  without starting new capture. The iOS configuration still declares camera
  and photo-library usage descriptions. The Android package check requires camera permission
  and rejects broad media and storage permissions. Verify the held paths show
  no camera or photo-library prompt, and review remaining file access and
  Android backup settings in the signed packages. Push needs zero enabled
  native push projects for older clients, held workers and disabled
  schedules. Verify existing device revocation. [Receipt hold](../RECEIPT_LAUNCH_PRIVACY.md) · [Native push hold](../NATIVE_PUSH_LAUNCH_HOLD.md)
- **Wallet.** Leave the optional iOS Wallet transaction picker off for this
  release. If a separately approved track enables it, verify the entitlement
  and on-device handling of user-selected transactions before answering the
  store declaration for that track. [Wallet test builds](../STORE_BUILDS.md#optional-wallet-transaction-picker)
- **Mail and withdrawal.** Keep optional and welcome sends closed. Where
  an optional email has an eligible link, verify free signed-out browser and
  inbox withdrawal, suppression and retries through at least 60 full days
  from sending, including pruning and restore. The new design uses 75 days
  from the latest authorized attempt and can extend for signed associated
  delivery or delay. Previously pruned legacy tokens cannot be restored.
  Verify support and signed-in alternatives for those requests. A reviewed
  sender and complete contact and postal disclosures, matching consent,
  provider capacity, and independent legal and operator approval are
  required before re-enabling optional sends. Keep necessary mail and
  disable open and link tracking. [Optional withdrawal](../OPTIONAL_EMAIL_WITHDRAWAL.md) · [Auth email](../AUTH_EMAIL.md) · [Welcome email](../WELCOME_EMAIL.md)

First-party source has no identified advertising SDK, targeted advertising or
sale path. Verify the exact packaged SDKs, manifests, partners, processor
contracts and settings before answering Apple's tracking and Play's sharing
questions. Use Play exceptions only for qualifying data flows. Verify actual
ephemeral handling, processing locations, logs, retention and HTTPS before
making those claims. [Apple tracking](https://developer.apple.com/app-store/app-privacy-details/) · [Play SDK and sharing rules](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

## Deletion and retention

Use **Settings → Access → Review account deletion** or the public **Delete
account** page for the browser flow. A requester who cannot sign in can
reach `support@mintea-ai.app`. Verify the published supported origin,
mailbox delivery, signed-out identity verification, the account review and
completion on the exact release. Confirm handling of former members,
non-users and people with access barriers. Verify other people's Family
history stays protected and that account ownership or an unresolved provider
action gives the requester a usable next step. Test access, correction,
export, withdrawal and erasure with solo and Family fixtures.
[Rights rehearsal](../RIGHTS_OPERATIONS.md) · [Public support configuration](../STORE_SUBMISSION.md#public-publisher-contact)

Verify that deletion disconnects Plaid, removes private receipt objects,
completes the account's database cleanup and removes its Auth identity.
Check [removal and recovery separately from erasure](../RIGHTS_OPERATIONS.md#distinguish-removal-from-erasure).
The deadline to restore a manual account can pass while the account,
transaction descriptions, notes and linked statement retry records remain.
Compare the review count with removed and merged accounts as well as the
current list. Open the retention link before confirming and verify that
returning requires a new confirmation.
Check provider-side cleanup independently, including held or unresolved
bank connections, saved SimpleFIN access, and any outstanding transfer,
credit or assistance case. Review payer departure, Stripe closure and
provider records. Apple and Play subscribers manage continuing native
subscriptions through the originating store. Account deletion cannot
retrieve another person's export or a file already shared outside Mintea.
[Deletion worker](../../supabase/functions/delete-account/index.ts) · [Deletion rehearsal](../DELETION_RECEIPTS.md)

Document which active and residual records remain, why, who can access them,
when they are disposed of and how a restore reapplies withdrawal and erasure.
Include non-user invites, Auth references and unconfirmed accounts,
provider removal and billing evidence, paused service records, support
mail, holds, device storage, logs and backups. Run the approved quiet-period
and restored-state checks independently of user traffic.
[Family invitation retention](../FAMILY_INVITATION_RETENTION.md) · [Bank reconciliation](../PLAID_PILOT_BUDGET.md#reconcile-a-window-and-dispose-of-records) · [Recovery and restore](../RIGHTS_OPERATIONS.md#rehearse-maintenance-and-recovery)

Answer the Play account-deletion question after verifying both paths.
Describe individual removal for receipts and manual credit scores and
clearing a report review date with its actual scope. The latter clears the
date from the checklist and private export while retaining a revision to
reject stale edits until account deletion. [Credit review dates](../../supabase/migrations/20261224110000_credit_review_dates.sql) · [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/) · [Play account deletion](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)
