// The agent eval exercised without a model (design feature 12), on a scratch copy of a fixture language:
// (a) the generated <name>.eval.vibe type-checks with the published compiler; (b) a recording is made with
// Test.record over a scripted LanguageModel layer that answers each case with its reference program (no credentials,
// no network); (c) `vibelang eval --update` writes the baseline from that replay, then `vibelang eval` replays it and
// exits 0; (d) after one recorded answer is flipped to the mutant,
// `vibelang eval` exits 1.
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

const DRIVER = `// Records the repair eval once over a scripted LanguageModel: each prompt is answered with its reference program.
import { readFileSync } from "node:fs"
import { Effect, Layer, Stream } from "effect"
import { LanguageModel } from "effect/ai"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { Eval, Test } from "vibelang-runtime/experimental"
const [file, cases, recording] = process.argv.slice(2)
const answers = new Map(JSON.parse(readFileSync(cases, "utf8")).map((c) => [c.prompt, c.reference]))
const lastUserText = (prompt) => prompt.content.at(-1).content.map((part) => part.text ?? "").join("")
const answer = (options) => answers.get(lastUserText(options.prompt)) ?? "no scripted answer"
const live = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text", text: answer(options) }]),
  streamText: (options) => Stream.fromIterable([{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: answer(options) }, { type: "text-end", id: "t" }]),
}))
const suite = (await import(file)).default
const result = await Effect.runPromise(Eval.run(suite).pipe(Effect.provide(Test.record(recording, { live }).pipe(Layer.provide(NodeFileSystem.layer))), Effect.scoped))
console.log(JSON.stringify(result.cases.map((c) => ({ case: c.case, error: c.error?.message, scores: c.observations.map((o) => o.score ?? o.reason) }))))
`

const run = (root, argv, env = {}) => {
  const r = spawnSync(process.execPath, argv, { cwd: root, encoding: "utf8", env: { ...process.env, ...env }, timeout: 600_000 })
  return { exit: r.status, out: `${r.stdout}${r.stderr}`.trim() }
}

/** Runs (a) to (d) in `root` (a scratch copy of the language) with the files evalFiles produced. */
export async function evalReplay(root, loaded, files) {
  const name = loaded.language.name, dir = join(root, "evals"), require = createRequire(join(root, "package.json"))
  mkdirSync(dir, { recursive: true })
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  const base = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...base, compilerOptions: { ...base.compilerOptions, resolveJsonModule: true }, include: ["*.eval.vibe"] }, null, 2))
  const evalFile = join(dir, `${name}.eval.vibe`), recording = join(dir, `${name}.eval.recording.json`), cases = join(dir, `${name}.eval.cases.json`)
  const binary = (await import(pathToFileURL(require.resolve("vibelang/binary")).href)).findBinary()
  const typecheck = spawnSync(binary, ["-p", join(dir, "tsconfig.json"), "--noEmit", "--pretty", "false"], { encoding: "utf8" })
  writeFileSync(join(dir, "record.mjs"), DRIVER)
  const record = run(dir, ["--import", pathToFileURL(require.resolve("vibelang/register")).href, join(dir, "record.mjs"), evalFile, cases, recording])
  const vibelang = join(dirname(require.resolve("vibelang/package.json")), "bin", "vibelang")
  // The baseline is written from a replayed run (`--update` refuses when a case failed or went undecided).
  const update = run(dir, [vibelang, "eval", "--update", evalFile])
  const replay = run(dir, [vibelang, "eval", evalFile])
  const fixture = JSON.parse(readFileSync(recording, "utf8")), first = JSON.parse(readFileSync(cases, "utf8"))[0]
  const call = fixture.calls.find((c) => c.response?.some((p) => p.type === "text" && p.text === first.reference))
  for (const part of call?.response ?? []) if (part.type === "text") part.text = first.mutant
  writeFileSync(recording, `${JSON.stringify(fixture, null, 2)}\n`)
  const flipped = run(dir, [vibelang, "eval", evalFile])
  return {
    typecheck: { exit: typecheck.status, output: `${typecheck.stdout ?? ""}${typecheck.stderr ?? ""}`.trim() },
    record: { exit: record.exit, how: "Test.record over a scripted LanguageModel layer (LanguageModel.make answering each prompt with its reference program)", calls: fixture.calls.length, output: record.out },
    baseline: update,
    replay,
    flipped: { case: first.name, ...flipped, found: call !== undefined },
  }
}
