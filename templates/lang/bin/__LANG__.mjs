#!/usr/bin/env node
import { main } from "vibelang-lang-cli"
process.exitCode = await main(process.argv.slice(2), undefined, { name: "__LANG__", definition: new URL("../generated/language.json", import.meta.url) })
