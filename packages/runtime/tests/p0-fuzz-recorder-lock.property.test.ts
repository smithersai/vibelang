import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import * as fc from "fast-check"
import { actor, type Command, type Reply } from "./p0-fuzz-recorder-actor.ts"

// P0 fuzz (VIP-71, `Test.record`): every call a recorder reported as recorded
// is in the fixture afterwards, and a recorder changes nothing it does not
// own. The generated schedule chooses where each writer runs (this thread, a
// worker thread with the same process ID, another process), how each spells
// the fixture's path, how long the holder appears to have stalled, what
// already sits at the lock path, and when the process changes directory.
//
// Review findings covered: concurrent recorders overwrite completed
// recordings; two successful fixture writes lose a recording (path spellings,
// processes); a stalled holder's lock is taken for its age; worker threads
// break a live lock; recording deletes a caller-owned directory at the lock
// path; a recorder rereads another directory's fixture after `chdir`.

const seed = 0x70f0221
const here = dirname(fileURLToPath(import.meta.url))
const actorFile = join(here, "p0-fuzz-recorder-actor.ts")
const scratch = mkdtempSync(join(tmpdir(), "p0-fuzz-recorder-"))

// Replies are matched to whoever waits for them, in either order.
const waiting = new Map<string, (reply: Reply) => void>()
const arrived = new Map<string, Reply>()
const receive = (reply: Reply): void => {
  const key = `${reply.kind}:${reply.id}`
  const waiter = waiting.get(key)
  if (waiter === undefined) arrived.set(key, reply)
  else {
    waiting.delete(key)
    waiter(reply)
  }
}
const reply = (kind: Reply["kind"], id: number): Promise<Reply> => {
  const key = `${kind}:${id}`
  const early = arrived.get(key)
  if (early !== undefined) {
    arrived.delete(key)
    return Promise.resolve(early)
  }
  return new Promise((resolve) => waiting.set(key, resolve))
}
const within = <A>(promise: Promise<A>, millis: number, what: string): Promise<A> =>
  Promise.race([
    promise,
    new Promise<A>((_, reject) => setTimeout(() => reject(new Error(`${what} did not happen within ${millis} ms`)), millis))
  ])

// Actor 0 is this thread, 1 and 2 are worker threads, 3 and 4 are processes.
const actorCount = 5
const stops: Array<() => void> = []
const senders = new Map<number, (command: Command) => void>()
const sender = (index: number): (command: Command) => void => {
  const made = senders.get(index)
  if (made !== undefined) return made
  let send: (command: Command) => void
  if (index === 0) send = actor(receive)
  else if (index <= 2) {
    const worker = new Worker(actorFile)
    worker.on("message", receive)
    stops.push(() => void worker.terminate())
    send = (command) => worker.postMessage(command)
  } else {
    const child = Bun.spawn([process.execPath, actorFile], {
      cwd: join(here, ".."),
      env: { ...process.env, P0_FUZZ_RECORDER_ACTOR: "1" },
      stdio: ["ignore", "inherit", "inherit"],
      ipc: (message) => receive(message as Reply)
    })
    stops.push(() => child.kill())
    send = (command) => child.send(command)
  }
  senders.set(index, send)
  return send
}
afterAll(() => {
  for (const stop of stops) stop()
  rmSync(scratch, { recursive: true, force: true })
})

let ids = 0
let cases = 0
const promptOf = (id: number): string => `call#${id}#`
const start = (index: number, fixture: string, hold: boolean): number => {
  const id = ++ids
  sender(index)({ kind: "record", id, fixture, prompt: promptOf(id), hold })
  return id
}
const done = (id: number) => within(reply("done", id), 20_000, `recorder ${id} finishing`)
const record = async (index: number, fixture: string): Promise<number> => {
  const id = start(index, fixture, false)
  const result = await done(id)
  if (result.kind === "done" && !result.ok) throw new Error(`setup recording failed: ${result.error}`)
  return id
}
const sleep = (millis: number) => new Promise<void>((resolve) => setTimeout(resolve, millis))
const recorded = (fixture: string, id: number): boolean =>
  existsSync(fixture) && readFileSync(fixture, "utf8").includes(promptOf(id))

