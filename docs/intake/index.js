// VibeLang business enquiry router:
// - GET /book (and /book/consulting, /book/fde) -> 302 to CAL_BOOKING_URL (or branded mailto fallback)
// - POST /webhooks/cal -> verifies Cal.com HMAC-SHA256 signature and fans out to Telegram / Slack / Linear / Attio
// - GET /health -> status JSON (no secrets)

const FORWARDED_QUERY_KEYS = [
  "name",
  "email",
  "notes",
  "tier",
  "engagement",
  "utm_source",
  "utm_medium",
  "utm_campaign",
]

const HANDLED_EVENTS = new Set([
  "BOOKING_CREATED",
  "BOOKING_RESCHEDULED",
  "BOOKING_CANCELLED",
  "BOOKING_REJECTED",
])

const encoder = new TextEncoder()

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

function timingSafeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false
  const aBytes = encoder.encode(a)
  const bBytes = encoder.encode(b)
  const maxLen = Math.max(aBytes.length, bBytes.length)
  let diff = aBytes.length ^ bBytes.length
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0)
  }
  return diff === 0
}

export async function signCalPayload(secret, rawBody) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody))
  return toHex(new Uint8Array(sig))
}

export async function verifyCalSignature(secret, rawBody, headerValue) {
  if (!secret || !headerValue) return false
  const normalized = headerValue.trim().replace(/^sha256=/i, "").toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(normalized)) return false
  const expected = await signCalPayload(secret, rawBody)
  return timingSafeEqualString(normalized, expected)
}

function normalizeResponseValue(raw) {
  if (raw == null) return ""
  if (typeof raw === "object" && "value" in raw) return normalizeResponseValue(raw.value)
  if (Array.isArray(raw)) return raw.map(normalizeResponseValue).filter(Boolean).join(", ")
  if (typeof raw === "object") return JSON.stringify(raw)
  return String(raw).trim()
}

export function extractBooking(body) {
  const event = String(body?.triggerEvent ?? "UNKNOWN")
  const payload = body?.payload ?? {}
  const attendees = Array.isArray(payload.attendees) ? payload.attendees : []
  const primary = attendees[0] ?? {}
  const responses = payload.responses && typeof payload.responses === "object" ? payload.responses : {}

  const name = primary.name || normalizeResponseValue(responses.name) || "Unknown"
  const email = primary.email || normalizeResponseValue(responses.email) || ""
  const timeZone = primary.timeZone || ""
  const title = payload.title || payload.eventTitle || "VibeLang Technical Scoping Call"
  const startTime = payload.startTime || ""
  const endTime = payload.endTime || ""
  const uid = payload.uid || String(payload.bookingId ?? "")
  const meetingUrl = payload.metadata?.videoCallUrl || payload.videoCallData?.url || ""
  const cancellationReason = payload.cancellationReason || payload.rejectionReason || ""

  const skipKeys = new Set(["name", "email", "guests", "location", "rescheduleReason"])
  const intakeFields = []
  for (const [key, entry] of Object.entries(responses)) {
    if (skipKeys.has(key)) continue
    const value = normalizeResponseValue(entry)
    if (!value) continue
    const label = (entry && typeof entry === "object" && entry.label) ? String(entry.label) : key
    intakeFields.push({ key, label, value })
  }
  if (payload.additionalNotes && !intakeFields.some((f) => f.key === "notes")) {
    intakeFields.push({ key: "notes", label: "Notes", value: String(payload.additionalNotes).trim() })
  }

  return {
    event,
    uid,
    title,
    name,
    email,
    timeZone,
    startTime,
    endTime,
    meetingUrl,
    cancellationReason,
    intakeFields,
  }
}

