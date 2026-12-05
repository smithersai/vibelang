// run-seconds: 180 (a 60-second cc build, then a 60-second run under each runtime that has an FFI backend)
// Builds image.c into a shared library and runs the compiled case under each
// runtime with an FFI backend (VIP-81, open): Bun, and a Node that has the
// experimental node:ffi builtin. At least one must be present, and they must
// print the same lines.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const out = path.join(dir, "out")
const suffix = process.platform === "darwin" ? "dylib" : process.platform === "win32" ? "dll" : "so"
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, ...options })
  if (result.error) throw new Error(`${command}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}\n${result.stdout}${result.stderr}`)
  return result.stdout
}

run("cc", ["-std=c11", "-shared", "-fPIC", "-O2", path.join(dir, "image.c"), "-o", path.join(out, `libvip81image.${suffix}`)])
const driver = path.join(out, "drive.mjs")
fs.writeFileSync(driver, `import * as Effect from "effect/Effect"
import { denied, main } from "./main.js"
// denied() runs first: nothing has loaded the library when it is refused.
console.log(JSON.stringify(await Effect.runPromise(denied())))
console.log(JSON.stringify(await Effect.runPromise(main())))
console.log(JSON.stringify(await Effect.runPromise(denied())))
`)
const env = { ...process.env, VIBE_FFI_LIBRARY_PATH: out }
const available = (command, args) => spawnSync(command, args, { timeout: 60_000 }).status === 0
const outputs = []
if (available("bun", ["--version"])) outputs.push(["bun", run("bun", [driver], { cwd: dir, env })])
if (process.allowedNodeEnvironmentFlags.has("--experimental-ffi")) {
  outputs.push(["node --experimental-ffi", run(process.execPath, ["--experimental-ffi", "--no-warnings", driver], { cwd: dir, env })])
}
if (outputs.length === 0) throw new Error("no runtime with an FFI backend: install Bun, or use a Node that has --experimental-ffi")
for (const [runtime, text] of outputs) {
  if (text !== outputs[0][1]) throw new Error(`${runtime} printed\n${text}\nbut ${outputs[0][0]} printed\n${outputs[0][1]}`)
}
process.stderr.write(`ran under: ${outputs.map(([runtime]) => runtime).join(", ")}\n`)
process.stdout.write(outputs[0][1])
