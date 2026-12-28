import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { extractBooking, formatBookingText, handleRequest, signCalPayload } from "./index.js"

const config = JSON.parse(
  readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8").replace(/^\/\/.*$/gm, ""),
)

test("wrangler config routes intake.vibelang.sh on custom domain with workers_dev disabled", () => {
  assert.equal(config.name, "vibelang-intake")
  assert.equal(config.workers_dev, false)
  assert.ok(config.routes.some((r) => r.pattern === "intake.vibelang.sh" && r.custom_domain === true))
  assert.equal(config.vars.FALLBACK_EMAIL, "will@vibelang.sh")
})

test("GET /health reports booking and sink readiness without leaking secrets", async () => {
  const res = await handleRequest(new Request("https://intake.vibelang.sh/health"), {
    CAL_BOOKING_URL: "https://cal.com/example/vibelang",
    TELEGRAM_BOT_TOKEN: "secret-tg",
    TELEGRAM_CHAT_ID: "12345",
    SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
  })
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.ok(!text.includes("secret-tg"))
  assert.ok(!text.includes("hooks.slack.com"))
  const body = JSON.parse(text)
  assert.deepEqual(body, {
    ok: true,
    bookingConfigured: true,
    sinks: { telegram: true, slack: true, linear: false, attio: false },
    deduplicatesRetries: false,
  })
})

test("GET /book redirects to CAL_BOOKING_URL with safe query params and tier engagement prefill", async () => {
  const env = { CAL_BOOKING_URL: "https://cal.com/example/vibelang" }

  const consulting = await handleRequest(
    new Request("https://intake.vibelang.sh/book/consulting?utm_source=docs&evil=drop"),
    env,
  )
  assert.equal(consulting.status, 302)
  assert.equal(
    consulting.headers.get("location"),
    "https://cal.com/example/vibelang?utm_source=docs&engagement=consulting",
  )

  const fde = await handleRequest(
    new Request("https://intake.vibelang.sh/book/fde?name=Ada"),
    env,
  )
  assert.equal(fde.status, 302)
  assert.equal(
    fde.headers.get("location"),
    "https://cal.com/example/vibelang?name=Ada&engagement=fde",
  )
})

test("GET /book serves branded mailto fallback page when CAL_BOOKING_URL is not configured yet", async () => {
  const res = await handleRequest(new Request("https://intake.vibelang.sh/book/fde"), {
    FALLBACK_EMAIL: "will@vibelang.sh",
    SITE_BUSINESS_URL: "https://vibelang.sh/business",
  })
  assert.equal(res.status, 200)
  const html = await res.text()
  assert.ok(html.includes("mailto:will@vibelang.sh"))
  assert.ok(html.includes("Forward%20Deployed%20Engineering"))
})

test("POST /webhooks/cal enforces configured secret and valid HMAC-SHA256 signature", async () => {
  const payload = JSON.stringify({ triggerEvent: "PING" })

  const unconfigured = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", { method: "POST", body: payload }),
    {},
  )
  assert.equal(unconfigured.status, 503)

  const missingSig = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", { method: "POST", body: payload }),
    { CAL_WEBHOOK_SECRET: "top-secret" },
  )
  assert.equal(missingSig.status, 401)

  const wrongSig = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": "0".repeat(64) },
      body: payload,
    }),
    { CAL_WEBHOOK_SECRET: "top-secret" },
  )
  assert.equal(wrongSig.status, 401)

  const validSig = await signCalPayload("top-secret", payload)
  const tampered = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": validSig },
      body: JSON.stringify({ triggerEvent: "BOOKING_CREATED" }),
    }),
    { CAL_WEBHOOK_SECRET: "top-secret" },
  )
  assert.equal(tampered.status, 401)

  const pingOk = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": validSig },
      body: payload,
    }),
    { CAL_WEBHOOK_SECRET: "top-secret" },
  )
  assert.equal(pingOk.status, 200)
  assert.deepEqual(await pingOk.json(), { ok: true, event: "PING" })
})

