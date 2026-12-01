// Property: a command line approves or declines a release only when it says
// so in full. `answer <version> <staging|production> <yes|no>` acts when that
// release is parked on that question; `park <version>` starts or reports one.
// Every other line (a missing word, an extra one, `yse`, `YES`, `prodution`,
// a question the release is not on, a version that was never parked) is
// refused, prints nothing and leaves every release on the question it had.
//
// fast-check generates sequences of command lines around those shapes and a
// model of the releases says what each must do. The compiled `main`, the
// program `dist/entry.js` runs, runs in this process with each line as its
// arguments against one SQLite file per sequence, each call with its own
// engine as a new process would have. An empty line is the in-memory demo,
// not a step, so every generated line has a word. Run `bun run build` first.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Stdio from "effect/Stdio"
import fc from "fast-check"
import { main } from "../dist/main.js"

const seed = 20261201
const numRuns = 200

// Runs one command line as one process would: its own services and engine
// over the directory's SQLite file. A `park` that reaches its question stays
// until it is killed, so it is interrupted once the question is printed.
const run = async (directory, args) => {
  const out = []
  const errors = []
  let parked = () => {}
  const reached = new Promise((resolve) => { parked = resolve })
  const console_ = {
    ...globalThis.console,
    log: (...words) => {
      out.push(words.join(" "))
      if (String(words[0]).startsWith("parked: ")) parked("parked")
    },
    error: (...words) => { errors.push(words.join(" ")) }
  }
  const services = Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord({ APPROVAL_DIR: directory })),
    Stdio.layerTest({ args: Effect.succeed(args) })
  )
  const program = Effect.match(main(), {
    onFailure: (error) => ({ refused: error?._tag === "Refused" ? error.message : assert.fail(`unexpected failure: ${String(error)}`) }),
    onSuccess: () => ({})
  })
  const fiber = Effect.runFork(Effect.provide(Effect.provideService(program, Console.Console, console_), services))
  const done = Effect.runPromise(Fiber.join(fiber))
  const stays = args.length === 2 && args[0] === "park"
  const first = await Promise.race(stays ? [done, reached] : [done])
  if (first !== "parked") return { ...first, out, errors }
  done.catch(() => {})
  await Effect.runPromise(Fiber.interrupt(fiber))
  return { out, errors }
}

// The specification. `releases` maps a version to the question it is parked
// on, or to its result once it has one.
const questions = ["staging", "production"]
const decisions = ["yes", "no"]
const prompt = (version, question) => `parked: deploy ${version} to ${question}`
const shown = (version, state) => questions.includes(state) ? prompt(version, state) : `result: ${state}`
const answered = (version, question, approved) => {
  if (!approved) return `${question} declined`
  return question === "staging" ? "production" : `released ${version}`
}
// What `args` must print, or undefined when it must be refused. Updates
// `releases` only for a line that acts.
const expected = (releases, args) => {
  const [name, version, question, decision] = args
  if (name === "park" && args.length === 2) {
    if (!releases.has(version)) releases.set(version, "staging")
    return [shown(version, releases.get(version))]
  }
  if (name !== "answer" || args.length !== 4) return undefined
  if (!questions.includes(question) || !decisions.includes(decision)) return undefined
  if (releases.get(version) !== question) return undefined
  releases.set(version, answered(version, question, decision === "yes"))
  return [`answered: ${question} ${decision}`, shown(version, releases.get(version))]
}

