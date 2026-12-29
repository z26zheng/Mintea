# Welcome email

The standalone `email-welcome` worker stays closed for live sends. Both legacy
switches can be present and a live request still returns HTTP 503 with
`paused`. Supabase Auth confirmation and security emails and the separate
Family access messages retain their own delivery paths.

Local and fixture runs can use `EMAIL_DELIVERY_MODE=log`. The authenticated
worker checks the reader’s own account and address suppression. An eligible
request reports `log-only` and contacts no mail provider.

The synthetic send tests cover the verified recipient, one keyed provider
handoff, rejection of provider redirects and preservation of address
suppression. The deployed entry point does not enable the synthetic path.

Before reopening standalone welcome delivery, review the purpose and sender,
decide the required consent and signed-out withdrawal, and prove durable
handoffs and suppression. See [optional email withdrawal](OPTIONAL_EMAIL_WITHDRAWAL.md)
for the separate alert email controls.
