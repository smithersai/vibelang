package vibelangmapper

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

func TestDurableTaskWithOptionsAndTypedBoundary(t *testing.T) {
	t.Parallel()
	source := strings.Join([]string{
		`schema Issue { number: number; title: string }`,
		`task FetchIssues {`,
		`  static readonly retryPolicy = { initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 }`,
		`  static readonly tier = "sealed"`,
		`  static readonly "custom-opt" = 42`,
		`  effect call(repo: string): ReadonlyArray<Issue>!string {`,
		`    if (repo === "") throw "no repository"`,
		`    return [{ number: 1, title: repo }]`,
		`  }`,
		`}`,
		``,
	}, "\n")

	checking := Project(source, testContext)
	assert.Equal(t, len(checking.Diagnostics), 0, "%v", checking.Diagnostics)
	assertValidMap(t, checking, source)
	assertParses(t, checking.Text)

	body := virtualBody(t, checking)
	wantTask := strings.Join([]string{
		`const FetchIssues = $task<(repo: string) => Effect.Effect<ReadonlyArray<Issue>, string, never>>()("FetchIssues", { retryPolicy: { initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 }, tier: "sealed", "custom-opt": 42 }, { payload: { repo: Schema.String }, success: Schema.Array(Issue), error: Schema.String }, function call(repo: string) { return $gen(function* () {`,
		`    if (repo === "") return yield* $fail("no repository")`,
		`    return [{ number: 1, title: repo }]`,
		`  })})`,
	}, "\n")
	assert.Assert(t, strings.Contains(body, wantTask), "got:\n%s\nwant substring:\n%s", body, wantTask)

	// Verify span map preserves exact mappings for declaration name, option keys, call, and parameter.
	m := spanmap.New(checking.Segments)
	declVirtual := strings.Index(checking.Text, "const FetchIssues") + len("const ")
	orig, fidelity := m.VirtualToOriginalSpanForFeature(core.NewTextRange(declVirtual, declVirtual+len("FetchIssues")), spanmap.FeatureRename)
	assert.Assert(t, fidelity.IsExact(), "FetchIssues mapped with fidelity %v to %v", fidelity, orig)
	assert.Equal(t, orig.Pos(), strings.Index(source, "FetchIssues"))
	assertWrittenNameMaps(t, checking, source, "const FetchIssues", "retryPolicy", strings.Index(source, "retryPolicy"))
	assertWrittenNameMaps(t, checking, source, "const FetchIssues", "tier", strings.Index(source, "tier"))
	assertWrittenNameMaps(t, checking, source, "const FetchIssues", "call", strings.Index(source, "call"))

	// Executable rendering and JS emit must also succeed with valid span maps.
	exec := Executable(source, testContext)
	assert.Equal(t, len(exec.Diagnostics), 0, "%v", exec.Diagnostics)
	assertValidMap(t, exec, source)
	assertParses(t, exec.Text)
	assert.Assert(t, strings.Contains(exec.Text, `import { $task } from "vibelang-runtime/internal"`), exec.Text)

	js, _, emitDiags := Emit(source, testContext)
	assert.Equal(t, len(emitDiags), 0, "%v", emitDiags)
	assert.Assert(t, strings.Contains(js, `$task()("FetchIssues"`), js)
}

