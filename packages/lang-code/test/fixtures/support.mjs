// Shared by the code-forms tests: the eth slice (as its package loads it) and the kody port.
import { compileDefinition } from "vibelang-lang"
import { readDefinition } from "../../../lang-dsl/src/node.mjs"

export const ethDir = new URL("../../../lang-cli/test/fixtures/eth/", import.meta.url)
export const ethDefinition = readDefinition(new URL("language.lang", ethDir).href)
export const eth = compileDefinition(ethDefinition)
export const hooks = (await import(new URL("language.hooks.mjs", ethDir).href)).default
export const kody = compileDefinition((await import("./kody/language.mjs")).default)
export const at = (d) => `${d.code} ${d.line}:${d.column}`
/** lowerAsync options with the slice's own hooks and loaders. */
export const withHooks = (extra = {}) => ({ hooks, services: { loaders: hooks.loaders }, ...extra })
