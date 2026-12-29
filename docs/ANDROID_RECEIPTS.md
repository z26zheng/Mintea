# Android receipt scanning

**Release status.** The current [receipt hold](RECEIPT_LAUNCH_PRIVACY.md)
pauses new attachments and recognition, including scans of saved pictures.
Owners can still open, download or remove existing files and enter prices
manually. First verify those actions and the absence of new scans on the
signed build. The steps below describe the separate recognition rehearsal
with fictional receipts in a test build.

Open an eligible, unsplit posted purchase in your own account. Choose
**Receipts** and either open a saved JPEG or PNG, or choose a picture under
**Add a receipt**. Opening a saved file needs a connection and current access.
**Read item prices on this device** uses the downloaded preview without
another upload. A PDF can be attached but cannot be scanned.

1. Choose **Show source picture** to check names and prices. Zoom or
   scroll the picture to inspect details. Hiding it keeps edits and selections.
2. Edit or deselect items. Use **Show more prices** to reveal every selected
   item. Choose **Save receipt** during review if you also want to attach
   a new picture. Wait for **Receipt added**. Add the items to the draft
   and assign categories. For a single category, cancel the split and set
   the category under **Details**.
3. Choose **Review allocation** and check the category amounts. **Show item
   adjustments** shows how tax or any remainder changes each item’s price.
   If tax or another shared charge explains the difference, select
   **Apply proportional adjustment**. Otherwise correct the items.
   **Save split** stores the category totals.

While a file is being prepared, **Cancel selection** returns to the picker
options. A late result from the canceled selection cannot replace another
file. While Photos finishes an earlier request, **Choose a file** remains
available. If the file picker is busy, choose a photo. The 30-second
preparation limit begins once the system hands Mintea the selection.
A missing thumbnail does not prevent review or saving. Mintea uploads
the receipt only when you choose **Save receipt**.

You can also enter or paste prices. Adding prices without saving clears
the selected file without uploading it. A previously saved picture stays
attached to the original purchase. If Mintea cannot check categories,
retry in the receipt dialog. The picture stays selected while you retry.
Mintea waits up to 60 seconds to confirm **Save receipt**. If the save
remains unconfirmed, the file and item edits stay in the review. Choose
**Save receipt** again when connected. The retry checks the original
request so a lost reply can be recovered without adding a second attachment.
If Mintea confirms the failed upload was cleared, the next **Save receipt**
starts a fresh request with the same file.

In an Android 16 emulator check, the three prices on a saved PNG totaled
$10.49. The reader excluded the heading, tax and total. The calculator added
$0.28, $0.37 and $0.18 to the items. After saving, PostgreSQL still held
one $11.32 purchase and one file. The two category amounts were $3.77 and
$7.55. The test used a fictional receipt and local services.

The scanner uses an English model included in the APK. For best results, use
a sharp picture of an upright receipt with good contrast and the item prices
in view. JPEG and PNG up to 5 MiB are supported. Check amounts and names for
errors. Android corrects JPEG EXIF orientation before reading. iOS uses
Apple Vision. The web app supports manually entered and pasted prices.

## Engine and artifacts

Android uses [Tesseract4Android 4.9.0][wrapper], built from commit
`15c534717b1cb58261b58d4e4c1200c7f81f668c`. Mintea bundles a rebuild of the
standard, single-threaded variant of Tesseract 5.5.1 with Leptonica 1.85.0 and
IJG libjpeg v9f. The native build disables Leptonica's PNG codec and removes
the wrapper's PNG library loader. Android decodes JPEG and PNG files as
bitmaps. Tesseract receives the pixels and returns text and line bounds.
The AAR comes from a version-scoped Maven repository inside the receipt module.

The [official English tessdata_fast 4.1.0 model][model] comes from commit
`65727574dfcd264acbb0c3e07860e4e9e9b22185`. Mintea bundles it unchanged and
copies it atomically into the app's private no-backup directory on first use.
The scan keeps image and text data in memory. The source picture in Android and
iOS review uses an upright copy of the pixels read by the OCR engine. Leaving the
review, backgrounding the app, or losing account access clears the picture and
the scan review. The pickers and camera can create temporary copies. Mintea
attempts to remove its own temporary copies after preparing the file. Device or
cloud storage providers can retain their originals.

Every Android build checks the SHA-256 of both artifacts. If updating either,
verify and update the corresponding hash in the receipt module's
`build.gradle`, repeat the native tests, check the updated runtime
dependencies and licenses, and change the private model directory when
changing the model. Update the expected model byte count in the recognizer
and its installation test. The packaged notices are in
`assets/mintea-receipt-ocr/licenses`.

| Artifact | SHA-256 |
| --- | --- |
| `tesseract4android-4.9.0-mintea.1.aar` | `1221e2a1510a76855f7cf586b3c5afcd6c59b8c85fc4b37bf1f9383ce032b760` |
| `eng.traineddata` | `7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2` |

### Rebuild the Android AAR

Use Python 3.12+, JDK 21, Android SDK 35, NDK 27.2.12479018, and CMake 3.22.1.
The [build recipe](../scripts/release/build-receipt-ocr.py) checks the [official
source archive][source] against its pinned SHA-256 before it extracts the
source. It applies the [Mintea patch](../scripts/release/receipt-ocr-no-png.patch),
builds the standard variant with the pinned upstream Gradle wrapper, and
prints the output AAR checksum. The native build uses up to three compile or
link jobs at a time.