func TestDurableTaskWithServiceRequirementsAndSchemaError(t *testing.T) {
	t.Parallel()
	source := strings.Join([]string{
		`service Db { static readonly key = "app/Db"; lookup(id: string): string!! }`,
		`schema error Declined { reason: string }`,
		`task Charge {`,
		`  effect call(order: { id: string; cents: bigint }): string!(Declined | string) {`,
		`    const db = try Db`,
		`    return try db.lookup(order.id)`,
		`  }`,
		`}`,
		`task Log {`,
		`  effect call(line: string): void!never {}`,
		`}`,
		`task Ping {`,
		`  effect call(): number!! { return 1 }`,
		`}`,
		``,
	}, "\n")

	checking := Project(source, testContext)
	assert.Equal(t, len(checking.Diagnostics), 0, "%v", checking.Diagnostics)
	assertValidMap(t, checking, source)
	assertParses(t, checking.Text)

	body := virtualBody(t, checking)
	// Boundary signature keeps the written A!E while the implementation function drops it so R = Db stays inferred.
	assert.Assert(t, strings.Contains(body, `const Charge = $task<(order: { id: string; cents: bigint }) => Effect.Effect<string, (Declined | string), never>>()("Charge", {}, { payload: { order: Schema.Struct({ id: Schema.mutableKey(Schema.String), cents: Schema.mutableKey(Schema.BigInt) }) }, success: Schema.String, error: Schema.Union([Declined, Schema.String]) }, function call(order: { id: string; cents: bigint }) { return $gen(function* () {`), body)
	assert.Assert(t, strings.Contains(body, `const Log = $task<(line: string) => Effect.Effect<void, never, never>>()("Log", {}, { payload: { line: Schema.String }, success: Schema.Void, error: Schema.Never }, function call(line: string) { return $gen(function* () {})})`), body)
	assert.Assert(t, strings.Contains(body, `const Ping = $task<() => Effect.Effect<number, never, never>>()("Ping", {}, { payload: {}, success: Schema.Number, error: Schema.Never }, function call() { return $gen(function* () { return 1 })})`), body)

	exec := Executable(source, testContext)
	assert.Equal(t, len(exec.Diagnostics), 0, "%v", exec.Diagnostics)
	assertValidMap(t, exec, source)
	assertParses(t, exec.Text)
}

func TestDurableWorkflowCallingTasks(t *testing.T) {
	t.Parallel()
	source := strings.Join([]string{
		`workflow Plan {`,
		`  static readonly maxRounds = 5`,
		`  effect call(id: string): number!string {`,
		`    const a = try Fetch(id)`,
		`    const [b, c] = try.all [Fetch(id), Child.child(id)]`,
		`    return a + b + c`,
		`  }`,
		`}`,
		`export workflow Child {`,
		`  effect call(id: string) {`,
		`    return try Fetch(id)`,
		`  }`,
		`}`,
		`task Fetch {`,
		`  effect call(id: string): number!string { return id.length }`,
		`}`,
		``,
	}, "\n")

	checking := Project(source, testContext)
	assert.Equal(t, len(checking.Diagnostics), 0, "%v", checking.Diagnostics)
	assertValidMap(t, checking, source)
	assertParses(t, checking.Text)

	// Prelude imports $workflow and type $Handoff.
	importLine := checking.Text[:strings.Index(checking.Text, "\n")]
	assert.Assert(t, strings.Contains(importLine, "$workflow"), importLine)
	assert.Assert(t, strings.Contains(importLine, "type $Handoff"), importLine)

	body := virtualBody(t, checking)
	// Annotated workflow wraps success in (number | $Handoff) and uses `any` for omitted R.
	assert.Assert(t, strings.Contains(body, `const Plan = $workflow("Plan", { maxRounds: 5 }, { payload: { id: Schema.String }, success: Schema.Number, error: Schema.String }, function call(id: string): Effect.Effect<(number | $Handoff), string, any> { return $gen(function* () {`), body)
	// Reached thunk includes Fetch declared below Plan; Child.child goes in others thunk.
	assert.Assert(t, strings.Contains(body, `})}, () => [Fetch], (): ReadonlyArray<unknown> => [Child])`), body)
	// Exported unannotated workflow keeps export and has payload-only schemas.
	assert.Assert(t, strings.Contains(body, `export const Child = $workflow("Child", {}, { payload: { id: Schema.String } }, function call(id: string) { return $gen(function* () {`), body)
	assert.Assert(t, strings.Contains(body, `(yield* $run($try(Fetch(id))))`), body)

	// Executable rendering omits type-only $Handoff from runtime imports and emits cleanly.
	exec := Executable(source, testContext)
	assert.Equal(t, len(exec.Diagnostics), 0, "%v", exec.Diagnostics)
	assertValidMap(t, exec, source)
	assertParses(t, exec.Text)
	execImportLine := exec.Text[:strings.Index(exec.Text, "\n")]
	assert.Assert(t, strings.Contains(execImportLine, "$workflow"), execImportLine)
	assert.Assert(t, !strings.Contains(execImportLine, "$Handoff"), execImportLine)

	js, _, emitDiags := Emit(source, testContext)
	assert.Equal(t, len(emitDiags), 0, "%v", emitDiags)
	assert.Assert(t, strings.Contains(js, `$workflow("Plan"`), js)
}

