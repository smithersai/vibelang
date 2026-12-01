package bunemit

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// These tests run real compiled programs under Bun. Each one reproduces a P0 or
// P1 finding of the Astra and Fable reviews of the AOT stack and pins the fix.

// reviewRunnersSrc: a failed root run throws (runSync) or rejects (runPromise),
// never poisons the next run, works in any syntactic position, and two
// overlapping runPromise calls never share an error slot.
const reviewRunnersSrc = `
error Boom { code: number }
effect function bad(): number!Boom { throw new Boom({ code: 7 }) }
effect function other(): number!Boom { return 41 }
effect function good(): number!Boom { const x = try other(); return x + 1 }
effect function slowBad(): number!Boom { try sleep(1); return try bad() }
effect function slowGood(): number!Boom { try sleep(3); return try good() }
function insidePlain(): number { return runSync(good()) }
let a = "no throw"
try { runSync(bad()) } catch (err) { a = "threw " + (err as Boom)._tag + ":" + (err as Boom).code }
console.log(a, runSync(good()), insidePlain())
const overlap = await Promise.allSettled([runPromise(slowBad()), runPromise(slowGood())])
console.log(overlap[0].status, overlap[1].status, overlap[1].status === "fulfilled" ? overlap[1].value : -1)
console.log(await runPromise(bad()).catch((err: Boom) => "rejected " + err.code))
let sync = "resolved"
const p = runPromise(effect { const o: any = null; return o.x })
p.catch(() => { sync = "rejected" })
await p.catch(() => 0)
console.log(sync)
`

func TestReviewRootRunnersThrowRejectAndIsolate(t *testing.T) {
	ts, out := runVibe(t, reviewRunnersSrc)
	expectOutput(t, out,
		"threw Boom:7 42 42",
		"rejected fulfilled 42",
		"rejected 7",
		// A defect thrown before the first suspension rejects: it is not a synchronous throw.
		"rejected")
	if strings.Contains(ts, "$RT,") || strings.Contains(ts, "($RT)") {
		t.Errorf("no emitted call may run on the shared $RT")
	}
}

// reviewControlFlowSrc: untaken branches and short-circuited operands never
// run, loop conditions re-evaluate every iteration, a nested catch cannot
// clobber the outer error, a string literal survives the catch lowering, a
// throw of a variable payload keeps its fields, and a typed catch passes an
// unmatched tag and a defect through.
const reviewControlFlowSrc = `
error Boom { code: number }
error Other { why: string }
const state = { code: 1000 }
const log: string[] = []
function note(s: string): number { log.push(s); return 1 }
effect function a(): number!Boom { note("a"); return 1 }
effect function b(): number!Boom { note("b"); throw new Boom({ code: 2 }) }
effect function pick(flag: boolean): number!Boom { const v = flag ? try a() : try b(); return v }
effect function and(flag: boolean): boolean!Boom { return flag && (try b()) > 0 }
effect function or(flag: boolean): boolean!Boom { return flag || (try b()) > 0 }
effect function nullish(v: number | null): number!Boom { return v ?? (try b()) }
effect function order(): string!Boom { const s = note("left") + (try a()); return log.join(",") + ":" + s }
effect function loop(): number!Boom {
  let n = 0
  for (let i = 0; i < (try a()) * 3; i++) { n = n + i }
  let k = 0
  while ((try a()) + k < 4) { k = k + 1 }
  return n * 10 + k
}
effect function inner(): number { return b() catch (e) => match (e) { when Boom: 50; } }
effect function nested(): string | number {
  return b() catch (e) => match (e) { when Boom: "e.code=" + (state.code + (try inner()) + e.code); }
}
effect function payload(code: number): number!Boom { const fields = { code }; throw new Boom(fields) }
effect function viaVar(): number { return payload(31) catch (e) => match (e) { when Boom: e.code; } }
effect function unmatched(): number!(Boom | Other) {
  return (effect { throw new Other({ why: "x" }); return 1 }) catch (e) => match (e) { when Boom: 5; }
}
effect function defect(): number { return (effect { const o: any = null; return o.x }) catch (e) => 99 }
function exitOf(run: () => unknown): string {
  try { return JSON.stringify({ ok: run() }) } catch (err) { return JSON.stringify({ err: String(err), cause: $causeOf(err).map((r) => r._tag) }) }
}
console.log(runSync(pick(true)), log.splice(0).join(","))
console.log(runSync(and(false)), runSync(or(true)), runSync(nullish(3)), log.splice(0).join(",") === "")
console.log(runSync(order()))
log.splice(0)
console.log(runSync(loop()), log.length)
console.log(runSync(nested()), runSync(viaVar()))
console.log(exitOf(() => runSync(unmatched())))
console.log(exitOf(() => runSync(defect())))
`

