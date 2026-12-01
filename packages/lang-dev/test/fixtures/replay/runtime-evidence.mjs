// Evidence for the replay proof (scripts/lang-kit/proof/replay.mjs), run with node in a scratch project whose
// vibelang-runtime is the checkout build: BigInt round trips with and without a codec, NotSerializable, one
// CredentialInRecording per rule with the file's hash unchanged, fifty concurrent calls on one journal, and a
// failed rename. Prints one JSON object; every value in it comes from a run in this process.
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Effect, Exit, FileSystem, Layer, PlatformError, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Test } from "vibelang-runtime/experimental"

class Chain extends Context.Service()("proof/Chain") {}
class Other extends Context.Service()("proof/Other") {}
const liveChain = (calls, answer = (v) => v) => Layer.succeed(Chain, {
  echo: (value) => Effect.sync(() => (calls.push("echo"), answer(value))),
  tally: (counts) => Effect.sync(() => (calls.push("tally"), counts.size)),
})
const liveOther = (calls) => Layer.succeed(Other, { ping: (n) => Effect.as(Effect.sleep(`${n % 3} millis`), (calls.push("ping"), BigInt(n) * 2n ** 66n)) })
const dir = mkdtempSync(join(tmpdir(), "replay-proof-")), file = (name) => join(dir, name)
const sha = (path) => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null)
const squash = (exit) => (Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined)
const show = (value) => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)))
const record = (path, live, effect, schema, Service = Chain) => Effect.runPromiseExit(Effect.provide(effect,
  Test.recordService(Service, { live, schema }).pipe(Layer.provideMerge(Test.serviceJournal(path)), Layer.provide(NodeFileSystem.layer))))
const replay = (path, effect, schema) => Effect.runPromiseExit(Effect.provide(effect,
  Test.replayService(Chain, { schema }).pipe(Layer.provideMerge(Test.serviceFixture(JSON.parse(readFileSync(path, "utf8")))))))
const use = (f) => Effect.gen(function* () { return yield* f(yield* Chain) })
const echo = (value) => use((c) => c.echo(value))