func TestDurableWorkflowSelfHandoffs(t *testing.T) {
	t.Parallel()
	source := strings.Join([]string{
		`task Check {`,
		`  effect call(patch: string): boolean!string { return patch.length > 0 }`,
		`}`,
		`export workflow Fix {`,
		`  static readonly maxRounds = 4`,
		`  effect call(issue: string, attempt: number) {`,
		`    const ok = try Check(issue)`,
		`    if (ok) return issue`,
		`    return Fix.to(issue, attempt + 1)`,
		`  }`,
		`}`,
		`export workflow Annotated {`,
		`  effect call(issue: string): string!string {`,
		`    if (try Check(issue)) return issue`,
		`    return Annotated.to(issue)`,
		`  }`,
		`}`,
		`workflow Zero {`,
		`  effect call() {`,
		`    return Zero.to()`,
		`  }`,
		`}`,
		`export workflow Even {`,
		`  effect call(n: number): number!never {`,
		`    if (n <= 0) return 0`,
		`    return Odd.to(n - 1)`,
		`  }`,
		`}`,
		`export workflow Odd {`,
		`  effect call(n: number): number!never {`,
		`    if (n <= 0) return 1`,
		`    return Even.to(n - 1)`,
		`  }`,
		`}`,
		``,
	}, "\n")

	checking := Project(source, testContext)
	assert.Equal(t, len(checking.Diagnostics), 0, "%v", checking.Diagnostics)
	assertValidMap(t, checking, source)
	assertParses(t, checking.Text)

	body := virtualBody(t, checking)
	assert.Assert(t, strings.Contains(body, `return $handoff<[string, number]>("Fix", issue, attempt + 1)`), body)
	assert.Assert(t, strings.Contains(body, `return $handoff<[string]>("Annotated", issue)`), body)
	assert.Assert(t, strings.Contains(body, `return $handoff<[]>("Zero")`), body)
	// Mutually recursive workflows keep each other in `others` to avoid TS7022 cycles.
	assert.Assert(t, strings.Contains(body, `() => [], (): ReadonlyArray<unknown> => [Odd])`), body)
	assert.Assert(t, strings.Contains(body, `() => [], (): ReadonlyArray<unknown> => [Even])`), body)

	exec := Executable(source, testContext)
	assert.Equal(t, len(exec.Diagnostics), 0, "%v", exec.Diagnostics)
	assertValidMap(t, exec, source)
	assertParses(t, exec.Text)

	js, _, emitDiags := Emit(source, testContext)
	assert.Equal(t, len(emitDiags), 0, "%v", emitDiags)
	assert.Assert(t, strings.Contains(js, `$handoff("Fix", issue, attempt + 1)`), js)
}

