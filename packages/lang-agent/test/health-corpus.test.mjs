// The corpus half of feature 8 (design 12): `ok` must pass, `gap <CODE>` must fail with that code (a gap that now
// passes, or fails with another code, is LK0506), `pending` is counted, and failing programs form the backlog,
// grouped by code and sorted by count. Only corpus/*.<ext> is read, not subdirectories.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { join } from "node:path"
import CODES from "vibelang-lang/codes.json" with { type: "json" }
import { health } from "vibelang-lang-agent/health"
import { copy, HERE } from "./fixtures/health/support.mjs"

let project, report
const corpusFailures = (r) => r.failures.filter((d) => d.file.startsWith("corpus/"))

before(async () => {
  project = await copy("tweet", { overlay: join(HERE, "backlog") })
  const { loaded, context } = await project.load()
  report = await health(loaded, context)
})
after(() => project?.cleanup())

test("the seeded corpus gives its backlog grouped by code, most frequent first", () => {
  assert.deepEqual(report.corpus.backlog, [
    { code: "LK0102", count: 4, files: ["corpus/gap-list-a.tweet", "corpus/gap-list-b.tweet", "corpus/gap-list-c.tweet", "corpus/gap-unquoted.tweet"] },
    { code: "LK0101", count: 2, files: ["corpus/gap-key-colour.tweet", "corpus/gap-key-mood.tweet"] },
    { code: "LK0105", count: 1, files: ["corpus/pending-no-about.tweet"] },
    { code: "TW2101", count: 1, files: ["corpus/gap-rule-length.tweet"] },
  ])
  assert.deepEqual({ ...report.corpus, backlog: undefined }, { total: 10, ok: 1, gaps: 7, pending: 2, failing: 8, backlog: undefined })
})

test("gaps that fail with their code and pending programs are not failures of the report", () => {
  assert.deepEqual(report.failures, [])
  assert.equal(report.ok, true)
})

test("corpus programs are checked one by one: a name in one program does not resolve in another", () => {
  // corpus/ok-plain.tweet declares a tweet `Short`; corpus/pending-thread.tweet declares a thought `Short`.
  assert.ok(!report.corpus.backlog.some((b) => b.files.includes("corpus/pending-thread.tweet")))
})

test("a stale gap, a gap failing with another code, an ok program that fails and a missing marker are reported", async () => {
  project.write("corpus/gap-list-a.tweet", project.read("corpus/gap-list-a.tweet").replace("never emoji", 'never "emoji"'))
  project.write("corpus/gap-key-mood.tweet", project.read("corpus/gap-key-mood.tweet").replace("gap LK0101", "gap LK0105"))
  project.write("corpus/broken-ok.tweet", '// corpus: ok\nvoice G {\n  handle "@g"\n}\n')
  project.write("corpus/unmarked.tweet", 'voice H {\n  about "h"\n}\n')
  project.write("corpus/lower.tweet", project.read("corpus/gap-list-b.tweet").replace("gap LK0102", "gap lk0102"))
  project.write("corpus/sub/deep.tweet", 'voice J {\n  handle "@j"\n}\n') // not corpus/*.tweet: neither counted nor checked
  const { loaded, context } = await project.load()
  const r = await health(loaded, context)
  assert.deepEqual(corpusFailures(r).map((d) => `${d.file}:${d.line} ${d.code}`), [
    "corpus/broken-ok.tweet:2 LK0105",
    "corpus/gap-key-mood.tweet:1 LK0506",
    "corpus/gap-list-a.tweet:1 LK0506",
    "corpus/lower.tweet:1 LK0506",
    "corpus/unmarked.tweet:1 LK0506",
  ])
  assert.match(corpusFailures(r)[1].text, /marked `gap LK0105` but fails with LK0101 instead/)
  assert.match(corpusFailures(r)[2].text, /marked `gap LK0102` but now passes/)
  assert.match(corpusFailures(r)[3].text, /marked `gap lk0102`, but `lk0102` is not a diagnostic code; codes are upper case/)
  assert.match(corpusFailures(r)[4].text, /has no `\/\/ corpus: ok`/)
  assert.equal(r.corpus.total, 13)
  // ok counts `ok` programs that pass: ok-plain passes, broken-ok fails (before, both were counted as ok).
  assert.deepEqual([r.corpus.ok, r.corpus.failing], [1, 9])
  assert.ok(!JSON.stringify(r).includes("deep.tweet"))
  assert.equal(r.ok, false)
})

test("codes.json's LK0506 example: the Bad corpus program is reported, the Good one is not", async () => {
  assert.ok(CODES.LK0506.bad && CODES.LK0506.good)
  const at = (r) => corpusFailures(r).filter((d) => d.file === "corpus/lk0506.tweet").map((d) => `${d.line}:${d.column} ${d.code} ${d.text}`)
  project.write("corpus/lk0506.tweet", `${CODES.LK0506.bad}\n`)
  // The Bad example is the stale gap the code's title names: a program marked as a gap that now passes.
  assert.deepEqual(at(await health(...Object.values(await project.load()))), ["1:1 LK0506 corpus/lk0506.tweet is marked `gap LK0105` but now passes. Change its marker to `// corpus: ok`."])
  project.write("corpus/lk0506.tweet", `${CODES.LK0506.good}\n`)
  assert.deepEqual(at(await health(...Object.values(await project.load()))), [])
})