export function formatBookingText(booking) {
  const badge = {
    BOOKING_CREATED: "New VibeLang enquiry booked",
    BOOKING_RESCHEDULED: "VibeLang enquiry rescheduled",
    BOOKING_CANCELLED: "VibeLang enquiry cancelled",
    BOOKING_REJECTED: "VibeLang enquiry rejected",
  }[booking.event] ?? `VibeLang booking event (${booking.event})`

  const lines = [
    badge,
    `Event: ${booking.title}`,
    `Lead: ${booking.name}${booking.email ? ` <${booking.email}>` : ""}`,
  ]
  if (booking.startTime) {
    lines.push(`When: ${booking.startTime}${booking.timeZone ? ` (${booking.timeZone})` : ""}`)
  }
  if (booking.meetingUrl) lines.push(`Meet: ${booking.meetingUrl}`)
  if (booking.cancellationReason) lines.push(`Reason: ${booking.cancellationReason}`)
  if (booking.intakeFields.length > 0) {
    lines.push("")
    lines.push("Intake responses:")
    for (const field of booking.intakeFields) {
      lines.push(`- ${field.label}: ${field.value}`)
    }
  }
  if (booking.uid) lines.push(`\nBooking UID: ${booking.uid}`)
  return lines.join("\n")
}

async function sendTelegram(env, text, fetchImpl) {
  const response = await fetchImpl(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text,
        disable_web_page_preview: true,
      }),
    },
  )
  if (!response.ok) throw new Error(`telegram status ${response.status}`)
}

async function sendSlack(env, booking, text, fetchImpl) {
  const fields = booking.intakeFields.map((f) => ({
    type: "mrkdwn",
    text: `*${f.label}:*\n${f.value}`,
  }))
  const blocks = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${booking.title}* (${booking.event})\n*Lead:* ${booking.name}${booking.email ? ` (${booking.email})` : ""}${booking.startTime ? `\n*When:* ${booking.startTime}` : ""}`,
      },
    },
  ]
  if (fields.length > 0) blocks.push({ type: "section", fields: fields.slice(0, 10) })
  const response = await fetchImpl(env.SLACK_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, blocks }),
  })
  if (!response.ok) throw new Error(`slack status ${response.status}`)
}

// The Linear issue id for one webhook body: a UUID (version 4 layout) taken
// from the body's SHA-256. Every isolate derives the same id for the same
// booking, and Linear stores one issue per id, so a booking delivered twice,
// even to two isolates at the same moment, creates one issue.
function linearIssueId(key) {
  const hex = key.slice(key.indexOf(":") + 1)
  const variant = "89ab"[parseInt(hex[16], 16) & 3]
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function linearRequest(env, query, variables, fetchImpl) {
  return fetchImpl("https://api.linear.app/graphql", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: env.LINEAR_API_KEY,
    },
    body: JSON.stringify({ query, variables }),
  })
}

// True when Linear already holds the issue with this id: an earlier or
// overlapping delivery of the same booking created it.
async function linearIssueExists(env, issueId, fetchImpl) {
  try {
    const response = await linearRequest(env, "query Issue($id: String!) { issue(id: $id) { id } }", { id: issueId }, fetchImpl)
    if (!response.ok) return false
    const data = await response.json()
    return data?.data?.issue?.id === issueId
  } catch {
    return false
  }
}

async function sendLinear(env, booking, text, fetchImpl, issueId) {
  const input = {
    id: issueId,
    teamId: env.LINEAR_TEAM_ID,
    title: `[VibeLang Lead] ${booking.name}${booking.email ? ` (${booking.email})` : ""} — ${booking.event}`,
    description: text,
  }
  if (env.LINEAR_LABEL_ID) input.labelIds = [env.LINEAR_LABEL_ID]
  let failure
  try {
    const response = await linearRequest(
      env,
      "mutation IssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }",
      { input },
      fetchImpl,
    )
    if (!response.ok) failure = `linear status ${response.status}`
    else if (!(await response.json())?.data?.issueCreate?.success) failure = "linear issueCreate failed"
  } catch (error) {
    failure = `linear request failed: ${error?.message ?? error}`
  }
  if (failure === undefined) return
  // A create that fails because the id is taken is a delivery that already
  // happened. Ask Linear instead of reading its error text.
  if (await linearIssueExists(env, issueId, fetchImpl)) return
  throw new Error(failure)
}

async function sendAttio(env, booking, fetchImpl) {
  if (!booking.email) throw new Error("attio needs an email")
  const parts = booking.name.trim().split(/\s+/)
  const firstName = parts[0] || booking.name
  const lastName = parts.slice(1).join(" ")
  const response = await fetchImpl(
    "https://api.attio.com/v2/objects/people/records?matching_attribute=email_addresses",
    {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.ATTIO_API_KEY}`,
      },
      body: JSON.stringify({
        data: {
          values: {
            email_addresses: [{ email_address: booking.email }],
            name: [{ first_name: firstName, last_name: lastName, full_name: booking.name }],
          },
        },
      }),
    },
  )
  if (!response.ok) throw new Error(`attio status ${response.status}`)
}