func TestDurableExportedAndBodylessTasks(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		source string
		want   string
	}{
		{
			name: "exported bodyless task with options",
			source: strings.Join([]string{
				`export task Charge {`,
				`  static readonly key = "billing/Charge"`,
				`  static readonly tier = "irreversible"`,
				`  effect call(order: string, cents: number): number!string`,
				`}`,
				``,
			}, "\n"),
			want: `export const Charge = $task<(order: string, cents: number) => Effect.Effect<number, string, never>>()("Charge", { key: "billing/Charge", tier: "irreversible" }, { payload: { order: Schema.String, cents: Schema.Number }, success: Schema.Number, error: Schema.String })` + "\n",
		},
		{
			name:   "bodyless task without options with semicolon",
			source: "task Ping { effect call(): void!never; }\n",
			want:   `const Ping = $task<() => Effect.Effect<void, never, never>>()("Ping", {}, { payload: {}, success: Schema.Void, error: Schema.Never })` + "\n",
		},
		{
			name: "bodyless task with option after effect call",
			source: strings.Join([]string{
				`task AfterOpt {`,
				`  effect call(id: string): string!never;`,
				`  static readonly key = "after/Opt"`,
				`}`,
				``,
			}, "\n"),
			want: `const AfterOpt = $task<(id: string) => Effect.Effect<string, never, never>>()("AfterOpt", { key: "after/Opt" }, { payload: { id: Schema.String }, success: Schema.String, error: Schema.Never })` + "\n",
		},
		{
			name: "task with body and static readonly option after effect call",
			source: strings.Join([]string{
				`export task Mixed {`,
				`  static readonly tier = "sealed"`,
				`  effect call(id: string): number!never { return id.length }`,
				`  static readonly key = "mixed/Key"`,
				`}`,
				``,
			}, "\n"),
			want: `export const Mixed = $task<(id: string) => Effect.Effect<number, never, never>>()("Mixed", { tier: "sealed", key: "mixed/Key" }, { payload: { id: Schema.String }, success: Schema.Number, error: Schema.Never }, function call(id: string) { return $gen(function* () { return id.length })})` + "\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			for mode, project := range map[string]func(string, FileContext) Projection{"checking": Project, "executable": Executable} {
				proj := project(tc.source, testContext)
				assert.Equal(t, len(proj.Diagnostics), 0, "%s: %v", mode, proj.Diagnostics)
				assertValidMap(t, proj, tc.source)
				assertParses(t, proj.Text)
				if mode == "checking" {
					assert.Equal(t, virtualBody(t, proj), tc.want)
				}
			}
		})
	}
}

func TestDurableInvalidDeclarationsEmitEK5501(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name   string
		source string
	}{
		{name: "empty task", source: "task Empty {}\n"},
		{name: "task without return type", source: "task NoRet { effect call(x: string) { return x } }\n"},
		{name: "bodyless workflow", source: "workflow NoBody { effect call(x: string): string!never }\n"},
		{name: "task with extra member", source: "task Extra { helper() { return 1 }; effect call(x: string): string!never { return x } }\n"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			proj := Project(tc.source, testContext)
			assertValidMap(t, proj, tc.source)
			assertParses(t, proj.Text)
			found5501 := false
			for _, d := range proj.Diagnostics {
				assert.Assert(t, d.Code != CodeUnprojectedForm, "unexpected EK9001: %+v", d)
				if d.Code == parser.DurableCallDiagnosticCode {
					found5501 = true
				}
			}
			assert.Assert(t, found5501, "expected EK5501 in %+v", proj.Diagnostics)
		})
	}
}

