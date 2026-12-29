# Receipt attachments and OCR release hold

Keep new hosted attachments and on-device receipt OCR paused for the release
candidate. Existing owners can still open, download and remove saved receipts.
Manual transactions, statement import, manual splits and entry or paste of
reviewed receipt prices use their existing paths.

## What the receipt paths handle

| Path | Data and access boundary |
| --- | --- |
| Camera, file or photo selection | The source may contain item details, names, addresses, payment information, identifying barcodes or image metadata. The picker can receive a file from the device or its configured file provider. The app stages the filename locally. |
| Upload | The legacy and gallery requests send the file and content type to the `transaction-receipt` worker, with a transaction ID and, for the gallery, a request ID. The original filename is not a separate upload field. The worker checks authorized account and transaction ownership, uses a file digest for gallery retry matching, and writes to private Supabase Storage under the receipt ID. The original bytes can still contain a filename or embedded data. The size and content-type checks do not remove embedded data. |
| Saved metadata and label | Supabase holds the receipt links, owner, type, size, state and dates. Owners can add an optional one-line description. Its 80-character limit is a formatting check. Text can still contain sensitive details. The broader portable archive can include receipt metadata and this label. Treat it as private alongside the original file. |
| Download and deletion | The worker authenticates and verifies the owner and their account access before and after download. Direct public bucket access and user-created signed URLs are denied by Storage rules. The worker returns a private, non-cacheable download. A removal deletes through the Storage API and verifies object absence before removing its database row. A person's own saved or shared copy is outside this operation. |
| OCR and manual entry | The native adapter passes image bytes to Apple's Vision framework or Android's packaged Tesseract/Leptonica engine. Images and recognition results are handled on device. Previewing an existing file fetches that file through the worker before any local reading. Manual price entry and local pasted-text review need no OCR. Saving reviewed splits syncs selected category amounts through the normal transaction API. |

Transactions and their free-form descriptions or memos already have their
own account visibility and export rules. Manual input remains available.
Treat an explicit sensitive detail as supplied by its author and avoid
inferring a condition from a merchant, purchase or category. Check Family
visibility, archive scope and plain-text export handling separately.

[Receipt database and client paths](../packages/core/src/db/receipts.ts) ·
[Upload, download and removal worker](../supabase/functions/transaction-receipt/index.ts) ·
[Native recognition and file handling](ANDROID_RECEIPTS.md) ·
[Rights and retention rehearsal](RIGHTS_OPERATIONS.md)

## Configure and verify the pause

| Control | Held value | Evidence |
| --- | --- | --- |
| `mintea_receipt_budget.policy.privacy_hold` | `true` | Migration default for clean and upgraded installations. Reservations, pending activation and receipt object inserts or path changes fail while held. Existing lifetime usage remains recorded. |
| Edge `MINTEA_RECEIPT_UPLOADS_ENABLED` | Unset or `false` | Both obsolete and current upload requests must fail before the worker reads or fingerprints the body. The worker also requires a successful service-role read of the database hold before reading the body. |
| Client `EXPO_PUBLIC_MINTEA_RECEIPT_UPLOADS` | Unset or `false` | The gallery and new transaction editor offer no upload or file-picker action. A stale add-receipt link opens the held gallery. |
| Client `EXPO_PUBLIC_MINTEA_RECEIPT_OCR` | Unset or `false` | The native JavaScript adapter leaves the recognition module unused. Web has no image OCR. Existing receipt preview, including local PDF rendering, remains available. |

The [client release decisions](../apps/mintea/lib/receiptAvailability.ts)
also keep both paths off if an older build profile sets the flags to true.
Reopening either requires a reviewed client change.

Drain earlier receipt upload workers before declaring the hold effective.
An older worker can have already received a request. Compare pending
reservations and Storage objects before rollout, and review interruptions and
extra objects in approved restricted tooling. Keep the replacement worker
available for owner download and deletion. Rehearse upgrade with both a
reservation awaiting its object and one with a written object awaiting
activation. Verify the preexisting available receipt remains accessible to
its owner only. Check denied direct input and the unauthenticated boundary.

On the exact signed iOS and Android candidates, open a receipt from Activity
and check camera, file, photo and OCR actions stay hidden. Verify existing
image and PDF preview, share and removal, plus manual split and recording.
Repeat new-record and saved-receipt checks on the published web build. Older
installed binaries can still contain offline recognition code. Confirm track,
build and update coverage separately from the hosted upload pause.

In the authorized hosted rehearsal, confirm the matching revision, worker
setting and restricted policy from **each** serving region. Try both upload
request styles with fictional bytes. Check active prior receipts, database
authorization, private bucket and metadata grants, and failed file cleanup.
Review actual network and diagnostic capture, retention, backups, Storage
subprocessors and processing locations before approval. The request can reach
infrastructure even when the worker does not read its body. Preserve aggregate
test outcomes and approved evidence references without receipt bytes or text.

Opening intake later requires approval of file handling, sensitive-content
disclosure, processor terms, retention and capacity, followed by the separate
database, worker and app configuration decisions. Approve OCR and inspect the
exact native dependencies, platform disclosures and offline behavior before
enabling it. [Capacity and funded limit](RECEIPT_CAPACITY.md) ·
[Privacy and SDK worksheet](store/privacy-worksheet.md)

## Local checks

```sh
node --experimental-strip-types --test --test-concurrency=1 \
  tests/receiptMigration.test.mjs tests/receiptGallery.test.mjs \
  tests/receiptUpload.test.mjs tests/receiptPaste.test.mjs tests/newTransactionExit.test.mjs
deno test --cached-only --no-lock --node-modules-dir=none \
  supabase/functions/transaction-receipt/upload_test.ts
```
