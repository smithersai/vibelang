package vibelangfuzz

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit"
)

// AOTDiffCase holds the VibeLang program and its independent Effect 4 counterpart.
type AOTDiffCase struct {
	VibeSource    string
	Effect4Source string
	parallel      bool
}

// GenerateAOTDiffPair uses the first byte to select a scenario and the rest to
// vary its inputs. The loop and recursion bounds keep each run short.
func GenerateAOTDiffPair(seed []byte) AOTDiffCase {
	var prefix [2]byte
	copy(prefix[:], seed)
	scenario, mode := prefix[0]%byte(len(aotPairs)), prefix[1]%4
	var input uint32
	for i := 2; i < len(seed); i++ {
		input = input*31 + uint32(seed[i])
	}
	common := fmt.Sprintf(`const input: number = %d
const mode: number = %d
const events: string[] = []
function record(event: string): void { events.push(event) }
`, input%1024, mode)
	pair := aotPairs[scenario]
	return AOTDiffCase{
		VibeSource:    common + aotVibeErrors + pair.vibe + "\nconst result = await runPromise(main())\n",
		Effect4Source: aotEffectErrors + common + pair.effect + aotEffectExit,
		parallel:      scenario == 5,
	}
}

const (
	aotVibeErrors = `
error Invalid { code: number; detail: string }
error Missing { id: number }
error Denied { role: string }
`
	aotEffectErrors = `import { Cause, Context, Data, Effect, Exit, Layer } from "effect"
class Invalid extends Data.TaggedError("Invalid")<{ code: number; detail: string }> {}
class Missing extends Data.TaggedError("Missing")<{ id: number }> {}
class Denied extends Data.TaggedError("Denied")<{ role: string }> {}
`
)