test("POST /webhooks/cal extracts custom intake answers and fans out to Telegram, Slack, Linear, and Attio", async () => {
  const secret = "webhook-secret-123"
  const rawBody = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    payload: {
      uid: "cal_uid_42",
      title: "VibeLang Technical Scoping (30 min)",
      startTime: "2026-12-01T18:00:00Z",
      endTime: "2026-12-01T18:30:00Z",
      attendees: [{ name: "Grace Hopper", email: "grace@example.com", timeZone: "America/New_York" }],
      metadata: { videoCallUrl: "https://meet.google.com/abc-defg-hij" },
      responses: {
        name: { label: "Your name", value: "Grace Hopper" },
        email: { label: "Email Address", value: "grace@example.com" },
        team_size: { label: "Engineering team size", value: "25-100" },
        stack: { label: "Current stack", value: "TypeScript + Bun + Effect 4" },
        goal: { label: "Goal", value: "Forward deployed engineering for billing ontology DSL" },
      },
    },
  })

  const booking = extractBooking(JSON.parse(rawBody))
  const summary = formatBookingText(booking)
  assert.ok(summary.includes("Grace Hopper <grace@example.com>"))
  assert.ok(summary.includes("Engineering team size: 25-100"))
  assert.ok(summary.includes("Current stack: TypeScript + Bun + Effect 4"))

  const calls = []
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) })
    if (url.includes("api.linear.app")) {
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id: "1" } } } }), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  const sig = await signCalPayload(secret, rawBody)
  const res = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": sig },
      body: rawBody,
    }),
    {
      CAL_WEBHOOK_SECRET: secret,
      TELEGRAM_BOT_TOKEN: "tg-token",
      TELEGRAM_CHAT_ID: "999",
      SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
      LINEAR_API_KEY: "lin-key",
      LINEAR_TEAM_ID: "team-1",
      ATTIO_API_KEY: "attio-key",
    },
    mockFetch,
  )

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    event: "BOOKING_CREATED",
    delivered: ["telegram", "slack", "linear", "attio"],
    failed: [],
    skipped: [],
  })
  assert.equal(calls.length, 4)
  assert.equal(calls[0].body.chat_id, "999")
  assert.ok(calls[0].body.text.includes("billing ontology DSL"))
  assert.ok(calls[2].body.variables.input.title.includes("Grace Hopper"))
  assert.equal(calls[3].body.data.values.email_addresses[0].email_address, "grace@example.com")
})

function calRequest(rawBody, sig) {
  return new Request("https://intake.vibelang.sh/webhooks/cal", {
    method: "POST",
    headers: { "x-cal-signature-256": sig },
    body: rawBody,
  })
}

function memoryKV() {
  const store = new Map()
  return {
    store,
    get: async (key) => store.get(key) ?? null,
    put: async (key, value) => void store.set(key, value),
  }
}

test("POST /webhooks/cal answers 502 when any sink fails, and a retry sends only what is missing", async () => {
  const secret = "webhook-secret-123"
  const rawBody = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    payload: { uid: "cal_uid_7", title: "Scoping", attendees: [{ name: "Ada Lovelace", email: "ada@example.com" }] },
  })
  const sig = await signCalPayload(secret, rawBody)
  const env = {
    CAL_WEBHOOK_SECRET: secret,
    SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
    LINEAR_API_KEY: "lin-key",
    LINEAR_TEAM_ID: "team-1",
    INTAKE_DELIVERIES: memoryKV(),
  }
  const calls = []
  let linearStatus = 503
  const mockFetch = async (url) => {
    calls.push(url.includes("slack") ? "slack" : "linear")
    if (url.includes("api.linear.app")) {
      return new Response(JSON.stringify({ data: { issueCreate: { success: true } } }), { status: linearStatus })
    }
    return new Response("ok", { status: 200 })
  }

  const partial = await handleRequest(calRequest(rawBody, sig), env, mockFetch)
  assert.equal(partial.status, 502)
  assert.deepEqual(await partial.json(), {
    ok: false,
    event: "BOOKING_CREATED",
    delivered: ["slack"],
    failed: ["linear"],
    skipped: [],
    retryable: true,
  })

  linearStatus = 200
  calls.length = 0
  const retry = await handleRequest(calRequest(rawBody, sig), env, mockFetch)
  assert.equal(retry.status, 200)
  assert.deepEqual(await retry.json(), {
    ok: true,
    event: "BOOKING_CREATED",
    delivered: ["slack", "linear"],
    failed: [],
    skipped: [],
  })
  assert.deepEqual(calls, ["linear"], "Slack already has the booking and must not get it twice")

  calls.length = 0
  const again = await handleRequest(calRequest(rawBody, sig), env, mockFetch)
  assert.equal(again.status, 200)
  assert.deepEqual(calls, [], "a redelivered webhook that fully succeeded sends nothing")
})