func TestDurableStockTypeCheck(t *testing.T) {
	source := strings.Join([]string{
		`schema Issue { number: number; title: string }`,
		`schema error Declined { reason: string }`,
		`service Db { static readonly key = "app/Db"; lookup(repo: string): ReadonlyArray<Issue>!! }`,
		``,
		`export task FetchIssues {`,
		`  static readonly retryPolicy = { initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 }`,
		`  static readonly tier = "sealed"`,
		`  effect call(repo: string): ReadonlyArray<Issue>!string {`,
		`    if (repo === "") throw "no repository"`,
		`    const db = try Db`,
		`    return try db.lookup(repo)`,
		`  }`,
		`}`,
		``,
		`export task Charge {`,
		`  static readonly key = "billing/Charge"`,
		`  effect call(order: string, cents: number): number!(Declined | string)`,
		`}`,
		``,
		`export workflow Triage {`,
		`  static readonly maxRounds = 2`,
		`  effect call(repo: string): number!string {`,
		`    const issues = try FetchIssues(repo)`,
		`    return issues.length`,
		`  }`,
		`}`,
		``,
		`export workflow Fix {`,
		`  static readonly maxRounds = 4`,
		`  effect call(issue: string, attempt: number): string!string {`,
		`    const issues = try FetchIssues(issue)`,
		`    if (issues.length > 0) return issue`,
		`    return Fix.to(issue, attempt + 1)`,
		`  }`,
		`}`,
		``,
		`export const chargeLayer = Charge.toLayer(effect (_order, cents) => cents)`,
		`export const triageLayer = Triage.layer`,
		`export const fetchKey: string = FetchIssues.key`,
		`export const triageKey: string = Triage.key`,
		``,
	}, "\n")

	checking := Project(source, testContext)
	assert.Equal(t, len(checking.Diagnostics), 0, "%v", checking.Diagnostics)
	assertValidMap(t, checking, source)
	assertParses(t, checking.Text)

	dir, stock := stockBuiltinProject(t)
	requireStockTypeScript(t, stock)
	if err := os.WriteFile(filepath.Join(dir, "main.ts"), []byte(checking.Text), 0600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(stock, "--ignoreConfig", "--noEmit", "--strict", "--target", "es2022", "--module", "nodenext", "main.ts")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s\n\nProjected:\n%s", err, out, checking.Text)
	}
}

