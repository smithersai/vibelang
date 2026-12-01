import { createRequire } from "node:module"
import { existsSync } from "node:fs"
import { Effect } from "effect"
const require = createRequire(import.meta.url)
const { main } = require("./out/main.cjs")
console.log(await Effect.runPromise(main()), existsSync(new URL("./out/main.d.cts", import.meta.url)))
