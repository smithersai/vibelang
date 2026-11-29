# VibeLang business intake worker

Cloudflare Worker mounted on `https://intake.vibelang.sh` handling:

- `GET /book`, `GET /book/consulting`, `GET /book/fde` — redirects (`302`) to `CAL_BOOKING_URL` with safe query parameters (`name`, `email`, `notes`, `tier`, `engagement`, `utm_*`), or serves a branded fallback page linking to `will@vibelang.sh` until `CAL_BOOKING_URL` is configured.
- `POST /webhooks/cal` — verifies Cal.com's `X-Cal-Signature-256` HMAC-SHA256 signature against `CAL_WEBHOOK_SECRET`, handles `PING`, and routes `BOOKING_CREATED`, `BOOKING_RESCHEDULED`, `BOOKING_CANCELLED`, and `BOOKING_REJECTED` payloads (with custom intake responses) to any configured sink:
  - Telegram (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)
  - Slack (`SLACK_WEBHOOK_URL`)
  - Linear (`LINEAR_API_KEY`, `LINEAR_TEAM_ID`, optional `LINEAR_LABEL_ID`)
  - Attio (`ATTIO_API_KEY`)
- `GET /health` — reports non-secret readiness status (`bookingConfigured` and active sinks).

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