var aotPairs = [...]struct{ vibe, effect string }{
	{vibe: `
effect function leaf(n: number): number!Invalid {
  record("leaf:" + n)
  if (n % 2 === 0) throw new Invalid({ code: n, detail: "even" })
  return n * 2
}
effect function recover(n: number): number {
  return leaf(n) catch (e) => match (e) {
    when Invalid: e.code + e.detail.length;
  }
}
effect function outer(n: number): number!Missing {
  if (mode === 0) throw new Missing({ id: n })
  return try recover(n)
}
export effect function main(): number {
  return outer(input) catch effect (e) => {
    record("outer-recovery")
    const value = try recover(input)
    return value + 10
  }
}
`, effect: `
const leaf = Effect.fnUntraced(function* (n: number) {
  record("leaf:" + n)
  if (n % 2 === 0) return yield* Effect.fail(new Invalid({ code: n, detail: "even" }))
  return n * 2
})
const recover = (n: number) => Effect.catchTag(leaf(n), "Invalid", (e) =>
  Effect.succeed(e.code + e.detail.length))
const outer = (n: number) => mode === 0 ? Effect.fail(new Missing({ id: n })) : recover(n)
const main = () => Effect.catchTag(outer(input), "Missing", () => Effect.gen(function* () {
  record("outer-recovery")
  return (yield* recover(input)) + 10
}))
`},
	{vibe: `
service Source { read(n: number): number!! }
service Scale { scale(n: number): number!! }
const SourceLive = Layer.succeed(Source, { read: (n: number) => succeed(n + 3) })
const ScaleLive = Layer.succeed(Scale, { scale: (n: number) => succeed(n * (mode + 2)) })
const AppLive = Layer.merge(SourceLive, ScaleLive)
effect function readBoth(n: number): number!!(Source | Scale) {
  const source = try Source
  const value = try source.read(n)
  record("read:" + value)
  const scaler = try Scale
  return try scaler.scale(value)
}
export effect function main(): number {
  provide AppLive { return try readBoth(input) }
}
`, effect: `
class Source extends Context.Service<Source, { read(n: number): Effect.Effect<number> }>()("Source") {}
class Scale extends Context.Service<Scale, { scale(n: number): Effect.Effect<number> }>()("Scale") {}
const SourceLive = Layer.succeed(Source, { read: (n: number) => Effect.succeed(n + 3) })
const ScaleLive = Layer.succeed(Scale, { scale: (n: number) => Effect.succeed(n * (mode + 2)) })
const AppLive = Layer.merge(SourceLive, ScaleLive)
const main = () => Effect.provide(Effect.gen(function* () {
  const source = yield* Source
  const value = yield* source.read(input)
  record("read:" + value)
  const scaler = yield* Scale
  return yield* scaler.scale(value)
}), AppLive)
`},
	{vibe: `
function open(id: number) { record("acquire:" + id); return { id } }
export effect function main(): number!Invalid {
  return try scoped(effect {
    const a = try acquireRelease(sync(() => open(input)), r => sync(() => record("release:" + r.id)))
    const b = try acquireRelease(sync(() => open(a.id + 1)), r => sync(() => record("release:" + r.id)))
    const c = try acquireRelease(sync(() => open(b.id + 1)), r => sync(() => record("release:" + r.id)))
    record("body")
    if (mode === 0) throw new Invalid({ code: b.id, detail: "scope" })
    return a.id + b.id + c.id
  })
}
`, effect: `
const open = (id: number) => Effect.acquireRelease(
  Effect.sync(() => { record("acquire:" + id); return { id } }),
  resource => Effect.sync(() => record("release:" + resource.id)))
const main = () => Effect.scoped(Effect.gen(function* () {
  const a = yield* open(input)
  const b = yield* open(a.id + 1)
  const c = yield* open(b.id + 1)
  record("body")
  if (mode === 0) return yield* Effect.fail(new Invalid({ code: b.id, detail: "scope" }))
  return a.id + b.id + c.id
}))
`},
	{vibe: `
effect function descend(n: number, stop: number): number!Missing {
  record("down:" + n)
  if (n === stop) throw new Missing({ id: n })
  if (n === 0) return input
  const previous = try descend(n - 1, stop)
  record("up:" + n)
  return previous + n
}
export effect function main(): number!Missing {
  return try descend(input % 32, mode - 1)
}
`, effect: `
function descend(n: number, stop: number): Effect.Effect<number, Missing> {
  return Effect.gen(function* () {
    record("down:" + n)
    if (n === stop) return yield* Effect.fail(new Missing({ id: n }))
    if (n === 0) return input
    const previous = yield* descend(n - 1, stop)
    record("up:" + n)
    return previous + n
  })
}
const main = () => descend(input % 32, mode - 1)
`},
	{vibe: `
effect function dispatch(): string!(Invalid | Missing | Denied) {
  record("dispatch:" + mode)
  if (mode === 0) throw new Invalid({ code: input, detail: "bad" })
  if (mode === 1) throw new Missing({ id: input + 1 })
  if (mode === 2) throw new Denied({ role: "role-" + input })
  return "ok"
}
export effect function main(): string {
  return dispatch() catch (e) => match (e) {
    when Invalid: e.detail + ":" + e.code;
    when Missing: "missing:" + e.id;
    when Denied: e.role;
  }
}
`, effect: `
const dispatch = Effect.fnUntraced(function* () {
  record("dispatch:" + mode)
  if (mode === 0) return yield* Effect.fail(new Invalid({ code: input, detail: "bad" }))
  if (mode === 1) return yield* Effect.fail(new Missing({ id: input + 1 }))
  if (mode === 2) return yield* Effect.fail(new Denied({ role: "role-" + input }))
  return "ok"
})
const main = () => Effect.catchTags(dispatch(), {
  Invalid: e => Effect.succeed(e.detail + ":" + e.code),
  Missing: e => Effect.succeed("missing:" + e.id),
  Denied: e => Effect.succeed(e.role),
})
`},
	{vibe: `
effect function chunk(n: number, work: number): number {
  let acc = n
  for (let i = 0; i < work; i++) { acc = (acc * 33 + i) | 0 }
  return acc
}
export effect function main(): number[] {
  const work = 1 + input % 128
  record("parallel:start")
  const r = try.all [chunk(input, work), chunk(input + 1, work + mode), chunk(input - 1, work + 2)]
  record("parallel:end")
  return [r[0], r[1], r[2]]
}
`, effect: `
const chunk = (n: number, work: number) => Effect.sync(() => {
  let acc = n
  for (let i = 0; i < work; i++) { acc = (acc * 33 + i) | 0 }
  return acc
})
const main = Effect.fnUntraced(function* () {
  const work = 1 + input % 128
  record("parallel:start")
  const r = yield* Effect.all([
    chunk(input, work), chunk(input + 1, work + mode), chunk(input - 1, work + 2),
  ], { concurrency: "unbounded" })
  record("parallel:end")
  return r
})
`},
}

const aotOracleJSON = "\nconsole.log(JSON.stringify({ kind: \"effect\", called: [], events, exit }))\n"

const aotEffectExit = `
const outcome = await Effect.runPromiseExit(main())
const exit = Exit.isSuccess(outcome) ? { _tag: "Success", value: outcome.value } : {
  _tag: "Failure", reasons: outcome.cause.reasons.map(reason => {
    if (!Cause.isFailReason(reason)) throw Cause.squash(outcome.cause)
    const { _tag, ...fields } = reason.error
    return { _tag: "Fail", error: { _tag, fields } }
  }),
}
` + aotOracleJSON

