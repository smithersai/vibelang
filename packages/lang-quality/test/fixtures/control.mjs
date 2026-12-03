// The fuzzer control (design feature 12): the `structure` fuzzer aimed at fucorytweetlang's hand-written lowerer,
// which must rediscover the brace-in-string and comment-context defects before a clean result on the kit counts.
// Two builds of that lowerer are read, never written: the built dist/compiler/Lower.js as it is on disk, and the
// source of Lower.vibe at a commit before its scanner was hardened (`git show`), compiled in a scratch project by
// the published compiler's Node loader. Each runs in its own process: `node control.mjs <dist|git:<rev>> <seed> <n>`
// prints one JSON report.
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readDefinition } from "../../../lang-dsl/src/node.mjs"

const here = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(here, "../../../..")
/** The old lowerer's repository: LANG_KIT_TWEET_REPO, else ../../roninjin10/fucorytweetlang from the repo root. */
export function tweetRepo(env = process.env) {
  const path = env.LANG_KIT_TWEET_REPO ? resolve(env.LANG_KIT_TWEET_REPO) : resolve(repoRoot, "../../roninjin10/fucorytweetlang")
  return { path, shown: env.LANG_KIT_TWEET_REPO ? "$LANG_KIT_TWEET_REPO" : relative(repoRoot, path), exists: existsSync(join(path, "src", "compiler")) }
}
/** The last commit before fucorytweetlang's "Harden compiler" commit masked strings and comments in its outer scanner. */
export const HISTORICAL = "4187840"

/** Runs one control in a child process and returns its report (or { error }). */
export function runControl(which, options) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), which, String(options.seed), String(options.executions)], { encoding: "utf8", env: { ...process.env, ...options.env }, maxBuffer: 64 << 20, timeout: 600_000 })
  try {
    return JSON.parse(r.stdout)
  } catch {
    return { error: `control ${which} exited ${r.status}: ${(r.stderr || r.stdout).trim().split("\n").slice(-8).join("\n")}` }
  }
}

/**
 * The `structure` fuzzer aimed at another lowerer. `lowerer(text)` returns `{ declarations }` with names and lines, or
 * throws. A failure is classed by neutralising one kind of masked text and lowering again: braces inside strings,
 * then comments, then braces inside template text.
 */
export async function fuzzLowerer(L, lowerer, options) {
  const { fuzzTarget, programCodec, sameDecls, structureArbitrary } = await import("../../src/fuzz.mjs")
  const { runs } = await import("vibelang-lang/scan")
  const { Effect } = await import("effect")
  const passes = (text, decls) => { try { return sameDecls(lowerer(text).declarations, decls) } catch { return false } }
  const neutral = (text, kind, fn) => runs(text).map((r) => (r.kind === kind ? fn(text.slice(r.start, r.end)) : text.slice(r.start, r.end))).join("")
  const property = ({ text, decls }) => {
    if (passes(text, decls)) return Effect.succeed(true)
    const tag = passes(neutral(text, "string", (s) => s.replace(/[{}]/g, "x")), decls) ? "BraceInString"
      : passes(neutral(text, "comment", (s) => s.replace(/[^\n]/g, " ")), decls) ? "CommentContext"
      : passes(neutral(text, "template", (s) => s.replace(/[{}]/g, "x")), decls) ? "TemplateContext" : "Other"
    let got
    try { got = lowerer(text).declarations.map((d) => `${d.name}@${d.line}`).join(", ") || "none" } catch (e) { got = `error: ${e.message}` }
    return Effect.fail({ _tag: tag, message: `expected ${decls.map((d) => `${d.name}@${d.line}`).join(", ") || "none"}; got ${got}` })
  }
  return fuzzTarget(structureArbitrary(L), property, { ...options, id: `${L.name}/control-${options.id}`, codec: programCodec })
}

const adapter = (lower, Effect) => (text) => {
  const exit = Effect.runSyncExit(lower(text))
  if (exit._tag === "Failure") throw new Error(JSON.stringify(exit.cause).slice(0, 300))
  return { declarations: exit.value.declarations.map((d) => ({ name: d.name, line: d.line })) }
}

async function distLowerer(repo) {
  const file = join(repo, "dist", "compiler", "Lower.js")
  const { lower } = await import(pathToFileURL(file).href)
  const Effect = await import(pathToFileURL(createRequire(join(repo, "package.json")).resolve("effect/Effect")).href)
  return { lowerer: adapter(lower, Effect), path: "dist/compiler/Lower.js" }
}

async function gitLowerer(repo, rev) {
  const source = execFileSync("git", ["-C", repo, "show", `${rev}:src/compiler/Lower.vibe`], { encoding: "utf8" })
  const { scratchProject } = await import("vibelang-lang-cli/testing")
  const tsconfig = { compilerOptions: { target: "es2022", lib: ["esnext"], module: "nodenext", moduleResolution: "nodenext", strict: true, skipLibCheck: true, noEmit: true, types: [] }, include: ["Lower.vibe"] }
  const p = scratchProject({ files: { "Lower.vibe": source, "package.json": '{ "type": "module" }\n', "tsconfig.json": JSON.stringify(tsconfig) } })
  process.on("exit", () => p.cleanup())
  process.env.VIBELANG_PROJECT = join(p.root, "tsconfig.json")
  const require = createRequire(join(p.root, "package.json"))
  await import(pathToFileURL(require.resolve("vibelang/register")).href)
  const { lower } = await import(pathToFileURL(join(p.root, "Lower.vibe")).href)
  const Effect = await import(pathToFileURL(require.resolve("effect/Effect")).href)
  return { lowerer: adapter(lower, Effect), path: `git show ${rev}:src/compiler/Lower.vibe` }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [which, seed, executions] = process.argv.slice(2)
  const repo = tweetRepo()
  const { compileDefinition } = await import("vibelang-lang")
  const { tweetFixture } = await import("vibelang-lang-cli/testing")
  const L = compileDefinition(readDefinition(pathToFileURL(join(tweetFixture(), "language.lang")).href))
  const { lowerer, path } = which === "dist" ? await distLowerer(repo.path) : await gitLowerer(repo.path, which.slice(4))
  const report = await fuzzLowerer(L, lowerer, { seed: Number(seed), executions: Number(executions), store: false, id: which.replace(/\W+/g, "-"), maxFindings: 6 })
  const classes = { BraceInString: "brace-in-string", CommentContext: "comment-context", TemplateContext: "template-context" }
  const rediscovered = [...new Set(report.findings.map((f) => classes[f.signature.replace("PropertyError:", "")]).filter(Boolean))].sort()
  writeFileSync(1, `${JSON.stringify({ lowerer: path, seed: Number(seed), ...report, rediscovered })}\n`)
}