// Every file and directory under `path`, with each file's bytes.
const tree = (path: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (at: string, name: string): void => {
    if (!existsSync(at)) return
    if (!statSync(at).isDirectory()) {
      out[name] = readFileSync(at).toString("hex")
      return
    }
    out[`${name}/`] = ""
    for (const entry of readdirSync(at).sort()) walk(join(at, entry), `${name}/${entry}`)
  }
  walk(path, "")
  return out
}

// A directory holding `calls.json`, and the spellings that name that file.
const place = (): { readonly real: string; readonly fixture: string; readonly spellings: ReadonlyArray<string> } => {
  const root = join(scratch, `case-${++cases}`)
  const real = join(root, "real")
  mkdirSync(real, { recursive: true })
  symlinkSync(real, join(root, "link"))
  return {
    real,
    fixture: join(real, "calls.json"),
    spellings: [`${real}/calls.json`, `${real}/./calls.json`, `${root}/link/calls.json`, `${real}/../real/calls.json`]
  }
}

const settleMillis = 25
const actorIndex = fc.nat({ max: actorCount - 1 })
const stalledSeconds = fc.option(fc.integer({ min: 31, max: 7200 }), { nil: undefined })

const overlap = fc.record({
  prior: fc.nat({ max: 2 }),
  writers: fc.array(fc.record({ actor: actorIndex, spelling: fc.nat({ max: 3 }) }), { minLength: 2, maxLength: 4 }),
  stalledSeconds
})

test("P0 fuzz: every recorder that reports success keeps its call, whatever thread, process, path spelling or stall", async () => {
  await fc.assert(
    fc.asyncProperty(overlap, async ({ prior, writers, stalledSeconds }) => {
      const { real, fixture, spellings } = place()
      const kept: Array<number> = []
      for (let i = 0; i < prior; i++) kept.push(await record(0, fixture))
      const [holder, ...contenders] = writers
      const held = start(holder!.actor, spellings[holder!.spelling]!, true)
      await within(reply("held", held), 20_000, "the holder reaching its write")
      if (stalledSeconds !== undefined && existsSync(`${fixture}.lock`)) {
        // To anything that judges a lock by its age, the holder has stalled this long.
        const old = new Date(Date.now() - stalledSeconds * 1000)
        utimesSync(`${fixture}.lock`, old, old)
      }
      const others = contenders.map((writer) => start(writer.actor, spellings[writer.spelling]!, false))
      const finishing = others.map(done)
      await Promise.race([Promise.all(finishing), sleep(settleMillis)])
      sender(holder!.actor)({ kind: "release", id: held })
      const results = await Promise.all([done(held), ...finishing])
      for (const result of results) {
        if (result.kind !== "done") continue
        expect(result.ok ? "" : result.error).toBe("")
        expect(recorded(fixture, result.id)).toBe(true)
      }
      for (const id of kept) expect(recorded(fixture, id)).toBe(true)
      expect(readdirSync(real)).toEqual(["calls.json"])
    }),
    { seed, numRuns: 200, endOnFailure: true }
  )
}, 300_000)

const name = fc.constantFrom("notes.txt", "keep", "a.json", ".hidden")
const foreignFile = fc.oneof(
  fc.string({ maxLength: 40 }),
  fc.constantFrom("", "null", "[]", "{}", "{\"vibelangFixtureLock\":1}", "{\"pid\":1,\"token\":\"x\"}", "{\"vibelangFixtureLock\":1,\"pid\":\"1\",\"token\":\"\"}")
)
const foreign = fc.record({
  lock: fc.oneof(
    fc.record({ kind: fc.constant("directory" as const), files: fc.dictionary(name, fc.string({ maxLength: 20 }), { maxKeys: 3 }), nested: fc.boolean() }),
    fc.record({ kind: fc.constant("file" as const), text: foreignFile })
  ),
  ageSeconds: fc.oneof(fc.constant(0), fc.integer({ min: 31, max: 7200 })),
  siblings: fc.dictionary(name, fc.string({ maxLength: 20 }), { maxKeys: 2 }),
  actor: actorIndex,
  spelling: fc.nat({ max: 3 })
})

