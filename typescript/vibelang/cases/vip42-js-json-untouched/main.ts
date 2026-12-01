// expect-clean
// VIP-42: a JavaScript file and a JSON file have no directive. Each file below starts with the line and holds what a .vibe file refuses (EK0401, a throw in a plain function), so a clean compile shows they kept their own language.
import { plain } from "./script.js"
import { plainModule } from "./module.mjs"
import data from "./data.json" with { type: "json" }

export const total: number = plain(1) + plainModule(2) + data.n