// TestDurableProjectedTypeChecksInProcess compiles projected virtual TypeScript
// through the in-process TypeScript checker against a minimal prelude matching
// packages/runtime/src/durable.ts, verifying full end-to-end type soundness
// (task boundaries, layer requirements, workflow plans, self-handoffs, and
// negative type errors) with no external node_modules dependency.
func TestDurableProjectedTypeChecksInProcess(t *testing.T) {
	t.Parallel()
	const preludeStub = `
export type $PreludeLoaded = true
export namespace Effect {
  export interface Effect<out A, out E = never, out R = never> {
    readonly _A: () => A
    readonly _E: () => E
    readonly _R: () => R
    [Symbol.iterator](): Generator<Effect<A, E, R>, A, any>
  }
  export type Success<T> = T extends Effect<infer A, any, any> ? A : never
  export type Error<T> = T extends Effect<any, infer E, any> ? E : never
}
export namespace Layer {
  export interface Layer<out ROut, out E = never, out RIn = never> {
    readonly _ROut: () => ROut
    readonly _E: () => E
    readonly _RIn: () => RIn
  }
}
export namespace Schema {
  export interface Top { readonly Type: unknown }
  export interface Codec<A> extends Top { readonly Type: A }
  export namespace Schema { export type Type<S extends Top> = S["Type"] }
  export const String: Codec<string>
  export const Number: Codec<number>
  export const Boolean: Codec<boolean>
  export const Void: Codec<void>
  export const Never: Codec<never>
  export function mutableKey<S extends Top>(s: S): S
  export function Struct<F extends Record<string, Top>>(fields: F): Codec<{ [K in keyof F]: F[K]["Type"] }>
  export function Array<S extends Top>(item: S): Codec<ReadonlyArray<S["Type"]>>
}
export interface WorkflowEngine { readonly _tag: "WorkflowEngine" }
export interface DurableOptions { readonly key?: string; readonly tier?: "sealed" | "compensable" | "irreversible"; readonly [k: string]: unknown }
export interface DurableSchemas { readonly payload: Record<string, Schema.Top>; readonly success?: Schema.Top; readonly error?: Schema.Top }
interface Durable<R> { readonly "~durable": true; readonly "~requirements"?: R }
type Reached<T> = T extends Durable<infer R> ? Exclude<R, undefined> : never
export interface Task<P extends ReadonlyArray<unknown>, A, E, R, S extends DurableSchemas = DurableSchemas> extends Durable<R> {
  (...args: P): Effect.Effect<A, E, never>
  readonly key: string
  readonly options: DurableOptions
  readonly schemas: S
  readonly layer: Layer.Layer<never, never, R>
  toLayer<R2>(impl: (...args: P) => Effect.Effect<A, E, R2>): Layer.Layer<never, never, R2>
}
export interface Handoff<P extends ReadonlyArray<unknown> = ReadonlyArray<unknown>> { readonly _tag: "Handoff"; readonly key: string; readonly args: P }
export type $Handoff = Handoff
export interface Workflow<P extends ReadonlyArray<unknown>, A, E, S extends DurableSchemas = DurableSchemas, R = never> extends Durable<R> {
  (...args: P): Effect.Effect<A, E, WorkflowEngine>
  child(...args: P): Effect.Effect<A, E, never>
  to(...args: P): Handoff<P>
  readonly key: string
  readonly options: DurableOptions
  readonly schemas: S
  readonly layer: Layer.Layer<never, never, WorkflowEngine | R>
}
type Boundary = (...args: ReadonlyArray<never>) => Effect.Effect<unknown, unknown, unknown>
export declare function $task<S extends Boundary>(): <const Sc extends DurableSchemas, R = never>(
  key: string,
  options: DurableOptions,
  schemas: Sc,
  implementation?: (...args: Parameters<S>) => Effect.Effect<Effect.Success<ReturnType<S>>, Effect.Error<ReturnType<S>>, R>
) => Task<Parameters<S>, Effect.Success<ReturnType<S>>, Effect.Error<ReturnType<S>>, R, Sc>
export declare function $workflow<P extends ReadonlyArray<unknown>, A, E, R, const Sc extends DurableSchemas, T = never>(
  name: string,
  options: DurableOptions,
  schemas: Sc,
  body: (...args: P) => Effect.Effect<A, E, R>,
  reached?: () => ReadonlyArray<T>,
  others?: () => ReadonlyArray<unknown>
): Workflow<P, Exclude<A, Handoff>, E, Sc, Reached<T>>
export declare function $handoff<P extends ReadonlyArray<unknown>>(key: string, ...args: P): Handoff<P>
type YieldE<Eff> = Eff extends Effect.Effect<any, infer E, any> ? E : never
type YieldR<Eff> = Eff extends Effect.Effect<any, any, infer R> ? R : never
export declare function $gen<Eff, AEff>(f: () => Generator<Eff, AEff, any>): Effect.Effect<AEff, YieldE<Eff>, YieldR<Eff>>
export declare function $try<A, E, R>(eff: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
export declare function $try<S>(service: { readonly "~service"?: S }): Effect.Effect<S, never, S>
export declare function $run<A, E, R>(eff: Effect.Effect<A, E, R>): Effect.Effect<A, E, R>
export declare function $fail<E>(error: E): Effect.Effect<never, E, never>
export declare function $service<S>(key: string): { new (): {}; readonly "~service"?: S }
export declare function $use<T>(value: T): T
`

	check := func(vibeSource string) []*ast.Diagnostic {
		proj := Project(vibeSource, FileContext{FileName: "/app/main.vibe", ModuleKey: "app/main", PreludeModule: "./prelude.js"})
		assert.Equal(t, len(proj.Diagnostics), 0, "projection diagnostics: %v", proj.Diagnostics)
		assertValidMap(t, proj, vibeSource)
		assertParses(t, proj.Text)

		files := map[string]string{
			"/app/tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"skipLibCheck":true},"files":["main.ts"]}`,
			"/app/prelude.d.ts":  preludeStub,
			"/app/main.ts":       proj.Text,
		}
		fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
		cfg, errs := tsoptions.GetParsedCommandLineOfConfigFile(tspath.RootedFilePath("/app/tsconfig.json"), &core.CompilerOptions{}, nil, fs, nil)
		assert.Equal(t, len(errs), 0, "tsconfig errs: %v", errs)
		prog := compiler.NewProgram(compiler.ProgramOptions{
			Config: cfg,
			Host:   compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil),
		})
		var semErrs []*ast.Diagnostic
		for _, d := range prog.GetSemanticDiagnostics(t.Context(), nil) {
			if d.Category() == diagnostics.CategoryError {
				semErrs = append(semErrs, d)
			}
		}
		return semErrs
	}

	valid := strings.Join([]string{
		`import type { WorkflowEngine } from "./prelude.js"`,
		`schema Issue { number: number; title: string }`,
		`service Db { static readonly key = "app/Db"; lookup(repo: string): ReadonlyArray<Issue>!! }`,
		`export task FetchIssues {`,
		`  static readonly retryPolicy = { initialMs: 1000, maxAttempts: 3 }`,
		`  static readonly tier = "sealed"`,
		`  effect call(repo: string): ReadonlyArray<Issue>!string {`,
		`    if (repo === "") throw "empty"`,
		`    const db = try Db`,
		`    return try db.lookup(repo)`,
		`  }`,
		`}`,
		`export task Charge {`,
		`  static readonly key = "billing/Charge"`,
		`  effect call(order: string, cents: number): number!string`,
		`}`,
		`export workflow Triage {`,
		`  static readonly maxRounds = 2`,
		`  effect call(repo: string): number!string {`,
		`    const issues = try FetchIssues(repo)`,
		`    return issues.length`,
		`  }`,
		`}`,
		`export workflow Fix {`,
		`  effect call(issue: string, attempt: number): string!string {`,
		`    const issues = try FetchIssues(issue)`,
		`    if (issues.length > 0) return issue`,
		`    return Fix.to(issue, attempt + 1)`,
		`  }`,
		`}`,
		`export const fetchLayer: Layer.Layer<never, never, Db> = FetchIssues.layer`,
		`export const triageLayer: Layer.Layer<never, never, WorkflowEngine | Db> = Triage.layer`,
		`export const chargeLayer: Layer.Layer<never, never, never> = Charge.toLayer(effect (_order, cents) => cents)`,
		`export const triageCall: Effect.Effect<number, string, WorkflowEngine> = Triage("repo")`,
		`export const fixCall: Effect.Effect<string, string, WorkflowEngine> = Fix("bug", 0)`,
		``,
	}, "\n")
	if errs := check(valid); len(errs) != 0 {
		for _, e := range errs {
			t.Errorf("unexpected TS error: %s", e.String())
		}
	}

	// Negative check: wrong handoff argument type must be caught by TypeScript.
	badHandoff := strings.Join([]string{
		`export workflow BadFix {`,
		`  effect call(issue: string, attempt: number): string!never {`,
		`    return BadFix.to(issue, "not-a-number")`,
		`  }`,
		`}`,
		``,
	}, "\n")
	if errs := check(badHandoff); len(errs) == 0 {
		t.Fatalf("expected TypeScript error on BadFix.to(issue, \"not-a-number\"), got none")
	}
}

// TestDurableCorpusProjectsCleanly projects all valid durable test cases from
// typescript/vibelang/cases/ and ensures zero EK9001 diagnostics, valid span
// maps, and valid TypeScript syntax in both checking and executable renderings.
func TestDurableCorpusProjectsCleanly(t *testing.T) {
	t.Parallel()
	cases := []string{
		"durable-declarations",
		"durable-handoff",
		"durable-schemas",
		"durable-workflow-body",
		"durable-crash-replay",
		"durable-retry-policy-computed",
	}
	for _, name := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			path := filepath.Join("..", "..", "..", "vibelang", "cases", name, "main.vibe")
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("read %s: %v", path, err)
			}
			source := string(raw)
			for mode, project := range map[string]func(string, FileContext) Projection{"checking": Project, "executable": Executable} {
				proj := project(source, testContext)
				for _, d := range proj.Diagnostics {
					assert.Assert(t, d.Code != CodeUnprojectedForm, "%s/%s unexpected EK9001: %+v", name, mode, d)
				}
				assert.Equal(t, len(proj.Diagnostics), 0, "%s/%s diagnostics: %v", name, mode, proj.Diagnostics)
				assertValidMap(t, proj, source)
				assertParses(t, proj.Text)
			}
		})
	}
}
