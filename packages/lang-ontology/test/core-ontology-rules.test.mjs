// Compile-time ontology (design 9.2-9.4): structure checks and three-valued rules over the instance graph.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { ABSENT, checkOntology, declaredOntology, evaluatePredicate, UNKNOWN } from "../src/ontology.mjs"

const fixture = (name, path) => new URL(`../../lang-cli/test/fixtures/${name}/${path}`, import.meta.url)
const tweet = compileDefinition((await import(fixture("tweet", "language.ts").href)).default)
const at = (d) => `${d.code} ${d.line}:${d.column}`
const check = (language, source, options) => checkOntology(language, [parse(language, source, { file: "x" })], options)

test("bad.tweet: LK0210 and the three rule violations, each on its token", () => {
  const source = readFileSync(fixture("tweet", "cases/bad.tweet"), "utf8")
  const r = check(tweet, source)
  assert.deepEqual(r.diagnostics.map(at).sort(), ["LK0210 22:14", "TW2101 18:7", "TW2201 27:8", "TW2202 28:6"])
  const tw2201 = r.diagnostics.find((d) => d.code === "TW2201")
  assert.equal(tw2201.rule, "publish/TW2201")
  assert.equal(r.diagnostics.find((d) => d.code === "TW2101").rule, "FitsFormat")
  assert.match(r.diagnostics.find((d) => d.code === "TW2202").text, /\(`at` is "tuesday"\)$/)
})

test("typo.tweet: TW2203 on the post token; an undeclared reference is Unknown, not an error", () => {
  const r = check(tweet, readFileSync(fixture("tweet", "cases/typo.tweet"), "utf8"))
  assert.deepEqual(r.diagnostics.map(at), ["TW2203 14:8"])
})

test("a rule that depends on a runtime constant is undecided, and LK0202 under --strict-rules", () => {
  const source = "thought T \"x\"\ntweet P from T { stages gate }\nschedule S {\n  post P\n  at \"2026-12-02 09:00 UTC\"\n}\n"
  const loose = check(tweet, source)
  assert.deepEqual(loose.diagnostics, [])
  assert.deepEqual(loose.undecided.map((u) => [u.rule, u.declaration, u.line, u.column]), [["publish/TW2201", "S", 4, 8]])
  const strict = check(tweet, source, { strictRules: true })
  assert.deepEqual(strict.diagnostics.map(at), ["LK0202 4:8"])
})

test("LK0211: a name declared twice in one file", () => {
  assert.deepEqual(check(tweet, "voice A { about \"x\" }\nvoice A { about \"y\" }\n").diagnostics.map(at), ["LK0211 2:7"])
})

test("the order desk of design 5.4: SO2101 and SO2102 on line 3, the second comparing two paths", () => {
  const shop = compileDefinition({
    kit: 1, name: "shopops", extension: ".ops", codes: "SO", runtime: { module: "shopops" },
    enums: { OrderStatus: ["pending", "paid", "shipped", "refunded"] },
    forms: {
      customer: { type: "Customer", fields: { email: { type: "string", required: true } } },
      order: { type: "Order", fields: { customer: { key: "for", type: "Customer", required: true }, status: { type: "OrderStatus", default: "pending" }, total: { type: "number", required: true } } },
      refund: { type: "Refund", fields: { order: { key: "of", type: "Order", required: true }, amount: { type: "number", required: true }, reason: { type: "string", required: true } } },
    },
    ontology: {
      objects: { Customer: { key: "email" } },
      rules: { PositiveTotal: { on: "Order", code: "SO2001", at: "total", require: { path: "total", gt: 0 }, message: "An order total is positive." } },
      actions: {
        refund: {
          on: "Refund", tier: "irreversible", capabilities: ["net:post:https://api.stripe.com/**"], effects: { reads: [], writes: ["net:post:https://api.stripe.com/**"] },
          allowedWhen: [
            { code: "SO2101", at: "order", require: { path: "order.status", in: ["paid", "shipped"] }, message: "Only a paid or shipped order can be refunded." },
            { code: "SO2102", at: "amount", require: { path: "amount", lte: { path: "order.total" } }, message: "A refund cannot exceed the order total." },
          ],
        },
      },
    },
  })
  const r = check(shop, "customer Ada { email \"ada@example.com\" }\norder O1 { for Ada; total 40 }\nrefund R1 { of O1; amount 55; reason \"damaged\" }\n")
  assert.deepEqual(r.diagnostics.map(at), ["SO2101 3:16", "SO2102 3:27"])
  assert.match(r.diagnostics[0].text, /`order.status` is "pending"/)
  assert.deepEqual(r.diagnostics[0].related?.map((x) => `${x.line}:${x.column}`), undefined)
  assert.equal(shop.objects.find((o) => o.type === "Customer").key, "email")
})

