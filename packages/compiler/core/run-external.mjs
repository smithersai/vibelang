// Synchronous Node hooks service both import and require. A separately
// configured project discovered after registration can have asynchronous ESM
// plugins; use a compiler process so loading them never blocks their own loop.
import { writeFileSync } from "node:fs"
import { serialize } from "node:v8"
import { loadPlugins } from "./index.mjs"
import { compileRuntime } from "./run-project.mjs"

const [tsconfig, language, file] = process.argv.slice(2)
const plugins = language ? await loadPlugins(language) : []
writeFileSync(3, serialize(compileRuntime(tsconfig || undefined, plugins, [file])))
