# Mintea store builds

Use the EAS `production` profile for App Store and Google Play artifacts.
It builds an Android App Bundle with an upload key and an iOS device Release
archive with App Store signing. The Mintea application ID is
`com.mintea.app` on both platforms. The iOS WidgetKit extension uses
`com.mintea.app.widgets` and needs its own provisioning profile from the
same Apple Developer team. [EAS configuration][profiles] · [Widget signing][extensions]

The EAS project and production environment belong to the release owner.
Use the existing linked project, its intended signing credentials, and
the public Supabase URL and publishable or legacy anon key for the deployment
listed in `scripts/production-supabase.json`. Keep private keys in their
credential stores. The held submission leaves native push off on both
platforms. [EAS environments][environments]

## Check the mobile source

Use a fresh, isolated checkout of the independently approved mobile commit.
Choose a private directory with a neutral path. The Git metadata in an EAS
archive can include the local checkout path, so leave personal names and
account details out of directory names. Keep credentials and operator notes
outside the tree, including ignored files.

Use the release owner's existing Expo project UUID for `MINTEA_EAS_PROJECT_ID`
in both the initiating shell and EAS Production. Set `APPROVED_MOBILE_REVISION`
to the full reviewed commit from the release record. From the repository root,
run the following before starting a production cloud build.

```sh
python3 scripts/check-store-source.py --mobile-revision "$APPROVED_MOBILE_REVISION"
```

