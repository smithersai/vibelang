import assert from "node:assert/strict"
import { test } from "node:test"
import { handleRequest, signCalPayload } from "./index.js"

const secret = "private-signing-key"
const env = {
  CAL_WEBHOOK_SECRET: secret,
  TELEGRAM_BOT_TOKEN: "private-token",
  TELEGRAM_CHAT_ID: "private-chat",
  SLACK_WEBHOOK_URL: "https://example.com/private-url",
}

async function booking(uid, event = "BOOKING_CREATED") {
  const body = JSON.stringify({
    triggerEvent: event,
    payload: { uid, title: "private-title", attendees: [{ name: "private-name", email: "private@example.com" }] },
  })
  return new Request("https://example.com/webhooks/cal?notes=private", {
    method: "POST",
    headers: { "x-cal-signature-256": await signCalPayload(secret, body), "x-request-id": "private-id" },
    body,
  })
}

async function observe(request, bindings, send) {
  const records = []
  const response = await handleRequest(request, bindings, send, (record) => records.push(record))
  assert.equal(records.length, 1)
  const [record] = records
  assert.equal(record.event, "intake.request")
  assert.equal(record.status, response.status)
  assert.ok(Number.isFinite(record.durationMs) && record.durationMs >= 0)
  assert.match(record.requestId, /^[a-f0-9-]{36}$/)
  assert.equal(response.headers.get("x-request-id"), record.requestId)
  assert.doesNotMatch(JSON.stringify(record), /private|example\.com|telegram\.org|delivered:|signature|https:/i)
  return record
}

test("distinguishes a new send, a retry and an already delivered webhook without logging payloads", async () => {
  let calls = 0
  const send = async (url) => {
    calls++
    return new Response("private-response", { status: url.includes("telegram") ? 200 : 429 })
  }
  const request = () => booking("private-retry")
  const first = await observe(await request(), env, send)
  assert.equal(first.outcome, "delivery_failed")
  assert.equal(first.status, 502)
  assert.equal(first.sinks.telegram, "sent")
  assert.equal(first.sinks.slack, "failed")
  assert.equal(first.failureStatus.slack, 429)
  const retry = await observe(await request(), env, async () => { calls++; return new Response() })
  assert.equal(retry.outcome, "delivered")
  assert.notEqual(first.requestId, retry.requestId)
  assert.deepEqual(retry.sinks, { telegram: "already_delivered", slack: "sent" })
  const replay = await observe(await request(), env, send)
  assert.equal(replay.outcome, "duplicate")
  assert.equal(calls, 3)
})

test("KV degradation and transport failure are visible independently of response status", async () => {
  const fail = async () => { throw new Error("private-storage-error") }
  const bindings = { ...env, INTAKE_DELIVERIES: { get: fail, put: fail } }
  const record = await observe(await booking("private-kv"), bindings, async () => new Response())
  assert.equal(record.status, 200)
  assert.equal(record.kvReadFailed, true)
  assert.equal(record.kvWriteFailed, true)
  const failed = await observe(await booking("private-transport"), env, fail)
  assert.equal(failed.status, 502)
  assert.deepEqual(failed.sinks, { telegram: "failed", slack: "failed" })
  assert.deepEqual(failed.failureStatus, { telegram: null, slack: null })
})

test("no configured sinks and ignored events are distinguishable from delivery", async () => {
  const disabled = { CAL_WEBHOOK_SECRET: secret }
  const empty = await observe(await booking("private-none"), disabled)
  assert.equal(empty.status, 200)
  assert.equal(empty.outcome, "no_sinks")
  const ignored = await observe(await booking("private-none", "private-event"), disabled)
  assert.equal(ignored.outcome, "ignored")
  assert.equal(ignored.route, "webhook")
})

test("fallback, redirect, health, unmatched routes and request failures have bounded outcomes", async () => {
  const get = path => new Request("https://example.com/" + path + "?notes=private")
  assert.equal((await observe(get("book"), {})).outcome, "fallback")
  assert.equal((await observe(get("book"), { CAL_BOOKING_URL: "https://example.com/private" })).outcome, "redirect")
  assert.equal((await observe(get("health"), {})).outcome, "health")
  assert.equal((await observe(get("private"), {})).route, "unmatched")
  const consumed = await booking("private-read")
  await consumed.text()
  const failure = await observe(consumed, env)
  assert.equal(failure.status, 500)
  assert.equal(failure.outcome, "internal_error")
})

test("diagnostic failures do not affect webhook acknowledgement", async () => {
  const response = await handleRequest(await booking("private-logger"), env, async () => new Response(), () => {
    throw new Error("unavailable")
  })
  assert.equal(response.status, 200)
})

test("skipped sinks, invalid signatures and missing configuration are distinct", async () => {
  const body = JSON.stringify({ triggerEvent: "BOOKING_CREATED", payload: { uid: "private-skip" } })
  const request = signature => new Request("https://example.com/webhooks/cal", {
    method: "POST",
    headers: { "x-cal-signature-256": signature },
    body,
  })
  const skipped = await observe(request(await signCalPayload(secret, body)), {
    CAL_WEBHOOK_SECRET: secret, ATTIO_API_KEY: "private-key",
  })
  assert.equal(skipped.outcome, "skipped")
  assert.equal(skipped.sinks.attio, "skipped")
  assert.equal((await observe(request("private-signature"), env)).status, 401)
  assert.equal((await observe(request("private-signature"), {})).status, 503)
})

test("malformed shared ledgers cannot claim healthy deduplication", async () => {
  for (const stored of ["{}", "[123]", "private"]) {
    const partial = await observe(await booking("private-bad-ledger-" + stored), {
      ...env, INTAKE_DELIVERIES: { get: async () => stored, put: async () => {} },
    }, async () => new Response())
    assert.equal(partial.kvReadFailed, true)
    assert.equal(partial.outcome, "delivered")
  }
})