// Only the emitted runner reads the Bun emitter's error registers. A typed
// throw returns a zero value to JS, with the tag and payload in these slots.
const aotEmittedExit = `
function readFailure() {
  switch ($RT.errTag) {
    case $ERR_Invalid: return { _tag: "Invalid", fields: { code: $RT.err_Invalid_code, detail: $RT.err_Invalid_detail } }
    case $ERR_Missing: return { _tag: "Missing", fields: { id: $RT.err_Missing_id } }
    case $ERR_Denied: return { _tag: "Denied", fields: { role: $RT.err_Denied_role } }
    default: throw new Error("Unknown AOT error tag: " + $RT.errTag)
  }
}
const exit = $RT.failed === 0 ? { _tag: "Success", value: result } : {
  _tag: "Failure", reasons: [{ _tag: "Fail", error: readFailure() }],
}
` + aotOracleJSON

type aotOracle struct{ bun, nodeModules string }

func (o aotOracle) run(pair AOTDiffCase, check func(string, vibelangaot.DiffOracleResult) error) error {
	tmpDir, err := os.MkdirTemp("", "vibelang-aot-oracle-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)
	if err := os.Symlink(o.nodeModules, filepath.Join(tmpDir, "node_modules")); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "baseline.ts"), []byte(pair.Effect4Source), 0o600); err != nil {
		return err
	}
	if err := emitAOTDiffPair(tmpDir, pair); err != nil {
		return err
	}
	want, err := runAOTDiffJSON(tmpDir, o.bun, "Effect 4", "--no-install", "run", "baseline.ts")
	if err != nil {
		return err
	}
	got, err := runAOTDiffJSON(tmpDir, o.bun, "Bun AOT TypeScript", "--no-install", "run", "main.aot.ts")
	if err != nil {
		return err
	}
	if err := CompareDiffOracleResults(want, got); err != nil {
		return fmt.Errorf("Bun AOT TypeScript: %w", err)
	}
	if check != nil {
		return check(tmpDir, want)
	}
	return nil
}

func emitAOTDiffPair(tmpDir string, pair AOTDiffCase) error {
	entry := filepath.Join(tmpDir, "main.vibe")
	source, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute(entry), PathKey: tspath.PathKey(entry),
	}, pair.VibeSource)
	if diags := source.Diagnostics(); len(diags) != 0 {
		return fmt.Errorf("parse VibeLang at byte %d: %s", diags[0].Pos(), diags[0].MessageText())
	}
	program, err := vibelangaot.Analyze(source, []*ast.SourceFile{source})
	if err != nil {
		return fmt.Errorf("analyze VibeLang: %w", err)
	}
	const worker = "main.aot.worker.ts"
	out := bunemit.Emit(program, bunemit.Options{Threads: 2, WorkerBaseName: worker})
	if pair.parallel && out.WorkerTS == "" {
		return fmt.Errorf("try.all did not emit a Sendable Bun worker")
	}
	if out.WorkerTS != "" {
		if err := os.WriteFile(filepath.Join(tmpDir, worker), []byte(out.WorkerTS), 0o600); err != nil {
			return err
		}
	}
	return os.WriteFile(filepath.Join(tmpDir, "main.aot.ts"), []byte(out.MainTS+aotEmittedExit), 0o600)
}

func runAOTDiffJSON(dir, executable, label string, args ...string) (vibelangaot.DiffOracleResult, error) {
	var wire struct {
		vibelangaot.DiffOracleResult
		Exit json.RawMessage `json:"exit"`
	}
	stdout, err := aotCommand(dir, executable, args...)
	if err != nil {
		return wire.DiffOracleResult, fmt.Errorf("%s: %w", label, err)
	}
	if err := json.Unmarshal(stdout, &wire); err != nil {
		return wire.DiffOracleResult, fmt.Errorf("%s JSON: %w\n%s", label, err, stdout)
	}
	wire.DiffOracleResult.Exit = wire.Exit
	return wire.DiffOracleResult, nil
}

func aotCommand(dir, executable string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, executable, args...)
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("%w (context %v)\nstdout: %s\nstderr: %s", err, ctx.Err(), stdout, stderr.String())
	}
	return stdout, nil
}

// CompareDiffOracleResults requires completed Effects with identical canonical
// Exit payloads and ordered event traces.
func CompareDiffOracleResults(want, got vibelangaot.DiffOracleResult) error {
	toVIP := func(r vibelangaot.DiffOracleResult) (VIPOutcome, error) {
		if r.Kind != "effect" || r.Events == nil || r.Called == nil || r.Log != "" {
			return VIPOutcome{}, fmt.Errorf("incomplete Effect result: %+v", r)
		}
		exit, err := json.Marshal(r.Exit)
		return VIPOutcome{Kind: "exit", Exit: exit, Events: r.Events, Called: r.Called}, err
	}
	w, err := toVIP(want)
	if err != nil {
		return fmt.Errorf("expected result: %w", err)
	}
	g, err := toVIP(got)
	if err != nil {
		return fmt.Errorf("observed result: %w", err)
	}
	if aspect, diff := VIPCompare(w, g); aspect != "" {
		return fmt.Errorf("%s differs: %s", aspect, diff)
	}
	return nil
}
