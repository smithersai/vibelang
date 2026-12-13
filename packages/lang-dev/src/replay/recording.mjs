// Record and replay one program through `run` (13.4): the fixture, its stdout and the language flags it ran with.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, relative, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { run } from "vibelang-lang-cli"
import { replayProvide } from "./provide.mjs"

export const NEEDS_RUNTIME = "replay needs vibelang-runtime with Test.recordService (the checkout build until the next release)"
export const rel = (loaded, path) => relative(loaded.root, path).split(sep).join("/")
export const tail = (text) => (text ?? "").trim().split("\n").slice(-12).join("\n")

export async function supportsReplay(loaded) {
  try {
    const { Test } = await import(pathToFileURL(createRequire(join(loaded.root, "package.json")).resolve("vibelang-runtime/experimental")).href)
    return typeof Test?.recordService === "function"
  } catch {
    return false
  }
}

/** test/replay/<name>.replay.json (or `fixture`) and the `.stdout.txt` and `.flags.json` beside it. */
export function recordingPaths(loaded, file, fixture) {
  const ext = loaded.language.extension, name = basename(file).endsWith(ext) ? basename(file).slice(0, -ext.length) : basename(file)
  const json = fixture ?? join(loaded.root, "test", "replay", `${name}.replay.json`), base = json.replace(/\.replay\.json$/, "")
  return { name, fixture: json, stdout: `${base}.stdout.txt`, flags: `${base}.flags.json` }
}

export function exampleFiles(loaded) {
  const dir = join(loaded.root, "examples")
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(loaded.language.extension)).sort().map((f) => join(dir, f)) : []
}

export const storedFlags = (paths) => (existsSync(paths.flags) ? JSON.parse(readFileSync(paths.flags, "utf8")) : {})
export const replayOnce = (loaded, file, paths, flags, extensions) =>
  run(loaded, { file, flags, extensions, provide: replayProvide(loaded, { fixture: paths.fixture, record: false, file, flags }), stdio: "pipe" })

/**
 * Records into a temporary journal; only a run that succeeds replaces the fixture and writes the stdout and flags.
 * The live layer gets the language flags `run` would get: the kit's `--live` is not the language's (tweet: real posting).
 */
export async function recordOnce(loaded, file, paths, flags, extensions) {
  mkdirSync(dirname(paths.fixture), { recursive: true })
  const dir = mkdtempSync(`${paths.fixture}.`), temporary = join(dir, "journal")
  try {
    const result = await run(loaded, { file, flags, extensions, provide: replayProvide(loaded, { fixture: temporary, record: true, file, flags }), stdio: "pipe" })
    if (result.code !== 0) return result
    if (!existsSync(temporary)) writeFileSync(temporary, `${JSON.stringify({ format: "service/1", steps: [] }, null, 2)}\n`)
    renameSync(temporary, paths.fixture)
    writeFileSync(paths.stdout, result.stdout)
    if (Object.keys(flags).length) writeFileSync(paths.flags, `${JSON.stringify(flags, null, 2)}\n`)
    else rmSync(paths.flags, { force: true })
    return { ...result, steps: JSON.parse(readFileSync(paths.fixture, "utf8")).steps.length }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** Replays one recorded example and compares its stdout with the recorded stdout (a line diff, at most 40 lines). */
export async function compareExample(loaded, file, paths) {
  const example = rel(loaded, file), stdout = rel(loaded, paths.stdout)
  if (!existsSync(paths.stdout)) return { example, ok: false, detail: `no ${stdout}; record it with \`replay ${example} --record --live\`` }
  const result = await replayOnce(loaded, file, paths, storedFlags(paths))
  if (result.code !== 0) return { example, ok: false, detail: `replay exited ${result.code}:\n${tail(result.stdout + result.stderr)}` }
  const a = readFileSync(paths.stdout, "utf8").split("\n"), b = result.stdout.split("\n"), diff = []
  for (let i = 0; i < Math.max(a.length, b.length) && diff.length < 40; i++) {
    if (a[i] !== b[i]) diff.push(...(i < a.length ? [`- ${a[i]}`] : []), ...(i < b.length ? [`+ ${b[i]}`] : []))
  }
  return diff.length ? { example, ok: false, detail: `stdout differs from ${stdout} (- recorded, + replayed):\n${diff.join("\n")}` } : { example, ok: true }
}
