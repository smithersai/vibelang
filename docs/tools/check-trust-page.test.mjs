// Property tests for check-trust-page.mjs. Run: node --test docs/tools/check-trust-page.test.mjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import fc from "fast-check"
import { body, placeholders, problems, staleLines } from "./check-trust-page.mjs"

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

// Counts of every size, with and without a thousands separator: the stale copies that were missed held small ones.
const count = fc.integer({ min: 0, max: 9_999_999 }).map((n) => n.toLocaleString("en-US"))
const commit = fc.stringMatching(/^[0-9a-f]{12}$/).map((sha) => "`" + sha + "`")
const outcome = fc.record({ fail: count, pending: count, word: fc.constantFrom("Not run", "passed", "Run not finished", "all pass") })
const page = fc.record({
  title: fc.stringMatching(/^[A-Z][a-z]{2,8}( [a-z]{2,8}){0,4}$/),
  commit,
  rows: fc.array(outcome, { minLength: 2, maxLength: 8 }),
}).map(({ title, commit, rows }) => ({ title, commit, rows }))
const render = ({ title, commit, rows }) => `# ${title}\n\nMeasured at commit ${commit}.\n\n` +
  rows.map((row, index) => `| Suite ${index} | ${row.fail} fail, ${row.pending} pending | ${row.word} |`).join("\n") + "\n"
// The site generator adds front matter and keeps the body.
const generate = (source) => `---\ntitle: "x"\ndescription: "y --- z"\n---\n\n${source}`

test("fast-check: a regenerated copy has no stale line", () => {
  fc.assert(fc.property(page, (p) => assert.deepEqual(staleLines(render(p), generate(render(p))), [])), options)
})

test("fast-check: a copy generated before any one fact changed is reported on the changed line", () => {
  const change = fc.constantFrom("title", "commit", "fail", "pending", "word", "swap-in-row", "swap-rows", "drop-row")
  fc.assert(fc.property(page, change, fc.nat(), fc.nat(), commit, count, (before, field, pick, other, newCommit, newCount) => {
    const after = { ...before, rows: before.rows.map((row) => ({ ...row })) }
    const at = pick % after.rows.length
    const row = after.rows[at]
    let line = 5 + at
    if (field === "title") { after.title += " now"; line = 1 }
    else if (field === "commit") { after.commit = newCommit; line = 3 }
    else if (field === "fail") row.fail = newCount
    else if (field === "pending") row.pending = newCount
    else if (field === "word") row.word = row.word === "Not run" ? "passed" : "Not run"
    // Review round 3: "12 fail, 21 pending" against "21 fail, 12 pending" keeps every count on the page.
    else if (field === "swap-in-row") [row.fail, row.pending] = [row.pending, row.fail]
    else if (field === "swap-rows") {
      const to = other % after.rows.length
      const [a, b] = [after.rows[at].fail, after.rows[to].fail]
      after.rows[at].fail = b
      after.rows[to].fail = a
      line = 5 + Math.min(at, to)
      fc.pre(a !== b)
    } else { after.rows.splice(at, 1); line = undefined }
    fc.pre(render(after) !== render(before))
    const report = staleLines(render(after), generate(render(before)), 100)
    assert.ok(report.length > 0, "an outdated copy was accepted")
    if (line !== undefined) assert.ok(report.some((entry) => entry.startsWith(`line ${line}:`)), `line ${line} not in ${JSON.stringify(report)}`)
  }), options)
})

test("a copy with one outcome swapped between two columns is stale", () => {
  const source = "# T\n\n| Cases | 12 fail, 21 pending |\n| Fuzz | 932 targets, Not run |\n"
  assert.deepEqual(staleLines(source, generate(source)), [])
  assert.equal(staleLines(source, generate(source.replace("12 fail, 21 pending", "21 fail, 12 pending"))).length, 1)
  assert.equal(staleLines(source.replace("Not run", "passed"), generate(source)).length, 1)
  assert.equal(staleLines(source.replace("4,177", "14,177"), generate(source)).length, 0)
  assert.equal(body("no front matter\n"), "no front matter\n")
})

test("the checkout has no placeholder and its site trust page matches the source", () => {
  assert.deepEqual(problems(fileURLToPath(new URL("../../", import.meta.url))), [])
})
