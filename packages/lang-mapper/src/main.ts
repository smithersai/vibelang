// The vibelang-lang-mapper command: serve the protocol on stdio, or print one projection.
import { print } from "./print.ts"
import { serve } from "./server.ts"

const args = process.argv.slice(2)
const source = process.env.VIBELANG_LANG_MAPPER_DIAGNOSTIC_SOURCE || undefined
if (args[0] === "--print" && args.length === 3) {
  process.stdout.write(await print(args[1], args[2], source))
} else if (args.length === 0) {
  await serve(source)
} else {
  process.stderr.write("usage: vibelang-lang-mapper [--print composition.lang file]\n")
  process.exitCode = 2
}
