// runtimeSignatures (design 10.8): exported declarations of runtime.dev and its relative re-exports, read with
// `findBinary() --estree`, and the `signatures: unavailable (<reason>)` line when they cannot be read.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { contextSlice, runtimeSignatures, signatureSource } from "vibelang-lang-agent/context"

const loaded = await loadLanguage({ cwd: tweetFixture() })
const lastLine = (text) => text.trimEnd().split("\n").at(-1)

test("the tweet fixture's runtime signatures come from index.vibe and its re-exports, cut to their headers", async () => {
  const signatures = await runtimeSignatures(loaded)
  const byName = Object.fromEntries(signatures.map((s) => [s.name, s]))
  assert.deepEqual(byName.compose, { name: "compose", file: "src/Program.vibe", text: "export effect function compose(spec: TweetSpec): string!!Grok" })
  assert.equal(byName.runProgram.text, "export effect function runProgram(exports: Readonly<Record<string, unknown>>, options: RunOptions = {}): void!!(Grok | Poster)")
  assert.equal(byName.TweetSpec.text, "export schema TweetSpec")
  assert.equal(byName.Format.text, "export schema Format")
  assert.equal(byName.DEFAULT_VOICE.text, "export const DEFAULT_VOICE: Voice")
  assert.match(byName.Grok.text, /^export service Grok \{ \w+\(.*\)[^;]*(; \w+\(.*\)[^;]*)* \}$/, "a service keeps its members (reconcile-1)")
  assert.equal(byName.live.text, "export function live(options: LiveOptions = {})")
  assert.deepEqual(byName.failHere, { name: "failHere", file: "src/fail.ts", text: "export function failHere(message: string): never" })
  assert.equal(byName.tick, undefined, "ProbeTick.vibe is not re-exported")
  assert.equal(new Set(signatures.map((s) => s.name)).size, signatures.length)
  assert.equal((await signatureSource(loaded)).reason, undefined)
})

test("re-exports are followed one level deep and named re-exports keep only their names", async () => {
  const p = scratchProject({ from: tweetFixture(), files: {
    "src/index.vibe": "export * from \"./a.vibe\"\nexport { pick } from \"./b.vibe\"\nexport const top = (n: number): number => n + 1\n",
    "src/a.vibe": "export * from \"./deep.vibe\"\nexport interface Wide { readonly a: string }\nexport type Alias = { readonly b: number }\n",
    "src/b.vibe": "export function pick(spec: TweetSpec): string { return spec.name }\nexport function skipped(): number { return 1 }\n",
    "src/deep.vibe": "export function tooDeep(): number { return 2 }\n",
  } })
  try {
    const signatures = await runtimeSignatures(await loadLanguage({ cwd: p.root }))
    assert.deepEqual(signatures.map((s) => `${s.file} ${s.text}`), [
      "src/a.vibe export interface Wide", "src/a.vibe export type Alias", "src/b.vibe export function pick(spec: TweetSpec): string", "src/index.vibe export const top = (n: number): number",
    ])
  } finally {
    p.cleanup()
  }
})

test("without runtime.dev the slice says signatures are unavailable instead of dropping them silently", async () => {
  const p = scratchProject({ from: tweetFixture() })
  try {
    const file = join(p.root, "language.ts")
    writeFileSync(file, readFileSync(file, "utf8").replace("runtime: { module: \"tweet-fixture\", dev: \"./src/index.vibe\" }", "runtime: { module: \"tweet-fixture\" }"))
    const l = await loadLanguage({ cwd: p.root })
    assert.equal(l.language.definition.runtime.dev, undefined)
    assert.deepEqual(await runtimeSignatures(l), [])
    const s = await contextSlice(l, { focus: "TweetSpec", budget: 1500 })
    assert.equal(lastLine(s.text), "signatures: unavailable (runtime.dev is not set)")
    assert.ok(!s.included.concat(s.omitted).some((i) => i.kind === "signature"))
    assert.match(s.text, /\nomitted: 0 items\nsignatures: unavailable/)
  } finally {
    p.cleanup()
  }
})

test("a runtime file the compiler cannot parse is named in the unavailable line", async () => {
  const p = scratchProject({ from: tweetFixture(), files: { "src/index.vibe": "export function (\n" } })
  try {
    const l = await loadLanguage({ cwd: p.root })
    assert.deepEqual(await runtimeSignatures(l), [])
    const s = await contextSlice(l, { focus: "TweetSpec", budget: 1500 })
    assert.match(lastLine(s.text), /^signatures: unavailable \(--estree failed on src\/index\.vibe: Identifier expected\. \(line 1\)\)$/)
  } finally {
    p.cleanup()
  }
})

test("a missing runtime.dev file is reported too", async () => {
  const p = scratchProject({ from: tweetFixture() })
  try {
    const file = join(p.root, "language.ts")
    writeFileSync(file, readFileSync(file, "utf8").replace("dev: \"./src/index.vibe\"", "dev: \"./src/gone.vibe\""))
    const s = await contextSlice(await loadLanguage({ cwd: p.root }), { focus: "Voice" })
    assert.equal(lastLine(s.text), "signatures: unavailable (./src/gone.vibe does not exist)")
  } finally {
    p.cleanup()
  }
})
