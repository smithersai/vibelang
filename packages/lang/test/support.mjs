// Shared by the core tests: the two fixture definitions, loaded the way a language package loads them.
import { readFileSync } from "node:fs"
import { compileDefinition } from "../src/index.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

export const fixtureDir = (name) => new URL(`../../lang-cli/test/fixtures/${name}/`, import.meta.url)
export const tweetDefinition = readDefinition(new URL("language.lang", fixtureDir("tweet")).href)
export const ethDefinition = readDefinition(new URL("language.lang", fixtureDir("eth")).href)
export const tweet = compileDefinition(tweetDefinition)
export const eth = compileDefinition(ethDefinition)
export const read = (url) => readFileSync(url, "utf8")
export const at = (d) => `${d.code} ${d.line}:${d.column}`