```sh
scratch=$(mktemp -d)
curl --fail --location \
  https://codeload.github.com/adaptech-cz/Tesseract4Android/tar.gz/15c534717b1cb58261b58d4e4c1200c7f81f668c \
  --output "$scratch/tesseract4android.tar.gz"
python3 scripts/release/build-receipt-ocr.py \
  "$scratch/tesseract4android.tar.gz" "$scratch/tesseract4android-4.9.0-mintea.1.aar"
python3 scripts/check-android-receipts.py "$scratch/tesseract4android-4.9.0-mintea.1.aar"
```

The AAR check covers all four Android ABIs, the permission-free manifest,
the Java wrapper's library loader, and ELF compatibility and dependencies.
Keep the source pin, patch, local Maven version, binary checksum, and notices
in sync when changing the dependency.

## Privacy and Play Data safety

The scanner runs offline and starts only when you tap the reader button. Scan
input and recognized text stay on the device during OCR. Saving a split sends
the reviewed category totals through the transaction split flow. Saving a
receipt separately sends the selected file to Mintea's private receipt storage
in Supabase. Have the picture on the device and open the verified
account before starting. If a periodic access check fails while you are
offline, Mintea hides the private view until it can confirm access again.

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

At `16911846`, all 11 instrumentation tests passed again on an ARM64 Android 16
(API 36) emulator in a test host without Internet permission.

- Five tests cover image recognition from a transparent PNG and EXIF-rotated JPEG,
  recovery from an interrupted OCR model setup, retry after invalid input and
  preservation of price detail at image sampling boundaries.
- Six tests cover PDF page selection, cache cleanup, harmless `/Encrypt`
  text, reachable encryption metadata, malformed cross-references, bounded
  traversal, and retry after oversized, damaged, encrypted or out-of-range input.

The same emulator opened a 2,401-pixel fictional PNG through the system
file picker. The Release build read three prices totaling $10.49 and
showed a $0.83 difference on an $11.32 purchase. The local server simulated
a lost reply after activation in PostgreSQL. Retrying returned one attachment.
The draft held $3.49, $4.75 and $2.25 in the three price fields. This check
used local storage metadata and a test HTTP endpoint. It did not upload to
a hosted bucket or commit a split.

At `89ac1b18`, an Android 16 emulator opened a fictional PNG through
the system file picker in a locally signed Release build. During price
recognition the test server refused requests. It saw zero upload attempts.
The reader selected apples ($3.49), oat milk ($4.75) and bread ($2.25).
Tax and the $11.32 total stayed outside the items. The server committed
the first explicit save and replaced its response with an HTTP 503. A
second **Save receipt** reused the same request. One available receipt
and one matching object remained. This test ran the receipt handler with
local Auth and Storage substitutes. It did not change the device radios.

The earlier `196755fb` run passed ten tests. The `f013fd17` run passed
seven tests, four for OCR and three for PDF.
A PDF preview does not scan for item prices.
The JavaScript receipt gallery and parser tests cover explicit reading,
review, cancellation and parsing. See the
[Android Release build guide](IOS_ANDROID_PLAN.md#check-an-android-release-build)
for local SDK setup and host compiler flags.

Run `python3 scripts/check-android-receipts.py <path-to-apk-or-aab>` on the
actual distribution file. This checks the model, license notices, native
OCR libraries and absence of OCR PNG dependencies. It checks 16 KiB ELF
load segment alignment for every packaged 64-bit native library, including
third-party SDKs and libraries in additional AAB modules. The 32-bit
libraries can use 4 KiB ELF alignment. For an APK, the check also verifies
that each uncompressed native library starts on a 16 KiB ZIP boundary.
Use Android's `zipalign -c -P 16 4` to cross-check the APK and verify its
signature and app-wide permissions separately. For the production AAB, verify
the upload signature, app-wide permissions and requested ZIP alignment through
the [production artifact checks](STORE_BUILDS.md).

Check the receipt UI end to end in the Play-delivered build on a 16 KiB Android
device. Deny camera permission, pick a picture, scan while offline, return from
review, replace the file, review a split and save a receipt. Delay an
upload reply past 60 seconds. Verify that you can close the review or use
**Save receipt** again, that edits remain if you keep reviewing, and that
retrying a committed upload leaves one attachment.

[wrapper]: https://github.com/adaptech-cz/Tesseract4Android/tree/15c534717b1cb58261b58d4e4c1200c7f81f668c
[model]: https://github.com/tesseract-ocr/tessdata_fast/tree/65727574dfcd264acbb0c3e07860e4e9e9b22185
[source]: https://codeload.github.com/adaptech-cz/Tesseract4Android/tar.gz/15c534717b1cb58261b58d4e4c1200c7f81f668c
[mlkit]: https://developers.google.com/ml-kit/vision/text-recognition/v2/android
[mlkit-privacy]: https://developers.google.com/ml-kit/android-data-disclosure
[picker]: https://developer.android.com/training/data-storage/shared/photopicker
[data-safety]: https://support.google.com/googleplay/android-developer/answer/10787469
[photo-policy]: https://support.google.com/googleplay/android-developer/answer/14115180
[page-size]: https://developer.android.com/guide/practices/page-sizes
