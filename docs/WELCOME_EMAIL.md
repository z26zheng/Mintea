# Welcome email

`email-welcome` accepts an authenticated POST. It reads the caller's current
account email from Supabase Auth and checks Mintea's address suppression and
account-deletion rules before handoff. Live sending requires a confirmed
email address. The request body cannot select a recipient or supply content.

## Delivery configuration

- Leave `EMAIL_DELIVERY_MODE=log` for local and fixture runs. The endpoint
  checks suppression and reports `log-only` for eligible addresses without
  contacting Resend.
- To send in a controlled environment, verify the sender domain in Resend and
  configure the Edge runtime with `RESEND_API_KEY`, `EMAIL_FROM`, and
  `MINTEA_APP_URL` set to the approved public HTTPS origin. Set `EMAIL_REPLY_TO`
  if replies belong in a separate mailbox.
- Store `MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET` in the same private Edge
  environment. Use 32 independently generated random bytes encoded as 64
  hexadecimal characters, unique to the deployment. Keep it separate from the
  Resend API key, signed webhook secret, and Supabase service credential.
- Live welcome delivery requires both `EMAIL_DELIVERY_MODE=send` and
  `MINTEA_WELCOME_EMAIL_ENABLED=true`. Changing the welcome flag to `false`
  pauses live welcome sends while allowing product notifications to follow
  their own settings. Supabase Auth SMTP has its own configuration.

Use one controlled, confirmed Auth identity in staging to check the sender,
HTML and plaintext, approved link, and suppression. With the welcome flag off
in send mode, the endpoint returns HTTP 503 with `paused`. A missing or invalid
idempotency secret also returns HTTP 503. An eligible live request returns
`accepted` when Resend confirms handoff. The response's `delivered` field
indicates that handoff and offers no inbox delivery confirmation. HTTP 502
means the handoff is unconfirmed. Inspect the delivery in Resend before
repeating the request.

## Duplicate sends and feedback

Mintea sends a keyed, opaque header computed for the account and welcome
template version. Resend keeps that idempotency key for 24 hours. A repeated
request can send again after Resend expires its key, and rotating the Edge
secret changes the key immediately. Any eligible signed-in account can call
the endpoint today. A signup trigger and a durable receipt for repeated
requests are pending for a wider rollout.

Welcome mail uses existing Mintea address suppressions. Automatic suppression
from signed Resend feedback requires a stored product-alert provider ID.
Monitor direct welcome bounces and complaints separately until Mintea can
correlate those deliveries.
