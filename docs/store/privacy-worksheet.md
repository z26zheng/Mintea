# Apple App Privacy and Google Play Data safety

Working declarations for the Mintea mobile release. Match the submitted
binary, enabled backend services, SDK practices, and published policy before
signing either declaration. A feature available to a small group can still
belong in the Play declaration, which represents distributed versions and
regions. Update these answers before enabling any new collection.
[Apple App Privacy](https://developer.apple.com/app-store/app-privacy-details/) · [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

## Data and purposes

The fictional sample uses bundled data and resets when the user leaves. The
account features use Supabase Auth, Postgres, and private receipt storage.
Data kept against an account, household, or registered device is linked to the
user for Apple's purposes. Mark the rows used by the release as **App
Functionality** on Apple and **App functionality** on Play. Add **Account
management** on Play for account identity, authentication, and account
maintenance, and **Developer communications** for user-facing reminders and
account messages where applicable. Use the security/fraud-prevention purposes
where the deployed service actually uses the relevant data that way. Confirm
whether account-specific recommendations or views also need Apple's **Product
Personalization** purpose. The sample uses no personal data to function.
[App and privacy guide](../../apps/mintea/lib/guideTopics.ts) · [Mobile sign-in](../../apps/mintea/app/(auth)/sign-in.tsx)

| Data flow in the candidate | Apple categories to review | Google Play categories to review |
| --- | --- | --- |
| Account authentication and profile. The native app uses Supabase Auth. It can store a display name, account and household IDs, roles, and optional authenticator state. Session credentials are kept in OS secure storage on mobile. The iOS store build uses email and password. Android can optionally enable Google sign-in in the system browser. In that case Google processes the sign-in and shares account identifiers, email, and available profile details with Supabase. | Contact Info → Email Address and Name. Identifiers → User ID. Verify auth-request data retained by Supabase and any additional type it requires. | Personal info → Email address, Name, User IDs. Name is optional. Email/ID are required for account use. Confirm how the form classifies authentication information kept by an enabled provider. |
| Publisher email for support, privacy questions and deletion requests. The public pages open a blank email to the configured publisher mailbox. A person who sends it supplies their email address and whatever they include in their message. Confirm which systems handle the email and any subsequent identity verification. | Review Contact Info → Email Address and User Content → Customer Support under the form's collection rules. | Review Personal info → Email address and Messages → Emails under the form's collection rules. Optional. |
| Family invitations, shared accounts, and shared views. An invitation stores the address even for a non-user. The inviting Family can retain that record after expiry, revocation or deletion of the invited account. Review [invitation retention](../FAMILY_INVITATION_RETENTION.md). Membership and access choices can also be stored. Monthly category limits are shared within the household. The owner chooses eligible accounts and views to share. Family members with access can see the shared data, including historical activity. | Email Address, User ID and applicable content/financial types. | Email address, User IDs and the applicable content/financial types. Confirm whether any retained membership/invite metadata falls under Contacts or Other info. The app uses manually entered invite addresses. |
| Manual entries, statement imports, and optional Plaid Link. Synced material can include bank and account names, account identifiers and masks, balances, transaction amounts, dates, categories, merchants, and history. Plaid and the institution handle bank authentication. Mintea sends its user ID to Plaid when creating or repairing a connection. Mintea's backend keeps a Plaid access token and receives approved account and activity data. An optional returning-user phone can be sent to Plaid and retained as a connection label. | Financial Info → Other Financial Info, Purchases → Purchase History, Contact Info → Phone Number when entered, Identifiers → User ID where account or institution identifiers identify the user. Verify Payment Info for any actual financial account number/payment data retained by the shipped Link SDK or its partners. | Financial info → Other financial info, Purchase history, User payment info for the linked financial account details within the console definition. Personal info → User IDs and optional Phone number. Disclose collection and review the Plaid sharing classification below. |
| Optional Connect billing and coverage. The App Store or Google Play handles native payment. The RevenueCat SDK uses a pseudonymous billing identifier and store purchase data. Mintea verifies purchase evidence and holds account- and household-linked checkout, product, term, entitlement, verification and event records. Web purchases use Stripe hosted checkout for payment, billing address and applicable taxes. Mintea sends a billing identifier, checkout reference and plan and verifies subscription and invoice data. | Review Purchases → Purchase History, Identifiers → User ID, and Financial Info → Payment Info under the console definitions. Review linked purchase data and the partner treatment of payment, contact and device data. | Review Financial info → Purchase history and User payment info, Personal info → User IDs and applicable contact data, and Device or other IDs. Verify collection, sharing, optionality and purposes against the distributed build and enabled services. |
| SimpleFIN Bridge, if enabled on a distributed build or track. The user supplies a one-time setup token for an existing SimpleFIN account. Mintea's server exchanges it for read-only access and retains the resulting encrypted credential. The server uses provider connection, account and transaction identifiers to process the response. The preview sent to the app includes account names, currency, balances and posted transaction dates, amounts and descriptions. Confirmed rows are saved to the selected eligible account. Mintea retains derived references for comparing sources, posting identities and reported details. Raw provider IDs stay out of the app preview and import receipts. | Financial Info → Other Financial Info, Purchases → Purchase History and account-linked identifiers as applicable. Verify what the provider retains, including account or payment identifiers. | Financial info → Other financial info and Purchase history. Review User IDs and User payment info under the console definitions. Optional. Verify the provider's role and sharing before choosing the answers. |
| Budget and plan data, bill schedules, goals and contributions, saved reports, net worth, holdings and recorded investment activity. Mintea reads supported CSV, OFX, QFX and CAMT.053 files and QuickBooks Web Connect (.qbo) bank and credit card statements on the device. The import review sends selected financial rows to Mintea, which stores the confirmed records. User-entered labels and notes can be stored. | Other Financial Info and Purchase History where relevant. User Content → Other User Content for custom text. | Other financial info, Purchase history, Other user-generated content. Syncing entered records is intrinsic to account use. Individual entries and imports are optional. |
| Bill concierge, if enabled on a distributed track. Mintea stores private case history linked to the requester, including the selected biller, request type, consent, handoff reference, case status, and price, quote or outcome where applicable. Assigned Mintea staff can see limited case details while authorized. Staff can contact the biller through its approved channel about the scoped request and may provide the handoff reference. The biller verifies the customer directly. | Review Identifiers → User ID, Financial Info → Other Financial Info, and User Content → Customer Support for the enabled case flow. | Review Personal info → User IDs, Financial info → Other financial info, and applicable App activity categories. Optional. Review whether contact with the biller qualifies as sharing. |
| Private credit journal. Signed-in users can save scores they already have with the bureau, model and score date. They can also add, edit and clear a date for each report they reviewed. The records sync privately and a dedicated export is user-initiated. | Financial Info → Credit Info. Account-linked. | Financial info → Credit score for saved scores. Review Other financial info for report review dates and source details as the console defines them. Optional. |
| Property details, address search, and valuation. Selected property details can be stored. On request, Mintea sends an address query to Photon by Komoot if enabled, then to the U.S. Census Geocoder if enabled and Photon is off or returns no usable match. A requested RentCast estimate sends a full address and any supplied property type, bedroom count, bathroom count and square footage. An opted-in refresh can send those details again. Mintea removes coordinates from Photon, Census and RentCast results before returning them to the app. The normal property form saves address fields and valuation amounts. | Contact Info → Physical Address where an entered address identifies the user. Other Financial Info for values. Check whether any shipped or provider path keeps coordinates that identify the user's location and review Precise Location accordingly. | Personal info → Address and Financial info → Other financial info. Verify Location classification for coordinates that identify a person or device and whether deployed systems retain them. Property search and estimates are optional. |
| Receipt attachment and scan. User-picked photos or PDFs can be saved to private Supabase storage. Stored file metadata includes name, type, and size. The Android and iOS OCR engines read selected photos locally. When the user saves reviewed splits, the financial values sync. Saving the receipt itself is a separate action. | User Content → Photos or Videos and Other User Content for uploaded receipt documents. | Photos and videos → Photos, Files and docs → Files and docs. Optional. On-device OCR itself adds no collected text or image category. |
| Signed-in Activity and Account activity searches send the query text to Supabase to find matching transactions, including when the user leaves the search unsaved. Saving an Activity search stores its filters and search text with the account. Ask Mintea and Help search perform their analysis on-device. | Search History for saved search text. Verify whether provider retention of unsaved query text meets Apple's collection definition. | App activity → In-app search history. Collected for app functionality, optional. Verify deployed request and log retention before declaring ephemeral processing for unsaved queries. Saved searches are retained. |
| Transaction notes, merchant labels, tags, and goal and report names. The user can sync free-text content. | User Content → Other User Content. | App activity → Other user-generated content. Optional. |
| [Alert interactions](../../packages/core/src/db/notifications.ts) sync across devices even with optional delivery off. Opening an unread alert, marking read or unread, snoozing and dismissing save per-reader state. A [weekly push tap](../../supabase/migrations/20261228071000_coordinate_alert_delivery.sql) can record the opening time and prevent duplicate reminders. | Usage Data → Product Interaction. Account-linked for App Functionality. | App activity → App interactions for app functionality. Review how a reader can choose whether to interact with alerts. |
| Emails and optional push. Supabase Auth sends requested and security messages independently of optional reminders. Role changes and new readers of shared accounts have separate access notices. When configured, Resend processes the recipient address, message and delivery status, including the proposed address during an email change. Access notices and optional emails include an opaque delivery reference to match complaints and bounces. Push uses an Expo token, installation identifier, platform and delivery status through Expo and APNs or FCM. | Email Address. Check the handling of delivery identifiers and user choices. Device ID for enabled push registration or SDK identifiers. App Functionality is the baseline purpose. | Email address and, when push or the relevant SDK is enabled, Device or other IDs. Review interaction data and Developer communications where applicable. Optional reminders and push are user-controlled. |
| Service and SDK logs. The source has no dedicated advertising SDK or first-party behavioral analytics pipeline. Authentication, infrastructure and SDKs may still retain IP addresses, client/device identifiers, diagnostics, or interactions. | Verify Diagnostics, Device ID, Usage Data and location inferred from logs against actual use and provider retention. | Verify App info and performance, Device or other IDs, and relevant location or App activity categories against the generated binary and actual provider settings. |

Use the store console's exact taxonomy. App functionality does not automatically
make every type **required** on Play. Core sign-in details are required for
signed-in use. Bank linking, providing a phone number, manual scores,
review dates, property services, receipt uploads and optional push can be
omitted. Statement file import and SimpleFIN are optional. Account features
can be skipped by using the sample. Confirm the final Console wording
where collection is conditional by feature. Apple generally counts data kept
off-device beyond servicing the request. Play also asks about data processed
ephemerally, so verify a vendor's actual memory-only practices before checking
that box. [Apple collection definitions](https://developer.apple.com/app-store/app-privacy-details/) · [Play collection, purposes, and optional collection](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

## Processors and SDK checks

- **Saved phone labels** are optional and account-linked. Even with new Plaid enrollment paused, an existing connection owner can add, change or remove a number under **Settings → Banks → Edit phone**. Mintea [stores the label in Supabase](../../supabase/migrations/20261221040000_reviewed_settings_writes.sql). Include Phone Number in both stores’ collection disclosures. Editing a saved label does not send the change to Plaid or the bank. Review sharing separately for a number entered during Link.
- **Supabase** hosts authentication, financial records, and private receipt files. Confirm the deployment region, logging/backup retention, storage handling, and the deletion process. Verify HTTPS for the signed builds and all providers before claiming encryption in transit. Apple classifies data collected by integrated partners as well as Mintea. On Play, the service-provider sharing exclusion applies only when the recipient processes data on the developer's behalf. Verify contracts and operating configuration. [Supabase and native storage paths](../../README.md) · [Play sharing definitions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)
- **Plaid Link**, using the native React Native SDK, connects supported banks with user permission. Check Plaid's current platform data-disclosure guidance for the exact embedded SDK, configuration, and supported products. Confirm identifiers, device/network signals, diagnostics, and independently processed account data before choosing **Shared** or **Not shared** for relevant Play rows. Apply any user-initiated sharing exception only after verifying the notice and the terms of the transfer. Review SDK data access and privacy disclosures even if the user can skip bank linking. [Plaid Link](https://plaid.com/docs/link/) · [Plaid consent configuration](../../supabase/functions/plaid-link-token/index.ts) · [Native dependencies](../../apps/mintea/package.json)
- **Connect billing** keeps payment verification separate from Plaid linking. Confirm that Connect billing sends no bank login credentials, Plaid access tokens, balances or bank transaction history to billing providers. Review the shipped RevenueCat SDK, Apple privacy manifests, Play disclosures, exact provider settings and network behavior, including when enrollment is closed. Native configuration disables the SDK's optional diagnostics and automatic device identifier collection. Verify actual collection of purchase and device data, SDK or provider logs, and purposes such as app functionality, account management and fraud prevention. Review sharing and any permitted exception by data flow. Include the Stripe web flow in the public privacy review and confirm which app declaration questions cover it for the distributed candidate. Check provider retention and deletion independently. [Native SDK configuration](../../apps/mintea/lib/connectStore.native.ts) · [Billing disclosure](../../apps/mintea/lib/guideTopics.ts) · [Connect billing](../CONNECT_BILLING.md)
- **SimpleFIN Bridge**, if enabled, connects the user's separate paid account. The connection and preview are scoped to the requesting reader and current household. Family members with access to a shared destination can see the transactions imported there. The app preview uses private, no-store headers. The server authorizes new imports for up to two hours. Expired comparison references can remain until a new preview succeeds or the connection is forgotten. A private receipt keeps derived references, the destination ID and a link to the saved transaction while it exists. The [save record](../../supabase/migrations/20261226130500_check_simplefin_import_receipt.sql) stores the destination visibility. An open Import screen can retain a request ID in memory to check the saved count after the preview closes. Verify that another session cannot read that count. Receipts survive transaction deletion and disconnection until the importing reader’s membership ends. Verify Edge logs, provider retention, what can reach device or service diagnostics, and the Play ephemeral-processing and sharing answers. Forgetting the connection, leaving the household or deleting the account removes the saved credential from Mintea. Revocation at SimpleFIN is a separate user action. Imported entries follow the destination account's history and deletion rules. [Store submission](../STORE_SUBMISSION.md#optional-simplefin-bridge) · [Bridge request handler](../../supabase/functions/simplefin-connect/run.ts) · [Private connection storage](../../supabase/migrations/20261224100000_private_simplefin_bridge.sql) · [Private posting receipts](../../supabase/migrations/20261226113000_review_simplefin_posting_receipts.sql)
- **Official credit report links** are public destinations. The Help article and AnnualCreditReport.com link open without signing in and the link contains no Mintea ID or journal fields. The destination controls its own identity checks, data handling and reports. Mintea's public flow has no report upload, identity intake, or bureau request. This flow is separate from the account-linked manual journal and from restricted provider testing. [Credit center](../CREDIT_CENTER.md)
- **Account email** uses the [configured SMTP service](../../README.md#transactional-email). Verify the processor, sender, retention and disabled open and link tracking. Test both inboxes during an email change. Review support forwarding and outbound replies separately.
- **Family notices and optional mail** use [separate controls](../roadmap/P11-notifications.md#what-reaches-the-inbox). Verify original recipient binding, delivery references, preference snapshots, complaint and hard bounce suppression and disabled tracking. Check 45-day cleanup for access jobs, unconfirmed handoffs and opt-out evidence. Confirmed delivery bindings can persist for 90 days or longer while an exact sent version exists. Suppressed addresses are kept separately to prevent further sends. Verify provider retention and deletion independently.
- **Photon, U.S. Census Geocoder, and RentCast** receive user-requested address information as applicable. Verify logging and sharing terms for each service. **Resend**, and **Expo/APNs/FCM** when enabled, receive delivery data needed for their respective channels. Check that shipped push entitlements/configuration, processors, and public privacy disclosures agree. [Address lookup](../../supabase/functions/_shared/geocode.ts) · [RentCast](../../supabase/functions/_shared/rentcast.ts) · [Email](../../supabase/functions/_shared/email.ts) · [Expo push](../../supabase/functions/_shared/expoPush.ts)
- **Expo, React Native/Hermes and native libraries** supply platform functionality, secure storage, camera/pickers, sharing and local device auth. Inventory transitive dependencies from the signed files. For Apple, regenerate the Xcode privacy report, check privacy manifests and required-reason APIs for the app and included SDKs, and check Apple-listed binary SDK signatures where applicable. Hermes is on Apple's list. Verify the Android dependency tree, permissions, and Play SDK guidance as well. [Apple third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/) · [App configuration](../../apps/mintea/app.json)
- **Device-only flows** include system biometric unlock, the built-in sample, locally stored preferences, and on-device receipt recognition using Apple Vision and the packaged Android engine. Confirm that the final Android permissions do not add broad photo/video access. User-exported files and calendar reminders use export/share paths initiated by the user. [Receipt scanning and permissions](../ANDROID_RECEIPTS.md#privacy-and-play-data-safety) · [Local recognition path](../../apps/mintea/lib/receiptScanData.ts)
- **Bill concierge** starts disabled in the backend. Verify both intake and staff desk work are disabled on the initial public release. The self-service guides and negotiation preparation are available independently. Before opening assisted requests on a distributed track, verify consent scope, time-limited staff access, provider handoff, case retention and deletion, and update the affected declarations and public privacy information. [Concierge operation](../ASSISTED_BILLS.md#availability-and-operation) · [Public bill request privacy guide](../../apps/mintea/lib/guideTopics.ts)
- **Test providers** are Spinwheel Sandbox and Dwolla Sandbox, plus isolated simulators. Confirm the public artifact/server leaves those workflows unavailable to ordinary accounts. If a submission or distributed test track exposes them, account for their test phone, verification, consent, and provider metadata in the applicable review and disclosures. Keep them out of public production descriptions as live features. [Credit provider gate](../../supabase/functions/credit-report/index.ts) · [Savings worker gate](../../supabase/functions/savings-transfer-worker/index.ts)

**Tracking and sale.** First-party code has no identified ad tracking, targeted
advertising, data-sale path, or advertising SDK. Answer Apple's tracking
question after verifying the embedded SDKs and partner uses against Apple's
definition. On Play, assess sharing by type and purpose, including SDK
collection, and apply only the policy's relevant exceptions. Do not submit
“no data collected” or a blanket “not shared” before completing that review.
[Apple tracking definition](https://developer.apple.com/app-store/app-privacy-details/) · [Google SDK and sharing rules](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)

**Deletion and retention.** The signed-in path starts at **Settings → Access →
Review account deletion**. The public **Delete account** page opens the same
review in a browser after sign-in. When the requester cannot sign in or
finish, the page gives the configured publisher mailbox as a way to request
account deletion. Before submission, verify the signed-out web path and
monitored mailbox end to end. Document who handles those requests, how they
verify identity and arrange deletion, and what response times the publisher
can support.

The deletion worker disconnects Plaid links, removes private receipt objects
and completes the database changes before deleting the sign-in identity.
Its request record supports retries until that identity is removed. A solo
household is deleted. In a shared household, ownership and shared-account
checks can block deletion to protect other members' history. Test both cases
and an interrupted deletion. Exports and files already shared outside Mintea
remain under the control of whoever holds a copy.

For Connect, the billing departure record supports exact Stripe closure or
operator reconciliation after payer departure or deletion. Provider references
needed for that work can remain until closure is confirmed. Minimal purchase,
deduplication or review evidence can remain. Verify who can access retained
records, their purpose, retention period and disposal. In the deletion review,
confirm that users can identify and manage their originating provider. The
payer cancels App Store and Play subscriptions through the relevant store.
Verify separately what each billing provider retains after Mintea account
deletion and how a user requests further action.
[Billing departure migration](../../supabase/migrations/20261228040000_reconcile_connect_departures.sql) · [Connect billing](../CONNECT_BILLING.md)

The [bank availability check](../PLAID_PILOT_BUDGET.md#check-availability-without-spending-a-slot)
uses the authenticated Mintea session and sends no bank request. Confirm
that only the approved reader sees a verified period end, that no counts,
names or provider credentials appear in the response, and that changing
readers clears any earlier result.

The bank pilot keeps private spending records to prevent repeated charges.
Lifetime dispatch receipts contain a household identifier, action and receipt
number. For households enrolled in the separate Connect limit, window counts
and removal evidence can also survive deletion. The latter contains a
household identifier, derived bank connection reference, confirmation status
and timestamp. Each Connect reservation also holds temporary one-way
references to the initiating reader, session, membership, Link and public
token, along with Link expiry and any derived settlement evidence. The
webhook verifies the raw signed result before matching it. An unresolved
Link can delay deletion and the owner's Family departure. Verify [the
independent resolution procedure](../PLAID_PILOT_BUDGET.md#resolve-an-interrupted-link).
When confirmation is delayed, the app can keep the public token and phone
label in memory for two minutes from bank sign-in completion for up to two
manual retries under the same login. Check that an account switch, timeout
or device lock prevents reuse and no retry secret reaches storage, app
state logs or diagnostics. Verify the references are removed at window review and the [Connect records
are removed after final settlement](../PLAID_PILOT_BUDGET.md#reconcile-a-window-and-dispose-of-records).
Confirm retention, access, lawful purpose and final disposal
before opt-in. Verify the [pilot controls](../PLAID_PILOT_BUDGET.md) during
deletion and confirm unrelated households create no Connect removal records.

The Android build disables Android Auto Backup. Confirm the deployed
retention periods and deletion behavior for hosted logs, database and
storage backups, support email and provider records with the operators of
Supabase, Vercel, the support mailbox and enabled providers. Before publishing
the policy, document the verified access, purpose, expiration and restore
handling for records that remain after deletion.

[Deletion implementation](../../supabase/functions/delete-account/index.ts) · [Public support configuration](../STORE_SUBMISSION.md#public-publisher-contact) · [Android settings](../../apps/mintea/app.json) · [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/) · [Google account deletion](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)

For Play, choose **Yes** for an account deletion request after verifying the
public request path. Disclose in-app removal of individual credit scores,
clearing report review dates, and removal of receipt attachments with their
actual scope. Clearing a date removes the date from the checklist and private
export. The server retains a revision to reject stale edits until account
deletion removes the journal. [Credit review dates](../../supabase/migrations/20261224110000_credit_review_dates.sql)

Claim encryption in transit only after verifying the signed app and provider
endpoints. [Play Data safety questions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)
