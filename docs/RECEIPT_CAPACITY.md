# Free receipt attachment capacity

Mintea accepts private JPEG, PNG and PDF attachments up to 5 MiB (5,242,880 bytes) each. Total stored bytes grow with the number of attachments and how long people keep them. Opening or sharing a saved file can fetch the full object. The receipt endpoint downloads it from Storage, checks access, and returns the file to the client. Count the transfer legs your plan actually bills, including repeat downloads. [Upload size checks](../supabase/functions/_shared/receiptStorage.ts), [storage bucket limits](../supabase/migrations/20261221003100_private_transaction_receipts.sql), [download and deletion endpoint](../supabase/functions/transaction-receipt/index.ts)

Use the offline estimator with synthetic aggregate assumptions. It accepts no receipt files or account data and makes no network requests.

```sh
node scripts/receipt-capacity.mjs --example | node scripts/receipt-capacity.mjs --estimate
node scripts/receipt-capacity.mjs --estimate < synthetic-receipt-scenario.json
```

| Input | Meaning |
| --- | --- |
| `households`, `monthlyFilesPerHousehold` | Number of households modeled and the whole number of new attachments per household per month. Use zero for no activity. |
| `retentionMonths`, `maxReceiptBytes` | Whole months of accumulated files to model and an upper bound on bytes per file, up to 5 MiB. Use a longer horizon when users may keep files longer. |
| `monthlyReadsPerRetainedFile`, `billableCopiesPerRead` | Forecast reads per stored file in a month, including expected repeat downloads. Use a fraction for the average or zero for no reads. Count at least one full-file transfer leg per read. Use two if both Storage-to-Edge and Edge-to-client transfers count against the same egress pool. Model separate egress pools separately and count storage only once. |
| `spareStorageBytes`, `spareMonthlyEgressBytes` | Whole bytes left for this forecast after reserving capacity for existing attachments, unrelated traffic and a safety buffer. Verify these budgets and billing meters before relying on them. |
| `paidStorageUsdPerGbMonth`, `paidEgressUsdPerGb` | Optional marginal prices in USD per decimal GB (1,000,000,000 bytes), per month for stored bytes and per GB transferred for egress. |

Multiply households by new files per month and retention months to forecast retained files. Storage uses the full byte envelope for each file. Monthly egress multiplies the retained byte estimate by reads per file and billed legs per read, then rounds up to the next whole byte. The report gives the maximum retained files supported by each pool, the tighter total, and whole households at the given attachment rate. A resource with no projected use is `unused`. A `null` ceiling means that resource or a zero upload rate does not constrain the count. The command exits `0` while every used pool has spare capacity, `1` at or above any used pool’s limit, and `2` for incomplete or invalid input.

The synthetic example forecasts 4,800 retained 1 MiB files for 100 households. Its 4 GB storage and 1.5 GB monthly egress budgets support 59 households at that attachment rate, so the example exits `1`. With 5 MiB files and the same assumptions, storage reaches 25.17 GB and monthly egress reaches 12.58 GB. The tighter pool supports 11 households.

Additional monthly cost prices only forecast bytes above already funded capacity. Omit a rate if it is unknown. The total will be `null` if an exceeded pool is missing a rate. Recalculate after any plan upgrade using its included capacity and marginal rates. Add any incremental plan fee separately, then include the estimated receipt cost once in the free-service budget. Leave costs already included in existing overhead out of the increment.

The estimate does not enforce a server quota or retention policy. Any future guard should govern new uploads while preserving authorized access to prior attachments and the ability to delete them. Retention months are a planning assumption, never a scheduled deletion. Android and iOS can read receipt images locally for OCR, and scanning a new local image does not require attaching it. OCR on an existing saved image can reuse the downloaded preview. [Native receipt reader](../apps/mintea/lib/receiptScan.native.ts), [receipt dialog](../apps/mintea/components/TransactionReceipt.tsx), [Android receipt workflow](ANDROID_RECEIPTS.md), [object removal and retry](../supabase/functions/_shared/receiptStorage.ts)
