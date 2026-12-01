// Captures the tweet goldens once from fucorytweetlang's hand-written lowerer (dist/compiler/Lower.js), read-only.
//
//   node scripts/lang-kit/tweet-goldens.mjs --write   write packages/lang/test/cases/tweet/
//   node scripts/lang-kit/tweet-goldens.mjs           compare a fresh capture with the committed goldens
//
// Inputs: the PROGRAM of fucorytweetlang's src/compiler/Lower.test.vibe and the three examples of the tweet fixture.
// The repository is LANG_KIT_TWEET_REPO, else ../../roninjin10/fucorytweetlang. Nothing is built or written there.
// Exit codes: 0 ok, 1 drift, 3 the repository or its built lowerer is absent or stale.
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const out = join(repoRoot, "packages/lang/test/cases/tweet")
const fixture = join(repoRoot, "packages/lang-cli/test/fixtures/tweet")
const tweetRepo = resolve(process.env.LANG_KIT_TWEET_REPO ?? join(repoRoot, "../../roninjin10/fucorytweetlang"))
const built = join(tweetRepo, "dist/compiler/Lower.js"), source = join(tweetRepo, "src/compiler/Lower.vibe")
if (!existsSync(built)) (console.error("tweet-goldens: fucorytweetlang's dist/compiler/Lower.js is absent"), process.exit(3))
if (statSync(built).mtimeMs < statSync(source).mtimeMs) (console.error("tweet-goldens: dist/compiler/Lower.js is older than src/compiler/Lower.vibe"), process.exit(3))
const require = createRequire(join(tweetRepo, "package.json"))
const { Effect } = await import(pathToFileURL(require.resolve("effect")).href)
const { lower } = await import(pathToFileURL(built).href)

const test = readFileSync(join(tweetRepo, "src/compiler/Lower.test.vibe"), "utf8")
const program = /const PROGRAM = `([^`]*)`/.exec(test)[1]
const inputs = { "lower-test": program }
for (const name of ["shower-thought", "launch-thread", "with-main"]) inputs[name] = readFileSync(join(fixture, "examples", `${name}.tweet`), "utf8")

let commit = "unknown"
try { commit = execFileSync("git", ["-C", tweetRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() } catch {}
const files = {}
for (const [name, text] of Object.entries(inputs)) {
  const result = Effect.runSync(lower(text, { runtime: "fucorytweetlang" }))
  files[`${name}.tweet`] = text
  files[`${name}.reference.vibe`] = result.code
  files[`${name}.reference.json`] = JSON.stringify({ declarations: result.declarations }, null, 2) + "\n"
}
files["reference.json"] = JSON.stringify({
  "//": "Captured by scripts/lang-kit/tweet-goldens.mjs --write from fucorytweetlang's dist/compiler/Lower.js. Do not edit.",
  repository: "roninjin10/fucorytweetlang", commit,
  lowerer: createHash("sha256").update(readFileSync(source)).digest("hex"),
}, null, 2) + "\n"
if (process.argv.includes("--write")) {
  mkdirSync(out, { recursive: true })
  for (const [path, text] of Object.entries(files)) writeFileSync(join(out, path), text)
  console.log(`tweet-goldens: wrote ${Object.keys(files).length} files from fucorytweetlang ${commit.slice(0, 12)}`)
} else {
  const drift = Object.keys(files).filter((p) => p !== "reference.json" && (!existsSync(join(out, p)) || readFileSync(join(out, p), "utf8") !== files[p]))
  for (const p of drift) console.log(`drift: ${p}`)
  console.log(`tweet-goldens: ${drift.length ? `${drift.length} drifted` : "no drift"}`)
  process.exit(drift.length ? 1 : 0)
}
