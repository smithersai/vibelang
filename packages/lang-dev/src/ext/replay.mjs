// vibelang-lang-dev/ext/replay (design 10.5, 13.4): the `replay` command and replayed examples as `test` steps.
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { effectsOf, replayProvide } from "../replay/provide.mjs"
import * as r from "../replay/recording.mjs"

export { replayProvide }
// For the MCP run tool, which picks a recording the way `replay` and `test` do.
export { exampleFiles, recordingPaths, storedFlags, supportsReplay } from "../replay/recording.mjs"

export async function replayExamples(loaded) {
  const out = []
  for (const file of r.exampleFiles(loaded)) {
    const paths = r.recordingPaths(loaded, file)
    if (existsSync(paths.fixture)) out.push(await r.compareExample(loaded, file, paths))
  }
  return out
}

const ROW = TABLE.commands.find((c) => c.name === "replay")
const OPT_IN = 'replay: the driver imports Test from vibelang-runtime/experimental; add "vibe": { "experimental": ["builtins"] } to the language\'s tsconfig.json.\n'

async function replay({ io, flags, positionals, load, bin, extensions }) {
  const fail = (text, code = 2) => (io.stderr(`${text}\n${code === 2 ? `Usage: ${bin} ${ROW.usage}\n` : ""}`), code)
  if (positionals.length !== 1) return fail("replay takes exactly one file.")
  if (!flags.record !== !flags.live) return fail(flags.record ? "replay --record needs --live: recording calls the live services." : "replay --live records; pass --record too.")
  const file = resolve(io.cwd, positionals[0])
  if (!existsSync(file)) return fail(`No such file: ${positionals[0]}.`)
  const loaded = await load(), { record, live, fixture, ...language } = flags
  if (!effectsOf(loaded).length) return fail(`${loaded.language.name} declares no run.effects services to replay.`)
  if (record && !loaded.language.definition.run?.provide) return fail("replay --record needs run.provide: the live layer a miss calls.")
  if (!(await r.supportsReplay(loaded))) return (io.stderr(`${r.NEEDS_RUNTIME}.\n`), 2)
  const paths = r.recordingPaths(loaded, file, fixture === undefined ? undefined : resolve(io.cwd, String(fixture)))
  if (!record && !existsSync(paths.fixture)) return fail(`No recording at ${r.rel(loaded, paths.fixture)}; record it with \`${bin} replay ${positionals[0]} --record --live\`.`, 1)
  const result = record ? await r.recordOnce(loaded, file, paths, language, extensions) : await r.replayOnce(loaded, file, paths, { ...r.storedFlags(paths), ...language }, extensions)
  if (result.stdout) io.stdout(result.stdout)
  if (result.stderr) io.stderr(result.stderr + (result.stderr.includes("EK3013") ? OPT_IN : ""))
  if (result.code !== 0) return 1
  if (record) io.stderr(`recorded ${result.steps} step${result.steps === 1 ? "" : "s"} to ${r.rel(loaded, paths.fixture)} and the program's stdout to ${r.rel(loaded, paths.stdout)}\n`)
  return 0
}

export const extension = {
  id: "replay",
  commands: [{ ...ROW, run: replay }],
  /** A `replay:<name>` step per recorded example; `update` with `live` re-records first; unrecorded examples are listed. */
  async tests({ loaded, io, update, live }) {
    if (!effectsOf(loaded).length) return []
    const files = r.exampleFiles(loaded), recorded = files.filter((f) => existsSync(r.recordingPaths(loaded, f).fixture)), missing = files.length - recorded.length
    if (missing) io.stdout(`replay: ${missing} example${missing === 1 ? " has" : "s have"} no recording\n`)
    if (recorded.length && !(await r.supportsReplay(loaded))) return [{ id: "replay", ok: false, detail: r.NEEDS_RUNTIME }]
    const steps = []
    for (const file of recorded) {
      const paths = r.recordingPaths(loaded, file), id = `replay:${paths.name}`
      const again = update && live ? await r.recordOnce(loaded, file, paths, r.storedFlags(paths)) : undefined
      if (again && again.code !== 0) steps.push({ id, ok: false, detail: `re-recording failed:\n${r.tail(again.stdout + again.stderr)}` })
      else {
        const { ok, detail } = await r.compareExample(loaded, file, paths)
        steps.push({ id, ok, ...(detail ? { detail } : {}), ...(again && ok ? { updated: r.rel(loaded, paths.fixture) } : {}) })
      }
    }
    return steps
  },
}
