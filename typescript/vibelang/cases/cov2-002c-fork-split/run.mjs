// run-seconds: 180
import { referenceModules } from "../../test/vip7-reference.mjs"
import assert from "node:assert/strict"
import { Effect } from "effect"
import { main } from "./out/main.js"
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
// The native twin type-checks and runs on the locked stock install, not on the runtime's Effect.
const modules = referenceModules()
const twin = fileURLToPath(new URL("./typescript", import.meta.url))
mkdirSync(join(twin,"node_modules"),{recursive:true})
rmSync(join(twin,"node_modules/effect"),{recursive:true,force:true})
symlinkSync(join(modules,"effect"),join(twin,"node_modules/effect"),"dir")
const checked=spawnSync(process.execPath,[join(modules,"typescript/bin/tsc"),"-p",twin,"--outDir",join(twin,".cache/stock")],{encoding:"utf8",timeout:60000})
assert.equal(checked.error,undefined)
assert.equal(checked.status,0,checked.stdout+checked.stderr)
const { main: native }=await import("./typescript/.cache/stock/main.js")
const referenceEffect=await import(pathToFileURL(createRequire(join(dirname(modules),"package.json")).resolve("effect/Effect")))
const actual = await Effect.runPromiseExit(main())
const reference = await referenceEffect.runPromiseExit(native())
assert.equal(actual._tag, reference._tag)
assert.equal(actual._tag, "Success")
assert.deepEqual(actual.value, reference.value)
assert.deepEqual(actual.value, [["started",["build","run","handle","recovered worker 1"]],["Failure","no id",[]]])
console.log("cov2-002c twins agree")