function buildBookingTarget(env, url) {
  const raw = env.CAL_BOOKING_URL?.trim()
  if (!raw) return null
  let target
  try {
    target = new URL(raw)
  } catch {
    return null
  }
  if (target.protocol !== "https:") return null

  for (const key of FORWARDED_QUERY_KEYS) {
    const value = url.searchParams.get(key)
    if (value) target.searchParams.set(key, value)
  }
  if (!target.searchParams.has("engagement")) {
    if (url.pathname === "/book/consulting") target.searchParams.set("engagement", "consulting")
    else if (url.pathname === "/book/fde") target.searchParams.set("engagement", "fde")
    else if (url.searchParams.get("tier")) target.searchParams.set("engagement", url.searchParams.get("tier"))
  }
  return target.toString()
}

function fallbackBookingPage(env, url) {
  const email = env.FALLBACK_EMAIL || "will@vibelang.sh"
  const businessUrl = env.SITE_BUSINESS_URL || "https://vibelang.sh/business"
  const tier = url.pathname === "/book/consulting"
    ? "Consulting"
    : url.pathname === "/book/fde"
      ? "Forward Deployed Engineering"
      : (url.searchParams.get("tier") || "Consulting / FDE")
  const subject = encodeURIComponent(`VibeLang Scoping Call (${tier})`)
  const body = encodeURIComponent(
    [
      "Hi Will,",
      "",
      `Interest: ${tier}`,
      "Team size: ",
      "Current TypeScript / Effect stack: ",
      "Domain / ontology / workflow goal: ",
      "",
    ].join("\n"),
  )
  const mailto = `mailto:${email}?subject=${subject}&body=${body}`
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Book a VibeLang Scoping Call</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 640px; margin: 4rem auto; padding: 0 1.25rem; line-height: 1.6; color: #111827; }
    a.cta { display: inline-block; background: #111827; color: #ffffff; text-decoration: none; padding: 0.75rem 1.25rem; border-radius: 8px; font-weight: 600; margin-top: 0.5rem; }
    .meta { color: #4b5563; font-size: 0.95rem; }
    ul { padding-left: 1.25rem; }
  </style>
</head>
<body>
  <h1>Book a VibeLang technical scoping call</h1>
  <p class="meta">Direct founder scheduling is being connected. In the meantime, send a 3-line note directly to <strong>${escapeHtml(email)}</strong> and we will reply with calendar slots the same day:</p>
  <ul>
    <li><strong>Team size</strong> and engineering org context</li>
    <li><strong>Current stack</strong> (TypeScript, runtime, bundler, Effect usage, coding-agent workflow)</li>
    <li><strong>Target goal</strong> (business ontology DSL, compiler invariants, or durable workflow pipeline)</li>
  </ul>
  <p><a class="cta" href="${escapeHtml(mailto)}">Email ${escapeHtml(email)}</a></p>
  <p class="meta"><a href="${escapeHtml(businessUrl)}">&larr; Back to VibeLang Business Enquiries</a></p>
</body>
</html>`
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}

const DELIVERY_TTL_SECONDS = 7 * 24 * 60 * 60

// The sinks to send one booking to. Attio keys people by email, so a booking
// without one is skipped, not delivered.
function planDeliveries(env, booking, text, fetchImpl, key) {
  const tasks = []
  const skipped = []
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    tasks.push(["telegram", () => sendTelegram(env, text, fetchImpl)])
  }
  if (env.SLACK_WEBHOOK_URL) {
    tasks.push(["slack", () => sendSlack(env, booking, text, fetchImpl)])
  }
  if (env.LINEAR_API_KEY && env.LINEAR_TEAM_ID) {
    tasks.push(["linear", () => sendLinear(env, booking, text, fetchImpl, linearIssueId(key))])
  }
  if (env.ATTIO_API_KEY) {
    if (booking.email) tasks.push(["attio", () => sendAttio(env, booking, fetchImpl)])
    else skipped.push("attio")
  }
  return { tasks, skipped }
}

async function deliveryKey(rawBody) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawBody))
  return `delivered:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`
}

// Sinks each webhook body has reached, kept in this isolate. It deduplicates a
// retry that lands on the same isolate even when no KV namespace is bound.
const localDeliveries = new Map()
const LOCAL_DELIVERIES_MAX = 2000

// Delivery attempts in progress, by delivery key (see serializeDelivery).
const inFlight = new Map()

function localLedger(key) {
  const now = Date.now()
  let ledger = localDeliveries.get(key)
  if (ledger && ledger.expires <= now) ledger = undefined
  if (!ledger) {
    ledger = { names: new Set(), expires: now + DELIVERY_TTL_SECONDS * 1000 }
    if (localDeliveries.size >= LOCAL_DELIVERIES_MAX) localDeliveries.delete(localDeliveries.keys().next().value)
    localDeliveries.set(key, ledger)
  }
  return ledger
}

// Sinks that an earlier attempt at the same webhook body already reached: the
// ones this isolate recorded, plus the ones in the INTAKE_DELIVERIES KV
// namespace when it is bound, which other isolates also see.
async function readDelivered(env, key, tasks) {
  const ledger = localLedger(key)
  if (env.INTAKE_DELIVERIES) {
    try {
      // Read the old combined record until its TTL expires.
      const stored = JSON.parse((await env.INTAKE_DELIVERIES.get(key)) ?? "[]")
      if (Array.isArray(stored)) for (const name of stored) if (typeof name === "string") ledger.names.add(name)
    } catch {
      // An unreadable record costs a duplicate, never a booking.
    }
    await Promise.all(tasks.map(async ([name]) => {
      if (ledger.names.has(name)) return
      try {
        if (await env.INTAKE_DELIVERIES.get(key + ":" + name) === "1") ledger.names.add(name)
      } catch {
        // Failure to read one marker must not discard the others.
      }
    }))
  }
  return ledger.names
}

// Each successful sink writes its own marker. Concurrent isolates can record
// complementary successes without overwriting one another's delivery history.
async function recordDelivered(env, key, name) {
  localLedger(key).names.add(name)
  if (!env.INTAKE_DELIVERIES) return
  try {
    await env.INTAKE_DELIVERIES.put(key + ":" + name, "1", { expirationTtl: DELIVERY_TTL_SECONDS })
  } catch {
    // Deduplication across isolates is best effort.
  }
}

// Runs one delivery attempt at a time per webhook body within this isolate.
// An overlapping delivery of the same event waits for the earlier attempt and
// then sends only what that attempt left undone.
//
// This lock does not span isolates, and KV cannot lock. Across isolates the
// sinks that hold records are protected by their own keys: Linear by the
// issue id derived from the body (linearIssueId), Attio by its email upsert.
// Telegram's sendMessage and Slack's incoming webhooks accept no idempotency
// key, so two isolates that receive one booking at the same moment can each
// post the notification once. Closing that needs a Durable Object per booking.
async function serializeDelivery(key, run) {
  const previous = inFlight.get(key) ?? Promise.resolve()
  const current = previous.then(run)
  const tail = current.catch(() => {})
  inFlight.set(key, tail)
  try {
    return await current
  } finally {
    if (inFlight.get(key) === tail) inFlight.delete(key)
  }
}

// Sends the booking to every configured sink. The webhook is acknowledged
// (200) only when no sink failed; any failure answers 502 so the sender
// retries, and the retry skips the sinks recorded as already delivered.
async function deliverBooking(env, booking, text, rawBody, fetchImpl) {
  const key = await deliveryKey(rawBody)
  const { tasks, skipped } = planDeliveries(env, booking, text, fetchImpl, key)
  return serializeDelivery(key, async () => {
    const already = new Set(await readDelivered(env, key, tasks))
    const failedNames = new Set()
    await Promise.all(
      tasks
        .filter(([name]) => !already.has(name))
        .map(async ([name, send]) => {
          try {
            await send()
          } catch {
            failedNames.add(name)
            return
          }
          await recordDelivered(env, key, name)
        }),
    )
    const names = tasks.map(([name]) => name)
    const delivered = names.filter((name) => !failedNames.has(name))
    const failed = names.filter((name) => failedNames.has(name))
    const body = { ok: failed.length === 0, event: booking.event, delivered, failed, skipped }
    if (failed.length > 0) return json({ ...body, retryable: true }, 502)
    return json(body)
  })
}

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  const url = new URL(request.url)

  if (request.method === "GET" && url.pathname === "/health") {
    return json({
      ok: true,
      bookingConfigured: Boolean(buildBookingTarget(env, url)),
      sinks: {
        telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
        slack: Boolean(env.SLACK_WEBHOOK_URL),
        linear: Boolean(env.LINEAR_API_KEY && env.LINEAR_TEAM_ID),
        attio: Boolean(env.ATTIO_API_KEY),
      },
      deduplicatesRetries: Boolean(env.INTAKE_DELIVERIES),
    })
  }

  if (
    request.method === "GET" &&
    (url.pathname === "/" ||
      url.pathname === "/book" ||
      url.pathname === "/book/consulting" ||
      url.pathname === "/book/fde")
  ) {
    const target = buildBookingTarget(env, url)
    if (target) {
      return new Response(null, {
        status: 302,
        headers: {
          location: target,
          "cache-control": "no-store",
        },
      })
    }
    return fallbackBookingPage(env, url)
  }

  if (request.method === "POST" && url.pathname === "/webhooks/cal") {
    if (!env.CAL_WEBHOOK_SECRET) {
      return json({ ok: false, error: "webhook secret not configured" }, 503)
    }
    const rawBody = await request.text()
    const signature = request.headers.get("x-cal-signature-256")
    const valid = await verifyCalSignature(env.CAL_WEBHOOK_SECRET, rawBody, signature)
    if (!valid) {
      return json({ ok: false, error: "invalid signature" }, 401)
    }

    let body
    try {
      body = JSON.parse(rawBody)
    } catch {
      return json({ ok: false, error: "invalid json" }, 400)
    }

    if (body?.triggerEvent === "PING") {
      return json({ ok: true, event: "PING" })
    }
    if (!HANDLED_EVENTS.has(body?.triggerEvent)) {
      return json({ ok: true, event: String(body?.triggerEvent ?? "UNKNOWN"), ignored: true })
    }

    const booking = extractBooking(body)
    const text = formatBookingText(booking)

    return deliverBooking(env, booking, text, rawBody, fetchImpl)
  }

  return json({ ok: false, error: "not found" }, 404)
}

export default {
  fetch(request, env) {
    return handleRequest(request, env, fetch)
  },
}