test("POST /webhooks/cal reports Attio as skipped, not delivered, when the booking has no email", async () => {
  const secret = "webhook-secret-123"
  const rawBody = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    payload: { uid: "cal_uid_8", title: "Scoping", attendees: [{ name: "No Email" }] },
  })
  const sig = await signCalPayload(secret, rawBody)
  assert.equal(extractBooking(JSON.parse(rawBody)).email, "")
  const calls = []
  const env = { CAL_WEBHOOK_SECRET: secret, SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X", ATTIO_API_KEY: "attio-key" }

  const slackDown = await handleRequest(calRequest(rawBody, sig), env, async (url) => {
    calls.push(url)
    return new Response("err", { status: 500 })
  })
  assert.equal(slackDown.status, 502, "a skipped Attio must not mask that every real delivery failed")
  assert.deepEqual(await slackDown.json(), {
    ok: false,
    event: "BOOKING_CREATED",
    delivered: [],
    failed: ["slack"],
    skipped: ["attio"],
    retryable: true,
  })
  assert.ok(calls.every((url) => !url.includes("attio")))

  const slackUp = await handleRequest(calRequest(rawBody, sig), env, async () => new Response("ok", { status: 200 }))
  assert.equal(slackUp.status, 200)
  assert.deepEqual(await slackUp.json(), {
    ok: true,
    event: "BOOKING_CREATED",
    delivered: ["slack"],
    failed: [],
    skipped: ["attio"],
  })
})

test("POST /webhooks/cal returns 502 for a partial and for a total sink failure", async () => {
  const secret = "webhook-secret-123"
  const rawBody = JSON.stringify({
    triggerEvent: "BOOKING_CANCELLED",
    payload: {
      uid: "cal_uid_99",
      title: "Scoping",
      cancellationReason: "Rescheduling for next week",
      attendees: [{ name: "Ada Lovelace", email: "ada@example.com" }],
    },
  })
  const sig = await signCalPayload(secret, rawBody)

  const partial = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": sig },
      body: rawBody,
    }),
    {
      CAL_WEBHOOK_SECRET: secret,
      TELEGRAM_BOT_TOKEN: "tg-token",
      TELEGRAM_CHAT_ID: "999",
      SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
    },
    async (url) => new Response("err", { status: url.includes("slack") ? 500 : 200 }),
  )
  assert.equal(partial.status, 502)
  assert.deepEqual(await partial.json(), {
    ok: false,
    event: "BOOKING_CANCELLED",
    delivered: ["telegram"],
    failed: ["slack"],
    skipped: [],
    retryable: true,
  })

  const allFailed = await handleRequest(
    new Request("https://intake.vibelang.sh/webhooks/cal", {
      method: "POST",
      headers: { "x-cal-signature-256": sig },
      body: rawBody,
    }),
    {
      CAL_WEBHOOK_SECRET: secret,
      SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
    },
    async () => new Response("err", { status: 500 }),
  )
  assert.equal(allFailed.status, 502)
})

function twoSinkEnv(secret, extra = {}) {
  return {
    CAL_WEBHOOK_SECRET: secret,
    SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
    LINEAR_API_KEY: "lin-key",
    LINEAR_TEAM_ID: "team-1",
    ...extra,
  }
}

async function signedBooking(secret, uid) {
  const rawBody = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    payload: { uid, title: "Scoping", attendees: [{ name: "Ada Lovelace", email: "ada@example.com" }] },
  })
  return { rawBody, sig: await signCalPayload(secret, rawBody) }
}

test("overlapping deliveries of one signed booking reach each sink once", async () => {
  const secret = "webhook-secret-123"
  const { rawBody, sig } = await signedBooking(secret, "cal_uid_overlap")
  const env = twoSinkEnv(secret, { INTAKE_DELIVERIES: memoryKV() })
  const calls = []
  let releaseLinear
  const linearGate = new Promise((resolve) => (releaseLinear = resolve))
  const mockFetch = async (url) => {
    const sink = url.includes("slack") ? "slack" : "linear"
    calls.push(sink)
    if (sink === "linear") {
      await linearGate
      return new Response(JSON.stringify({ data: { issueCreate: { success: true } } }), { status: 200 })
    }
    return new Response("ok", { status: 200 })
  }

  // Both requests are in the worker before Linear answers the first. The pause only gives
  // the second request time to reach the sinks if nothing holds it back; a slow host can
  // make this test miss a regression, never fail a correct worker.
  const first = handleRequest(calRequest(rawBody, sig), env, mockFetch)
  const second = handleRequest(calRequest(rawBody, sig), env, mockFetch)
  await new Promise((resolve) => setTimeout(resolve, 20))
  releaseLinear()
  const [a, b] = await Promise.all([first, second])

  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.deepEqual((await b.json()).delivered, ["slack", "linear"])
  assert.deepEqual(calls.sort(), ["linear", "slack"], "the second delivery must wait and then send nothing")
})

