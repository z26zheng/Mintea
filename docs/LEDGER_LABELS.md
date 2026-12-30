# Keeping ledger labels out of request URLs

A tag or category group can be a person’s name, a purpose or a sensitive
purchase. Older clients sent the previous label in a PostgREST URL filter
to detect changes by another editor. A URL can remain in a log even when
the request body is omitted.

At backend contract `20261230030000`, an updated client sends the reviewed
values in a POST body. The three [database functions](../supabase/migrations/20261230030000_review_ledger_labels.sql)
compare the ID and original name plus the tag color or group type in the
same statement that applies the edit. Deleting a tag still removes its
assignments and leaves the transactions in place. A stale or unreadable
row requires another review. The caller keeps the same table permissions,
row security and existing label checks.

- Deploy the matching schema and confirm the release checks before shipping
  the new client. If the function is unavailable, refresh after the backend
  is restored. Do not retry with a name in the URL.
- An earlier client can still use its existing table permissions and may
  send URL filters. Verify which clients remain supported and when older
  versions can be retired. No table or historical log was purged.
- Treat both bodies and query strings as sensitive at every proxy, service
  and diagnostic tool. Verify logging, access, retention, backups and disposal
  with the operators. Never attach actual labels, request URLs, bodies or
  tokens to a support case or a release record.

## Activity searches

The Activity client sends text searches and amount bounds to the existing
ledger function in a POST body. A currency is optional. A request for raw
split rows represents both the original transaction and its allocations.
Combining this report with text or amount filters is unsupported and now
stops before any request. The Family report uses neither filter.

This change covers the specific names, text and amounts above. Other
requests can still include record identifiers, dates or sort parameters.
Restrict access and retention for logs even if bodies are omitted.

## Verification

The client tests capture requests in memory with fictional labels. With
the [local ledger prerequisites](../CONTRIBUTING.md#optional-local-ledger-integration-check),
the integration test uses a disposable database and PostgREST. Check
different households, simultaneous changes, null or stale comparisons,
old clients, and existing payment card safeguards.

```sh
node --experimental-strip-types --test tests/reviewedLabels.test.mjs
MINTEA_LOCAL_LEDGER_QA=1 node --experimental-strip-types --test tests/reviewedLabelsLocal.test.mjs
```
