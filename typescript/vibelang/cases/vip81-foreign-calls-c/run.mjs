// run-seconds: 120 (a 60-second cc build, then a 60-second Bun run)
// Builds image.c into a shared library and runs the compiled case under Bun:
// vibelang-runtime/ffi has no Node backend yet (VIP-81, open).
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
console.log(JSON.stringify(await Effect.runPromise(main())))
console.log(JSON.stringify(await Effect.runPromise(denied())))
`)
process.stdout.write(run("bun", [driver], { cwd: dir, env: { ...process.env, VIBE_FFI_LIBRARY_PATH: out } }))
