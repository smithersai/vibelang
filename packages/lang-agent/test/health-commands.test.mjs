// Documented commands that do not start their line (design 14, feature 8, step 3): health reads every place the bin
// starts a shell segment, after `VAR=value` prefixes, across `\` continuations, in fences indented in a list item and
// in inline spans of any backtick length. It never reports less than `skill --check` (checkMarkdown) on the same page.
import assert from "node:assert/strict"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { checkMarkdown } from "vibelang-lang-skill"
import { inspectHealth } from "vibelang-lang-agent/health"
import { copy } from "./fixtures/health/support.mjs"

let project, loaded, context, result, lines
const key = (d) => `${d.line}:${d.column} ${d.code}`
const col = (line, needle) => lines[line - 1].indexOf(needle) + 1
const readme = [
  "# commands", "",
  "```sh",
  "cd somewhere && vibe-lang check --bogus1", // 4
  "FOO=1 BAR=\"a b\" vibe-lang check --bogus2", // 5
  "tweet-fixture compile x.tweet \\", // 6
  "  --bogus3", // 7
  "vibe-lang --version", // 8
  "vibe-lang run x.tweet -- --not-a-kit-flag", // 9
  "vibe-lang check --json | jq . ; vibe-lang nopecmd", // 10
  "make && tweet-fixture <command>", // 11
  "```", "",
  "- a list item", "",
  "    ```sh", "    vibe-lang check --bogus4", "    ```", "", // 17
  "Inline ``vibe-lang `weird` --x`` and `vibe-lang check --bogus5=1`.", // 20
  "",
  "```js", "const s = `vibe-lang inside-template --bogus6`", "```", "",
].join("\n")

before(async () => {
  project = await copy("tweet", { build: false })
  project.write("README.md", readme)
  lines = readme.split("\n")
  ;({ loaded, context } = await project.load())
  result = await inspectHealth(loaded, context)
})
after(() => project?.cleanup())

const readmeLK0504 = () => result.report.failures.filter((d) => d.file === "README.md" && d.code === "LK0504").map(key)

test("compound lines, env prefixes, continuations, list-indented fences and long inline spans are read", () => {
  assert.deepEqual(readmeLK0504(), [
    `4:${col(4, "--bogus1")} LK0504`,
    `5:${col(5, "--bogus2")} LK0504`,
    `7:${col(7, "--bogus3")} LK0504`,
    `10:${col(10, "nopecmd")} LK0504`,
    `11:${col(11, "<command>")} LK0504`,
    `17:${col(17, "--bogus4")} LK0504`,
    `20:${col(20, "`weird`")} LK0504`,
    `20:${col(20, "--bogus5")} LK0504`,
  ])
  const claims = result.claims.filter((c) => c.kind === "command").map((c) => c.line)
  assert.deepEqual(claims, [4, 5, 6, 8, 9, 10, 17, 20, 20], "a placeholder command and a template literal are no claims")
  // Line 11 is no claim of health's own, but skill --check rejects the placeholder, so health reports it too.
})

test("health reports every LK0504 that skill --check reports on the same page, once", async () => {
  const [page] = await checkMarkdown(loaded, [join(project.root, "README.md")], { ...context, bins: [context.bin, "vibe-lang"] })
  const skill = page.failures.filter((d) => d.code === "LK0504").map(key)
  assert.ok(skill.includes(`4:${col(4, "--bogus1")} LK0504`), "skill --check sees the compound line too")
  for (const k of skill) assert.ok(readmeLK0504().includes(k), `${k} is missing from health`)
  assert.equal(new Set(readmeLK0504()).size, readmeLK0504().length)
})