// Command lines: the valid shapes over a few versions, so sequences reach
// production and a result, and each way of getting one wrong.
const version = fc.oneof({ weight: 6, arbitrary: fc.constant("v1") }, { weight: 2, arbitrary: fc.constant("v2") }, { weight: 1, arbitrary: fc.constantFrom("V1", "v1 ", "") })
const nearYes = fc.constantFrom("yse", "YES", "Yes", "y", "ye", "yes ", " yes", "yes\n", "true", "1", "ok", "approve", "")
const nearNo = fc.constantFrom("on", "NO", "No", "n", "nope", "no ", "false", "0", "decline")
const nearQuestion = fc.constantFrom("prodution", "Production", "PRODUCTION", "prod", "production ", "stagin", "Staging", "stage", "")
const word = fc.oneof(fc.string({ maxLength: 6 }), fc.constantFrom("yes", "no", "staging", "production", "answer", "park", "constructor", "__proto__", "toString"))
const valid = fc.oneof(
  fc.tuple(fc.constant("park"), version),
  fc.tuple(fc.constant("answer"), version, fc.constantFrom(...questions), fc.constantFrom(...decisions))
)
const answer = fc.tuple(fc.constant("answer"), version, fc.constantFrom(...questions), fc.constantFrom(...decisions))
const line = fc.oneof(
  { weight: 6, arbitrary: valid },
  // A missing word: the decision, the question and decision, or any other.
  { weight: 3, arbitrary: answer.chain((args) => fc.integer({ min: 1, max: 3 }).map((keep) => args.slice(0, keep))) },
  { weight: 1, arbitrary: fc.tuple(valid, fc.nat(3)).map(([args, at]) => args.filter((_, index) => index !== at % args.length)) },
  // A decision or a question that is nearly right.
  { weight: 4, arbitrary: fc.tuple(answer, fc.oneof(nearYes, nearNo, word)).map(([args, decision]) => [...args.slice(0, 3), decision]) },
  { weight: 2, arbitrary: fc.tuple(answer, fc.oneof(nearQuestion, word)).map(([args, question]) => [args[0], args[1], question, args[3]]) },
  // An extra word, anywhere.
  { weight: 2, arbitrary: fc.tuple(valid, fc.nat(4), word).map(([args, at, extra]) => args.toSpliced(at % (args.length + 1), 0, extra)) },
  // A command that is nearly right, and anything at all.
  { weight: 1, arbitrary: fc.tuple(fc.constantFrom("Answer", "answr", "ANSWER", "approve", "Park", "prak", ""), valid).map(([name, args]) => [name, ...args.slice(1)]) },
  { weight: 1, arbitrary: fc.array(word, { minLength: 1, maxLength: 5 }) }
)

// Where every release is now, read as a restart reads it. A version no line
// started must still not exist: an answer for it is refused.
const audit = async (directory, releases, mentioned) => {
  for (const [version, state] of releases) {
    const now = await run(directory, ["park", version])
    assert.deepEqual(now.out, [shown(version, state)], `release ${JSON.stringify(version)} moved`)
  }
  for (const version of mentioned) {
    if (releases.has(version)) continue
    const absent = await run(directory, ["answer", version, "staging", "no"])
    assert.equal(absent.refused, `no release ${version}; park it first`, `a refused line started release ${JSON.stringify(version)}`)
  }
}

const sequence = async (lines) => {
  const directory = mkdtempSync(join(tmpdir(), "approval-property-"))
  const releases = new Map()
  try {
    for (const args of lines) {
      const before = new Map(releases)
      const output = expected(releases, args)
      const result = await run(directory, args)
      const said = JSON.stringify(args)
      if (output !== undefined) {
        assert.equal(result.refused, undefined, `${said} must act`)
        assert.deepEqual(result.out, output, said)
        continue
      }
      assert.notEqual(result.refused, undefined, `${said} must be refused, but printed ${JSON.stringify(result.out)}`)
      assert.deepEqual(result.out, [], `${said} is refused and must print nothing`)
      assert.deepEqual(result.errors, [result.refused], `${said} is refused and must print its reason alone on standard error`)
      assert.deepEqual(releases, before)
      await audit(directory, releases, args.slice(1, 2))
    }
    await audit(directory, releases, [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const started = Date.now()
await fc.assert(fc.asyncProperty(fc.array(line, { minLength: 1, maxLength: 6 }), sequence), { seed, numRuns, endOnFailure: true })
console.log(`ok ${numRuns} generated sequences of command lines (seed ${seed}): only a complete answer to the open question changed a release (${Date.now() - started} ms)`)