const out = {}
try {
  // 1. BigInt round trips.
  const values = [2n ** 64n + 1n, -(2n ** 100n), 0n, { nested: [2n ** 65n, { deeper: -(2n ** 64n) - 7n }] }]
  const calls = []
  const program = use((c) => Effect.forEach(values, (v) => c.echo(v)))
  const recorded = await record(file("bigint.replay.json"), liveChain(calls), program)
  const replayed = await replay(file("bigint.replay.json"), program)
  const roundTrip = (a, b) => JSON.stringify(show(a)) === JSON.stringify(show(b))
  out.bigintWithoutSchema = {
    before: show(values), afterReplay: Exit.isSuccess(replayed) ? show(replayed.value) : String(squash(replayed)),
    equal: Exit.isSuccess(replayed) && roundTrip(values, replayed.value) && roundTrip(recorded.value, replayed.value),
    types: Exit.isSuccess(replayed) ? replayed.value.slice(0, 3).map((v) => typeof v) : [],
    liveCalls: calls.length, stored: JSON.parse(readFileSync(file("bigint.replay.json"), "utf8")).steps.map((s) => s.exit.value),
  }
  const schema = { echo: { args: Schema.Tuple([Schema.BigInt]), success: Schema.BigInt } }
  const big = [2n ** 64n + 1n, -(2n ** 100n), 0n]
  const program2 = use((c) => Effect.forEach(big, (v) => c.echo(v)))
  await record(file("schema.replay.json"), liveChain([]), program2, schema)
  const replayed2 = await replay(file("schema.replay.json"), program2, schema)
  out.bigintWithSchema = {
    codec: "Schema.BigInt (args Schema.Tuple([Schema.BigInt]))", before: show(big),
    afterReplay: Exit.isSuccess(replayed2) ? show(replayed2.value) : String(squash(replayed2)),
    equal: Exit.isSuccess(replayed2) && roundTrip(big, replayed2.value),
    stored: JSON.parse(readFileSync(file("schema.replay.json"), "utf8")).steps.map((s) => ({ request: s.request, value: s.exit.value })),
  }

  // 2. NotSerializable: a Map with no codec, as a defect of the call and in encodeServiceCall's typed channel.
  const mapExit = await record(file("map.replay.json"), liveChain([]), use((c) => c.tally(new Map([["a", 1]]))))
  const typed = await Effect.runPromise(Effect.flip(Test.encodeServiceCall("proof/Chain", "tally", [new Map([["a", 1]])])))
  out.notSerializable = {
    defect: { tag: squash(mapExit)?._tag, path: squash(mapExit)?.path, reason: squash(mapExit)?.reason, message: squash(mapExit)?.message },
    fileWritten: existsSync(file("map.replay.json")),
    encodeServiceCall: { channel: "typed failure (Effect.flip)", tag: typed._tag, path: typed.path, reason: typed.reason },
  }

  // 3. One CredentialInRecording per rule id; the seeded file's SHA-256 is unchanged.
  const credentials = [
    ["private-key-block", "-----BEGIN RSA PRIVATE KEY-----"],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl"],
    ["api-key", "sk-ant-api03-abcdefghijklmnop"],
    ["github-token", `ghp_${"a1".repeat(18)}`],
    ["github-fine-grained-token", `github_pat_${"B2".repeat(11)}`],
    ["aws-access-key", "AKIAIOSFODNN7EXAMPLE"],
    ["slack-token", "xoxb-1234567890-abcdefghij"],
    ["google-api-key", `AIza${"C3d".repeat(12)}`],
  ]
  out.credentials = []
  for (const [rule, secret] of credentials) {
    const path = file(`secret-${rule}.replay.json`)
    await record(path, liveChain([]), echo("honest"))
    const before = sha(path)
    const exit = await record(path, liveChain([], () => `leaked ${secret}`), echo("what is the key"))
    const error = squash(exit)
    out.credentials.push({ rule, refusedWith: error?._tag, ruleNamed: error?.rule, sha256Before: before, sha256After: sha(path), unchanged: before === sha(path), secretInDefect: Cause.pretty(exit.cause).includes(secret) })
  }

  // 4. Fifty concurrent calls through two services on one journal.
  const callsC = []
  const fifty = Effect.gen(function* () {
    const chain = yield* Chain, other = yield* Other
    return yield* Effect.forEach(Array.from({ length: 50 }, (_, i) => i), (i) => (i % 2 ? chain.echo({ i, big: 2n ** 70n + BigInt(i) }) : other.ping(i)), { concurrency: "unbounded" })
  })
  const both = Layer.mergeAll(Test.recordService(Chain, { live: liveChain(callsC) }), Test.recordService(Other, { live: liveOther(callsC) }))
    .pipe(Layer.provideMerge(Test.serviceJournal(file("fifty.replay.json"))), Layer.provide(NodeFileSystem.layer))
  const fiftyExit = await Effect.runPromiseExit(Effect.provide(fifty, both))
  const written = JSON.parse(readFileSync(file("fifty.replay.json"), "utf8"))
  const replayBoth = Layer.mergeAll(Test.replayService(Chain), Test.replayService(Other)).pipe(Layer.provideMerge(Test.serviceFixture(written)))
  const fiftyReplay = await Effect.runPromiseExit(Effect.provide(Effect.zip(fifty, Test.unconsumedSteps), replayBoth))
  out.concurrency = {
    calls: 50, services: [Chain.key, Other.key], liveCalls: callsC.length, recorded: Exit.isSuccess(fiftyExit),
    steps: written.steps.length, uniqueSteps: new Set(written.steps.map((s) => s.step)).size,
    perService: Object.fromEntries([Chain.key, Other.key].map((k) => [k, written.steps.filter((s) => s.service === k).length])),
    replayEqual: Exit.isSuccess(fiftyReplay) && JSON.stringify(show(fiftyReplay.value[0])) === JSON.stringify(show(fiftyExit.value)),
    unconsumedAfterReplay: Exit.isSuccess(fiftyReplay) ? fiftyReplay.value[1].length : null,
  }

  // 5. A failed rename (a scripted FileSystem over Test.host) leaves the old file.
  const path = "/rec/chain.replay.json", old = `${JSON.stringify({ format: "service/1", steps: [] }, null, 2)}\n`
  const renameFails = Layer.effect(FileSystem.FileSystem, Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return { ...fs, rename: (_from, to) => Effect.fail(PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "rename", pathOrDescriptor: to })) }
  })).pipe(Layer.provide(Test.host({ files: { [path]: old } })))
  const renamed = await Effect.runPromise(Effect.provide(Effect.gen(function* () {
    const exit = yield* Effect.exit(Effect.provide(echo("x"), Test.recordService(Chain, { live: liveChain([]) }).pipe(Layer.provide(Test.serviceJournal(path)))))
    const fs = yield* FileSystem.FileSystem
    return { exit, text: yield* fs.readFileString(path), files: yield* fs.readDirectory("/rec") }
  }), renameFails))
  out.failedRename = {
    fileSystem: "Test.host memory FileSystem with rename failing PermissionDenied",
    callDied: Exit.isFailure(renamed.exit) && Cause.hasDies(renamed.exit.cause),
    oldFileIntact: renamed.text === old, filesAfter: renamed.files.sort().map((f) => f.replace(/\.\d+\.tmp$/, ".<now>.tmp")),
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
