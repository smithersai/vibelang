// Prints the coverage table of the stdlib VIPs (58, 61, 67-73): each name a
// VIP's tables specify, whether its runtime module exports it, and the test
// that exercises it (tests/support/stdlib-spec-tests.ts, checked by
// tests/stdlib-spec-coverage.test.ts).
// Usage, from packages/runtime after a build: bun tests/support/stdlib-coverage.ts
import { join } from "node:path"
import { specified } from "./stdlib-spec.js"
import { exercised } from "./stdlib-spec-tests.js"

const rows: Array<string> = []
for (const s of specified()) {
  let value: unknown = await import(join(import.meta.dir, "..", "..", "dist", "experimental", `${s.module}.js`))
  for (const key of s.path) value = (value as { readonly [key: string]: unknown } | undefined)?.[key]
  const entry = exercised[s.name]
  const tested = entry === undefined
    ? "**none**"
    : `\`${entry.file}\`: ${entry.test.replace(/\|/g, "\\|")}${entry.via === undefined ? "" : ` (through \`${entry.via}\`)`}`
  rows.push(`| ${s.vip.replace(/^0+/, "")} | \`${s.name}\` | ${value === undefined ? "**no**" : "yes"} | ${tested} |`)
}
console.log(["| VIP | Specified | Present | Tested by |", "| --- | --- | --- | --- |", ...rows].join("\n"))
