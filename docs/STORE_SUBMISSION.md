# Mintea store submission drafts

These English (U.S.) drafts describe the free personal finance app. The
proposed first market is the U.S., where the account-link and official
credit report materials apply. Both app identifiers are `com.mintea.app`.
The [source marketing version](../apps/mintea/app.json) is 0.1.0.
**Mintea** is the public app name. Before creating store records, confirm
the territories and the [publishing organization](#publisher-setup-and-remaining-gates).
Match the listing, sign-in methods and privacy disclosures to the exact
[signed builds](STORE_BUILDS.md) and the deployed services they will use.

| Console work | Draft |
| --- | --- |
| App Store Connect listing and review notes | [Apple English copy](store/apple.en-US.md) |
| Play Console listing, release notes, and App access | [Google Play English copy](store/google-play.en-US.md) |
| App Store App Privacy and Google Play Data safety | [Privacy and SDK worksheet](store/privacy-worksheet.md) |
| Play Console Financial features declaration | [Financial features worksheet](store/play-financial-features.md) |
| Signed production build verification | [Store build procedure](STORE_BUILDS.md) |

Run `node scripts/check-store-listings.mjs` after editing the paste-ready
English fields. It matches both names to the Mintea app configuration,
checks each character or UTF-8 byte budget and validates Apple keywords.
It also checks the Free review paths and flags common claims about
unavailable services. Read the final copy alongside the build. A text
check cannot establish which features the server allows.

The [local checks](PRODUCT_REVIEW.md#current-release-candidate) at
`1448b110` covered both app labels, switching households, sign-out after
restart and recovery of an interrupted receipt upload. Repeat these
checks on the exact store-signed files. The local builds used a simulator
and emulator with fictional data and test services.

## Verify the upload file

The [mobile test record](IOS_ANDROID_PLAN.md#current-state) separates
local email-link checks from store verification. Test a cold signup return,
sign out from Profile, then test a warm password-reset return on each
signed candidate. Confirm that returning to an earlier email link cannot
replace a newer login. Record outcomes without email contents or codes.

On December 27, the [six EAS Production settings](IOS_ANDROID_PLAN.md#current-state)
matched the approved project and public client configuration. The local
store target check passed. Verify them again on the signed upload file.

Confirm the release owner's EAS project UUID and set `MINTEA_EAS_PROJECT_ID`
in the shell that starts the EAS build and in its production environment.
Use the same approved UUID when checking the download. Expo embeds it in
the app's public config even when push is off. If native push is enabled,
set its project ID to the same UUID.

Use the [store build verification settings](STORE_BUILDS.md#verify-before-uploading).
Download the signed upload file directly from the approved production EAS
job and record its build UUID and build number. Confirm the job used the
full approved mobile source revision and supply that revision as
`APPROVED_MOBILE_REVISION`. The signed Expo configuration carries the
EAS worker's build UUID and Git revision. Set `APPROVED_BACKEND_REVISION`
independently to the full Git revision shared by the approved production
backend and website. Pass each option once.

Pass the roots of the clean checkouts at those revisions as `--mobile-checkout`
and `--backend-checkout`. Install each checkout’s dependencies from its own
lockfile. The mobile checkout supplies the signed-package and listing checks,
including the marketing version and Hermes compiler. The backend checkout
supplies the published website, Apple association and Edge readiness checks.
A checkout flag can be omitted when the checkout containing this script is
already at the corresponding approved revision. The checker stops if it
cannot verify the requested source or finds local changes.

For each signed submission, set `MINTEA_VERIFIED_PUBLISHER_NAME` in
the local verification environment. Copy the exact legal name from the
verified organization record for that store, independently of the public
build settings. Include the entity suffix and preserve capitalization,
punctuation and internal spacing. The signed submission checker requires an
exact match with `EXPO_PUBLIC_MINTEA_PUBLISHER_NAME` before it runs its
package, listing or remote checks. It uses the verified name only for this
local comparison. The embedded Expo app name remains **Mintea** on both
platforms. Legal authority and the organization record are verified through
the store’s enrollment process.

The [release identity](../scripts/production-identity.json) contains the
public origin and a checksum of the approved publisher, support address
and site. The website release, Metro store builds, package checks and
[signed upload check](../scripts/check-store-submission.py) all use that
record. A typo copied to both publisher settings still blocks submission.
The checksum covers the exact legal name, the public role address and the
HTTPS origin without a trailing slash, in that order. Join the values
with one line feed each, leave off the final newline, and calculate the
SHA-256 of the UTF-8 bytes. Update the checksum in a reviewed change
only after verifying a change to those details against the organization
record, support inbox and domain. Never include a street address, phone number,
registration number or verification document in the checksum inputs.

The upload check reads the signed Android manifest and resource table to
verify the application and launcher labels, including localized label
strings. On iOS it checks the main app’s `Info.plist` and every bundled
`InfoPlist.strings` localization for name overrides. The widget and embedded
frameworks keep their own names. Verify the iOS and Android Home Screen labels
in the release build.
On Android, check the Play-signed internal test install in both the launcher
and **Settings → Apps**, including each shipped locale. Both should display
**Mintea**.

```sh
python3 scripts/check-store-submission.py ios "$IOS_IPA" \
  --build-number "$IOS_BUILD_NUMBER" --eas-build-id "$APPROVED_IOS_EAS_BUILD_ID" \
  --mobile-revision "$APPROVED_MOBILE_REVISION" --backend-revision "$APPROVED_BACKEND_REVISION" \
  --mobile-checkout "$APPROVED_MOBILE_CHECKOUT" --backend-checkout "$APPROVED_BACKEND_CHECKOUT"

python3 scripts/check-store-submission.py android "$PLAY_AAB" \
  --build-number "$PLAY_VERSION_CODE" --eas-build-id "$APPROVED_PLAY_EAS_BUILD_ID" \
  --mobile-revision "$APPROVED_MOBILE_REVISION" --backend-revision "$APPROVED_BACKEND_REVISION" \
  --mobile-checkout "$APPROVED_MOBILE_CHECKOUT" --backend-checkout "$APPROVED_BACKEND_CHECKOUT" \
  --bundletool "$BUNDLETOOL_JAR"
```

The check validates the embedded EAS project, build ID and source revision,
signing, package and listing text. It requests
`/`, `/help`, `/privacy`, `/terms` and `/delete-account` from the
approved site without signing in. Each URL must serve HTML directly over
HTTPS, declare its own canonical URL, and show the configured publisher and
support mailbox with JavaScript disabled. Each page must have its own Mintea
tab title, with matching Open Graph and Twitter titles. The Open Graph
site name and both web shortcut names (`application-name` and
`apple-mobile-web-app-title`) must be **Mintea**. The pages must point to
the same web client, and the deletion page must link to the private browser review.
The browser deletion review and account and bank return routes must serve
the same app as Home, including a usable app root. The check visits each
signup, Google sign-in, password reset and email change destination as
submitted and with fixed sample success and error parameters. It also checks
`/family/accept`, `/sign-in`, `/verify-mfa` and the web bank return
`/link/oauth` on both production hosts. These requests use no real account,
session, token or verification code. Account and bank returns and the three
account action pages require `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`. An explicit policy blocking all app scripts
or styles fails the check.

Before fetching assets, the submission check verifies that every active
Expo script on each page declares the approved revision and a SHA-256
integrity value. This includes the old host’s return routes and the iOS
bank return when enabled. Conflicting values for one script stop the check.
It requests each distinct linked Expo script and stylesheet once
from the same origin and verifies the downloaded active scripts against
the declared integrity values. It rejects redirects, missing files, unexpected
content types and HTML fallbacks. It checks the beginning of stylesheets
and inactive preloads. It reads the active entry scripts in full, up to
24 MiB per host after decompression, and looks for the configured Supabase
project and public key, site, publisher and support address. Use a browser
to verify startup, lazy loading, sign-in and the actual provider returns.
These static requests do not execute the scripts or verify the allowlist.

Use the same public Supabase, site and publisher settings as the signed
build. After deploying the website, run from the approved backend checkout.

```sh
node scripts/check-client-export.mjs store-site --revision "$APPROVED_BACKEND_REVISION"
```

Omitting `--revision` runs standalone content and configuration diagnostics
without checking the release stamp or script integrity. The combined
submission check always requires a revision. Open the pages in a browser
to verify the interactive flow. Confirm the publisher receives and can answer
support mail.

For an IPA with the iOS Plaid return enabled, supply the build's
`MINTEA_PLAID_IOS_TEAM_ID` and `EXPO_PUBLIC_MINTEA_SITE_URL`. The check
uses a fictional OAuth state to verify that `/link/ios` opens the same
web client with caching and referrer sharing disabled. To test this page
with the other public routes, run
`node scripts/check-client-export.mjs store-site --revision "$APPROVED_BACKEND_REVISION" --ios-bank-return`.
A separate Apple association check verifies the team, app and exact
`/link/ios` path. Confirm Apple CDN propagation and test the return on a
signed installation separately. [iOS bank return](STORE_BUILDS.md#ios-bank-return)

The check uses the build's public Supabase settings to verify the approved
schema and Edge Function revision in production. For Android, it also checks
that the deployed `plaid-link-token` function reports the same public package
ID as the signed AAB. Verify that `com.mintea.app` is registered in the Plaid
Dashboard and test the bank return on the signed installation. For a new
candidate, record the printed SHA-256 with the platform, EAS project and build
IDs, build number and mobile revision in the release record. Use that exact
file for the intended TestFlight or Play testing track. To recheck the same
candidate before submission or resubmission, add
`--artifact-sha256 "$APPROVED_ARTIFACT_SHA256"` to the command above, using
the platform's digest from the retained release record. A replacement binary
needs a new candidate record and its own device checks. The standalone
signed-package and listing checks remain available offline.

The first production IPA with a remotely assigned build number greater
than one should show that number on both Mintea and its widget. Compare
their marketing versions too. A local fixture with matching numbers
cannot establish what the remote signing job produced.

### Preview and final screenshots

The December 24 local preview contains seven fictional screens for each
of five sizes, plus a Play feature graphic and icon. The gallery and all
35 screenshots opened in WebKit. The preview predates the latest mobile
changes. Recheck it against the actual submission build, including the
sample household. Record the version, source revision, device model and
display density with each capture set. Confirm any tablet classification
from the device profile before selecting a store upload slot.

## Review access

The built-in sample opens from **Explore a sample household** on the signed-out
native welcome screen. It uses fictional records and resets when the reviewer
leaves. It covers balances, activity, budgets, bills, cash flow and a savings
goal. Saved personal records and account deletion need separate review
access. The sample is a walkthrough alongside that access.
[Native welcome](../apps/mintea/components/landing/LandingPage.tsx) · [Native fictional sample](../apps/mintea/components/sample/NativeSampleHousehold.tsx)

Prepare an authorized, already confirmed review account with synthetic records
only. Keep maintainer test accounts and vault credentials out of the review
submission. The dedicated account should remain available throughout review
and avoid an inaccessible email confirmation or MFA challenge. Enter access
details in the platforms' designated review fields. Use a separate expendable account
for testing deletion if reviewers need to exercise the complete flow. Keep
the deployment and reviewer access working until review concludes. Apple
allows a fully functional built-in demo in lieu of an account for a legal or
security constraint with prior approval. Google requires access details for
restricted portions even when public content is available.
[Apple review, §2.1(a)](https://developer.apple.com/app-store/review/guidelines/#app-completeness) · [Google App access](https://support.google.com/googleplay/android-developer/answer/9859455?hl=en)

Both store builds default to Mintea email and password. In an email-only build,
existing Google users can choose **Used Google on the web?** to set a Mintea
password through their verified inbox. Verify this path with the signed build.
Android can add Google after the provider and device checks. The iOS store
build requires email and password until Mintea revokes Apple tokens during
account deletion and that flow has passed signed-device verification. The iOS
Google and Apple switch is for builds outside the store profile.
[Store sign-in configuration](STORE_BUILDS.md#native-provider-sign-in)

### Free review on both platforms

Use an ordinary Free household with no bank connection, payment method or
pilot permissions. In **Accounts** choose **Add manual account**, or use
a prepared private USD checking account. In **Settings → Tools → Import
transactions**, preview the [fictional CSV](store/apple-review-statement.csv).
Confirm the two purchases of $18.75 and $4.25, then reopen the same file
to check duplicate review. Verify that a second preview alone leaves
Activity unchanged. Also test a supported OFX, QFX, QBO or CAMT.053
statement using a compatible account.

Verify **Settings → Profile → Household plan** shows Mintea Free. The
submission must work with new public Plaid enrollment, SimpleFIN setup,
Connect purchases, in-app bureau reports, automated transfers and staffed
bill intake disabled. Keep manual credit records and savings plans usable.
Test the release backend and the exact signed build together.

If a distributed track exposes existing read-only bank activity or recovery
of a saved authorization, disclose it and supply a separate synthetic
review fixture. Before starting any Link session, have a maintainer confirm
the household is in Plaid Sandbox. Document new enrollment only if a later
approved release offers it. Give reviewers specific access for that release.
[Native sign-in guard](../apps/mintea/app/%28auth%29/sign-in.tsx) · [Apple login rules, §4.8](https://developer.apple.com/app-store/review/guidelines/#login-services) · [Plaid connection](../supabase/functions/plaid-link-token/index.ts) · [Statement import](../apps/mintea/app/import/index.tsx)

In the dedicated review account, open **More → Credit center** on a phone or
choose **Credit center** from the tablet sidebar. Add two fictional scores
from different bureaus or models, switch histories beside the chart, and
edit an entry. Under **Free U.S. reports**, open one bureau, save a past
review date, edit it and confirm a clear. Signed-out **Help** includes
**Where can I get a free U.S. credit report?** Follow the public link to
AnnualCreditReport.com to verify the handoff, then return to Mintea. Use
fictional scores and dates for store review and screenshots. The destination
handles real report requests and identity verification.
[Credit center review paths](CREDIT_CENTER.md)

Reviewers can use cancellation guides, official provider links and negotiation
preparation. Users confirm any cancellation or offer with their biller and
record the result themselves. Verify concierge intake and staff desk work are
disabled in the release backend before submission.
[Bill guidance and concierge availability](ASSISTED_BILLS.md)

## Connect paid review

The initial store drafts describe the Free release. Verify on the exact
signed iOS and Android builds and deployed backend that **Settings → Profile
→ Household plan** shows Free and offers no new Connect purchases. Check
that a free reviewer can sign in without a payment method and use manual
accounts, imports, budgets, sharing and exports. Verify that each native app
offers only its own store purchase path when its channel is enabled.

For a later paid submission, configure and review the U.S. monthly and
annual subscriptions with each store. The candidate offer is $4.99 monthly
or $49.99 annually per household before applicable tax. Annual saves $9.89
compared with twelve monthly payments. Check the full charge, automatic
renewal, renewal timing, applicable tax, cancellation instructions, provider
receipt, and plan name and limits in the exact signed purchase flow. Confirm
the offer covers two eligible bank logins and one completed current balance
check, with up to two attempts per UTC month. The billed login window follows
the bank provider. Keep pricing comparisons and alternate prices out of the
submitted product catalog.
[Connect billing](CONNECT_BILLING.md) · [Release criteria](roadmap/P14-pricing.md#release-criteria)

Supply dedicated synthetic reviewer access for any restricted purchase
and recovery paths. Use the secure App Review or App access fields for
credentials and exact steps. Confirm how each store will review purchase
and entitlement. The production verifier rejects sandbox evidence.
Use dedicated test services for signed sandbox checkout and end-to-end
verification, and confirm the reviewer can exercise the submitted path
before requesting review. Test interruption, status
recovery and native restore, renewal, grace, cancellation, refund and
revocation. Verify the matching provider management link, cross-platform
coverage, payer-only billing details and the Free tools after cutoff.
Exercise payer departure and account deletion. Verify the Stripe closure
path for web purchases and explain that the payer manages any continuing
native subscription with its store. The local fictional-provider checks
establish behavior in a disposable ledger. Record signed-device results
and provider verification separately.
[Apple worksheet](store/apple.en-US.md#connect-paid-review) · [Play worksheet](store/google-play.en-US.md#connect-paid-app-access)

Before enabling web checkout, verify publisher and tax setup, hosted checkout,
the billing portal and exact checkout and subscription reconciliation in
the intended Stripe configuration. Complete the private cost and operational
reviews before opening any channel. Confirm the public terms and support
links and complete privacy declarations for the exact binary, SDKs and
enabled services. Leave public purchases off until those checks pass.
[Public URLs](#public-urls) · [Privacy worksheet](store/privacy-worksheet.md)

## Optional SimpleFIN Bridge

Both stores default to management only. **Import → Manage SimpleFIN connection**
lets a signed-in owner check or forget saved access. Verify that setup, new
previews and provider signup links remain unavailable in this mode, including
for a reader with web pilot access. After review for a specific platform, set
`MINTEA_NATIVE_SIMPLEFIN=true` for that candidate and its package checks.
The Import flow can then connect an existing SimpleFIN Bridge account when
the backend enables it for that reader. SimpleFIN is a separate paid
service. The reader requests a read-only preview of 30 days of posted
activity and confirms which transactions to import into an eligible manual
bank or card account in the same currency. SimpleFIN bills its own subscribers separately
from the free Mintea download and file import.

The listing drafts describe free file import. Verify whether the exact
candidate exposes the Bridge since the backend capability and native entry
point can ship separately. Before exposing it in a store build, confirm the
publisher's provider terms, territories, privacy disclosures and platform
payments treatment. Review any provider link for signup, purchase or upgrade
prompts, including redirects. If included, describe existing-account access and
separate provider charges in the review notes and update the applicable store
declarations.
[Privacy worksheet](store/privacy-worksheet.md) · [Apple payments rules](https://developer.apple.com/app-store/review/guidelines/#payments) · [Google Play payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en)

## Public URLs

The production project serves `https://mintea-ai.app` and keeps the original
Vercel host available for existing sign-in links. The domain passed HTTPS
checks on December 25. The public site still served the previous client.
The four listing pages and deletion review returned HTML. The listing
pages lacked their canonical links and support contact. All 15 checks of the five account
return destinations served HTML but failed the privacy header check,
including the sample success and error variants. Test messages reached
both named email addresses through forwarding. Verify outbound support
replies from the business domain separately.
On December 26 a signed-out Chrome check on both hosts opened the older
home page at `/help`, `/privacy`, `/delete-account` and
`/security/delete-account`. None of those four links was ready for
review. In the local candidate, the three public guides opened separately
and Privacy linked to the deletion guide. Validate the authenticated
review and the full round trip on the deployed site before submission.
On December 27, both hosts still served the previous HTML without the
candidate's canonical links or publisher information. Domain verification
in Play succeeded independently. Keep the store URLs in draft until the
deployed pages pass their checks.

Verify each candidate URL signed out after the [custom domain rollout](RELEASE.md#custom-public-domain)
before using it in either console.
The GitHub Actions promotion check verifies the published Home, Help, Privacy,
Connect terms and Delete account pages on both hosts against the metadata, no-JavaScript
content and entry assets of the verified prebuilt deployment.

| Field | Candidate URL | Acceptance check |
| --- | --- | --- |
| Apple Support URL | `https://mintea-ai.app/help` | Public Mintea support page with a working publisher contact method and any legally required postal or phone contact. A search-only help page or link to public issues alone is insufficient for private account support. |
| Apple marketing URL and Play website | `https://mintea-ai.app/` | Functional Mintea home page that accurately describes the release. |
| Apple and Play privacy policy | `https://mintea-ai.app/privacy` | Public, accessible Mintea privacy policy with publisher and privacy contact, data flows and provider roles, sharing, security, retention, and deletion. Verify in-app access. Google requires an active public non-PDF URL. |
| Connect terms for paid review | `https://mintea-ai.app/terms` | Verify the signed-out page on the approved deployment and the link from native and web Household plan. Check price and renewal terms, cancellation, privacy and support links, and Apple's standard EULA where applicable. |
| Play account deletion URL | `https://mintea-ai.app/delete-account` | Public Mintea page with a prominent, working web route to request deletion without reinstalling the app. Verify identity as needed. A link back to a download or a help article alone is insufficient. |

The in-app path is **Settings → Access → Review account deletion**. Verify
the web request leads to a usable browser flow even when the app is uninstalled,
including a support contact if the requester cannot sign in. The review should
explain what will be deleted, ownership or unresolved provider checks that
block completion, how to resume, and any legitimately retained records.
Publish retention periods and support response expectations based on the
actual deployment.
[Apple support fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) · [Apple privacy and deletion](https://developer.apple.com/app-store/review/guidelines/#data-collection-and-storage) · [Google privacy policy](https://support.google.com/googleplay/android-developer/answer/13316080?hl=en) · [Google web deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)

### Public publisher contact

Set `EXPO_PUBLIC_MINTEA_PUBLISHER_NAME` and `EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL`
in the production Vercel and EAS build environments. Use the organization's
exact verified legal name as the publisher. Use a monitored role mailbox
approved for public Mintea support, privacy and account deletion. Enter a
plain email address without a display name, list of recipients or URL
parameters.

When both values are valid, the app, web routes and static fallbacks show the
publisher and the same email address. The link opens a blank message
addressed to the mailbox. Missing or invalid configuration leaves the
existing guides, recovery steps and public general-issues link available.
Before entering the store URLs, verify the signed-out pages with JavaScript
enabled and disabled, check the native guides, and confirm the release owner
receives and can respond to messages sent to the published address.
If support mail forwards to an existing inbox, configure a separate outbound
sender for the public role address. Test delivery from outside the domain
and confirm the response uses that role address for both From and Reply-To.

### Sign-in and email display names

- Set the OAuth consent screen app name to **Mintea** for Google and any
  enabled Apple sign-in flow. Preview the name presented on the actual release
  sign-in paths.
- Verify [custom SMTP and all ten hosted templates](../README.md#transactional-email) before opening public sign-up. Keep click and open tracking off. Use controlled recipients outside the project team to check sign-up, password recovery, both email change confirmations, invitations and all six security notices. A test to a team member alone can pass on the restricted built-in sender.
- Set the sender display name to **Mintea** for Supabase Auth SMTP, Resend
  product email (`EMAIL_FROM`), and support replies. Check the visible
  sender, reply address, and link destination in controlled messages before
  sending to users. Use the approved public origin for new links.

## Publisher setup and remaining gates

### Verify the organization record

Independently confirm the exact legal name, including its entity suffix, against
the current formation record and each store’s verified organization record.
An email giving a number for a similarly named company cannot establish
the match. Stop enrollment for that record and verify the correct entity.
Use the verified legal name for the Apple seller, Google Play organization
and public web publisher. The Google Play developer display name can differ
if a brand name is taken. Use **Mintea** for both app listings. Keep the
legal organization and developer display name in their respective fields.

Apple displayed a processing notice after the organization submission.
On December 27 the account dashboard showed **Enroll today** again. The
enrollment page returned to organization selection, and a check of the
work inbox found no approval. Apple Developer Support acknowledged one
inquiry about the original submission. Await the decision on that case
before resubmitting or paying. Keep enrollment and case references private.

Google Play matched the same entity and added a separate organization
payments profile. Both contact mailboxes passed verification. Play
Console showed **Submitted** for the organization certificate and
**Trader** in account details. Search Console verified the domain through
DNS. Play then confirmed **Website verified** and kept that status on reload.
On December 28 UTC, after a reload, the only remaining account setup
item shown was **Verify your phone numbers**. Both contact mailboxes
showed as verified. The private contact line accepted a request for an
SMS code. Complete that check and the public developer line check if
still required. Reload the organization account and confirm **Create app**
is available before preparing the listing. Use the existing application,
declaration and payment profile.
Keep all identity documents and verification links outside this repository.

#### Verify the organization website

1. In **Developer account → Account details**, check that the organization
   and website match the approved publisher and public web origin.
2. Use the intended owner's [Search Console](https://search.google.com/search-console)
   account. Check for an existing property before adding the domain.
   For a new domain proof, add Google's TXT value as a separate root
   record. Preserve existing verification and email records. Leave the
   proof in DNS to retain ownership.
3. Confirm ownership in Search Console. Return to Play Console and check
   whether the website is already verified. If needed, send one verification
   request and have the verified owner approve the matching association.
4. Check the website status again in Play Console. A saved URL, DNS record
   or pending association alone does not establish Play verification.
   Independently [check the public pages](#public-urls) before submitting.

Google publishes an organization’s developer email and telephone number.
Use the approved public contact line and verify it in Play Console.
Keep the representative’s private verification number out of those
fields. Review which organization details will be public before paying.
[Google Play developer contact requirements](https://support.google.com/googleplay/android-developer/answer/13628312)

1. Ask the authorized representative to confirm the formation jurisdiction,
   legal name, and current headquarters or business address. Check the
   corresponding Dun & Bradstreet (D&B) record for the same entity and
   location. Confirm the name and address together before using its D-U-N-S
   number. A lookalike name, affiliate or different location can have its
   own record. Look for the correct existing record before requesting one.
2. Use the headquarters or other business address the form requests. A
   registered agent's address serves a different purpose. Use it only if
   it is the verified address for the particular field. If the formation
   record, D&B record or payments profile differs, confirm what each field
   represents with the authorized representative. Correct stale records
   through the responsible organization, then verify the correction before
   submitting. Keep tax IDs, D-U-N-S numbers, addresses, contact details,
   identity evidence and company documents out of the repository and QA
   artifacts. Supply required evidence through the provider’s verification
   process.
   [Apple organization enrollment](https://developer.apple.com/programs/enroll/) · [Google Console requirements](https://support.google.com/googleplay/android-developer/answer/10788890?hl=en)

### Contacts and listing fields

| Field | Value to confirm |
| --- | --- |
| Work or account verification contact | Use the authorized representative's company-domain work email and a reachable work number where requested. These are for organization validation or account administration. |
| Public support or developer contact | Use the approved Mintea support URL and a monitored publisher-controlled role mailbox. Confirm any public business phone or address the platform asks to display. Check the listing preview and test replies before publishing. |
| Private App Review contact and App access | Use the secure console fields for the review contact details it requests and the fictional review account credentials. Keep these details out of public listing text, repository drafts and QA artifacts. |
| Apple Copyright | Confirm the person or organization that owns the exclusive app rights, the year the rights were obtained and the authority to publish under that copyright. Verify this separately from the seller name. |

[Apple version fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) · [Google Console requirements](https://support.google.com/googleplay/android-developer/answer/10788890?hl=en) · [Play App content](https://support.google.com/googleplay/android-developer/answer/9859455?hl=en)

### Release checks

On December 25 the production site returned HTML with HTTP 200 at
`/`, `/help`, `/privacy`, `/delete-account` and `/security/delete-account`.
The first four pages lacked their required canonical links and the
configured support address in the HTML. Verify each public page with
and without JavaScript. Verify the signed-out deletion review opens in
the app shell before using these URLs in a listing. Incoming test mail
reached both named aliases. Outbound replies from the support address
still need verification.

- **Apple organization.** Confirm the eligible entity and authorized Account Holder, D-U-N-S record (with Apple's government exception), two-factor Apple Account, domain email, functional public website and authority to sign the agreement. Apple uses the verified legal entity name as the seller name. Its current standard membership is USD 99 per year or the regional equivalent. Review guidelines 5.1.1(ix) and 3.2.1(viii) on financial services and money-management submissions. Confirm any licensing or publisher obligations for Mintea's actual services with the publisher before claiming an exemption or submitting. [Apple organization enrollment](https://developer.apple.com/programs/enroll/) · [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- **Google organization.** Use the existing Organization account. Verify the linked organization payments profile against the same legal entity and business address in the D&B record. Keep **Mintea** as the app name and the accepted developer display name on the account. Check which organization details Play will display publicly. The 12 continuously opted-in testers for 14 days requirement is for new personal developer accounts covered by Google's testing rule. Complete the applicable verification and production-access requirements for the account actually used. [Account types](https://support.google.com/googleplay/android-developer/answer/13634885?hl=en) · [Console requirements](https://support.google.com/googleplay/android-developer/answer/10788890?hl=en) · [Personal account testing](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en)
- **Signed artifacts.** Verify the exact App Store-signed device build and Play-signed release configuration, including package IDs, SDK targets, version/build numbers, production backend binding and required widget signing. At this check Apple requires Xcode 26 and the iOS 26 SDK or later. Play requires Android 16/API 36 for new standard Android submissions, which the source config targets. Confirm requirements and dates again when submitting. Complete exact-build internal review and the deferred physical-device checks before public submission. [Apple submission requirements](https://developer.apple.com/news/upcoming-requirements/) · [Play target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en) · [Store build procedure](STORE_BUILDS.md)
- **Listing and declarations.** Publish and test the URL destinations. Preview the display name, publisher, copyright and public contacts. Supply accurate phone and iPad screenshots for Apple and the required screenshots and feature graphic for Play. Complete age rating, target audience, encryption/export compliance, and the data and financial declarations. Set distribution to Free and confirm the console has no purchase products attached to this release. A broader territory or enabled financial feature requires another review of the applicable platform and legal obligations. [Apple version fields](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) · [Play App content](https://support.google.com/googleplay/android-developer/answer/9859455?hl=en)
