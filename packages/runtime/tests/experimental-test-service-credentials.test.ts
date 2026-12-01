import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Effect, Exit, Layer } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Test } from "vibelang-runtime/experimental"

// A service whose live answer is whatever the test scripts, so each of the
// shared credential rules can be made to fire on a recorded value.
class Vault extends Context.Service<Vault, {
  readonly read: (name: string) => Effect.Effect<string>
  readonly note: (text: string) => Effect.Effect<{ readonly saved: boolean }>
}>()("test/service-credentials/Vault") {}

const live = (answer: (name: string) => string) =>
  Layer.succeed(Vault, {
    read: (name) => Effect.succeed(answer(name)),
    note: () => Effect.succeed({ saved: true })
  })

const recordIn = <A, E>(path: string, layer: Layer.Layer<Vault>, effect: Effect.Effect<A, E, Vault>) =>
  Effect.runPromiseExit(Effect.provide(
    effect,
    Test.recordService(Vault, { live: layer }).pipe(Layer.provide(Test.serviceJournal(path)), Layer.provide(NodeFileSystem.layer))
  ))

const read = (name: string) =>
  Effect.gen(function*() {
    return yield* (yield* Vault).read(name)
  })
const note = (text: string) =>
  Effect.gen(function*() {
    return yield* (yield* Vault).note(text)
  })

// The same eight rules Test.record applies, by the rule id the defect names.
const credentials: ReadonlyArray<readonly [string, string]> = [
  ["private-key-block", "-----BEGIN RSA PRIVATE KEY-----"],
  ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJl"],
  ["api-key", "sk-ant-api03-abcdefghijklmnop"],
  ["github-token", `ghp_${"a1".repeat(18)}`],
  ["github-fine-grained-token", `github_pat_${"B2".repeat(11)}`],
  ["aws-access-key", "AKIAIOSFODNN7EXAMPLE"],
  ["slack-token", "xoxb-1234567890-abcdefghij"],
  ["google-api-key", `AIza${"C3d".repeat(12)}`]
]

const refused = (exit: Exit.Exit<unknown, unknown>) => {
  const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
  return error instanceof Test.CredentialInRecording ? error : undefined
}

// A file that already holds one honest step, so "nothing is written" means
// the bytes stay identical rather than that no file appears.
const seeded = async (dir: string) => {
  const path = join(dir, "vault.replay.json")
  const first = await recordIn(path, live(() => "nothing secret"), read("motd"))
  expect(Exit.isSuccess(first)).toBe(true)
  return { path, before: readFileSync(path) }
}

test.each(credentials)("recordService refuses a result that holds a %s and leaves the file byte-identical", async (rule, secret) => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-test-service-credentials-"))
  try {
    const { path, before } = await seeded(dir)
    const exit = await recordIn(path, live(() => `here it is: ${secret} done`), read("api"))
    expect(refused(exit)?.rule).toBe(rule)
    expect(refused(exit)?.message).toContain(rule)
    expect(Cause.pretty((exit as Exit.Failure<unknown, unknown>).cause)).not.toContain(secret)
    expect(readFileSync(path).equals(before)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test.each(credentials)("recordService refuses a request that holds a %s and leaves the file byte-identical", async (rule, secret) => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-test-service-credentials-"))
  try {
    const { path, before } = await seeded(dir)
    const exit = await recordIn(path, live(() => "ok"), note(`remember ${secret}`))
    expect(refused(exit)?.rule).toBe(rule)
    expect(readFileSync(path).equals(before)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an ordinary field named token or maxTokens is not a credential", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-test-service-credentials-"))
  try {
    const path = join(dir, "vault.replay.json")
    const exit = await recordIn(path, live(() => JSON.stringify({ token: "abc", maxTokens: 2048 })), read("settings"))
    expect(Exit.isSuccess(exit)).toBe(true)
    expect(JSON.parse(readFileSync(path, "utf8")).steps).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
