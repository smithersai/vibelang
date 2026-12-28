# VibeLang business intake worker

Cloudflare Worker mounted on `https://intake.vibelang.sh` handling:

- `GET /book`, `GET /book/consulting`, `GET /book/fde`: redirects (`302`) to `CAL_BOOKING_URL` with safe query parameters (`name`, `email`, `notes`, `tier`, `engagement`, `utm_*`), or serves a branded fallback page linking to `will@vibelang.sh` until `CAL_BOOKING_URL` is configured.
- `POST /webhooks/cal`: verifies Cal.com's `X-Cal-Signature-256` HMAC-SHA256 signature against `CAL_WEBHOOK_SECRET`, handles `PING`, and routes `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`, and `BOOKING_REJECTED` payloads (with custom intake responses) to any configured sink:
  - Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)
  - Slack (`SLACK_WEBHOOK_URL`)
  - Linear (`LINEAR_API_KEY`, `LINEAR_TEAM_ID`, optional `LINEAR_LABEL_ID`)
  - Attio (`ATTIO_API_KEY`)
- `GET /health`: reports non-secret configuration flags (`bookingConfigured`, active sinks, and `deduplicatesRetries`).

## Delivery and retries

The webhook answers `200` only when every scheduled sink accepted the booking. If any sink fails it answers `502` with `retryable: true` and the lists `delivered`, `failed` and `skipped`, so a sender that retries on HTTP failure redelivers the booking. Attio stores people by email: a booking without one is listed under `skipped` and is neither a delivery nor a failure.

A retry must not post twice to the sinks that already succeeded. The worker keys each webhook by the SHA-256 of its body and:

- runs one delivery attempt at a time per webhook within an isolate, so an overlapping delivery of the same booking waits and then sends only what the first attempt left undone;
- records each sink the moment it succeeds, in the isolate's memory and, when a Workers KV namespace is bound as `INTAKE_DELIVERIES`, under a separate KV key per sink for seven days. Retries consult both these keys and any older combined records until they expire.

Without the KV binding (`deduplicatesRetries: false` on `/health`) the record lives only as long as the isolate, so a retry that reaches a new isolate repeats the Telegram and Slack messages that already went out. `wrangler.jsonc` binds no namespace yet: create one and bind it before pointing Cal.com at the worker. Even with KV, two deliveries of one booking that land on different isolates at the same moment can both send, because KV cannot lock. The sinks that keep records are safe against that: the Linear issue is created under an id derived from the webhook body, so Linear holds one issue per booking however many isolates send it (a create that fails is checked with `issue(id:)` and counted as delivered when the issue exists), and the Attio write is an upsert. Telegram and Slack incoming webhooks accept no idempotency key, so that race can still post one duplicate notification to each; closing it needs a Durable Object per booking.

## Diagnose a booking

Use the response header `X-Request-ID` to find one `intake.request` record in Workers Logs. This random ID changes on every attempt. Keep it out of metric labels. The log includes the route category, status, outcome and elapsed milliseconds. A booking event name appears only for a supported event after signature verification.

| Signal | Action |
| --- | --- |
| `delivery_failed` (502) | Check `sinks` for the destination. A numeric `failureStatus` indicates a provider HTTP rejection. A null value can mean a transport or application error. Check provider availability and rate limits before retrying. |
| `delivered` or `duplicate` (200) | A destination marked `sent` completed this attempt. One marked `already_delivered` had a receipt. A replay can succeed without sending anything. |
| `confirmed_existing` (200) | Linear confirmed the issue by ID after an ambiguous or unsuccessful create. The lookup cannot tell which request created the issue. |
| `no_sinks` or `skipped` (200) | Check the configured destinations and whether the booking has an email for Attio. Neither outcome confirms a send. |
| `kvReadFailed` or `kvWriteFailed` | Check the KV binding and operation errors. These flags can accompany a 200. Check the destination before replaying a booking. |
| `fallback` | Check the booking URL. The Worker served the email fallback. |
| `rejected` or `internal_error` | Check the request status. Verify the webhook configuration for 503, the signature for 401, and the signed JSON for 400. Investigate a 500 using its request ID. |

For a dashboard, split request counts by route, outcome and status. Plot p95 `durationMs` by route. Track failed sends separately from duplicate or skipped sinks. Investigate any `no_sinks` on an active webhook or repeated KV failures. Verify recovery with a new synthetic booking in staging and a replay of its signed body. The second attempt should report `duplicate` without new sends.

The health response reports bindings, without contacting KV or a destination. A missing `deduplicatesRetries` field means the deployed version does not report it. Compare the deployed revision before relying on the current retry contract.

The [Workers Logs settings](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) retain application logs with query redaction and invocation logs disabled. The separate redirect Worker samples 10% of requests and emits `site.redirect` with status and a rewrite flag. Use platform request counts for totals. Keep automatic tracing off while destination paths contain credentials or arbitrary user input. Never include booking details, request bodies, delivery keys, webhook URLs or provider error text in diagnostics.

## Configure live secrets & DNS

```sh
CLOUDFLARE_API_TOKEN=... node docs/intake/configure.mjs \
  --cal-url "https://cal.com/<handle>/<event-slug>" \
  --google-verify "google-site-verification=<token>"
```

Optional sinks can be added at any time via `--slack-webhook`, `--linear-team` (+ `LINEAR_API_KEY` env var and optional `--linear-label`), and `--attio-key`.

The setup command checks health after writing settings. An unsuccessful HTTP response, malformed JSON or a missing or false `ok` flag causes a nonzero exit. Earlier writes can still have succeeded. Inspect state before retrying. Output includes only known readiness booleans and status.

## Test

```sh
node --test docs/intake/*.test.mjs docs/redirect/*.test.mjs
```
