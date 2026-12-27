# Plaid transport checks

The Edge worker chooses the Plaid host from the household or stored Item
environment. It sends credentials only to approved Plaid API routes and rejects
redirects. The transport allows 256 KiB of request JSON, 8 MiB of successful
response JSON and 64 KiB of error JSON. Each call has up to 25 seconds for the
headers and body together. A caller can cancel sooner.

The worker keeps the HTTP status and normalized Plaid error type and code when
it needs them for a retry or recovery decision. It discards provider messages,
request IDs and other returned fields from error objects. A timeout, invalid
reply or transport failure leaves an in-progress exchange or bank disconnection
available for recovery. An Item removal can also complete when Plaid returns
`ITEM_NOT_FOUND` with HTTP 400 or 404. Account deletion waits for that evidence
or a successful removal receipt before removing local data and sign-in.

Run these tests with cached Deno dependencies. The tests inject fictional
responses and require no bank access.

```sh
deno test --cached-only --no-lock --node-modules-dir=none \
  supabase/functions/_shared/plaid_test.ts \
  supabase/functions/plaid-exchange/exchange_test.ts \
  supabase/functions/plaid-sync/health_test.ts
```
