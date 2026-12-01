// A release parks on its staging approval, its process is killed with
// SIGKILL, and two later processes answer the questions: the run resumes from
// the SQLite file each time. An answer that does not name a waiting release,
// its open question and `yes` or `no` in full changes nothing and exits
// nonzero. Run `bun run build` first.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(new URL("../dist/entry.js", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "approval-"))

// Runs one process. With `killAt`, sends SIGKILL as soon as that line is
// printed; otherwise waits for the process to exit by itself.
const run = (args, killAt) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, APPROVAL_DIR: directory },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    let errors = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`timed out: ${args.join(" ")}\n${output}${errors}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => {
      output += chunk
      if (killAt !== undefined && output.includes(killAt)) child.kill("SIGKILL")
    })
    child.stderr.on("data", (chunk) => { errors += chunk })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, errors, code, signal })
    })
  })

// The versions of the releases in the store. It opens the SQLite file read
// only, so asking cannot itself start a release, as `park` would.
const releases = () => {
  const store = new DatabaseSync(join(directory, "runs.db"), { readOnly: true })
  try {
    return store.prepare("SELECT payload FROM durable_runs ORDER BY created_at").all().map((row) => JSON.parse(row.payload).version)
  } finally {
    store.close()
  }
}

// A refused command exits nonzero, says why, and leaves `version` parked on
// the same question.
const refused = async (args, reason, version, prompt) => {
  const result = await run(args)
  assert.notEqual(result.code, 0, `${args.join(" ")} must fail\n${result.output}`)
  assert.equal(result.output, "", `${args.join(" ")} must record nothing`)
  assert.match(result.errors, reason)
  if (version === undefined) return
  const still = await run(["park", version], `parked: ${prompt}`)
  assert.equal(still.output, `parked: ${prompt}\n`)
}

try {
  await refused(["aprove", "v3", "staging", "yes"], /unknown command aprove/)
  await refused(["park"], /usage: park <version>/)
  await refused(["answer", "v3", "staging", "yes"], /no release v3 is waiting/)

  const parked = await run(["park", "v3"], "parked: deploy v3 to staging")
  assert.equal(parked.signal, "SIGKILL")
  console.log("ok parked on the staging approval, then killed")

  const staging = await run(["answer", "v3", "staging", "yes"])
  assert.equal(staging.code, 0, staging.errors)
  assert.equal(staging.output, "answered: staging yes\nparked: deploy v3 to production\n")
  console.log("ok a new process answered staging and the run parked on production")

  const again = await run(["park", "v3"], "parked: deploy v3 to production")
  assert.equal(again.signal, "SIGKILL")
  assert.equal(again.output, "parked: deploy v3 to production\n")
  console.log("ok a restart asks production, not staging, again")

  // The P0 this guards: a missing decision once meant yes, and a typo meant no.
  const pending = "deploy v3 to production"
  await refused(["answer", "v3", "production"], /usage: answer <version> <staging\|production> <yes\|no>/, "v3", pending)
  await refused(["answer", "v3"], /usage: answer/, "v3", pending)
  await refused(["answer", "v3", "production", "yse"], /the decision must be yes or no, not yse/, "v3", pending)
  await refused(["answer", "v3", "production", "YES"], /the decision must be yes or no/, "v3", pending)
  await refused(["answer", "v3", "prodution", "yes"], /the question must be staging or production, not prodution/, "v3", pending)
  await refused(["answer", "v3", "staging", "yes"], /release v3 is not waiting on staging/, "v3", pending)
  await refused(["answer", "v4", "production", "yes"], /no release v4 is waiting/, "v3", pending)
  await refused(["answer", "v4", "staging", "no"], /no release v4 is waiting/, "v3", pending)
  // A mistyped version must not have started a release of its own.
  assert.deepEqual(releases(), ["v3"])
  console.log("ok incomplete, misspelled and misdirected answers are refused and production stays pending")

  const production = await run(["answer", "v3", "production", "yes"])
  assert.equal(production.code, 0, production.errors)
  assert.equal(production.output, "answered: production yes\nresult: released v3\n")
  console.log("ok a new process answered production and the release ran")

  await refused(["answer", "v3", "production", "no"], /release v3 is not waiting on production/)
  const finished = await run(["park", "v3"])
  assert.equal(finished.output, "result: released v3\n")
  console.log("ok a late answer is refused and the recorded result stands")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