test("evaluatePredicate is three-valued with Kleene logic", () => {
  const values = { a: 1, s: "x", list: [1, 2], u: UNKNOWN, gone: ABSENT, recs: [{ k: "slop" }, { k: "hook" }] }
  const resolve = (path) => path.split(".").reduce((v, step) => (v === UNKNOWN || v === ABSENT ? v : v?.[step] ?? ABSENT), values)
  const ev = (p) => evaluatePredicate(p, resolve)
  assert.equal(ev({ path: "a", equals: 1 }), true)
  assert.equal(ev({ path: "u", equals: 1 }), UNKNOWN)
  assert.equal(ev({ path: "gone", equals: 1 }), false)
  assert.equal(ev({ path: "gone", notEquals: 1 }), true)
  assert.equal(ev({ path: "gone", exists: false }), true)
  assert.equal(ev({ path: "u", exists: true }), UNKNOWN)
  assert.equal(ev({ path: "list", includes: 2 }), true)
  assert.equal(ev({ path: "list", count: { gte: 2, lte: 2 } }), true)
  assert.equal(ev({ path: "s", matches: "^x$" }), true)
  assert.equal(ev({ path: "a", in: [3, 1] }), true)
  assert.equal(ev({ path: "a", lte: { path: "a" } }), true)
  assert.equal(ev({ path: "recs", some: { path: "k", equals: "slop" } }), true)
  assert.equal(ev({ path: "recs", every: { path: "k", equals: "slop" } }), false)
  assert.equal(ev({ any: [{ path: "u", equals: 1 }, { path: "a", equals: 1 }] }), true)
  assert.equal(ev({ all: [{ path: "u", equals: 1 }, { path: "a", equals: 1 }] }), UNKNOWN)
  assert.equal(ev({ all: [{ path: "u", equals: 1 }, { path: "a", equals: 2 }] }), false)
  assert.equal(ev({ not: { path: "u", equals: 1 } }), UNKNOWN)
})

test("declaredOntology returns the definition's graph in wave 0", () => {
  const g = declaredOntology(tweet, [])
  assert.deepEqual(g.objects.map((o) => o.type), ["Voice", "Thought", "Rubric", "TweetSpec", "Scheduled"])
  assert.ok(g.links.length >= 4)
  assert.deepEqual(g.actions.map((a) => a.name), ["publish"])
})

test("a required field left out (LK0105) leaves the rules over it undecided instead of reporting a second error", () => {
  const r = check(tweet, "thought T \"x\"\ntweet P from T { stages gate }\nschedule S { post P }\n")
  assert.deepEqual(r.diagnostics, [])
  assert.ok(r.undecided.some((u) => u.rule === "publish/TW2202" && u.declaration === "S"))
  assert.deepEqual(check(tweet, "thought T \"x\"\ntweet P from T { stages gate }\nschedule S {\n  post P\n  at \"tuesday\"\n}\n").diagnostics.map(at), ["TW2202 5:6"])
})

test("local declarations and explicit imports resolve in the referencing program in either order", () => {
  const other = parse(tweet, 'thought Shared "ok"\n', { file: "other.tweet" })
  const local = parse(tweet, 'voice Shared { about "x" }\nthought Idea "ok"\ntweet Foo from Idea { voice Shared }\n', { file: "local.tweet" })
  const imported = parse(tweet, 'import { Shared as Alias } from "../other.tweet.vibe"\nthought Idea "ok"\ntweet Foo from Idea { voice Alias }\ntweet Bar from Idea { voice Shared }\n', { file: "sub/use.tweet" })
  for (const pair of [[other, local], [local, other]]) {
    assert.deepEqual(checkOntology(tweet, pair).diagnostics, [])
    assert.deepEqual(checkOntology(tweet, [...pair, imported]).diagnostics.map(at), ["LK0210 3:29"])
  }
})

test("a rule follows each import alias in its own file and ignores unrelated declarations", () => {
  const file = (file, source) => parse(tweet, source, { file })
  const lib = file("lib.tweet", "rubric Good { slop <= 1 }\n")
  const post = file("post.tweet", 'import { Good as Check } from "./lib.tweet.vibe"\nthought Idea "ok"\ntweet Foo from Idea { rubric Check; stages draft, lint }\n')
  const main = file("main.tweet", 'import { Foo as P } from "./post.tweet.vibe"\nschedule S { post P; at "2026-12-02 09:00 UTC" }\n')
  const unrelated = file("other.tweet", 'thought P "ok"\nthought Check "ok"\n')
  for (const programs of [[lib, post, main, unrelated], [unrelated, main, post, lib]]) {
    const result = checkOntology(tweet, programs, { strictRules: true })
    assert.deepEqual(result.diagnostics.map((d) => d.code), ["TW2203"])
    assert.equal(result.diagnostics[0].related[0].file, "post.tweet")
  }
})

test("only explicit value imports bind ontology references", () => {
  const source = parse(tweet, 'thought Shared "ok"\n', { file: "other.tweet" })
  for (const clause of ["Shared", "type { Shared }", "{ type Shared }", "* as Shared"]) {
    const main = parse(tweet, `import ${clause} from "./other.tweet.vibe"\nthought Idea "ok"\ntweet Foo from Idea { voice Shared }\n`, { file: "main.tweet" })
    assert.deepEqual(checkOntology(tweet, [source, main]).diagnostics, [])
  }
})
