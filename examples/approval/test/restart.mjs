// Parks a release on its staging approval, kills that process with SIGKILL
// while it is held at the parked point (test/hold-parked.mjs), and answers
// each approval from a new process over the same SQLite file: the workflow
// resumes where it parked, asks for production, and deploys. Answering a
// release that was never parked is refused and stores nothing. Prints one
// "ok …" line per passing check. Run `bun run build` first.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"

const entry = fileURLToPath(new URL("../dist/entry.js", import.meta.url))
const hold = new URL("./hold-parked.mjs", import.meta.url).href
const directory = mkdtempSync(join(tmpdir(), "approval-"))

// Runs one process. With `killAt`, the process is held once it prints its
// parked line and gets SIGKILL as soon as its output matches; otherwise the
// test waits for it to exit by itself.
const run = (args, killAt) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(killAt === undefined ? [] : ["--import", hold]), entry, ...args], {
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
      if (killAt !== undefined && killAt.test(output)) child.kill("SIGKILL")
    })
    child.stderr.on("data", (chunk) => { errors += chunk })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, errors, code, signal })
    })
  })

const check = (name, body) => {
  body()
  console.log(`ok ${name}`)
}

// The stored runs, read straight from the SQLite file.
const storedRuns = () => {
  const file = join(directory, "runs.db")
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'durable_runs'").get()
    return table === undefined ? [] : db.prepare("SELECT run FROM durable_runs").all()
  } finally {
    db.close()
  }
}

try {
  const unknown = await run(["answer", "v3", "staging", "yes"])
  check("answering a release that was never parked is refused and stores nothing", () => {
    assert.notEqual(unknown.code, 0)
    assert.equal(unknown.output, "")
    assert.match(unknown.errors, /no release v3 is waiting: start it with park v3/)
    assert.deepEqual(storedRuns(), [])
  })

  const parked = await run(["park", "v3"], /^parked: deploy v3 to staging\n/m)
  check("the first process parks on staging and is killed there", () => {
    assert.equal(parked.signal, "SIGKILL", parked.errors)
    assert.equal(parked.output, "parked: deploy v3 to staging\n")
  })

  const staging = await run(["answer", "v3", "staging", "yes"])
  check("a new process answers staging and the run parks on production", () => {
    assert.equal(staging.code, 0, staging.errors)
    assert.equal(staging.output, "answered: staging yes\nparked: deploy v3 to production\n")
  })

  const production = await run(["answer", "v3", "production", "yes"])
  check("a third process answers production and the release deploys", () => {
    assert.equal(production.code, 0, production.errors)
    assert.equal(production.output, "answered: production yes\nresult: released v3\n")
  })

  const again = await run(["answer", "v3", "production", "yes"])
  check("an approval cannot be answered twice", () => {
    assert.notEqual(again.code, 0)
    assert.equal(again.output, "")
    assert.match(again.errors, /no open approval production for v3/)
  })

  const declined = await run(["park", "v4"], /^parked: deploy v4 to staging\n/m)
  const declinedStaging = await run(["answer", "v4", "staging", "no"])
  check("a release declined at staging ends without production", () => {
    assert.equal(declined.signal, "SIGKILL", declined.errors)
    assert.equal(declinedStaging.code, 0, declinedStaging.errors)
    assert.equal(declinedStaging.output, "answered: staging no\nresult: staging declined\n")
  })
} finally {
  rmSync(directory, { recursive: true, force: true })
}
