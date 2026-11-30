import { referenceModules } from "../../test/vip7-reference.mjs"
// run-seconds: 300
import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { resolve, dirname, sep } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { spawnSync } from "node:child_process"
import { Effect } from "effect"

const here = dirname(fileURLToPath(import.meta.url))
// Same verified install as inventory.mjs, so the printed versions name the inventoried Effect.
// Everything resolves inside that directory; its basename need not be node_modules.
const modules = referenceModules(process.env.VIP7_PINNED_NODE_MODULES)
const manifest = name => JSON.parse(readFileSync(resolve(modules, name, "package.json"), "utf8"))
const run = (command, args) => {
  const child = spawnSync(command, args, { cwd: here, encoding: "utf8", timeout: 240000 })
  assert.ifError(child.error)
  assert.equal(child.status, 0, `${command}: ${child.stdout}\n${child.stderr}`)
}
mkdirSync(resolve(here, "typescript/node_modules"), { recursive: true })
rmSync(resolve(here, "typescript/node_modules/effect"), { recursive: true, force: true })
symlinkSync(resolve(modules, "effect"), resolve(here, "typescript/node_modules/effect"), "dir")
run(process.execPath, [resolve(modules, "typescript", manifest("typescript").bin.tsc), "-p", "typescript/tsconfig.json"])
assert.equal(readFileSync(resolve(here, "typescript/out/main.d.ts"), "utf8"), readFileSync(resolve(here, "out/main.d.ts"), "utf8"))
await import("./inventory.mjs")
const actual = await import("./out/main.js")
const reference = await import("./typescript/out/main.js")
// Self-reference through effect's own exports map, so no node_modules lookup can reach a parent install.
const referenceEffectPath = createRequire(resolve(modules, "effect/package.json")).resolve("effect/Effect")
assert.ok(referenceEffectPath.startsWith(realpathSync(resolve(modules, "effect")) + sep), referenceEffectPath)
const referenceEffect = await import(pathToFileURL(referenceEffectPath))
const serial = value => JSON.parse(JSON.stringify(value, (_key, item) => {
  if (item instanceof Error) return { name: item.name, message: item.message, ...(item instanceof AggregateError ? { errors: item.errors } : {}) }
  if (item === undefined) return { $undefined: true }
  if (typeof item === "bigint") return { $bigint: String(item) }
  if (typeof item === "number" && !Number.isFinite(item)) return { $number: String(item) }
  return item
}))
const actualExit = serial(Effect.runSyncExit(actual.main()))
const referenceExit = serial(referenceEffect.runSyncExit(reference.main()))
assert.deepEqual(actualExit, referenceExit)
assert.equal(actualExit._tag, "Success")
console.log(`ok pinned TypeScript ${manifest("typescript").version} / Effect ${manifest("effect").version} complete retained inventory types and Exit`)
