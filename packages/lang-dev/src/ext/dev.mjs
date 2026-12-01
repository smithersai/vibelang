// vibelang-lang-dev/ext/dev (design 10.5): the `fmt` and `test` commands.
import { fmt } from "../dev/fmt.mjs"
import { test } from "../dev/test.mjs"

export const extension = { id: "dev", commands: [fmt, test] }
