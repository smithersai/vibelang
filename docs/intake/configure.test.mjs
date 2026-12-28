import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"

// Exercise the real CLI and its exit status without inheriting credentials or calling live APIs.
const cli = new URL("./configure.mjs", import.meta.url)
const runner = `
  const replies = JSON.parse(process.env.REPLIES)
  globalThis.fetch = async (url, options) => {
    const target = url === "https://intake.vibelang.sh/health" ? "health" : "cloudflare"
    console.log("fetch", target, options?.method ?? "GET")
    const reply = replies[target]
    if (reply.error) throw new Error(reply.error)
    return new Response(reply.text ?? JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }
  await import(process.argv[1])
`

function configure({
  args = ["--attio-key", "private-value"],
  cloudflare = { body: { success: true } },
  health = { body: { ok: true } },
} = {}) {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", runner, "--", cli.href, ...args], {
    encoding: "utf8",
    env: { CLOUDFLARE_API_TOKEN: "private-token", REPLIES: JSON.stringify({ cloudflare, health }) },
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  return result
}

for (const [name, health] of Object.entries({
  "HTTP error": { status: 503, body: { ok: true, detail: "private-response" } },
  "invalid JSON": { text: "private-response" },
  "unhealthy worker": { body: { ok: false, detail: "private-response" } },
  "missing ok": { body: { detail: "private-response" } },
  "non-boolean ok": { body: { ok: "true", detail: "private-response" } },
  "network failure": { error: "private-network-error" },
})) {
  test(`health check fails safely on ${name}`, () => {
    const { status, stdout, stderr } = configure({ health })
    assert.equal(status, 1)
    assert.match(stdout, /fetch health GET/)
    assert.match(stderr, /health/i)
    if (health.status) assert.match(stderr, /503/)
    assert.doesNotMatch(stdout + stderr, /private-/)
  })
}

for (const [name, cloudflare] of Object.entries({
  "HTTP error": { status: 403, body: { errors: ["private-detail"] } },
  "API rejection": { body: { success: false, errors: ["private-detail"] } },
  "non-boolean success": { body: { success: "false" } },
  "invalid JSON": { text: "private-detail" },
  "network failure": { error: "private-detail" },
})) {
  test(`Cloudflare ${name} stops configuration without printing details`, () => {
    const { status, stdout, stderr } = configure({ cloudflare })
    assert.equal(status, 1)
    assert.match(stderr, /Cloudflare/)
    if (cloudflare.status) assert.match(stderr, /403/)
    assert.doesNotMatch(stdout + stderr, /private-|fetch health|Updated Worker/)
  })
}

for (const [name, args] of Object.entries({
  positional: ["private-value"],
  unknown: ["--private-flag", "private-value"],
  incomplete: ["--private-flag"],
  "missing value": ["--attio-key"],
  duplicate: ["--attio-key", "private-value", "--attio-key", "private-second"],
  blank: ["--attio-key", "   "],
  "invalid URL": ["--cal-url", "private-value"],
  "insecure URL": ["--slack-webhook", "http://example.org/private-value"],
  "missing Linear key": ["--cal-url", "https://example.org/private-value", "--linear-team", "private-team"],
  "unused Linear key": ["--linear-key", "private-value"],
})) {
  test(`rejects ${name} input before sending requests without echoing arguments`, () => {
    const { status, stdout, stderr } = configure({ args })
    assert.ok(status > 0)
    assert.ok(stderr.trim())
    assert.doesNotMatch(stdout + stderr, /private-|fetch /)
  })
}

test("healthy output includes only known boolean readiness fields", () => {
  const body = {
    ok: true,
    bookingConfigured: false,
    sinks: { slack: true, attio: false, telegram: "private-detail", extra: true },
    deduplicatesRetries: true,
    detail: "private-detail",
    extra: false,
  }
  const { status, stdout, stderr } = configure({ health: { body } })
  assert.equal(status, 0)
  assert.equal(stderr, "")
  assert.match(stdout, /fetch cloudflare PUT[\s\S]*fetch health GET/)
  assert.doesNotMatch(stdout, /private-/)
  assert.deepEqual(JSON.parse(stdout.match(/Live health: 200 (.+)/)[1]), {
    ok: true,
    bookingConfigured: false,
    sinks: { slack: true, attio: false },
    deduplicatesRetries: true,
  })
})

test("healthy older deployments may omit deduplicatesRetries", () => {
  const { status, stdout, stderr } = configure()
  assert.equal(status, 0)
  assert.equal(stderr, "")
  assert.match(stdout, /Live health: 200 {"ok":true}/)
})

test("an unexpected DNS result is never printed", () => {
  const { status, stdout, stderr } = configure({
    args: ["--google-verify", "google-site-verification=private-value"],
    cloudflare: { body: { success: true, result: "private-response" } },
  })
  assert.equal(status, 1)
  assert.match(stdout, /fetch cloudflare GET/)
  assert.doesNotMatch(stdout + stderr, /private-|fetch health|TypeError/)
})

test("successful multi-option configuration checks health after all writes", () => {
  const { status, stdout, stderr } = configure({
    args: [
      "--cal-url", "https://example.org/private-booking",
      "--slack-webhook", "https://example.org/private-slack",
      "--linear-team", "private-team",
      "--linear-key", "private-key",
    ],
  })
  assert.equal(status, 0)
  assert.equal(stderr, "")
  assert.deepEqual(stdout.match(/^fetch .+$/gm), [...Array(4).fill("fetch cloudflare PUT"), "fetch health GET"])
  assert.doesNotMatch(stdout, /private-/)
})
