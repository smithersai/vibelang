// run-seconds: 120
// VIP-43: rules 4312 and 4313 are vibelang prove's. The ordinary compile
// accepts main.vibe, which is this case's first assertion, and step 1 of
// vibelang prove reports the errors of expected/stdout.txt for it.
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { proveStepOne } from "../_vip43-prove.mjs"

proveStepOne(dirname(fileURLToPath(import.meta.url)))