test("each sink is recorded as soon as it succeeds, before slower sinks finish", async () => {
  const secret = "webhook-secret-123"
  const { rawBody, sig } = await signedBooking(secret, "cal_uid_persist")
  const kv = memoryKV()
  const env = twoSinkEnv(secret, { INTAKE_DELIVERIES: kv })
  let releaseLinear
  const linearGate = new Promise((resolve) => (releaseLinear = resolve))
  const mockFetch = async (url) => {
    if (url.includes("slack")) return new Response("ok", { status: 200 })
    await linearGate
    return new Response("down", { status: 503 })
  }
  // Linear is still pending when the record of Slack is written.
  const recorded = new Promise((resolve) => {
    const put = kv.put
    kv.put = async (key, value) => {
      await put(key, value)
      resolve()
    }
  })
  const pending = handleRequest(calRequest(rawBody, sig), env, mockFetch)
  await recorded
  assert.equal(kv.store.size, 1)
  assert.match([...kv.store.keys()][0], /:slack$/)
  releaseLinear()
  assert.equal((await pending).status, 502)
})

test("without the KV binding a retry in the same worker still skips sinks that succeeded", async () => {
  const secret = "webhook-secret-123"
  const { rawBody, sig } = await signedBooking(secret, "cal_uid_nokv")
  const env = twoSinkEnv(secret)
  const calls = []
  let linearStatus = 401
  const mockFetch = async (url, init) => {
    // After a failed create the worker asks Linear whether the issue exists; count only the sends.
    const lookup = url.includes("api.linear.app") && !JSON.parse(init.body).query.includes("issueCreate")
    if (!lookup) calls.push(url.includes("slack") ? "slack" : "linear")
    if (url.includes("api.linear.app")) {
      return new Response(JSON.stringify({ data: { issueCreate: { success: true } } }), { status: linearStatus })
    }
    return new Response("ok", { status: 200 })
  }
  assert.equal((await handleRequest(calRequest(rawBody, sig), env, mockFetch)).status, 502)
  assert.equal((await handleRequest(calRequest(rawBody, sig), env, mockFetch)).status, 502)
  assert.deepEqual(calls, ["slack", "linear", "linear"], "Slack must not be posted again while Linear keeps failing")
  linearStatus = 200
  const done = await handleRequest(calRequest(rawBody, sig), env, mockFetch)
  assert.equal(done.status, 200)
  assert.deepEqual((await done.json()).delivered, ["slack", "linear"])
})

// A stand-in for Linear's GraphQL endpoint that keeps issues by id, as the
// real one does: creating an issue under an id that exists fails, and
// `issue(id:)` finds it. An issueCreate without an id gets a fresh one.
function fakeLinear() {
  const issues = new Map()
  let generated = 0
  let entered = 0
  let onEnter = () => {}
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const bothEntered = new Promise((resolve) => {
    onEnter = () => {
      if (++entered === 2) resolve()
    }
  })
  const respond = async (init) => {
    const { query, variables } = JSON.parse(init.body)
    if (query.includes("issueCreate")) {
      onEnter()
      await gate
      const id = variables.input.id ?? `generated-${++generated}`
      if (issues.has(id)) {
        return new Response(
          JSON.stringify({ errors: [{ message: "Entity already exists", extensions: { type: "invalid input" } }] }),
          { status: 400 },
        )
      }
      issues.set(id, variables.input)
      return new Response(JSON.stringify({ data: { issueCreate: { success: true, issue: { id } } } }), { status: 200 })
    }
    const found = issues.has(variables.id)
    return new Response(
      JSON.stringify(found ? { data: { issue: { id: variables.id } } } : { errors: [{ message: "Entity not found" }] }),
      { status: 200 },
    )
  }
  return { issues, respond, release, bothEntered }
}