test("P0 fuzz: a recorder leaves whatever it did not write at the lock path byte for byte, however old", async () => {
  await fc.assert(
    fc.asyncProperty(foreign, async ({ lock, ageSeconds, siblings, actor: index, spelling }) => {
      const { real, fixture, spellings } = place()
      const path = `${fixture}.lock`
      for (const [file, text] of Object.entries(siblings)) writeFileSync(join(real, file), text)
      if (lock.kind === "file") writeFileSync(path, lock.text)
      else {
        mkdirSync(path)
        for (const [file, text] of Object.entries(lock.files)) writeFileSync(join(path, file), text)
        if (lock.nested) {
          mkdirSync(join(path, "inner"))
          writeFileSync(join(path, "inner", "deep.txt"), "deep")
        }
      }
      const old = new Date(Date.now() - ageSeconds * 1000)
      utimesSync(path, old, old)
      const before = tree(real)
      const id = start(index, spellings[spelling]!, false)
      const result = await within(reply("done", id), 3_000, "a recorder facing a lock path it did not write returning")
      const after = tree(real)
      if (result.kind === "done" && result.ok) {
        expect(recorded(fixture, id)).toBe(true)
        delete after["/calls.json"]
      }
      expect(after).toEqual(before)
    }),
    { seed, numRuns: 200, endOnFailure: true }
  )
}, 300_000)

const moved = fc.record({
  spelling: fc.constantFrom("calls.json", "./calls.json", "nested/calls.json", "nested/../calls.json"),
  holder: fc.integer({ min: 1, max: actorCount - 1 }),
  move: fc.constantFrom("never" as const, "while waiting for the lock" as const, "while holding the lock" as const),
  priorHere: fc.nat({ max: 2 }),
  priorThere: fc.option(fc.nat({ max: 2 }), { nil: undefined })
})

test("P0 fuzz: a recorder given a relative path rereads and replaces the file it locked, wherever the process moves", async () => {
  const home = process.cwd()
  await fc.assert(
    fc.asyncProperty(moved, async ({ spelling, holder, move, priorHere, priorThere }) => {
      const root = join(scratch, `case-${++cases}`)
      const [here, there] = [join(root, "here"), join(root, "there")]
      const [fixture, other] = [join(here, spelling), join(there, spelling)]
      mkdirSync(dirname(fixture), { recursive: true })
      mkdirSync(dirname(other), { recursive: true })
      const kept: Array<number> = []
      for (let i = 0; i < priorHere; i++) kept.push(await record(0, fixture))
      for (let i = 0; i < (priorThere ?? 0); i++) await record(0, other)
      const before = tree(there)
      process.chdir(here)
      try {
        if (move === "while holding the lock") {
          const mine = start(0, spelling, true)
          await within(reply("held", mine), 20_000, "this thread reaching its write")
          process.chdir(there)
          sender(0)({ kind: "release", id: mine })
          kept.push((await done(mine)).id)
        } else {
          const held = start(holder, fixture, true)
          await within(reply("held", held), 20_000, "the holder reaching its write")
          const mine = start(0, spelling, false)
          await sleep(settleMillis)
          if (move === "while waiting for the lock") process.chdir(there)
          sender(holder)({ kind: "release", id: held })
          kept.push((await done(held)).id, (await done(mine)).id)
        }
      } finally {
        process.chdir(home)
      }
      for (const id of kept) expect(recorded(fixture, id)).toBe(true)
      expect(tree(there)).toEqual(before)
    }),
    { seed, numRuns: 200, endOnFailure: true }
  )
}, 300_000)