The local check verifies that Git selects the same checkout and approved
revision at the root and in `apps/mintea`. Keep the same shell for the
check and the build. Remove any Git configuration overrides, including
`GIT_CONFIG_COUNT` and its key and value pairs, from that shell and the
build profiles. The check also looks for pending files, hidden index changes,
private Git exclusions, tracked signing filenames and upload rule changes.
It checks both app IDs, any existing static project
binding and the production build profile. A clean `git status` alone can miss
local files hidden by a private exclusion. If the check fails, use a clean
checkout or review the reported configuration. Keep the signing files out
of Git. The check reads no remote services and cannot establish account
ownership, inspect the actual upload archive or detect arbitrary secrets.
[Expo project uploads](https://docs.expo.dev/build-reference/project-upload/)

Before starting a job, the release operator should do the following.

1. From `apps/mintea`, run `eas whoami` and `eas project:info`. Match the
   account, project, production settings and app identities to the private
   release record. Confirm free build quota and that no paid job is needed.
2. Check the [remote version counters](#version-numbers) and existing signing
   custody. For Android, compare the approved upload certificate’s public
   SHA-256 with the existing Play upload certificate when available. Play's
   distribution certificate serves a different purpose. For iOS, check the
   team, distribution certificate and profiles for both app and widget.
   Stop if custody is unclear. Handle any first-time provisioning or key
   replacement as a separate approved operation.
3. The temporary clone inside an EAS archive can include a Git reflog
   with the local operator's name and email. Set `RELEASE_GITHUB_NOREPLY`
   to the approved GitHub privacy address. Limit the release identity to
   this invocation so other projects retain their usual Git settings.
4. After approval, recheck the same source immediately before each build.
   From `apps/mintea`, run the command for the approved platform. For iOS,
   replace `--platform android` with `--platform ios`. Keep automatic
   submission off. If credentials are missing, investigate the existing
   account and signing records before proceeding.

```sh
GIT_AUTHOR_NAME='Mintea Release' GIT_COMMITTER_NAME='Mintea Release' \
GIT_AUTHOR_EMAIL="${RELEASE_GITHUB_NOREPLY:?Set the approved GitHub privacy address}" \
GIT_COMMITTER_EMAIL="$RELEASE_GITHUB_NOREPLY" \
eas build --platform android --profile production --non-interactive --freeze-credentials
```

The worker supplies the platform, profile, runner, `EAS_BUILD_PROJECT_ID`,
`EAS_BUILD_ID` and `EAS_BUILD_GIT_COMMIT_HASH`. Leave these values to EAS.
The app selects iOS privacy settings using the worker platform. Confirm the
completed job shows the expected project and source revision before
downloading the signed artifact. Record the job ID and digest in the private
release record. Complete the [artifact checks](#verify-before-uploading) and
[submission review](STORE_SUBMISSION.md#verify-the-upload-file) before upload.

## Production settings

In the EAS production environment for both stores, set
`EXPO_PUBLIC_MINTEA_PUBLISHER_NAME`, `EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL` and
`EXPO_PUBLIC_MINTEA_SITE_URL`. Supply the approved publisher name, one
monitored mailbox for locked-out users and account deletion requests, and
the same approved custom HTTPS origin as the public web build. Metro requires
all three settings on store builds. It checks the exact spelling, including
the organization suffix and capitalization, against the
[reviewed publisher record](STORE_SUBMISSION.md#verify-the-upload-file).
The app name stays **Mintea** on both platforms. Run
`node scripts/check-client-export.mjs store-target` with those settings and
the intended production Supabase settings before starting EAS builds. Verify
the mailbox and the signed-out support and deletion pages before submission.
Confirm that older invitations on the original host open the paused invitation
screen without blocking existing sign-in or recovery.
[Domain rollout](RELEASE.md#custom-public-domain)

The `development`, `preview`, and local Release workflows can still use a
local synthetic backend or omit both public settings for the sample. Expo
Metro checks the production target when making a store bundle. A generated
store Android project rejects a fallback debug keystore. A generated store
iOS project requires a device Release build with a distribution identity.
The artifact check confirms the signing and embedded configuration.

## Optional Wallet transaction picker

Leave `MINTEA_WALLET_PICKER` unset for ordinary releases. For an approved
iPhone test build, set it to `1` consistently for Expo configuration,
prebuild, CocoaPods installation, the build and both verification commands.
Use a fresh native project and install Pods again after changing the switch.
Run `python3 scripts/check-native-projects.py` after prebuild and the
[signed build check](#verify-before-uploading) on the resulting IPA.
The app's Info.plist must contain a Boolean `MinteaWalletPickerEnabled`
and its signed entitlements and provisioning profile must both carry the
Boolean `com.apple.developer.financekit.transaction-picker`. Each value must
be true. Omit them from default builds and all widgets. Direct FinanceKit
access and the financial data usage description remain outside this build.

Before distribution, check a signed iPhone on iOS 18 or later with approved
test data. Verify cancellation, mixed accounts, pending purchases, credits,
non-USD amounts, more than 100 entries, lock and background clearing.
Confirm the screen never uploads or saves a selection. Test the unavailable
path on older iOS, iPad and simulator. Review Apple's current eligibility
and privacy guidance. Local compilation alone cannot confirm that Wallet
can offer transactions to the signed app.

## iOS bank return

Leave `MINTEA_PLAID_IOS_TEAM_ID` blank until the publisher has a verified
Apple team and a custom site. The app can still open ordinary Plaid Link.
The association applies only to a bank’s return path.

1. Set the same `MINTEA_PLAID_IOS_TEAM_ID` and
   `EXPO_PUBLIC_MINTEA_SITE_URL` in the website and iOS build environments.
   Use the ten-character Apple team ID and the exact approved HTTPS origin.
   The team must match `MINTEA_IOS_TEAM_ID` in the signed package check.
2. Enable Associated Domains for the main app. Refresh the distribution
   profile. Verify the only signed domain is `applinks:<approved-host>`.
   Leave the widget outside this capability. Check the embedded Expo
   callback, the signature and both profiles with the IPA checks below.
3. Publish the website and run `node scripts/plaid-ios-association.mjs`
   from the repository root with the website settings. The public
   `/.well-known/apple-app-site-association` must return the generated
   JSON directly with HTTP 200. It must name only this app and
   `/link/ios`. Recheck the Apple CDN and a signed installation after
   propagation. Offline previews omit the file.
4. Register the full approved HTTPS URL ending in `/link/ios` in Plaid.
   Set Edge `MINTEA_APP_URL` to its origin and `PLAID_IOS_REDIRECT_URI`
   to the full address. Keep both free of query parameters and fragments.
   For an IPA with the iOS bank return enabled, the upload check requires
   the deployed `plaid-link-token` preflight to report the exact callback
   in the signed IPA and the approved backend revision. The check uses
   `OPTIONS`, which leaves Plaid and bank accounts untouched. An IPA that
   ships without the iOS bank return requests ordinary Plaid Link.
5. Verify that a warm return re-enters the active LinkKit flow. If iOS
   terminated the app, review Bank connections before starting again.
   If the link opened in a browser, check that no bank response reaches
   the web SDK or remains in the address bar.

[Plaid for iOS](https://plaid.com/docs/link/ios/) · [LinkKit 7 lifecycle](https://github.com/plaid/plaid-link-ios/blob/master/v7-migration-guide.md#resume-after-termination) · [Apple Associated Domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains)

## Sign-in email

The change action is off by default. Before enabling it, complete the
[verified email checks](RELEASE.md#verified-email-changes) using the
intended mobile build. Verify the native return after each inbox confirms.
Check that an active two-factor session remains verified and that a
signed-out reader still needs to sign in.

## Moving an existing login to a phone

Test the exact iOS and Play-signed builds with existing synthetic accounts.
Email-only builds offer **Used Google on the web?** on sign-in. Request a
link and open it on the requesting device to set a Mintea password for the
verified address. Confirm the same account and household on a second client.
Also exercise ordinary password sign-in, **Forgot your password?** and
**Resend confirmation** for an existing unconfirmed account. Check confirmation
from a cold start and password recovery from a warm app. Confirm a previous
link cannot replace a newer sign-in or recovery request. Test delivery, MFA
and switching accounts before distribution. The static submission probe
checks hosted Auth settings and routes. Signed-device and mailbox rehearsals
establish that the actual links work.

For a separate Mintea website backed by the same Supabase project, set
`EXPO_PUBLIC_MINTEA_WEB_ORIGIN` to its exact HTTPS origin. Paste a Family
link from that website on both platforms. In the held release, confirm it
cannot add Family access from either host. Verify that existing sign-in and
recovery still work after leaving the paused invitation. Use an exact origin
in build configuration and keep invitation tokens out of it.

## Native provider sign-in

Store and preview builds offer email and password by default. For the held
submission, leave both native provider switches below unset or `false` in the
build and verification environments. The submission check also verifies the
settings embedded in the signed package. Complete the
[existing-account recovery rehearsal](#moving-an-existing-login-to-a-phone)
on both signed platforms. Before approving a future public Google release,
verify `support@mintea-ai.app` on the consent screen, the approved audience
and returning access on the exact release builds.

For a separate approved build, set
`EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN=true` to enable Google on Android.
For iOS builds outside the store profile, set
`EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN=true` to enable Google and Apple
together. Enable a switch only after verifying the provider and callback
setup for the build's Supabase environment.

Keep the iOS switch off in the EAS production environment and in local store
exports. Expo can read store configuration before the platform is available.
If an Android store build inherits the iOS switch, unset it or set it to
`false` in the production build environment and retry. Android Google sign-in
uses its own switch.

- In Supabase Auth, allow a native redirect of the form
  `mintea://auth/native-callback?flow=oauth&attempt=<uuid>`. Test the allowlist
  with a generated attempt. At Google, authorize the Supabase HTTPS
  `/auth/v1/callback`. For a signed Android build with Google enabled, verify
  that Supabase enables the provider and the Google consent configuration
  admits the intended returning audience. Complete a returning sign-in on
  the exact signed build, confirm the existing account and household, and
  confirm a new Google identity cannot create an account. A browser OAuth
  client handles Android and web.
- For iOS, configure Sign in with Apple for the application and its associated
  Services ID in Apple Developer. Register the same Supabase HTTPS provider
  callback and set the Services ID and client secret in Supabase Auth. Verify
  Hide My Email and private relay delivery, service credential rotation and
  Apple token revocation on Mintea account deletion. The current deletion
  function does not revoke Apple tokens. The iOS store build and artifact
  checks reject the enabled switch until the revocation integration is available.
  Verify that integration before changing the release gate. [Apple login rules](https://developer.apple.com/app-store/review/guidelines/#login-services) · [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/)
- In the exact signed device build, check provider sign-in when enabled and
  email/password when disabled. Test account switching, returning after
  cancelling, returning access and the new-account hold. Verify cold and warm
  returns, authenticator MFA, the paused invitation route and continued access
  to a protected page after sign-in.
  Confirm an old browser return after sign-out or retry cannot change the reader.
  For Apple, check both sharing and hiding the account email before updating the
  review notes and the [privacy worksheet](store/privacy-worksheet.md).

## Version numbers

Set the user-facing marketing version in `apps/mintea/app.json`. EAS
manages the Android `versionCode` and iOS `buildNumber` remotely. The
production profile independently increments each platform's build number.
Before using that counter for a store registration with an existing build
history, compare the remote EAS values with Play Console and App Store
Connect. Seed an uninitialized or behind counter from the latest used number
with `eas build:version:set` for that platform. Run from `apps/mintea`.
Verify each artifact against the build number reported by its EAS job. Keep
the iOS app and widget on the same marketing version and build.
[EAS app versions][versions]

## Verify before uploading

Use Node 22, Python 3, and `npm ci` from the source checkout used to build the
packages. Android requires JDK 21 and the official all-in-one bundletool JAR.
iOS verification requires macOS and the Xcode tools. App Store Connect
requires builds made with Xcode 26 or later and the iOS 26 SDK or later.
[Apple submission requirements][apple-sdk]

**Returning to a private screen.** On each platform, sign in to a fictional
household and open Settings → Appearance. Choose System. Leave Mintea,
change the phone from Dark to Light and return. After verification, the
screen body, controls and tab bar should all be light. Repeat in the other
direction. Rotate the device while away and check that the layout fits
when you return. Confirm a live change still works on that screen.

Repeat with a partially completed manual entry. The entry must stay
covered during the access check. Returning to the same verified household
should restore the unsaved draft without posting it. A different household
must never see it. Check that explicit Light and Dark choices continue to
override the system until you choose System again.

NativeWind subscribes to style changes during render. React can disconnect
effects while it keeps a screen mounted. The [native style adjustment](../apps/mintea/plugins/nativeStyleLifetime.cjs)
restores subscriptions when the screen returns. When upgrading React,
Metro or NativeWind, run the [mounted checks](../tests/nativeActivityStyles.test.mjs)
with the adjustment disabled in a disposable checkout. Remove the adjustment
once the stock renderer passes the color and sizing checks and both
installed builds pass the steps above.

To check Android labels and Plaid image access without signing credentials, use JDK 21,
Android SDK Platform 36, Build Tools 36.0.0 and the bundletool JAR. Run
this from the repository root.

```sh
python3 scripts/test-android-labels.py --sdk "$ANDROID_HOME" --bundletool "$BUNDLETOOL_JAR"
```

The test builds 17 temporary unsigned bundles. Ten check labels on the
application, launcher activity, aliases, intent filters and translated
resources. Seven check the Plaid provider's compiled XML, including an
alternate resource and a platform-specific override. Run the signed package
checks below on the actual production file.

**Android statement and calendar requests.** Use the release build’s OkHttp, Okio JVM
and Kotlin standard library JARs as the classpath below. Use the resolved
versions in the Android release dependency report. The December 29
rehearsal used 4.12.0, 3.16.0 and 2.3.10 respectively. Run from the repo
root after prebuild. The test listens only on loopback and uses fictional
rows and a time zone.

```sh
(
  set -eu
  classes=$(mktemp -d)
  trap 'find "$classes" -type f -name "*.class" -delete && find "$classes" -depth -type d -empty -delete' EXIT
  source_dir=apps/mintea/android/app/src/main/java/com/mintea/app
  cmp apps/mintea/plugins/MinteaStatementRequests.java "$source_dir/MinteaStatementRequests.java"
  javac -proc:none -cp "$MINTEA_ANDROID_HTTP_CLASSPATH" -d "$classes" \
    "$source_dir/MinteaStatementRequests.java" scripts/release/TestStatementRequests.java
  java -cp "$classes:$MINTEA_ANDROID_HTTP_CLASSPATH" com.mintea.app.TestStatementRequests
)
```

Check that the generated application installs the factory before React
Native starts. Expo fetch and React Native networking share this hook. The
factory keeps React Native’s cookie container and timeout defaults. It uses
the builder without an HTTP disk cache across those clients, including
clients that previously used the context’s default cache. Check cold and
offline behavior, sign-in, file access and ordinary reads after an upgrade.
This does not remove prior cache files or change the app’s session storage.

The four reviewed statement POST paths and the initial reporting time zone
POST mark their bodies single-use. The test checks 24 statement cases and
8 calendar cases across fresh and reused connections, including dropped
replies and HTTP 408 and 503 responses. Eighteen controls retain ordinary
transport behavior. Recheck the installed build with the
[interrupted import](IOS_ANDROID_PLAN.md#current-state) exercise. Verify
one complete request per action and no automatic second approval after a
lost reply. Keep the server’s duplicate checks for other clients, concurrent
reviews and separately submitted requests.

For the [first reporting day](roadmap/P0-data-trust.md#first-reporting-day),
count the initial time zone POSTs separately from profile reads. A lost
reply after the server saves a zone must reach the app as an uncertain
result. A second POST can return false because the first one already
finished. Check that the app reads the household’s saved zone and displays
the correct month without an automatic second POST.

Test both a dropped reply after a commit and a connection lost before a
delayed commit. Pause and resume the app while the choice is still pending.
Count one POST across those visits within the same sign-in. Try a second
device that saves a different zone first. A false response on the first
device must still lead to the saved calendar. Keep a request open beyond
the app's 15-second deadline and check that a late reply cannot overwrite
the saved choice. Households with an existing choice, including UTC, should
send no initialization POST. These checks cover the open app. A new sign-in
starts with another household check.

Supply the production `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`,
publisher name, support email and `EXPO_PUBLIC_MINTEA_SITE_URL` used by the build
in the local verification environment. Match the exact spelling, including any
trailing slash. The signed package check looks for the configured URL in Hermes.
The signed package checker runs the same `store-target` preflight.
The checks keep those values out of their output. For the held store
submission, leave `MINTEA_NATIVE_SIMPLEFIN` and `EXPO_PUBLIC_MINTEA_NATIVE_PUSH`
unset or set them to `false`. Leave `MINTEA_WALLET_PICKER` unset or set it to
`0`. Use these settings during the EAS build and when running
`scripts/check-store-submission.py`. Submission rejects enabled settings and
enabled SimpleFIN or push markers in the embedded Expo configuration. It
runs the signed-package check with the held settings, including the Wallet
marker and entitlement checks on iOS. Existing payer management and eligible
restore can use the approved billing configuration. Keep new checkout paused
on the backend and verify existing purchase access separately.

The standalone `scripts/check-store-build.py` follows the settings supplied
for the package. On a separately approved test build, use the same
`MINTEA_NATIVE_SIMPLEFIN` setting for the build and package check. Only opt
in after the [SimpleFIN review](STORE_SUBMISSION.md#optional-simplefin-bridge)
for the target platform. The server independently restricts access.

For a separately approved push test build, supply
`EXPO_PUBLIC_MINTEA_NATIVE_PUSH=true` and `EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID`
for both the build and the package check. When enrollment is approved, the
client uses the embedded `nativePushProjectId`. The package check matches it
to the embedded EAS project. At runtime it must also match the runtime EAS
project when supplied. The current native client keeps enrollment paused
independently of package settings.
For Android, set `MINTEA_PUSH_GOOGLE_SERVICES_FILE` to the approved Firebase client file
for that package in both environments. Use an EAS file variable for the
build and a private local path for verification. Keep the file outside Git.
The check validates the manifest components and compares the compiled sender,
project, app and API key resources with the client file. Android store
packages need uncapped `POST_NOTIFICATIONS` when push is enabled. The store
build removes that permission when push is off. Verify actual delivery on
a signed device separately. [Notification checks](roadmap/P11-notifications.md)

For Android, set `MINTEA_ANDROID_UPLOAD_SHA256` to the upload certificate
fingerprint on the app's Play App Integrity page. Before the first Play
upload, use the **upload** certificate from the approved EAS project’s
Android credentials or the independently verified upload keystore. Verify
its SHA-256 fingerprint separately from the AAB under review. Never derive
the expected identity from that AAB alone. Confirm the fingerprint against
Play once registered. Play uses the app-signing certificate for downloaded
APKs. For iOS, set `MINTEA_IOS_TEAM_ID` to the approved Apple Developer
Team ID. [Play App Signing][play-signing] · [Apple distribution][apple-signing]

Run from the repository root with the actual files and expected EAS counters:

```sh
python3 scripts/check-store-build.py android "$PLAY_AAB" \
  --build-number "$PLAY_VERSION_CODE" --bundletool "$BUNDLETOOL_JAR"
python3 scripts/check-store-build.py ios "$IOS_ARCHIVE_OR_IPA" \
  --build-number "$IOS_BUILD_NUMBER"
```

The Android check verifies that every payload entry has the approved JAR
signer. It validates the base manifest, build and SDK versions, permissions,
backup and transport settings, the AAB's 16 KiB ZIP alignment setting, and
16 KiB ELF load segment alignment for all bundled 64-bit native libraries.
Verify the Play-delivered build on a 16 KiB Android device. The checker
also verifies that the exported launcher can receive Mintea's browser
callbacks through the packaged `mintea` scheme. The current package still
declares camera permission and keeps camera hardware and autofocus optional.
Verify the held release exposes no receipt-capture control or camera prompt.
In the Play device catalog, check that the manifest includes devices that
support manual entry and the system file picker without camera hardware.

The reviewed Android Link SDK removes the old `READ_BASIC_PHONE_STATE`
permission. Keep it out of the merged package. The SDK adds a non-exported
`com.plaid.internal.webview.PlaidFileProvider` with a package-specific
authority and temporary URI grants. The AAB check follows the manifest's
resource ID to its compiled XML. It permits only `plaid-sdk/images/` in
the app cache, with the name `plaid_images`. Recheck on the delivered app.
Verify actual grants and file lifetime separately during approved Sandbox
tests. A declared directory alone does not show that a file was shared.

The iOS check validates the signed app and widget, approved team, App Store
provisioning profiles, entitlements, versions, and permission descriptions.
The main app must use the default `EXExpoAppSceneDelegate` application scene.
The iOS verifier checks the Xcode and SDK versions in both signed bundles and
reads the SDK from every executable architecture. Both platform checks inspect
the Hermes entry for the intended public backend configuration and support
contact. A successful check prints the platform,
version, and build number. The Android checker also reports the verified
receipt engine ABIs. Supply the Android Google sign-in switch used to build
the app. The verifier checks the package's embedded Expo sign-in settings.
[Bundletool][bundletool] · [Android 16 KiB pages][page-size]

The iOS package check requires `PrivacyInfo.xcprivacy` at the root of the
main app bundle. It compares Mintea’s tracking and collected-data declarations
with the same source used by iOS store prebuild. The signed app must include
the device identifier declaration when the push entitlement and embedded push
project match the enabled configuration. The checker also reads each nested
widget, framework and resource manifest. Collected data purposes must use
Apple's exact identifiers, including in third-party manifests.

Inspect these three files in the app inside the archive. The checker
requires each SDK's own file even when CocoaPods also aggregates its reasons
into the main manifest.

| File in the app | Reviewed declarations |
| --- | --- |
| `ExpoFileSystem_privacy.bundle/PrivacyInfo.xcprivacy` | File timestamps `0A2A.1` and `3B52.1`, disk space `E174.1` and `85F4.1`. No collected data or tracking. |
| `Frameworks/LinkKit.framework/PrivacyInfo.xcprivacy` | User defaults `CA92.1`, linked User ID for App Functionality, no tracking. |
| `SDWebImage.bundle/PrivacyInfo.xcprivacy` | File timestamps `C617.1`. No collected data or tracking. |

Use a clean prebuild after changing native dependencies. Apple autolinking
builds `expo-file-system` from source because its 57.0.7 precompiled pod
produced an empty privacy bundle. It also builds `expo-image-manipulator`
57.0.23 from source. Its precompiled frameworks omitted the
[SDWebImage manifest](https://github.com/SDWebImage/SDWebImage/blob/5.21.1/WebImage/PrivacyInfo.xcprivacy).
The [upstream Core pod](https://github.com/SDWebImage/SDWebImage/blob/5.21.1/SDWebImage.podspec)
packages that file in its own resource bundle.

Compare the generated `Podfile.lock` and `Pods/Manifest.lock` with the iOS
pins in `app.json`. SDWebImage 5.21.1 and SDWebImageWebPCoder 0.14.6 match
Expo's `spm.config.json`. The [coder pod](https://github.com/SDWebImage/SDWebImageWebPCoder/blob/0.14.6/SDWebImageWebPCoder.podspec)
uses libwebp 1.x. The reviewed CocoaPods build pins 1.6.0. The older
precompiled iOS coder reported 1.1.0. Verify static linkage, an unchanged
iOS 16.4 minimum and the receipt checks below. The archive checker rejects
leftover ExpoImageManipulator, SDWebImage or SDWebImageWebPCoder frameworks
even if the new bundle is present.

During `pod install`, the Mintea post-integration hook copies the complete
CocoaPods notices into `Settings.bundle/MinteaPods.plist`. Verify that
**Settings → Apps → Mintea → Acknowledgements** opens the read-only list
on the installed app. The package checker verifies the link and compares the
three image notices to [SDWebImage](https://github.com/SDWebImage/SDWebImage/blob/5.21.1/LICENSE),
[SDWebImageWebPCoder](https://github.com/SDWebImage/SDWebImageWebPCoder/blob/0.14.6/LICENSE)
and [libwebp](https://github.com/webmproject/libwebp/blob/v1.6.0/COPYING).
When upgrading a pin, review its upstream text before updating the UTF-8
SHA-256 digest. Collapse whitespace runs to one space and trim both ends.
Check the other distributed dependencies separately.

Keep the vendor's signed LinkKit intact.
The [Plaid 13.7.0 package](https://github.com/plaid/react-native-plaid-link-sdk/blob/v13.7.0/CHANGELOG.md)
includes LinkKit 7.5.0 with the corrected purpose and Android SDK 6.4.0.
Before upgrading again, review both native packages, the Android merged
manifest and the declarations above. Verify that neither live setup nor
live repair opens Link. Owners can still review saved history and disconnect.
Use an operator-confirmed Sandbox household for a successful test connection
or repair. The SDK update grants no new access.

Before submission, generate the Xcode privacy report from the corresponding
release archive. Review which required-reason APIs the app, widget, and
dependencies use, verify that the correct bundles declare them with
applicable Apple-approved reasons, and confirm the collected-data and tracking
declarations against the App Privacy answers. Check Apple's SDK list against
the build's dependency inventory and verify vendor signatures where required.
Identify libraries by origin. React Native's `hermes-engine` comes from
Meta (`com/facebook/hermes/hermes-ios`). The [upstream report of Apple's
clarification](https://github.com/meta/hermes/issues/1216#issuecomment-2044092710)
identifies Imgur's Hermes as the listed SDK. Include Meta's actual API use
in the required-reason review.
[Privacy worksheet](store/privacy-worksheet.md) · [Apple privacy manifests](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files) · [Apple third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/)

Run `npm ci` and then `python3 -m unittest discover -s tests -p test_store_build.py`
after changing the artifact checks. The tests inspect Expo source selection,
the image library pins, Expo FileSystem and both LinkKit slices. CocoaPods
supplies the actual SDWebImage resource during native preparation. Repeat
the package check on the exact signed build to catch missing resources.

The [submission check](STORE_SUBMISSION.md) also requests the account
deletion review URL on the approved public host without a session. It checks
that the URL serves the same web app as Home. Verify the sign-in continuation
and deletion review separately with a disposable account.

Keep the verified artifact with its result. Test that exact build in Play
internal testing or TestFlight. Verify existing sign-in and recovery, the
closed registration screen, and access to Help, Privacy and Delete before
sign-in. Confirm that new receipt picking, capture and scanning stay unavailable
and that the receipt screens show no camera or photo-library prompt. Verify
that an existing receipt owner can preview, download and remove a saved file,
and can record a manual split. Complete the store data and app privacy forms
for the signed packages and active backend. [Receipt hold](RECEIPT_LAUNCH_PRIVACY.md) · [Privacy worksheet](store/privacy-worksheet.md)

## Financial features on the signed candidate

Check these flows in the exact signed build with approved fictional records.
Include the configuration and results in the submission record.

- From signed-out **Help**, open **Where can I get a free U.S. credit
  report?**, follow the public link and return to the app. In an authorized
  review account, open **Credit center**, add fictional scores from two
  supported sources, switch histories and correct a score. Save a past
  bureau review date, edit and clear it. Verify the private export and confirm
  a second Family reader sees only their own journal. Use **Check latest**
  after interrupting a save to check the currently saved date. Confirm that report verification and identity entry remain on the
  official site. [Credit center review paths](CREDIT_CENTER.md)
- Use a supported fictional OFX, QFX, QBO or CAMT.053 file and verify the preview, destination,
  duplicate review and confirmed import without a bank or provider connection.
  With native SimpleFIN off, check that an existing connection still offers
  status and removal even for an approved pilot reader. For an enabled
  build, verify the existing-account setup, read-only preview, confirmed
  import, clear on exit and removal of the saved credential. Use an approved
  synthetic setup. Complete the payments and privacy review before enabling
  the paid third-party path in a distributed build.
  [Store submission](STORE_SUBMISSION.md#optional-simplefin-bridge) · [Privacy worksheet](store/privacy-worksheet.md)
- Verify ordinary production accounts cannot access Spinwheel or Dwolla test
  flows. Do not use actual credit files, identity documents or real bank
  credentials for store review. Verify the paid-provider state, release
  declarations, and screenshot copy against the exact build and backend.
  [Store submission and review access](STORE_SUBMISSION.md#review-access)

[profiles]: https://docs.expo.dev/eas/json/
[extensions]: https://docs.expo.dev/build-reference/app-extensions/
[environments]: https://docs.expo.dev/eas/environment-variables/
[versions]: https://docs.expo.dev/build-reference/app-versions/
[play-signing]: https://support.google.com/googleplay/android-developer/answer/9842756
[apple-signing]: https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/
[apple-sdk]: https://developer.apple.com/news/upcoming-requirements/
[bundletool]: https://developer.android.com/tools/bundletool
[page-size]: https://developer.android.com/guide/practices/page-sizes