test("one booking delivered to two worker isolates at once creates one Linear issue", async () => {
  // Two module instances: each has its own in-memory ledger and in-flight map, like two isolates.
  const isolateA = await import("./index.js?isolate=a")
  const isolateB = await import("./index.js?isolate=b")
  assert.notEqual(isolateA.handleRequest, isolateB.handleRequest)

  const secret = "webhook-secret-123"
  const { rawBody, sig } = await signedBooking(secret, "cal_uid_two_isolates")
  const env = { CAL_WEBHOOK_SECRET: secret, LINEAR_API_KEY: "lin-key", LINEAR_TEAM_ID: "team-1", INTAKE_DELIVERIES: memoryKV() }
  const linear = fakeLinear()
  const mockFetch = async (_url, init) => linear.respond(init)

  // Both isolates read an empty KV record and are inside issueCreate before either gets an answer.
  const results = []
  const observe = (record) => results.push([record.sinks.linear, record.outcome])
  const first = isolateA.handleRequest(calRequest(rawBody, sig), env, mockFetch, observe)
  const second = isolateB.handleRequest(calRequest(rawBody, sig), env, mockFetch, observe)
  await linear.bothEntered
  linear.release()
  const [a, b] = await Promise.all([first, second])

  assert.deepEqual(results.sort(), [["confirmed_existing", "confirmed_existing"], ["sent", "delivered"]])
  assert.equal(linear.issues.size, 1, "the same booking must map to one Linear issue")
  const [id] = [...linear.issues.keys()]
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(a.status, 200)
  assert.equal(b.status, 200, "the isolate that lost the race must report Linear as delivered, not retry forever")
  assert.deepEqual((await b.json()).delivered, ["linear"])
})

test("a different booking gets a different Linear issue id, and a real Linear failure still answers 502", async () => {
  const secret = "webhook-secret-123"
  const env = { CAL_WEBHOOK_SECRET: secret, LINEAR_API_KEY: "lin-key", LINEAR_TEAM_ID: "team-1" }
  const linear = fakeLinear()
  linear.release()
  const mockFetch = async (_url, init) => linear.respond(init)
  for (const uid of ["cal_uid_idem_1", "cal_uid_idem_2"]) {
    const { rawBody, sig } = await signedBooking(secret, uid)
    assert.equal((await handleRequest(calRequest(rawBody, sig), env, mockFetch)).status, 200)
  }
  assert.equal(linear.issues.size, 2)

  // Rejected create and no issue under the id: the booking is not in Linear.
  const { rawBody, sig } = await signedBooking(secret, "cal_uid_idem_3")
  const rejecting = async (_url, init) =>
    JSON.parse(init.body).query.includes("issueCreate")
      ? new Response(JSON.stringify({ errors: [{ message: "Team not found" }] }), { status: 400 })
      : new Response(JSON.stringify({ errors: [{ message: "Entity not found" }] }), { status: 200 })
  assert.equal((await handleRequest(calRequest(rawBody, sig), env, rejecting)).status, 502)
})

test("independent isolates retain complementary deliveries and read legacy records", async () => {
  const kv = memoryKV()
  const { rawBody, sig } = await signedBooking("fixture", "overlapping-successes")
  const env = {
    CAL_WEBHOOK_SECRET: "fixture", INTAKE_DELIVERIES: kv,
    SLACK_WEBHOOK_URL: "https://slack.invalid/", TELEGRAM_BOT_TOKEN: "fixture", TELEGRAM_CHAT_ID: "fixture",
  }
  let entered = 0, release
  const gate = new Promise(resolve => { release = resolve })
  const deliver = async (id, send) => {
    const worker = await import("./index.js?complement=" + id)
    return worker.handleRequest(calRequest(rawBody, sig), env, send)
  }
  const results = await Promise.all(["slack", "telegram"].map(sink => deliver(sink, async url => {
    // All four sends have passed their independent reads before any can finish.
    if (++entered === 4) release()
    await gate
    return new Response("ok", { status: url.includes(sink) ? 200 : 503 })
  })))
  assert.deepEqual(results.map(res => res.status), [502, 502])
  const calls = []
  const send = async url => { calls.push(url); return new Response("ok") }
  assert.equal((await deliver("retry", send)).status, 200)
  assert.deepEqual(calls, [])
  const key = [...kv.store.keys()].find(key => key.endsWith(":slack"))
  kv.store.delete(key)
  kv.store.set(key.slice(0, -6), JSON.stringify(["slack"]))
  assert.equal((await deliver("legacy", send)).status, 200)
  assert.deepEqual(calls, [])
})
