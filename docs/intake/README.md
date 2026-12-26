# VibeLang business intake worker

Cloudflare Worker mounted on `https://intake.vibelang.sh` handling:

- `GET /book`, `GET /book/consulting`, `GET /book/fde`: redirects (`302`) to `CAL_BOOKING_URL` with safe query parameters (`name`, `email`, `notes`, `tier`, `engagement`, `utm_*`), or serves a branded fallback page linking to `will@vibelang.sh` until `CAL_BOOKING_URL` is configured.
- `POST /webhooks/cal`: verifies Cal.com's `X-Cal-Signature-256` HMAC-SHA256 signature against `CAL_WEBHOOK_SECRET`, handles `PING`, and routes `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`, and `BOOKING_REJECTED` payloads (with custom intake responses) to any configured sink:
  - Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)
  - Slack (`SLACK_WEBHOOK_URL`)
  - Linear (`LINEAR_API_KEY`, `LINEAR_TEAM_ID`, optional `LINEAR_LABEL_ID`)
  - Attio (`ATTIO_API_KEY`)
- `GET /health`: reports non-secret readiness status (`bookingConfigured`, active sinks, and `deduplicatesRetries`).

## Delivery and retries

The webhook answers `200` only when every scheduled sink accepted the booking. If any sink fails it answers `502` with `retryable: true` and the lists `delivered`, `failed` and `skipped`, so a sender that retries on HTTP failure redelivers the booking. Attio stores people by email: a booking without one is listed under `skipped` and is neither a delivery nor a failure.

A retry must not post twice to the sinks that already succeeded. The worker keys each webhook by the SHA-256 of its body and:

- runs one delivery attempt at a time per webhook within an isolate, so an overlapping delivery of the same booking waits and then sends only what the first attempt left undone;
- records each sink the moment it succeeds, in the isolate's memory and, when a Workers KV namespace is bound as `INTAKE_DELIVERIES`, under a separate KV key per sink for seven days. Retries consult both these keys and any older combined records until they expire.

Without the KV binding (`deduplicatesRetries: false` on `/health`) the record lives only as long as the isolate, so a retry that reaches a new isolate repeats the Telegram and Slack messages that already went out. `wrangler.jsonc` binds no namespace yet: create one and bind it before pointing Cal.com at the worker. Even with KV, two deliveries of one booking that land on different isolates at the same moment can both send, because KV cannot lock. The sinks that keep records are safe against that: the Linear issue is created under an id derived from the webhook body, so Linear holds one issue per booking however many isolates send it (a create that fails is checked with `issue(id:)` and counted as delivered when the issue exists), and the Attio write is an upsert. Telegram and Slack incoming webhooks accept no idempotency key, so that race can still post one duplicate notification to each; closing it needs a Durable Object per booking.

## Configure live secrets & DNS

```sh
CLOUDFLARE_API_TOKEN=... node docs/intake/configure.mjs \
  --cal-url "https://cal.com/<handle>/<event-slug>" \
  --google-verify "google-site-verification=<token>"
```

Optional sinks can be added at any time via `--slack-webhook`, `--linear-team` (+ `LINEAR_API_KEY` env var and optional `--linear-label`), and `--attio-key`.

## Test

```sh
node --test docs/intake/index.test.mjs
```
