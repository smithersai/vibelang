// contextSlice on the shared tweet fixture (design 10.8, feature 9): weights, budget, omitted list, foci, stability.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { countTokens } from "vibelang-lang-cli/tokens"
import { contextSlice } from "vibelang-lang-agent/context"

const loaded = await loadLanguage({ cwd: tweetFixture() })
const slice = (focus, budget, files) => contextSlice(loaded, { focus, budget, ...(files ? { files } : {}) })
const ids = (items) => items.map((i) => i.id)
const lastLine = (text) => text.trimEnd().split("\n").at(-1)

test("--focus TweetSpec --budget 600 holds Voice, Thought, Rubric, FitsFormat and publish within the budget", async () => {
  const s = await slice("TweetSpec", 600)
  assert.ok(s.tokens <= 600, `${s.tokens} tokens`)
  assert.equal(s.tokens, countTokens(s.text))
  for (const id of ["focus:TweetSpec", "rule:FitsFormat", "link:TweetSpec.thought", "link:TweetSpec.voice", "link:TweetSpec.rubric", "action:publish"]) assert.ok(ids(s.included).includes(id), id)
  for (const text of ["type TweetSpec (form tweet: tweet, thread; key name)", "-> Voice: Voice { handle?: string, about: string", "-> Thought (required): Thought { text: string",
    "-> Rubric: Rubric { gates:", "rule FitsFormat (TW2101) on TweetSpec: format == \"long\" or max <= 280.", "action publish on Scheduled (via Scheduled.spec; tier irreversible",
    "allowed when TW2201: spec.rubric.gates some (dimension == \"slop\" and op == \"<=\")"]) assert.ok(s.text.includes(text), text)
  assert.ok(!s.text.includes("allowed when TW2202"), "a rule that does not read the link is named, not printed")
  assert.match(lastLine(s.text), /^omitted: \d+ items \(signature:TweetSpec, signature:compose, /)
})

test("signature:compose is included at 1500 and among the first omitted items at 600", async () => {
  const big = await slice("TweetSpec", 1500), small = await slice("TweetSpec", 600)
  assert.ok(ids(big.included).includes("signature:compose"))
  assert.ok(big.text.includes("signature compose (src/Program.vibe): export effect function compose(spec: TweetSpec): string!!Grok"))
  assert.deepEqual(big.omitted, [])
  assert.equal(lastLine(big.text), "omitted: 0 items")
  assert.ok(ids(small.omitted).slice(0, 2).includes("signature:compose"), ids(small.omitted).join(", "))
  assert.ok(small.omitted.every((x, i, all) => i === 0 || all[i - 1].weight >= x.weight), "omitted lists the farthest items first")
  assert.equal(small.omitted.find((i) => i.id === "signature:compose").weight, 3)
})

test("every item has its weight from the feature 9 table and a real token count", async () => {
  const s = await slice("TweetSpec", 100_000)
  const weight = Object.fromEntries(s.included.map((i) => [i.id, i.weight]))
  assert.equal(weight["focus:TweetSpec"], 0)
  assert.equal(weight["field:TweetSpec.max"], 0)
  assert.equal(weight["rule:FitsFormat"], 0)
  assert.equal(weight["link:TweetSpec.voice"], 1)
  assert.equal(weight["action:publish"], 1)
  assert.equal(weight["synopsis:tweet"], 1)
  assert.equal(weight["inverse-link:Scheduled.spec"], 2)
  assert.equal(weight["instance:ParkingLines"], 2)
  assert.equal(weight["signature:compose"], 3)
  for (const i of s.included) {
    assert.equal(i.kind, i.id.split(":")[0])
    assert.ok(Number.isInteger(i.tokens) && i.tokens > 0, i.id)
  }
  assert.ok(s.included.every((x, i, all) => i === 0 || all[i - 1].weight <= x.weight), "ranked by weight")
})

test("lowering the budget drops the farthest items first and never cuts an item", async () => {
  const whole = await slice("TweetSpec", 100_000), full = ids(whole.included), fullBody = whole.text.split("\n\n")[1]
  let previous = full
  for (const budget of [1500, 1000, 800, 700, 600, 500, 400, 300, 200, 100, 60]) {
    const s = await slice("TweetSpec", budget)
    assert.deepEqual(ids(s.included), full.slice(0, s.included.length), `${budget}: the included items are a prefix of the ranking`)
    assert.deepEqual(ids(s.included), previous.slice(0, s.included.length), `${budget}: nested in the larger budget's items`)
    assert.equal(s.included.length + s.omitted.length, full.length)
    if (s.included.length > 1) assert.ok(s.tokens <= budget, `${budget}: ${s.tokens} tokens`)
    assert.ok(`${fullBody}\n`.startsWith(`${s.text.split("\n\n")[1]}\n`), `${budget}: the printed items are whole items of the full slice`)
    previous = ids(s.included)
  }
})

test("a tiny budget still returns the focus and the omitted list", async () => {
  const s = await slice("TweetSpec", 1)
  assert.deepEqual(ids(s.included), ["focus:TweetSpec"])
  assert.ok(s.text.includes("type TweetSpec (form tweet: tweet, thread; key name): One post"))
  const all = (await slice("TweetSpec", 100_000)).included.length
  assert.equal(s.omitted.length, all - 1)
  assert.equal(lastLine(s.text), `omitted: ${all - 1} items (${ids(s.omitted).join(", ")})`)
})

test("focus on a declared instance prints its source, its references and who refers to it", async () => {
  const s = await slice("LaunchThread", 1500)
  assert.equal(s.included[0].id, "focus:LaunchThread")
  assert.ok(s.text.includes("instance LaunchThread (examples/launch-thread.tweet:30):\nthread LaunchThread from Origin {\n  voice Will\n"))
  const inc = ids(s.included)
  for (const id of ["rule:FitsFormat", "link:TweetSpec", "instance:Origin", "instance:Launch", "action:publish", "instance:LaunchTuesday"]) assert.ok(inc.some((x) => x === id || x.startsWith(`${id}@`)), id)
  assert.ok(s.text.includes("instance Will (examples/launch-thread.tweet:8): voice Will {"), "a reference resolves in the same file first")
  assert.equal(s.included.find((i) => i.id === "instance:LaunchTuesday").weight, 2)
  assert.ok(!inc.includes("instance:ParkingLines"), "unrelated instances of the same type are not listed for an instance focus")
})

test("focus on an action, a rule id and a rule code", async () => {
  const action = await slice("publish")
  assert.deepEqual(ids(action.included).slice(0, 4), ["focus:publish", "rule:publish/TW2201", "rule:publish/TW2202", "rule:publish/TW2203"])
  assert.ok(action.text.includes("type Scheduled { spec: TweetSpec, at: string }"))
  const byId = await slice("FitsFormat"), byCode = await slice("TW2101")
  assert.equal(byId.included[0].id, "focus:FitsFormat")
  assert.equal(byCode.text.split("\n").slice(2).join("\n"), byId.text.split("\n").slice(2).join("\n"))
  const actionRule = await slice("TW2201")
  assert.ok(ids(actionRule.included).includes("action:publish"))
})

test("an unknown focus rejects with the names it could have been", async () => {
  await assert.rejects(slice("Nope"), (e) => e.code === "unknown-focus" && /Types: Voice, Thought, Rubric, TweetSpec, Scheduled; actions: publish/.test(e.message))
})

test("`files` restricts the declared instances", async () => {
  const s = await slice("TweetSpec", 100_000, ["examples/shower-thought.tweet"])
  assert.deepEqual(ids(s.included).filter((i) => i.startsWith("instance:")), ["instance:ParkingLines"])
})

// Feature 9 audit: declarations of one name in several files were mixed up, test inputs (cases/, corpus/) crowded out
// the examples, instances were ordered by file path, and one omitted item read "1 items".
test("test inputs under cases/ and corpus/ are not the project's instances unless named in `files`", async () => {
  const s = await slice("Voice", 100_000), inst = ids(s.included).filter((i) => i.startsWith("instance:"))
  assert.deepEqual(inst, ["instance:Terse", "instance:Will@examples/launch-thread.tweet:8", "instance:Will@examples/shower-thought.tweet:9"])
  assert.ok(!s.text.includes("cases/") && !s.text.includes("corpus/"), s.text)
  const small = await slice("Voice", 400)
  assert.ok(ids(small.included).includes("instance:Terse"), ids(small.included).join(", "))
  const given = await slice("Voice", 100_000, ["cases/boom-line1.tweet", "examples/with-main.tweet"])
  assert.deepEqual(ids(given.included).filter((i) => i.startsWith("instance:")), ["instance:Behind", "instance:Terse"])
  assert.equal((await slice("B", 1500, ["cases/bad.tweet"])).included[0].id, "focus:B")
})

test("a name shared by declarations in several files: the focus must say which, and references stay in their file", async () => {
  await assert.rejects(slice("Will"), (e) => e.code === "ambiguous-focus" && e.message === "`Will` names 2 declarations: Will@examples/launch-thread.tweet:8, Will@examples/shower-thought.tweet:9. Pass one of them as the focus.")
  const launch = await slice("Will@examples/launch-thread.tweet:8"), shower = await slice("instance:Will@examples/shower-thought.tweet:9")
  const instances = (x) => ids(x.included).filter((i) => i.startsWith("instance:"))
  assert.deepEqual(instances(launch), ["instance:LaunchThread"], "only LaunchThread names this Will")
  assert.deepEqual(instances(shower), ["instance:ParkingLines"], "only ParkingLines names this Will")
  assert.ok(launch.text.includes("instance Will (examples/launch-thread.tweet:8):\nvoice Will {\n  handle \"@fucory\"\n  about \"Builds compilers and developer tools: Tevm, VibeLang, Smithers.\"\n"))
  // With the test inputs given too, each file's Will keeps its own referrers: typo.tweet's only tweet misspells it
  // (`voice Wil`), and B's `from Will` in bad.tweet names that file's broken Will, not another file's.
  const files = ["cases/bad.tweet", "cases/typo.tweet", "examples/launch-thread.tweet", "examples/shower-thought.tweet"]
  assert.deepEqual(instances(await slice("Will@cases/typo.tweet:2", 1500, files)), [])
  assert.deepEqual(instances(await slice("B", 1500, files)), [])
  assert.deepEqual(instances(await slice("Will@examples/launch-thread.tweet:8", 1500, files)), ["instance:LaunchThread"])
  await assert.rejects(slice("Will@examples/launch-thread.tweet:9"), (e) => e.code === "unknown-focus")
  await assert.rejects(slice("instance:TweetSpec"), (e) => e.code === "unknown-focus", "instance: names declarations only")
})

test("instances of equal weight are ranked by their form in definition order, then by name, not by file", async () => {
  const instances = async (focus, files) => ids((await slice(focus, 100_000, files)).included).filter((i) => i.startsWith("instance:"))
  assert.deepEqual(await instances("TweetSpec"), ["instance:CacheDelete", "instance:LaunchThread", "instance:ParkingLines"])
  const all = ["cases/bad.tweet", "cases/boom-line1.tweet", "cases/boom.tweet", "cases/typo.tweet", "corpus/ok-plain.tweet", "examples/launch-thread.tweet", "examples/shower-thought.tweet", "examples/with-main.tweet"]
  assert.deepEqual(await instances("Voice", all), ["instance:Behind", "instance:Boom", "instance:Plain", "instance:Terse", "instance:Will@cases/typo.tweet:2", "instance:Will@examples/launch-thread.tweet:8", "instance:Will@examples/shower-thought.tweet:9"])
  assert.deepEqual(await instances("Thought", all), ["instance:Idea", "instance:Note", "instance:Origin", "instance:Parking", "instance:T"])
})

test("one omitted item reads `1 item`", async () => {
  const full = await slice("TweetSpec", 100_000)
  let budget = full.tokens, s = full
  while (s.omitted.length === 0) s = await slice("TweetSpec", --budget)
  assert.equal(s.omitted.length, 1)
  assert.equal(lastLine(s.text), `omitted: 1 item (${s.omitted[0].id})`)
})

test("the output is byte-stable across runs and equal to the committed slice", async () => {
  const a = await slice("TweetSpec", 600), b = await slice("TweetSpec", 600)
  assert.equal(a.text, b.text)
  assert.deepEqual(a, b)
  assert.equal(a.text, readFileSync(new URL("./fixtures/context/TweetSpec-600.txt", import.meta.url), "utf8"))
})
