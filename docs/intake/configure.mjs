#!/usr/bin/env node
// Configure vibelang-intake Cloudflare Worker bindings/secrets and vibelang.sh email verification DNS.
// Usage:
//   CLOUDFLARE_API_TOKEN=... node docs/intake/configure.mjs \
//     [--cal-url https://cal.com/<handle>/<slug>] \
//     [--google-verify google-site-verification=...] \
//     [--slack-webhook https://hooks.slack.com/...] \
//     [--linear-team <team-id> [--linear-key <key>]] \
//     [--linear-label <label-id>] \
//     [--attio-key <key>]

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "dd3525a4132493566aeb38de533c8827"
const ZONE_ID = process.env.CLOUDFLARE_ZONE_ID || "95eedd57323f05505dc5cc55bc0b77e5"
const SCRIPT_NAME = "vibelang-intake"

// Only these locally constructed errors may be printed. Provider errors can contain credentials.
class CliError extends Error {}

const OPTIONS = new Set([
  "cal-url", "google-verify", "slack-webhook", "linear-team", "linear-key", "linear-label", "attio-key",
])

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i += 2) {
    const arg = argv[i]
    const key = arg.slice(2)
    if (!arg.startsWith("--") || !OPTIONS.has(key)) throw new CliError("Unexpected argument")
    if (Object.hasOwn(opts, key)) throw new CliError(`Duplicate option --${key}`)
    const val = argv[i + 1]?.trim()
    if (!val || val.startsWith("--")) throw new CliError(`Missing value for --${key}`)
    opts[key] = val
  }

  for (const key of ["cal-url", "slack-webhook"]) {
    if (!opts[key]) continue
    if (!URL.canParse(opts[key]) || new URL(opts[key]).protocol !== "https:") {
      throw new CliError(`--${key} must be an https:// URL`)
    }
  }
  if (opts["linear-key"] && !opts["linear-team"]) throw new CliError("--linear-key requires --linear-team")
  if (opts["linear-team"]) {
    opts["linear-key"] ||= process.env.LINEAR_API_KEY?.trim()
    if (!opts["linear-key"]) throw new CliError("Set LINEAR_API_KEY or pass --linear-key when configuring --linear-team")
  }
  return opts
}

async function requestJson(label, url, options) {
  let res
  try {
    res = await fetch(url, { ...options, redirect: "manual" })
  } catch {
    throw new CliError(`${label} request failed`)
  }
  if (!res.ok) throw new CliError(`${label} failed (HTTP ${res.status})`)
  try {
    return { status: res.status, data: await res.json() }
  } catch {
    throw new CliError(`${label} returned invalid JSON (HTTP ${res.status})`)
  }
}

async function checkHealth() {
  const { status, data } = await requestJson("Live health", "https://intake.vibelang.sh/health")
  if (data?.ok !== true) throw new CliError(`Live health check failed (HTTP ${status})`)

  const summary = { ok: true }
  for (const key of ["bookingConfigured", "deduplicatesRetries"]) {
    if (typeof data[key] === "boolean") summary[key] = data[key]
  }
  if (data.sinks) {
    summary.sinks = {}
    for (const key of ["telegram", "slack", "linear", "attio"]) {
      if (typeof data.sinks[key] === "boolean") summary.sinks[key] = data.sinks[key]
    }
  }
  console.log("Live health:", status, JSON.stringify(summary))
}

async function cf(token, method, path, body) {
  const { status, data } = await requestJson(`Cloudflare ${method}`, `https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (data?.success !== true) throw new CliError(`Cloudflare ${method} failed (HTTP ${status})`)
  return data.result
}

async function putSecret(token, name, text) {
  await cf(token, "PUT", `/accounts/${ACCOUNT_ID}/workers/scripts/${SCRIPT_NAME}/secrets`, {
    name,
    text,
    type: "secret_text",
  })
  console.log(`Updated Worker secret: ${name}`)
}

async function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim()
  if (!token) throw new CliError("CLOUDFLARE_API_TOKEN is required")
  const opts = parseArgs(process.argv.slice(2))
  if (Object.keys(opts).length === 0) {
    console.log("Pass at least one of: --cal-url, --google-verify, --slack-webhook, --linear-team, --linear-label, --attio-key")
    process.exit(2)
  }

  if (opts["cal-url"]) {
    await putSecret(token, "CAL_BOOKING_URL", new URL(opts["cal-url"]).toString())
  }

  if (opts["google-verify"]) {
    const value = opts["google-verify"]
    const content = value.startsWith('"') ? value : `"${value}"`
    const existing = await cf(token, "GET", `/zones/${ZONE_ID}/dns_records?type=TXT&name=vibelang.sh&per_page=100`)
    if (existing.some((r) => r.content.replaceAll('"', "") === value.replaceAll('"', ""))) {
      console.log("Google Workspace TXT verification record already exists on vibelang.sh")
    } else {
      await cf(token, "POST", `/zones/${ZONE_ID}/dns_records`, {
        type: "TXT",
        name: "vibelang.sh",
        content,
        ttl: 300,
        comment: "Google Workspace domain alias verification for vibelang.sh",
      })
      console.log("Created Google Workspace TXT verification record on vibelang.sh")
    }
  }

  if (opts["slack-webhook"]) {
    await putSecret(token, "SLACK_WEBHOOK_URL", opts["slack-webhook"])
  }

  if (opts["linear-team"]) {
    await putSecret(token, "LINEAR_API_KEY", opts["linear-key"])
    await putSecret(token, "LINEAR_TEAM_ID", opts["linear-team"])
  }

  if (opts["linear-label"]) {
    await putSecret(token, "LINEAR_LABEL_ID", opts["linear-label"])
  }

  if (opts["attio-key"]) {
    await putSecret(token, "ATTIO_API_KEY", opts["attio-key"])
  }

  await checkHealth()
}

main().catch((err) => {
  console.error(err instanceof CliError ? err.message : "Intake configuration failed")
  process.exit(1)
})
