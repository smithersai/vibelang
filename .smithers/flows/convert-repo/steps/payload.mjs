// From the "Convert my repo" issue form to the flow's payload, and the guard every entry point applies.
//
// GitHub renders an issue form as one `### <Label>` section per field, with `_No response_` for an empty one. The
// labels below are the ones in .github/ISSUE_TEMPLATE/convert-my-repo.yml; the flow's payload is exactly the object
// payloadFromIssue returns.

/** The declared host value that lets elizaOS code through the guard: the run is inside a Cloudflare Sandbox. */
export const SANDBOX_HOST = "cloudflare-sandbox"

/** Issue form label -> payload field. */
export const FIELDS = { Repository: "repository", Goal: "goal", Slice: "slice", "Test command": "testCommand" }

const NO_RESPONSE = "_No response_"

/** The `### <Label>` sections of a rendered issue body, label -> text (code fences unwrapped). */
export function issueSections(body) {
  const sections = {}
  let label
  for (const line of String(body).replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^###\s+(.+?)\s*$/.exec(line)
    if (heading) {
      label = heading[1]
      sections[label] = []
    } else if (label !== undefined) sections[label].push(line)
  }
  return Object.fromEntries(Object.entries(sections).map(([key, lines]) => {
    let text = lines.join("\n").trim()
    const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/.exec(text)
    if (fenced) text = fenced[1].trim()
    return [key, text === NO_RESPONSE ? "" : text]
  }))
}

const ELIZA = /eliza/i

/**
 * Why a repository must not be converted on this host, or undefined. Its URL, or any package.json read from it,
 * naming elizaOS, eliza or `@elizaos/` is refused unless the run declares a Cloudflare Sandbox host.
 */
export function refusal({ repository, manifests = [] }, sandbox) {
  if (sandbox === SANDBOX_HOST) return undefined
  const why = (what) => `refused: ${what} names elizaOS; elizaOS code is converted only inside a Cloudflare Sandbox (run there with CONVERT_SANDBOX_HOST=${SANDBOX_HOST})`
  if (ELIZA.test(repository)) return why(repository)
  for (const { path, manifest } of manifests) {
    const names = [manifest?.name, typeof manifest?.repository === "string" ? manifest.repository : manifest?.repository?.url,
      ...["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys(manifest?.[k] ?? {}))]
    const hit = names.find((name) => typeof name === "string" && ELIZA.test(name))
    if (hit) return why(`${path} (${hit})`)
  }
  return undefined
}

/** A repository the flow can read: an https, ssh or file URL, or a scp-like git address. */
export const isRepositoryUrl = (value) => /^(https?|ssh|git|file):\/\/\S+$/.test(value) || /^[\w.-]+@[\w.-]+:\S+$/.test(value)

/**
 * The flow's payload from a rendered issue body, or `{ error }` naming the first missing or invalid field, or the
 * guard's refusal. `options.sandbox` is the declared host (SANDBOX_HOST inside a Cloudflare Sandbox).
 */
export function payloadFromIssue(body, options = {}) {
  const sections = issueSections(body)
  const payload = {}
  for (const [label, field] of Object.entries(FIELDS)) {
    const value = sections[label] ?? ""
    if (!value) return { error: `missing field: ${label}` }
    payload[field] = value
  }
  if (!isRepositoryUrl(payload.repository)) return { error: `Repository is not a repository URL: ${payload.repository}` }
  if (payload.testCommand.includes("\n")) return { error: "Test command is one line" }
  const refused = refusal({ repository: payload.repository }, options.sandbox)
  return refused ? { error: refused } : payload
}
