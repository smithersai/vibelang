// Property tests for check-trust-page.mjs. Run: node --test docs/tools/check-trust-page.test.mjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import fc from "fast-check"
import { facts, placeholders, problems, staleFacts } from "./check-trust-page.mjs"

const options = { seed: 20261201, numRuns: 300 }
// Lines of a page that hold no placeholder: prose, table rows, the harness's lowercase `@@result` marker, e-mail-like text.
const cleanLine = fc.oneof(
  fc.stringMatching(/^[a-z ,.`|#*()0-9-]{0,60}$/),
  fc.constantFrom("| Result | @@result 3 |", "a@@b", "@@ @@", "@@lower_case@@", "user@@EXAMPLE", "@@1ABC@@"),
)
const token = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,18}$/).map((name) => `@@${name}@@`)

test("fast-check: a page reports exactly the placeholders that were left in it, each on its line", () => {
  fc.assert(fc.property(
    fc.array(cleanLine, { minLength: 1, maxLength: 30 }),
    fc.array(fc.tuple(fc.nat(), token, fc.constantFrom("", "| Evidence | ", "- ")), { maxLength: 6 }),
    (lines, inserts) => {
      const page = [...lines]
      const expected = []
      for (const [at, name, prefix] of inserts) {
        const index = at % page.length
        page[index] = prefix + name + " " + page[index]
        expected.push({ line: index + 1, token: name })
      }
      const sort = (list) => list.map((hit) => `${hit.line} ${hit.token}`).sort()
      assert.deepEqual(sort(placeholders(page.join("\n"))), sort(expected))
    },
  ), options)
})

const count = fc.integer({ min: 1000, max: 9_999_999 }).map((n) => n.toLocaleString("en-US"))
const commit = fc.stringMatching(/^[0-9a-f]{12}$/).map((sha) => "`" + sha + "`")
const page = fc.record({
  title: fc.stringMatching(/^[A-Z][a-z]{2,8}( [a-z]{2,8}){0,4}$/),
  commit,
  counts: fc.uniqueArray(count, { minLength: 1, maxLength: 8 }),
}).map(({ title, commit, counts }) => ({ title, commit, counts,
  text: `# ${title}\n\nMeasured at commit ${commit}.\n\n` + counts.map((n) => `| Suite | ${n} cases |`).join("\n") + "\n" }))
// The site generator adds front matter and keeps the body.
const generate = (source) => `---\ntitle: "x"\n---\n\n${source}`

test("fast-check: a regenerated copy has no stale fact", () => {
  fc.assert(fc.property(page, ({ text }) => assert.deepEqual(staleFacts(text, generate(text)), [])), options)
})

test("fast-check: a copy generated before the title, the commit or one count changed is reported", () => {
  fc.assert(fc.property(page, fc.constantFrom("title", "commit", "count"), fc.nat(), commit, count, (before, field, pick, newCommit, newCount) => {
    const old = before.counts[pick % before.counts.length]
    const [from, to] = field === "title" ? [`# ${before.title}`, `# ${before.title} now`]
      : field === "commit" ? [before.commit, newCommit] : [old, newCount]
    fc.pre(from !== to && !before.text.includes(to))
    const after = before.text.replace(from, to)
    const report = staleFacts(after, generate(before.text))
    assert.ok(report.includes(`missing ${to}`), `missing ${to} not in ${JSON.stringify(report)}`)
    assert.ok(report.includes(`stale ${from}`), `stale ${from} not in ${JSON.stringify(report)}`)
  }), options)
})

test("facts reads the commits and the separated counts", () => {
  assert.deepEqual(facts("# Why we trust Vibe works\n\n4,177 cases at `49a44436bb26`, 17 projects, 1,359,501 lines\n"),
    ["`49a44436bb26`", "4,177", "1,359,501"])
})

test("the checkout has no placeholder and its site trust page matches the source", () => {
  assert.deepEqual(problems(fileURLToPath(new URL("../../", import.meta.url))), [])
})
