// The run directory of one conversion, the shell and agent seams, and the step outcomes that make an execution
// resumable. Every step reads and writes the run directory only through these helpers: a step whose outcome file
// exists has finished, and a later execution returns that outcome instead of running the step again.
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** The checkout this flow lives in; the kit is reached from here by path, never as a package dependency. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
export const KIT = {
  /** Relative import of the browser-safe core (no dependencies besides vibelang-lang-syntax, linked by the kit install). */
  core: join(REPO_ROOT, "packages/lang/src/index.mjs"),
  /** The kit's bin, spawned with node for every other kit call. */
  bin: join(REPO_ROOT, "packages/lang-cli/bin/vibe-lang.mjs"),
  /** The kit install that `sh scripts/lang-kit/install.sh` links every kit package into. */
  modules: join(REPO_ROOT, "packages/lang-cli/node_modules"),
  create: join(REPO_ROOT, "packages/create-vibelang/bin/create-vibelang.mjs"),
  skill: join(REPO_ROOT, "packages/lang-skill/skills/codebase-to-language/SKILL.md"),
}

/** The steps in flow order; each one needs the outcome of the one before it. */
export const STEPS = ["read-repo", "draft-ontology", "gate", "scaffold", "port-slice", "verify", "record", "report"]
/** Agent drafts per agent step: the first draft and at most two repairs with the gate's diagnostics. */
export const MAX_ATTEMPTS = 3

/** "1 rule", "2 rules". */
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

/** The words of a slice name that pick its files and exports: "support threads" -> ["support", "thread"]. */
export const sliceTokens = (slice) => slice.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3).map((t) => t.replace(/s$/, ""))

/** Exports that belong to the slice: their file path or name contains one of its words. */
export const inSlice = (slice, exports) => {
  const tokens = sliceTokens(slice)
  return exports.filter((e) => tokens.some((t) => e.file.toLowerCase().includes(t) || e.name.toLowerCase().includes(t)))
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex")

/** A stable directory name for a payload, so the same request resumes the same run. */
export function runId(payload) {
  const slug = payload.repository.replace(/\.git$/, "").split(/[/:]/).filter(Boolean).slice(-2).join("-").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  const key = sha256(JSON.stringify([payload.repository, payload.goal, payload.slice, payload.testCommand])).slice(0, 12)
  return `${slug || "repository"}-${key}`
}

/** Where runs live: CONVERT_RUNS, else .flows/convert-repo in this checkout (gitignored). */
export const runsRoot = (options = {}) => resolve(options.runs ?? join(REPO_ROOT, ".flows/convert-repo"))
export const runDirectory = (payload, options = {}) => join(runsRoot(options), runId(payload))

export function runPaths(run) {
  return {
    run,
    repo: join(run, "repo"),
    inventory: join(run, "inventory.json"),
    draft: join(run, "draft"),
    draftFile: join(run, "draft/language.ts"),
    accepted: join(run, "language.ts"),
    gate: join(run, "gate.json"),
    language: join(run, "language"),
    scaffold: join(run, "scaffold"),
    before: join(run, "before"),
    diff: join(run, "port.diff"),
    port: join(run, "port.json"),
    verify: join(run, "verify.json"),
    explainer: join(run, "explainer.html"),
    report: join(run, "report.md"),
    prompts: join(run, "prompts"),
    prompt: (step, attempt) => join(run, "prompts", `${step}.${attempt}.md`),
    logs: join(run, "logs"),
    log: (name) => join(run, "logs", `${name}.log`),
    outcomes: join(run, "outcomes"),
    outcome: (step) => join(run, "outcomes", `${step}.json`),
  }
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
export function writeText(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
export const writeJson = (path, value) => writeText(path, JSON.stringify(value, null, 2) + "\n")

/**
 * The environment a command runs with: this process's, without the variables of a test runner the flow itself may
 * run under (NODE_TEST_CONTEXT makes a child `node --test` report to the parent and exit 0 even when its tests fail).
 */
export function commandEnv(env = {}) {
  const { NODE_TEST_CONTEXT: _context, ...rest } = process.env
  return { ...rest, ...env }
}

/** Runs a shell command; never rejects. `input` goes to stdin. */
export function sh(command, { cwd, env = {}, input, timeout = 20 * 60_000 } = {}) {
  return new Promise((done) => {
    const child = spawn("sh", ["-c", command], { cwd, env: commandEnv(env), stdio: ["pipe", "pipe", "pipe"] })
    let stdout = "", stderr = "", settled = false
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout)
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ code, stdout, stderr })
    }
    child.on("error", (error) => ((stderr += String(error)), finish(127)))
    child.on("close", (code, signal) => finish(code ?? (signal ? 128 : 1)))
    child.stdin.on("error", () => {})
    child.stdin.end(input ?? "")
  })
}

export const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`
export const tail = (text, lines = 30) => text.trimEnd().split("\n").slice(-lines).join("\n")

/**
 * The agent seam: a shell command that reads its prompt on stdin, such as a coding agent's non-interactive mode.
 * The prompt's path is in CONVERT_PROMPT as well; `env` adds the step's own variables (CONVERT_OUTPUT, ...).
 */
export async function runAgent(agent, { prompt, cwd, env = {}, log }) {
  const result = await sh(agent, { cwd, env: { CONVERT_PROMPT: prompt, ...env }, input: readFileSync(prompt, "utf8") })
  writeText(log, `$ ${agent}\nexit ${result.code}\n${result.stdout}${result.stderr}`)
  if (result.code !== 0) throw new Error(`the agent exited ${result.code}: ${tail(result.stdout + result.stderr, 5)}`)
  return result
}

/**
 * Runs one step at most once per run directory. A recorded outcome is returned with `resumed: true`; a step whose
 * predecessor has not finished refuses to start.
 */
export async function once(step, run, body) {
  const p = runPaths(run)
  if (existsSync(p.outcome(step))) return { ...readJson(p.outcome(step)), resumed: true }
  const before = STEPS[STEPS.indexOf(step) - 1]
  if (before && !existsSync(p.outcome(before))) throw new Error(`${step} cannot run before ${before} has finished in ${run}`)
  const { summary, ...details } = await body(p)
  const outcome = { step, summary, ...details }
  writeJson(p.outcome(step), outcome)
  return { ...outcome, resumed: false }
}
