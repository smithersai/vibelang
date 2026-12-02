// vibelang-lang-quality/ext: `quality`, `bench`, `defects` and `eval-file`, each a COMMAND_TABLE row plus `run`.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { seededDefects } from "./defects.mjs"
import { bench, evalFiles, fill, passed, recordReference, runQuality } from "./quality.mjs"
import TEXT from "./text.json" with { type: "json" }

const row = (name, run) => ({ ...TABLE.commands.find((c) => c.name === name), run })
const json = (x) => `${JSON.stringify(x, null, 2)}\n`
const emit = (io, dir, files, what) => {
  if (typeof dir !== "string") return io.stdout(Object.entries(files).map(([n, t]) => `// ==> ${n}\n${t}`).join("\n"))
  for (const [p, t] of Object.entries(files)) mkdirSync(dirname(resolve(io.cwd, dir, p)), { recursive: true }), writeFileSync(resolve(io.cwd, dir, p), t)
  io.stdout(`wrote ${what} under ${dir}\n`)
}
const tally = (name, xs) => `${name}: ${xs.filter((x) => x.ok).length}/${xs.length} ok${xs.filter((x) => !x.ok).map((x) => `\n  ${JSON.stringify(x)}`).join("")}`

const quality = row("quality", async ({ io, flags, load }) => {
  const loaded = await load(), r = await runQuality(loaded, { seed: flags.seed ?? 1, executions: flags.executions ?? 200, programs: flags.programs }), ok = passed(r)
  const props = Object.entries(r.properties).map(([property, p]) => ({ property, ...p }))
  io.stdout(flags.json ? json(r) : `${[`quality ${loaded.language.name}, seed ${r.seed}: ${ok ? "ok" : "FAILED"}`, `fuzz: ${r.fuzz.executions} executions, ${r.fuzz.findings.length} findings`, ...r.fuzz.findings,
    tally("properties", props), tally("defects", r.defects), ...(r.replays.length ? [tally("replays", r.replays)] : []), ...r.skipped.map((s) => `not run: ${s.property} (${s.reason})`)].join("\n")}\n`)
  return ok ? 0 : 1
})

const benchmark = row("bench", async ({ io, flags, load }) => {
  const r = await bench(await load(), { rounds: flags.rounds })
  io.stdout(flags.json ? json(r) : `${r.files} files, best of ${r.rounds}: parse ${r.parseMs} ms, lower ${r.lowerMs} ms, check ${r.checkMs} ms\n`)
  return 0
})

const defects = row("defects", async ({ io, flags, load }) => {
  const loaded = await load(), list = seededDefects(loaded), ext = loaded.language.extension, file = `examples/defect${ext}`, files = {}
  for (const d of list) {
    const dir = `${loaded.language.name}-${d.kind.replace(/\W+/g, "-")}/`
    Object.assign(files, { [`${dir}task.json`]: json(JSON.parse(fill(JSON.stringify(TEXT.task), { file, ext, expect: d.expect }))), [`${dir}defect${ext}`]: d.mutant, [`${dir}reference/defect${ext}`]: d.base, [`${dir}check-defect.mjs`]: fill(TEXT.taskCheck, { file }) })
  }
  if (typeof flags.write === "string") emit(io, flags.write, files, `${list.length} tasks`)
  else io.stdout(list.map((d) => `== ${d.kind}: must report ${d.expect}\n${d.mutant.trimEnd()}\n`).join("\n"))
  return 0
})

const evalFile = row("eval-file", async ({ io, flags, load }) => {
  if (flags.record && typeof flags.write !== "string") return io.stderr("eval-file --record needs --write <dir>.\n"), 2
  const loaded = await load(), files = evalFiles(loaded, { model: flags.model }), at = resolve(io.cwd, flags.write ?? ".")
  if (typeof flags.write === "string" && !existsSync(join(at, "tsconfig.json"))) files["tsconfig.json"] = fill(TEXT.evalTsconfig, { file: relative(at, join(loaded.root, "tsconfig.json")) })
  emit(io, flags.write, files, "the eval files")
  return flags.record ? recordReference(loaded, at, io) : 0
})

export const extension = { id: "quality", commands: [quality, benchmark, defects, evalFile] }
