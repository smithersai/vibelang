// Feature 8, the negative half: the frozen fucorytweetlang README documents the domain commands its bin implements, so
// they are true claims once the definition declares them (cli.commands). None of those lines may be LK0504, and the
// lines must really have been read as command claims (otherwise the test would pass vacuously). Whatever else the
// frozen docs yield is recorded, not required to fail.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { join } from "node:path"
import { inspectHealth } from "vibelang-lang-agent/health"
import { copy, DOMAIN_COMMANDS, HERE } from "./fixtures/health/support.mjs"

let project, result, readme

before(async () => {
  project = await copy("tweet", { overlay: join(HERE, "true-claims") })
  const { loaded, context } = await project.load()
  result = await inspectHealth(loaded, context)
  readme = project.read("README.md").split("\n")
})
after(() => project?.cleanup())

const documents = (claim, name) => new RegExp(`^(?:npx )?tweet-fixture ${name.replace(" ", "\\s+")}(?:\\s|$)`).test(claim.text)

test("the frozen README documents every domain command of the fixture's definition", () => {
  for (const name of DOMAIN_COMMANDS) assert.ok(readme.some((l) => new RegExp(`tweet-fixture ${name}(\\s|$)`).test(l)), name)
})

test("each domain command is read as a claim, flags included, and none of those lines is LK0504", () => {
  const commands = result.claims.filter((c) => c.kind === "command" && c.file === "README.md")
  for (const name of DOMAIN_COMMANDS) {
    const lines = commands.filter((c) => documents(c, name))
    assert.ok(lines.length > 0, `${name} was read as a claim`)
    for (const c of lines) {
      const hits = result.report.failures.filter((d) => d.code === "LK0504" && d.file === "README.md" && d.line === c.line)
      assert.deepEqual(hits, [], `${name} at README.md:${c.line}`)
    }
  }
  // The bracketed usage lines are read with their flags: `draft` documents ten of them, all declared.
  const draft = commands.find((c) => documents(c, "draft") && c.text.includes("[--voice"))
  assert.ok(draft, "the draft usage line")
  assert.equal(draft.text.match(/--[a-z-]+/g).length, 10)
})

test("what else the frozen docs yield is genuine drift against the kit's own command table", () => {
  // Recorded, not required: the old CLI's `compile --out` and `run --runtime` are not flags of the kit's commands.
  const found = result.report.failures.map((d) => `${d.file}:${d.line} ${d.code} ${d.text}`)
  for (const d of result.report.failures) {
    assert.equal(d.code, "LK0504", found.join("\n"))
    assert.ok(/^tweet-fixture (compile|run) /.test(readme[d.line - 1]), `${d.line}: ${readme[d.line - 1]}`)
  }
})