func TestReviewControlFlowAndTypedCatch(t *testing.T) {
	_, out := runVibe(t, reviewControlFlowSrc)
	expectOutput(t, out,
		"1 a",
		"false true 3 true",
		"left,a:2",
		"33 8",
		"e.code=1052 31",
		`{"err":"[object Object]","cause":["Fail"]}`,
		`{"err":"TypeError: null is not an object (evaluating 'null.x')","cause":["Die"]}`)
}

// reviewScopeSrc: the release parameter binds lexically, a second acquire that
// fails releases the first, a helper's finalizer belongs to the enclosing
// scope, async finalizers settle one at a time in LIFO order, and a throwing
// acquire restores the interruption mask.
const reviewScopeSrc = `
error Boom { code: number }
const log: string[] = []
function open(id: number) { log.push("open " + id); if (id === 2) throw new Error("open 2 failed"); return { id } }
function close(r: { id: number }, label: string): void { log.push(label + " close " + r.id) }
effect function single(): number {
  return try scoped(effect {
    const res = try acquireRelease(sync(() => open(1)), r => sync(() => close(r, "r.id logger.info")))
    return res.id
  })
}
effect function second(): number {
  return try scoped(effect {
    const a = try acquireRelease(sync(() => open(1)), a => sync(() => close(a, "a")))
    const b = try acquireRelease(sync(() => open(2)), b => sync(() => close(b, "b")))
    return a.id + b.id
  })
}
effect function helper(): number {
  const h = try acquireRelease(sync(() => open(7)), r => sync(() => close(r, "helper")))
  return h.id
}
effect function viaHelper(): number {
  const v = try scoped(effect {
    const res = try acquireRelease(sync(() => open(1)), r => sync(() => close(r, "outer")))
    const inner = try helper()
    return res.id + inner
  })
  log.push("after scope")
  return v
}
effect function asyncRelease(): number {
  return try scoped(effect {
    const a = try acquireRelease(sync(() => open(1)), r => effect { try sleep(5); close(r, "slow") })
    const b = try acquireRelease(sync(() => open(3)), r => effect { try sleep(1); close(r, "fast") })
    return a.id + b.id
  })
}
effect function maskAfterThrow(): number {
  return try scoped(effect {
    try acquireRelease(sync(() => 0), r => sync(() => { log.push("mask at close " + $rt.uninterruptible) }))
    const r = try acquireRelease(sync(() => open(2)), r => sync(() => close(r, "never")))
    return r.id
  })
}
function exitOf(run: () => unknown): string {
  try { return JSON.stringify({ ok: run() }) } catch (err) { return JSON.stringify({ err: String(err) }) }
}
console.log(runSync(single()), log.splice(0).join(","))
console.log(exitOf(() => runSync(second())), log.splice(0).join(","))
console.log(runSync(viaHelper()), log.splice(0).join(","))
console.log(await runPromise(asyncRelease()), log.splice(0).join(","))
console.log(exitOf(() => runSync(maskAfterThrow())), log.splice(0).join(","))
`

func TestReviewScopesReleaseOnEveryExit(t *testing.T) {
	ts, out := runVibe(t, reviewScopeSrc)
	expectOutput(t, out,
		"1 open 1,r.id logger.info close 1",
		`{"err":"Error: open 2 failed"} open 1,open 2,a close 1`,
		"8 open 1,open 7,helper close 7,outer close 1,after scope",
		"4 open 1,open 3,fast close 3,slow close 1",
		`{"err":"Error: open 2 failed"} open 2,mask at close 1`)
	if !strings.Contains(ts, "$rt.scopes.push(async () => {") {
		t.Errorf("a release that suspends must register an async finalizer")
	}
}

