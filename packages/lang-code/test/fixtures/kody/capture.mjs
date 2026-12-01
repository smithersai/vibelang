// Captures the kody golden once from kodylang's own built lowerer, read-only (design 5.6, gate item 4):
//   node packages/lang-code/test/fixtures/kody/capture.mjs
// The repository is LANG_KIT_KODY_REPO, else ../../roninjin10/kodylang relative to this checkout. Nothing is built,
// installed or written there; dist/compiler/Lower.js must not be older than src/compiler/Lower.vibe.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url)), repoRoot = resolve(here, "../../../../..")
const kody = resolve(process.env.LANG_KIT_KODY_REPO ?? join(repoRoot, "../../roninjin10/kodylang"))
const built = join(kody, "dist/compiler/Lower.js"), src = join(kody, "src/compiler/Lower.vibe")
if (!existsSync(built)) throw new Error(`kodylang's built lowerer is missing at ${built}`)
if (statSync(built).mtimeMs < statSync(src).mtimeMs) throw new Error("kodylang's dist/compiler/Lower.js is older than its source; refusing a stale build")
const { Effect } = await import(pathToFileURL(createRequire(join(kody, "package.json")).resolve("effect")).href)
const { lower } = await import(pathToFileURL(built).href)
const source = readFileSync(join(kody, "kody/ontology.kody"), "utf8")
const exit = Effect.runSync(Effect.result(lower(source, { file: "ontology.kody" })))
if (exit._tag !== "Success") throw new Error(`kodylang rejected ontology.kody: ${JSON.stringify(exit.failure)}`)
const sha = (t) => createHash("sha256").update(t).digest("hex")
const commit = execFileSync("git", ["-C", kody, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
writeFileSync(join(here, "ontology.kody"), source)
writeFileSync(join(here, "golden.vibe"), exit.success)
writeFileSync(join(here, "reference.json"), JSON.stringify({
  "//": "Written once by capture.mjs from kodylang's built lowerer. Do not edit.",
  repository: "roninjin10/kodylang", commit, input: "kody/ontology.kody",
  sha256: { "ontology.kody": sha(source), "golden.vibe": sha(exit.success), "dist/compiler/Lower.js": sha(readFileSync(built)) },
}, null, 2) + "\n")
writeFileSync(join(here, "LICENSE"), `ontology.kody is copied from roninjin10/kodylang (commit ${commit}) and golden.vibe is its lowerer's\noutput. Both are distributed under kodylang's license, reproduced below.\n\n${readFileSync(join(kody, "LICENSE"), "utf8")}`)
console.log(`kody capture: ${source.split("\n").length} lines in, ${exit.success.split("\n").length} lines out, commit ${commit.slice(0, 12)}`)
