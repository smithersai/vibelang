# VibeLang business intake worker

Cloudflare Worker mounted on `https://intake.vibelang.sh` handling:

- `GET /book`, `GET /book/consulting`, `GET /book/fde` — redirects (`302`) to `CAL_BOOKING_URL` with safe query parameters (`name`, `email`, `notes`, `tier`, `engagement`, `utm_*`), or serves a branded fallback page linking to `will@vibelang.sh` until `CAL_BOOKING_URL` is configured.
- `POST /webhooks/cal` — verifies Cal.com's `X-Cal-Signature-256` HMAC-SHA256 signature against `CAL_WEBHOOK_SECRET`, handles `PING`, and routes `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`, and `BOOKING_REJECTED` payloads (with custom intake responses) to any configured sink:
  - Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)
  - Slack (`SLACK_WEBHOOK_URL`)
  - Linear (`LINEAR_API_KEY`, `LINEAR_TEAM_ID`, optional `LINEAR_LABEL_ID`)
  - Attio (`ATTIO_API_KEY`)
- `GET /health` — reports non-secret readiness status (`bookingConfigured`, active sinks, and `deduplicatesRetries`).

## Delivery and retries

The webhook answers `200` only when every scheduled sink accepted the booking. If any sink fails it answers `502` with `retryable: true` and the lists `delivered`, `failed` and `skipped`, so a sender that retries on HTTP failure redelivers the booking. Attio stores people by email: a booking without one is listed under `skipped` and is neither a delivery nor a failure.

A retry must not post twice to the sinks that already succeeded. Bind a Workers KV namespace as `INTAKE_DELIVERIES` and the worker records, for seven days and keyed by the SHA-256 of the webhook body, which sinks received it; a retry then sends only to the missing ones. Without that binding (`deduplicatesRetries: false` on `/health`) delivery is at least once, and a retry repeats the Telegram, Slack and Linear messages that already went out. The Attio write is an upsert and is safe to repeat.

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