// reviewTrampolineSrc: a throw below the trampoline runs every suspended
// caller's finally, the native recursion depth is restored on a throw, a cold
// call evaluates its arguments once and applies parameter defaults, an async
// cold effect is awaited, and async recursion 200,000 deep does not overflow.
const reviewTrampolineSrc = `
error Boom { code: number }
let released = 0
let n = 0
function open(k: number) { return { k } }
function bump(k: number): void { released++ }
effect function down(k: number): number!Boom {
  return try scoped(effect {
    const h = try acquireRelease(sync(() => open(k)), h => sync(() => bump(h.k)))
    if (k === 0) { const o: any = null; return o.boom }
    const v = try down(k - 1)
    return v + 1
  })
}
let depthAtClose = -1
effect function probe(k: number): number {
  return try scoped(effect {
    try acquireRelease(sync(() => k), r => sync(() => { if (r === 40) depthAtClose = $rt.syncDepth }))
    if (k === 0) { const o: any = null; return o.boom }
    return (try probe(k - 1)) + 1
  })
}
effect function add(by: number): number { n = n + by; return n }
effect function cold(): string {
  let calls = 0
  const fx = add(++calls)
  const a = try fx
  const b = try fx
  return [calls, a, b].join(",")
}
effect function asyncCold(): string {
  const eff = effect { try sleep(2); return 41 }
  const a = try eff
  const b = try eff
  return typeof a + ":" + (a + b)
}
effect function count(k: number): number {
  if (k === 0) return 0
  if (k === 1) { try sleep(1) }
  const v = try count(k - 1)
  return v + 1
}
effect function defaults(a: number, b = 10): number { return a + b }
function exitOf(run: () => unknown): string {
  try { return JSON.stringify({ ok: run() }) } catch (err) { return JSON.stringify({ err: String(err).slice(0, 9) }) }
}
console.log(exitOf(() => runSync(down(1000))), released)
released = 0
console.log(exitOf(() => runSync(down(100))), released)
console.log(exitOf(() => runSync(probe(40))), depthAtClose)
console.log(runSync(cold()), runSync(defaults(1)), await runPromise(asyncCold()), await runPromise(count(200000)))
`

func TestReviewTrampolineColdEffectsAndAsyncRecursion(t *testing.T) {
	ts, out := runVibe(t, reviewTrampolineSrc)
	expectOutput(t, out,
		`{"err":"TypeError"} 1001`,
		`{"err":"TypeError"} 101`,
		`{"err":"TypeError"} 0`,
		"1,1,2 11 number:82 200000")
	for _, want := range []string{"} finally { $rt.syncDepth = ", "await $force($rt, ", "& 255) === 0) await Promise.resolve();", "top.throw(thrown)"} {
		if !strings.Contains(ts, want) {
			t.Errorf("emitted TS missing %q", want)
		}
	}
}

// reviewFiberSrc: try.all and try.race stop at an operand that fails before
// it suspends, a typed catch does not swallow an interrupt, try.any reports
// the first failure to occur, fork.scoped waits for the child's cleanup, and
// a root run ends the fibers it supervises before it settles.
const reviewFiberSrc = `
error Boom { code: number }
const events: string[] = []
function record(e: string): void { events.push(e) }
effect function slow(ms: number, v: number): number { try sleep(ms); return v }
effect function bad(ms: number, code: number): number!Boom { try sleep(ms); throw new Boom({ code }) }
effect function failNow(): number!Boom { throw new Boom({ code: 1 }) }
effect function logs(): number { record("second branch ran"); return 2 }
effect function loser(): number {
  const v = (effect { try sleep(200); return 1 }) catch (e) => 99
  record("loser continued after interrupt, v=" + v)
  return v
}
effect function ticker(): void { for (let i = 0; i < 4; i++) { try sleep(10); record("tick " + i) } }
effect function child(): void {
  try scoped(effect {
    try acquireRelease(sync(() => 1), r => effect { try sleep(15); record("child cleanup done") })
    try sleep(500)
  })
}
effect function scopedFork(): void {
  try scoped(effect {
    fork.scoped child()
    try sleep(5)
    record("scope body done")
  })
  record("after scope")
}
effect function supervised(): number { fork child(); try sleep(5); return 1 }
effect function main(): void {
  const all = try.all [failNow(), logs()] catch (e) => match (e) { when Boom: [e.code]; }
  record("all=" + all.join("+"))
  const raced = try.race [failNow(), logs()] catch (e) => match (e) { when Boom: -e.code; }
  record("race=" + raced)
  const r = try.race [loser(), slow(5, 5)]
  record("winner=" + r)
  const none = try.any [bad(6, 3), bad(1, 4)] catch (e) => match (e) { when Boom: -e.code; }
  record("any=" + none)
  try scopedFork()
  fork ticker()
  try sleep(15)
}
await runPromise(main())
record("main done")
await runPromise(supervised())
record("supervised done")
await new Promise((r) => setTimeout(r, 120))
console.log(events.join(" | "))
`

