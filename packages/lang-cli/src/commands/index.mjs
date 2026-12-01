import build from "./build.mjs"
import check from "./check.mjs"
import compile from "./compile.mjs"
import explain from "./explain.mjs"
import registry from "./registry.mjs"
import run from "./run.mjs"
import schema from "./schema.mjs"

export const commands = [compile, check, run, build, schema, explain, registry]
