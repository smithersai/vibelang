#!/usr/bin/env node
// Configure vibelang-intake Cloudflare Worker bindings/secrets and vibelang.sh email verification DNS.
// Usage:
//   CLOUDFLARE_API_TOKEN=... node docs/intake/configure.mjs \
//     [--cal-url https://cal.com/<handle>/<slug>] \
//     [--google-verify google-site-verification=...] \
//     [--slack-webhook https://hooks.slack.com/...] \
//     [--linear-team <team-id>] \
//     [--linear-label <label-id>] \
//     [--attio-key <key>]

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "dd3525a4132493566aeb38de533c8827"
const ZONE_ID = process.env.CLOUDFLARE_ZONE_ID || "95eedd57323f05505dc5cc55bc0b77e5"
const SCRIPT_NAME = "vibelang-intake"

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`)
    const key = arg.slice(2)
    const val = argv[++i]
    if (!val || val.startsWith("--")) throw new Error(`Missing value for --${key}`)
    opts[key] = val
  }
  return opts
}

async function cf(token, method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok || !data.success) {
    throw new Error(`Cloudflare ${method} ${path} failed (${res.status}): ${JSON.stringify(data.errors)}`)
  }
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
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN is required")
  const opts = parseArgs(process.argv.slice(2))
  if (Object.keys(opts).length === 0) {
    console.log("Pass at least one of: --cal-url, --google-verify, --slack-webhook, --linear-team, --linear-label, --attio-key")
    process.exit(2)
  }

  if (opts["cal-url"]) {
    const parsed = new URL(opts["cal-url"])
    if (parsed.protocol !== "https:") throw new Error("--cal-url must be an https:// URL")
    await putSecret(token, "CAL_BOOKING_URL", parsed.toString())
  }

  if (opts["google-verify"]) {
    const value = opts["google-verify"].trim()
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
    await putSecret(token, "SLACK_WEBHOOK_URL", opts["slack-webhook"].trim())
  }

  if (opts["linear-team"]) {
    const linearKey = opts["linear-key"] || process.env.LINEAR_API_KEY
    if (!linearKey) throw new Error("Set LINEAR_API_KEY env var or pass --linear-key when configuring --linear-team")
    await putSecret(token, "LINEAR_API_KEY", linearKey.trim())
    await putSecret(token, "LINEAR_TEAM_ID", opts["linear-team"].trim())
  }

  if (opts["linear-label"]) {
    await putSecret(token, "LINEAR_LABEL_ID", opts["linear-label"].trim())
  }

  if (opts["attio-key"]) {
    await putSecret(token, "ATTIO_API_KEY", opts["attio-key"].trim())
  }

  const health = await fetch("https://intake.vibelang.sh/health")
  console.log("Live health:", health.status, await health.text())
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})