func TestReviewProvideEnvironmentAndScopedLayer(t *testing.T) {
	_, out := runVibe(t, reviewProvideSrc)
	expectOutput(t, out, "hello ada@1|hello ada@2|q#1|open,close 1,after provide")
}

// reviewBridgeSrc: interrupting a fiber aborts the foreign Effect it runs, so
// a never-ending foreign effect cannot block a race, and a foreign failure
// with a null payload is a failure, not a TypeError.
const reviewBridgeSrc = `
import { Effect } from "effect"
error Invalid { code: number }
const events: string[] = []
effect function forever(): number {
  return try Effect.onInterrupt(Effect.never, () => Effect.sync(() => { events.push("foreign interrupted") }))
}
effect function quick(): number { try sleep(5); return 5 }
effect function nullFail(): number { return try Effect.fail(null) }
effect function typed(): number!Invalid { return try Effect.fail(new Invalid({ code: 9 })) }
effect function main(): string {
  const t0 = performance.now()
  const winner = try.race [forever(), quick()]
  const fast = performance.now() - t0 < 1000
  const code = typed() catch (e) => match (e) { when Invalid: e.code; }
  return winner + ":" + fast + ":" + code + ":" + events.join(",")
}
console.log(await runPromise(main()))
try { await runPromise(nullFail()) } catch (err) { console.log("null failure rejected with", err, $causeOf(err).length) }
`

func TestReviewForeignEffectCancellation(t *testing.T) {
	ts := emitFiles(t, map[string]string{"/app/main.vibe": reviewBridgeSrc})
	if !strings.Contains(ts, "{ signal: ctl.signal }") || !strings.Contains(ts, "typeof e === \"object\" && e !== null") {
		t.Fatalf("the bridge must pass an AbortSignal and guard primitive payloads")
	}
	modules := effectModules()
	if modules == "" {
		t.Skip("Effect 4 is unavailable at experiments/node_modules/effect; bridge glue checked statically only")
	}
	out := runTS(t, ts, func(dir string) {
		if err := os.Symlink(modules, filepath.Join(dir, "node_modules")); err != nil {
			t.Fatal(err)
		}
	})
	expectOutput(t, out, "5:true:9:foreign interrupted", "null failure rejected with null 1")
}

// effectModules returns the node_modules directory that holds Effect 4, or "".
func effectModules() string {
	for dir, _ := os.Getwd(); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, "experiments", "node_modules", "effect", "dist", "index.js")); err == nil {
			return filepath.Join(dir, "experiments", "node_modules")
		}
	}
	return ""
}

// TestReviewLoweredFormsTypeCheck compiles the review programs with the Bun
// AOT type checker, which rejects an untyped or ill-typed lowering.
func TestReviewLoweredFormsTypeCheck(t *testing.T) {
	for name, src := range map[string]string{"runners": reviewRunnersSrc, "control": reviewControlFlowSrc, "scopes": reviewScopeSrc, "trampoline": reviewTrampolineSrc, "limits": reviewLimitSrc, "provide": reviewProvideSrc} {
		t.Run(name, func(t *testing.T) {
			compileTyped(t, Output{MainTS: emitFiles(t, map[string]string{"/app/main.vibe": src})})
		})
	}
}

// reviewSchemaSrc: a schema validator checks what it claims. A literal union
// accepts only its literals, and a struct checks nested schemas and arrays
// instead of accepting any field that is merely present.
const reviewSchemaSrc = `
schema Code = "a" | "b"
schema Point { x: number; y: number }
schema Line { from: Point; tags: string[] }
console.log(Code.is("a"), Code.is("c"), Code.is(42))
console.log(Line.is({ from: { x: 1, y: 2 }, tags: ["t"] }), Line.is({ from: { x: 1 }, tags: [] }), Line.is({ from: { x: 1, y: 2 }, tags: [3] }))
`

func TestReviewSchemaValidatorsCheckEveryField(t *testing.T) {
	ts, out := runVibe(t, reviewSchemaSrc)
	expectOutput(t, out, "true false false", "true false false")
	if strings.Contains(ts, "=> u !== undefined }") {
		t.Errorf("a schema must not validate by presence alone")
	}
}
