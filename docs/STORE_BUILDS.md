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
credential stores. Set up native push separately if enabled. Store iOS builds
use the production APNs entitlement. [EAS environments][environments]

The `development`, `preview`, and local Release workflows can still use a
local synthetic backend or omit both public settings for the sample. Expo
Metro checks the production target when making a store bundle. A generated
store Android project rejects a fallback debug keystore. A generated store
iOS project requires a device Release build with a distribution identity.
The artifact check confirms the signing and embedded configuration.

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
iOS requires macOS and its signing tools. Supply the same
production `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`
used by the build in the local verification environment. The checks do not
print those values. If production push was enabled, supply
`EXPO_PUBLIC_MINTEA_NATIVE_PUSH=true` when checking iOS.

For Android, set `MINTEA_ANDROID_UPLOAD_SHA256` to the upload certificate
fingerprint from the app's Play App Integrity page. Use the **upload** certificate
for the AAB you upload. Play signs the downloaded APKs with the app-signing
certificate. For iOS, set `MINTEA_IOS_TEAM_ID` to the approved Apple Developer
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
backup and transport settings, and the native 16 KiB packaging configuration.
The iOS check validates the signed app and widget, approved team, App Store
provisioning profiles, entitlements, versions, and app privacy settings. Both
checks inspect the actual Hermes entry for the intended public backend
configuration. A successful check prints the platform, version, and build
number. The Android checker also reports the verified receipt engine ABIs.
[Bundletool][bundletool] · [Android 16 KiB pages][page-size]

Run `python3 -m unittest discover -s tests -p test_store_build.py` after
changing the artifact checks.

Keep the verified artifact with its result. Test that exact build in
Play internal testing or TestFlight and verify production sign-in, the receipt
picker and on-device scan, and the release permission prompts. Complete the
store data and app privacy forms for its enabled features. See
[Android receipt scanning](ANDROID_RECEIPTS.md#privacy-and-play-data-safety).

[profiles]: https://docs.expo.dev/eas/json/
[extensions]: https://docs.expo.dev/build-reference/app-extensions/
[environments]: https://docs.expo.dev/eas/environment-variables/
[versions]: https://docs.expo.dev/build-reference/app-versions/
[play-signing]: https://support.google.com/googleplay/android-developer/answer/9842756
[apple-signing]: https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/
[bundletool]: https://developer.android.com/tools/bundletool
[page-size]: https://developer.android.com/guide/practices/page-sizes
