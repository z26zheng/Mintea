# Android receipt scanning

In an Android build, open an eligible posted purchase in an account you own
and choose a picture under **Add a receipt**. Tap **Read item prices on this
device** to start. Check the recognized names and prices and choose which
items to add to the draft. Assign categories, review the exact allocation and
save the split. You can skip scanning and enter or paste prices. **Save
receipt** uploads the selected file as a separate action.

The scanner uses an English model included in the APK. For best results, use
a sharp picture of an upright receipt with good contrast and the item prices
in view. JPEG and PNG up to 5 MiB are supported. Check amounts and names for
errors. Android corrects JPEG EXIF orientation before reading. iOS uses
Apple Vision. The web app supports manually entered and pasted prices.

## Engine and artifacts

Android uses [Tesseract4Android 4.9.0][wrapper], built from commit
`15c534717b1cb58261b58d4e4c1200c7f81f668c`. The [pinned AAR][aar] uses the
standard, single-threaded variant of Tesseract 5.5.1 with Leptonica 1.85.0,
IJG libjpeg v9f and libpng 1.6.48. Expo's existing JitPack repository supplies
the AAR at build time. The AAR manifest contains only its minimum SDK. Mintea
decodes bounded image bytes using Android before passing pixels to Tesseract.
Its JNI calls use the bitmap, text recognition and line bounds APIs. The
wrapper bundles libpng 1.6.48, which predates [upstream security fixes][libpng].

The [official English tessdata_fast 4.1.0 model][model] comes from commit
`65727574dfcd264acbb0c3e07860e4e9e9b22185`. Mintea bundles it unchanged and
copies it atomically into the app's private no-backup directory on first use.
The scan keeps image and text data in memory. The pickers and camera can create
temporary copies. Mintea attempts to remove its own temporary copies after
preparing the file. Device or cloud storage providers can retain their originals.

Every Android build checks the SHA-256 of both artifacts. If updating either,
verify and update the corresponding hash in the receipt module's
`build.gradle`, repeat the native tests, check the updated runtime
dependencies and licenses, and change the private model directory when
changing the model. The packaged notices are in
`assets/mintea-receipt-ocr/licenses`.

| Artifact | SHA-256 |
| --- | --- |
| `tesseract4android-4.9.0.aar` | `bce5d6413a1a5ae3d7240033fbbc851ba3217d0a08d9769400e17a077f42cb2a` |
| `eng.traineddata` | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |

## Privacy and Play Data safety

The scanner runs offline and starts only when you tap the reader button. Scan
input and recognized text stay on the device during OCR. Saving a split sends
the reviewed category totals through the transaction split flow. Saving a
receipt separately sends the selected file to Mintea's private receipt storage
in Supabase.

[ML Kit offers a bundled text recognizer][mlkit] that can recognize text without
fetching a model. Google also documents diagnostic and usage collection by
the [ML Kit Android SDK][mlkit-privacy], including app and device information,
identifiers and performance metrics. Mintea ships Tesseract for Android OCR.

The existing Android system document and photo pickers grant access to the
selected file. Camera capture asks for camera access only when chosen and is
available from Android 10. The scanner adds no broad photo or storage
permissions. A system picker may retrieve a file from the user's provider
before Mintea reads the bytes. [Android Photo Picker][picker]

Before distributing a Play build, verify its merged permissions, dependencies,
and public privacy information. The [Play Data safety form][data-safety]
covers all active distributed versions and third-party SDKs. On-device-only
OCR input and output do not add a collection declaration. Assess separately
the optional upload of photos or files and the saved transaction category
amounts under the applicable Photos, Files and docs, and Financial info
categories. Include the purposes, optionality, service-provider handling,
encryption in transit and deletion practices of the actual app.
Also check the Play [photo and video permissions policy][photo-policy] and
the [16 KB page-size requirements][page-size] against the release artifact.

## Verification

From the repo root, with Node, JDK, Android SDK and a dedicated emulator set up:

```sh
npm ci
cd apps/mintea
npx expo prebuild --platform android --no-install
cd android
./gradlew :mintea-receipt-text:connectedDebugAndroidTest -PreactNativeArchitectures=arm64-v8a
```

The Android tests generate a fictional receipt, run real OCR against a
transparent PNG and an EXIF-rotated JPEG, and check the exact printed item
prices. The module's instrumentation host checks that its scanner can run
without the Android Internet permission. The JavaScript receipt gallery and
parser tests cover explicit reading, review, cancellation and parsing. See the
[Android Release build guide](IOS_ANDROID_PLAN.md#check-an-android-release-build)
for local SDK setup and host compiler flags.

Run `python3 scripts/check-android-receipts.py <path-to-apk-or-aab>` on the
actual distribution file. This checks for the model, license notices, native
libraries and 16 KB ELF segment alignment. Use Android's `zipalign -c -P 16 4`
for APK ZIP alignment and verify APK/AAB signatures and app-wide permissions
separately. On a device, check the receipt UI end to end, including denying
camera permission, picking a picture, scanning while offline, returning from
review, replacing the file, reviewing a split and saving a receipt.

[wrapper]: https://github.com/adaptech-cz/Tesseract4Android/tree/15c534717b1cb58261b58d4e4c1200c7f81f668c
[aar]: https://jitpack.io/cz/adaptech/tesseract4android/tesseract4android/4.9.0/tesseract4android-4.9.0.aar
[model]: https://github.com/tesseract-ocr/tessdata_fast/tree/65727574dfcd264acbb0c3e07860e4e9e9b22185
[libpng]: https://github.com/pnggroup/libpng/blob/v1.6.59/CHANGES
[mlkit]: https://developers.google.com/ml-kit/vision/text-recognition/v2/android
[mlkit-privacy]: https://developers.google.com/ml-kit/android-data-disclosure
[picker]: https://developer.android.com/training/data-storage/shared/photopicker
[data-safety]: https://support.google.com/googleplay/android-developer/answer/10787469
[photo-policy]: https://support.google.com/googleplay/android-developer/answer/14115180
[page-size]: https://developer.android.com/guide/practices/page-sizes
