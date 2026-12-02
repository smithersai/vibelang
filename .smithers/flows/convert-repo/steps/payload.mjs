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
 * Why a test command is refused, or undefined. The command comes from a public issue and runs in the repository's
 * copy, so it must be one plain command line: words, paths, globs and NAME=value settings separated by spaces. Shell
 * syntax (`;`, `|`, `&`, `$`, backquotes, quotes, redirections, subshells, `~`, a backslash or a line break) is
 * refused, so a request cannot chain a second command onto the repository's tests.
 */
export function testCommandProblem(command) {
  const text = String(command ?? "").trim()
  if (!text) return "Test command is empty"
  if (/[\r\n]/.test(text)) return "Test command is one line"
  const bad = text.match(/[^A-Za-z0-9_@%+=:,./*?\[\] -]/)
  if (bad) return `Test command is one plain command line (words, paths and globs); it may not contain ${JSON.stringify(bad[0])}: ${text}`
  return undefined
}

/** The label the issue form applies and the trigger listens for. */
export const LABEL = "convert-request"

/**
 * The flow's payload from the event a trigger starts it with: a GitHub `issues` event (`{ action, issue: { number,
 * body, labels }, label }`), whose issue must carry the convert-request label. Returns `{ error }` like
 * payloadFromIssue.
 */
export function payloadFromEvent(event, options = {}) {
  const issue = event?.issue
  if (!issue || typeof issue !== "object") return { error: "not an issue event: it has no issue" }
  const labels = [event.label, ...(Array.isArray(issue.labels) ? issue.labels : [])].map((l) => (typeof l === "string" ? l : l?.name)).filter(Boolean)
  if (!labels.includes(LABEL)) return { error: `issue ${issue.number === undefined ? "" : `#${issue.number} `}is not labelled ${LABEL}` }
  return payloadFromIssue(typeof issue.body === "string" ? issue.body : "", options)
}

/**
 * The payload of a request that is either the payload itself or an issue event (payloadFromEvent). Throws the
 * error a malformed request, a refused test command or the guard gives.
 */
export function requestPayload(request, options = {}) {
  const payload = request && typeof request === "object" && "issue" in request ? payloadFromEvent(request, options) : request
  if (payload?.error) throw new Error(payload.error)
  for (const field of Object.values(FIELDS)) if (typeof payload?.[field] !== "string" || !payload[field]) throw new Error(`the payload has no ${field}`)
  const problem = testCommandProblem(payload.testCommand)
  if (problem) throw new Error(problem)
  return { repository: payload.repository, goal: payload.goal, slice: payload.slice, testCommand: payload.testCommand }
}

/**
 * The flow's payload from a rendered issue body, or `{ error }` naming the first missing or invalid field, a test
 * command that is not one plain command line, or the guard's refusal. `options.sandbox` is the declared host
 * (SANDBOX_HOST inside a Cloudflare Sandbox).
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
  const problem = testCommandProblem(payload.testCommand)
  if (problem) return { error: problem }
  const refused = refusal({ repository: payload.repository }, options.sandbox)
  return refused ? { error: refused } : payload
}
