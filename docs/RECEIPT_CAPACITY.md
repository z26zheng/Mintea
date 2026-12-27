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

Additional monthly cost prices only forecast bytes above already funded capacity. Omit a rate if it is unknown. The total will be `null` if an exceeded pool is missing a rate. Recalculate after any plan upgrade using its included capacity and marginal rates. Place any plan fee in shared overhead. Include incremental receipt charges once in `receiptBudget.monthlyCostUsd` and cover them in `scenario.otherProviderUsd` alongside other provider obligations. Exclude them from `freeServiceUsd` and `fixedUsd`. Count only additional advance payments in the cash provision. The [operating worksheet](OPERATING_COSTS.md) separates the incremental cost after the other workloads consume their share of each quota.

Retention months are a planning assumption. Mintea never schedules deletion based on this estimate. Android and iOS can read receipt images locally for OCR. A local scan does not require an attachment. OCR on an existing saved image can reuse the downloaded preview. [Native receipt reader](../apps/mintea/lib/receiptScan.native.ts) · [Receipt dialog](../apps/mintea/components/TransactionReceipt.tsx) · [Android receipt workflow](ANDROID_RECEIPTS.md) · [Object removal and retry](../supabase/functions/_shared/receiptStorage.ts)

## Limit new attachments

The [server allowance](../supabase/migrations/20261227150000_limit_receipt_storage.sql) covers new uploads across the service. It starts inactive to preserve ordinary upgrades. Once activated, each new reservation spends the file’s actual byte count, up to 5 MiB, when its database transaction commits. Both upload paths use the same limit. Two simultaneous uploads cannot spend the same bytes. An exact retry of a gallery reservation uses no additional bytes.

An interrupted upload and a later deletion do not restore the allowance. A new reservation may still need space while Storage reconciles a previous attempt. Existing files remain readable and removable by authorized owners. A pause leaves local scanning, price entry and transaction editing available. The app preserves an unsaved selection while the dialog stays open and offers an explicit retry.

### Set a funded limit

Reconcile the provider’s actual storage and transfer meters first. Cover files outside Mintea, orphaned objects, work in progress and a safety buffer. Check costs over the full retention horizon. The allowance limits new stored bytes. It cannot cap repeated reads, authentication, rejected traffic or other provider charges. Verify these independently.

For a bounded pilot, an authorized operator can activate a closed allowance in a private owner session. **Activation is permanent.** Rehearse on a disposable installation before changing a deployed policy.

```sql
update mintea_receipt_budget.policy
set activated = true, lifetime_limit_bytes = 0
where singleton and not activated
returning activated, lifetime_limit_bytes, used_bytes;
```

Run the [funded rollout check](BANK_COST_RECONCILIATION.md#budget-for-receipts) with the proposed additional bytes. After approval, use that worksheet’s `plannedRemainingBytes` for `approved_remaining` and the same snapshot’s counters for the reviewed values.

```sql
update mintea_receipt_budget.policy
set lifetime_limit_bytes = used_bytes + :'approved_remaining'::bigint
where singleton and activated
  and used_bytes = :'reviewed_used'::bigint
  and lifetime_limit_bytes = :'reviewed_limit'::bigint
  and :'approved_remaining'::bigint >= 0
returning activated, lifetime_limit_bytes, used_bytes;
```

If no row changes, review fresh evidence. Repeat the check against the new limits. To pause new reservations, set the active limit to zero and leave the policy row and usage intact. An already reserved file can finish. Reconcile files, costs and remaining capacity before each increase. There is no monthly reset.
