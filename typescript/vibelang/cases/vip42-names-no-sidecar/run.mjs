import { existsSync, readdirSync } from "node:fs"
const here = new URL(".", import.meta.url)
const named = (directory) => readdirSync(new URL(directory, here)).filter((name) => name.startsWith("x.")).sort().join(" ")
console.log("beside the source:", named("."))
console.log("under outDir:", named("out/"))
console.log("the .vibe twin has a sidecar:", existsSync(new URL("twin.d.vibe.ts", here)))
