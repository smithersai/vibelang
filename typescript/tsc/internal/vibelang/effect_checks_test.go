package vibelang

import (
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/ls/lsconv"
	"github.com/microsoft/TypeScript/tsc/internal/lsp/lsproto"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
)

func effectCheckTsconfig(extraOptions string) string {
	base := `"target":"ES2022","module":"NodeNext","strict":true,"skipLibCheck":true,"noEmit":true`
	if extraOptions != "" {
		base += "," + extraOptions
	}
	return `{"compilerOptions":{` + base + `},"files":["main.vibe"]}`
}

// effectCheckDiagnostics returns all EK diagnostics with the given code in source,
// compiling with optional extra compilerOptions JSON fields (e.g. `"vibelang":{"diagnostics":{"EK4901":"error"}}`).
func effectCheckDiagnostics(t *testing.T, source string, extraOptions string, code int32) []*ast.Diagnostic {
	t.Helper()
	program, file, _, _ := editorProgramConfig(t, source, editorPackageJSON, editorPackages, effectCheckTsconfig(extraOptions))
	var out []*ast.Diagnostic
	for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
		if d.Source() == diagnosticSource && d.Code() == code {
			out = append(out, d)
		}
	}
	return out
}

// applyEffectCheckFixes iterates the deterministic multi-pass autofixer on source
// until convergence and returns the resulting source text.
func applyEffectCheckFixes(t *testing.T, source string, extraOptions string) string {
	t.Helper()
	tsconfig := effectCheckTsconfig(extraOptions)
	cur := source
	for pass := 0; pass < 8; pass++ {
		program, file, _, _ := editorProgramConfig(t, cur, editorPackageJSON, editorPackages, tsconfig)
		c, done := program.GetTypeCheckerForFile(t.Context(), file)
		edits := collectFixAllEdits(c, file, false /*includeOff*/)
		done()
		if len(edits) == 0 {
			break
		}
		next := applyEdits(cur, edits)
		if next == cur {
			break
		}
		cur = next
	}
	return cur
}

// ============================================================================
// Rule 1 (EK4901): Inline Schema compilation inside function bodies
// ============================================================================

func TestEK4901InlineSchemaCompilePositiveAndAutofix(t *testing.T) {
	opts := `"vibelang":{"diagnostics":{"EK4901":"error"}}`

	t.Run("decodeUnknownSync in function body hoists to top level", func(t *testing.T) {
		src := strings.Join([]string{
			`schema User { readonly id: string }`,
			`export function parseUser(raw: unknown) {`,
			`  return Schema.decodeUnknownSync(User)(raw)`,
			`}`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4901.Code)
		if len(ds) != 1 || ds[0].Category() != diagnostics.CategoryError {
			t.Fatalf("got %d EK4901 diagnostics %v; want 1 error", len(ds), ds)
		}
		got := applyEffectCheckFixes(t, src, opts)
		want := strings.Join([]string{
			`schema User { readonly id: string }`,
			`const decodeUser = Schema.decodeUnknownSync(User)`,
			`export function parseUser(raw: unknown) {`,
			`  return decodeUser(raw)`,
			`}`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
		if after := effectCheckDiagnostics(t, got, opts, EK4901.Code); len(after) != 0 {
			t.Fatalf("autofixed code still reports EK4901: %v", after)
		}
	})

	t.Run("Schema.is inside arrow hoists as isFoo", func(t *testing.T) {
		src := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`export const check = (x: unknown) => Schema.is(Foo)(x)`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4901.Code)
		if len(ds) != 1 {
			t.Fatalf("got %d EK4901 diagnostics; want 1", len(ds))
		}
		got := applyEffectCheckFixes(t, src, opts)
		// Note: EK4904 unwraps `(x: unknown) => Schema.is(Foo)(x)` to `Schema.is(Foo)`
		// at top-level on pass 1, leaving no inline Schema.is inside a function body!
		want := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`export const check = Schema.is(Foo)`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("composed EK4904+EK4901 autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})

	t.Run("Schema.is inside function body hoists as isFoo", func(t *testing.T) {
		src := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`export function hasFoo(x: unknown) {`,
			`  if (Schema.is(Foo)(x)) return x.a`,
			`  return 0`,
			`}`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4901.Code)
		if len(ds) != 1 {
			t.Fatalf("got %d EK4901 diagnostics; want 1", len(ds))
		}
		got := applyEffectCheckFixes(t, src, opts)
		want := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`const isFoo = Schema.is(Foo)`,
			`export function hasFoo(x: unknown) {`,
			`  if (isFoo(x)) return x.a`,
			`  return 0`,
			`}`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
		if after := effectCheckDiagnostics(t, got, opts, EK4901.Code); len(after) != 0 {
			t.Fatalf("autofixed code still reports EK4901: %v", after)
		}
	})

	t.Run("name collision avoidance and deduplication", func(t *testing.T) {
		src := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`const decodeFoo = 1`,
			`export function p1(raw: unknown) { return Schema.decodeUnknownSync(Foo)(raw) }`,
			`export function p2(raw: unknown) { return Schema.decodeUnknownSync(Foo)(raw) }`,
			`export const keep = decodeFoo`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4901.Code)
		if len(ds) != 2 {
			t.Fatalf("got %d EK4901 diagnostics; want 2", len(ds))
		}
		got := applyEffectCheckFixes(t, src, opts)
		want := strings.Join([]string{
			`schema Foo { readonly a: number }`,
			`const decodeFoo = 1`,
			`const decodeUnknownSyncFoo = Schema.decodeUnknownSync(Foo)`,
			`export function p1(raw: unknown) { return decodeUnknownSyncFoo(raw) }`,
			`export function p2(raw: unknown) { return decodeUnknownSyncFoo(raw) }`,
			`export const keep = decodeFoo`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("collision/dedup autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})

	t.Run("all decode and encode variants detected inside effect function", func(t *testing.T) {
		src := strings.Join([]string{
			`schema Item { readonly name: string }`,
			`export effect function work(raw: unknown, item: Item) {`,
			`  const a = Schema.decodeSync(Item)`,
			`  const b = Schema.decodeUnknownEffect(Item)`,
			`  const c = Schema.decodeEffect(Item)`,
			`  const d = Schema.decodeOption(Item)`,
			`  const e = Schema.decodeExit(Item)`,
			`  const f = Schema.decodePromise(Item)`,
			`  const g = Schema.decodeResult(Item)`,
			`  const h = Schema.encodeSync(Item)`,
			`  const i = Schema.encodeUnknownEffect(Item)`,
			`  const j = Schema.encodeOption(Item)`,
			`  return [a, b, c, d, e, f, g, h, i, j, raw, item]`,
			`}`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4901.Code)
		if len(ds) != 10 {
			t.Fatalf("got %d EK4901 diagnostics; want 10", len(ds))
		}
		got := applyEffectCheckFixes(t, src, opts)
		if after := effectCheckDiagnostics(t, got, opts, EK4901.Code); len(after) != 0 {
			t.Fatalf("autofixed variants still report EK4901: %v\nsource:\n%s", after, got)
		}
	})
}

func TestEK4901InlineSchemaCompileNegative(t *testing.T) {
	opts := `"vibelang":{"diagnostics":{"EK4901":"error"}}`
	for _, tc := range []struct {
		name, source string
	}{
		{
			"top-level hoisted decoder and guard",
			"schema User { readonly id: string }\nconst decodeUser = Schema.decodeUnknownSync(User)\nconst isUser = Schema.is(User)\nexport function f(x: unknown) { return isUser(x) ? x : decodeUser(x) }\n",
		},
		{
			"parameter schema is not hoistable",
			"export function parse(s: Schema.Codec<string>, x: unknown) { return Schema.decodeUnknownSync(s)(x) }\n",
		},
		{
			"local schema inside function is not hoistable",
			"export function parse(x: unknown) { const Local = Schema.Struct({ id: Schema.String }); return Schema.decodeUnknownSync(Local)(x) }\n",
		},
		{
			"this.schema inside class method is not hoistable",
			"export class Parser { readonly s = Schema.String; parse(x: unknown) { return Schema.decodeUnknownSync(this.s)(x) } }\n",
		},
		{
			"Effect 4 two-arg Schema.asserts executes directly",
			"schema User { readonly id: string }\nexport function check(x: unknown) { Schema.asserts(User, x); return x }\n",
		},
		{
			"suppressed with directive and reason",
			"schema User { readonly id: string }\nexport function f(x: unknown) {\n  // @vibelang-diagnostics-next-line EK4901:off -- intentional one-off\n  return Schema.decodeUnknownSync(User)(x)\n}\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if ds := effectCheckDiagnostics(t, tc.source, opts, EK4901.Code); len(ds) != 0 {
				t.Fatalf("unexpected EK4901: %v", ds)
			}
		})
	}
}

// ============================================================================
// Rule 2 (EK1005): Escaping Effect inside Effect / service / layer
// ============================================================================

func TestEK1005EscapingEffectInsideEffectServiceAndLayer(t *testing.T) {
	t.Run("all Effect.run* and ManagedRuntime.make inside effect function", func(t *testing.T) {
		src := strings.Join([]string{
			`export effect function bad() {`,
			`  const p = Effect.succeed(1)`,
			`  const a = Effect.runPromise(p)`,
			`  const b = Effect.runPromiseExit(p)`,
			`  const c = Effect.runSync(p)`,
			`  const d = Effect.runSyncExit(p)`,
			`  const e = Effect.runFork(p)`,
			`  const f = Effect.runCallback(p)`,
			`  const rt = ManagedRuntime.make(Layer.empty)`,
			`  return [a, b, c, d, e, f, rt]`,
			`}`,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK1005.Code)
		if len(ds) != 7 {
			t.Fatalf("got %d EK1005 diagnostics %v; want 7", len(ds), ds)
		}
		for _, d := range ds {
			if d.Category() != diagnostics.CategoryError {
				t.Errorf("EK1005 category = %v; want error", d.Category())
			}
		}
	})

	t.Run("ManagedRuntime.make and Effect.runSync inside layer body", func(t *testing.T) {
		src := strings.Join([]string{
			`service Repo { readonly get: () => number }`,
			`export const liveSync = Layer.sync(Repo, () => ({`,
			`  get: () => Effect.runSync(Effect.succeed(1)),`,
			`}))`,
			`export const liveRt = Layer.effect(Repo, effect {`,
			`  const rt = ManagedRuntime.make(Layer.empty)`,
			`  return { get: () => rt.runSync(Effect.succeed(1)) }`,
			`})`,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK1005.Code)
		if len(ds) != 3 {
			t.Fatalf("got %d EK1005 diagnostics %v; want 3", len(ds), ds)
		}
	})

	t.Run("ManagedRuntime.make inside service body", func(t *testing.T) {
		src := strings.Join([]string{
			`service App {`,
			`  static readonly rt = ManagedRuntime.make(Layer.empty)`,
			`  readonly ping: () => number!!`,
			`}`,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK1005.Code)
		if len(ds) != 1 {
			t.Fatalf("got %d EK1005 diagnostics %v; want 1", len(ds), ds)
		}
	})

	t.Run("valid top-level, plain function, and async function boundaries", func(t *testing.T) {
		src := strings.Join([]string{
			`export const rt = ManagedRuntime.make(Layer.empty)`,
			`export const value = Effect.runSync(Effect.succeed(42))`,
			`export function boot() { return ManagedRuntime.make(Layer.empty) }`,
			`export async function main() { return await Effect.runPromise(Effect.succeed(1)) }`,
		}, "\n")
		if ds := effectCheckDiagnostics(t, src, "", EK1005.Code); len(ds) != 0 {
			t.Fatalf("unexpected EK1005 at valid boundaries: %v", ds)
		}
	})

	t.Run("context-bound runForkWith inside plain callback nested in layer is allowed", func(t *testing.T) {
		src := strings.Join([]string{
			`service Repo { readonly onClose: () => void }`,
			`export const liveBridge = Layer.effect(Repo, effect {`,
			`  const ctx = try Effect.context<never>()`,
			`  const runFork = Effect.runForkWith(ctx)`,
			`  return { onClose: () => { void runFork(Effect.void) } }`,
			`})`,
		}, "\n")
		if ds := effectCheckDiagnostics(t, src, "", EK1005.Code); len(ds) != 0 {
			t.Fatalf("unexpected EK1005 on context-bound callback bridge: %v", ds)
		}
	})
}

// ============================================================================
// Rule 3 (EK4903): Layer.effect(Tag, Effect.succeed(val)) -> Layer.succeed(Tag, val)
// ============================================================================

func TestEK4903LayerEffectSucceedPositiveAndAutofix(t *testing.T) {
	t.Run("prelude Layer.effect with Effect.succeed", func(t *testing.T) {
		src := strings.Join([]string{
			`service Counter { readonly value: number }`,
			`export const CounterLive = Layer.effect(Counter, Effect.succeed({ value: 1 }))`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK4903.Code)
		if len(ds) != 1 || ds[0].Category() != diagnostics.CategoryError {
			t.Fatalf("got %d EK4903 diagnostics %v; want 1 error", len(ds), ds)
		}
		got := applyEffectCheckFixes(t, src, "")
		want := strings.Join([]string{
			`service Counter { readonly value: number }`,
			`export const CounterLive = Layer.succeed(Counter, { value: 1 })`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
		if after := effectCheckDiagnostics(t, got, "", EK4903.Code); len(after) != 0 {
			t.Fatalf("autofixed code still reports EK4903: %v", after)
		}
	})

	t.Run("aliased Layer namespace preserved", func(t *testing.T) {
		src := strings.Join([]string{
			`import * as L from "effect/Layer"`,
			`import * as E from "effect/Effect"`,
			`service Counter { readonly value: number }`,
			`export const live = L.effect(Counter, E.succeed({ value: 42 }))`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK4903.Code)
		if len(ds) != 1 {
			t.Fatalf("got %d EK4903 diagnostics; want 1", len(ds))
		}
		got := applyEffectCheckFixes(t, src, "")
		want := strings.Join([]string{
			`import * as L from "effect/Layer"`,
			`import * as E from "effect/Effect"`,
			`service Counter { readonly value: number }`,
			`export const live = L.succeed(Counter, { value: 42 })`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})
}

func TestEK4903LayerEffectSucceedNegative(t *testing.T) {
	for _, tc := range []struct {
		name, source string
	}{
		{
			"Layer.succeed directly",
			"service Counter { readonly value: number }\nexport const live = Layer.succeed(Counter, { value: 1 })\n",
		},
		{
			"Layer.effect with effect block",
			"service Counter { readonly value: number }\nexport const live = Layer.effect(Counter, effect { return { value: 1 } })\n",
		},
		{
			"Layer.effect with Effect.sync",
			"service Counter { readonly value: number }\nexport const live = Layer.effect(Counter, Effect.sync(() => ({ value: 1 })))\n",
		},
		{
			"Layer.effect with acquireRelease",
			"service Counter { readonly value: number }\nexport const live = Layer.effect(Counter, Effect.acquireRelease(Effect.succeed({ value: 1 }), () => Effect.void))\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if ds := effectCheckDiagnostics(t, tc.source, "", EK4903.Code); len(ds) != 0 {
				t.Fatalf("unexpected EK4903: %v", ds)
			}
		})
	}
}

// ============================================================================
// Rule 4 (EK4904): Wrapper lambda around Schema.is -> Schema.is(Foo)
// ============================================================================

func TestEK4904SchemaIsWrapperLambdaPositiveAndAutofix(t *testing.T) {
	t.Run("arrow, block arrow, and function expression wrappers", func(t *testing.T) {
		src := strings.Join([]string{
			`schema User { readonly id: string }`,
			`declare const items: unknown[]`,
			`export const a = items.filter((x) => Schema.is(User)(x))`,
			`export const b = items.filter((x: unknown) => { return Schema.is(User)(x) })`,
			`export const c = items.filter(function (u) { return Schema.is(User)(u) })`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, "", EK4904.Code)
		if len(ds) != 3 {
			t.Fatalf("got %d EK4904 diagnostics %v; want 3", len(ds), ds)
		}
		got := applyEffectCheckFixes(t, src, "")
		want := strings.Join([]string{
			`schema User { readonly id: string }`,
			`declare const items: unknown[]`,
			`export const a = items.filter(Schema.is(User))`,
			`export const b = items.filter(Schema.is(User))`,
			`export const c = items.filter(Schema.is(User))`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
		if after := effectCheckDiagnostics(t, got, "", EK4904.Code); len(after) != 0 {
			t.Fatalf("autofixed code still reports EK4904: %v", after)
		}
	})

	t.Run("composed multi-pass autofix: unwrap lambda then hoist inside function", func(t *testing.T) {
		opts := `"vibelang":{"diagnostics":{"EK4901":"error"}}`
		src := strings.Join([]string{
			`schema User { readonly id: string }`,
			`export function keepUsers(xs: unknown[]) {`,
			`  return xs.filter((x) => Schema.is(User)(x))`,
			`}`,
			``,
		}, "\n")
		got := applyEffectCheckFixes(t, src, opts)
		want := strings.Join([]string{
			`schema User { readonly id: string }`,
			`const isUser = Schema.is(User)`,
			`export function keepUsers(xs: unknown[]) {`,
			`  return xs.filter(isUser)`,
			`}`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("composed autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})
}

func TestEK4904SchemaIsWrapperLambdaNegative(t *testing.T) {
	for _, tc := range []struct {
		name, source string
	}{
		{
			"direct Schema.is(User)",
			"schema User { readonly id: string }\ndeclare const xs: unknown[]\nexport const ok = xs.filter(Schema.is(User))\n",
		},
		{
			"negated guard",
			"schema User { readonly id: string }\ndeclare const xs: unknown[]\nexport const ok = xs.filter((x) => !Schema.is(User)(x))\n",
		},
		{
			"transforms argument",
			"schema User { readonly id: string }\ndeclare const xs: Array<{ v: unknown }>\nexport const ok = xs.filter((x) => Schema.is(User)(x.v))\n",
		},
		{
			"zero-arg thunk",
			"schema User { readonly id: string }\ndeclare const v: unknown\nexport const ok = () => Schema.is(User)(v)\n",
		},
		{
			"two parameters",
			"schema User { readonly id: string }\nexport const ok = (x: unknown, _i: number) => Schema.is(User)(x)\n",
		},
		{
			"parameter used in schema expression",
			"declare function makeSchema(x: unknown): Schema.Codec<unknown>\nexport const ok = (x: unknown) => Schema.is(makeSchema(x))(x)\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if ds := effectCheckDiagnostics(t, tc.source, "", EK4904.Code); len(ds) != 0 {
				t.Fatalf("unexpected EK4904: %v", ds)
			}
		})
	}
}

// ============================================================================
// Rule 5 (EK4905): Barrel import { Effect, ... } from "effect"
// ============================================================================

func TestEK4905BarrelEffectImportPositiveAndAutofix(t *testing.T) {
	opts := `"vibelang":{"diagnostics":{"EK4905":"error"}}`

	t.Run("single and multiple namespace imports plus Function named exports", func(t *testing.T) {
		src := strings.Join([]string{
			`import { Effect, Layer, Schema } from "effect"`,
			`import { Option as Opt, pipe, flow } from "effect";`,
			`import type { Cause } from 'effect'`,
			`export const v = pipe(1, flow((n: number) => n + 1))`,
			`export const e = Effect.succeed(Opt.some(v))`,
			`export const l = Layer.empty`,
			`export const s = Schema.String`,
			`export type C = Cause.Cause<never>`,
			``,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4905.Code)
		if len(ds) != 3 {
			t.Fatalf("got %d EK4905 diagnostics %v; want 3", len(ds), ds)
		}
		for _, d := range ds {
			if d.Category() != diagnostics.CategoryError {
				t.Errorf("EK4905 category = %v; want error", d.Category())
			}
		}
		got := applyEffectCheckFixes(t, src, opts)
		want := strings.Join([]string{
			`import * as Effect from "effect/Effect"`,
			`import * as Layer from "effect/Layer"`,
			`import * as Schema from "effect/Schema"`,
			`import * as Opt from "effect/Option";`,
			`import { pipe, flow } from "effect/Function";`,
			`import type * as Cause from 'effect/Cause'`,
			`export const v = pipe(1, flow((n: number) => n + 1))`,
			`export const e = Effect.succeed(Opt.some(v))`,
			`export const l = Layer.empty`,
			`export const s = Schema.String`,
			`export type C = Cause.Cause<never>`,
			``,
		}, "\n")
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
		if after := effectCheckDiagnostics(t, got, opts, EK4905.Code); len(after) != 0 {
			t.Fatalf("autofixed code still reports EK4905: %v", after)
		}
	})

	t.Run("mixed inline type specifier", func(t *testing.T) {
		src := "import { type Option, Effect } from \"effect\"\nexport type O = Option.Option<number>\nexport const e = Effect.succeed(1)\n"
		got := applyEffectCheckFixes(t, src, opts)
		want := "import type * as Option from \"effect/Option\"\nimport * as Effect from \"effect/Effect\"\nexport type O = Option.Option<number>\nexport const e = Effect.succeed(1)\n"
		if got != want {
			t.Fatalf("autofix mismatch:\ngot:\n%s\nwant:\n%s", got, want)
		}
	})
}

func TestEK4905BarrelEffectImportNegative(t *testing.T) {
	opts := `"vibelang":{"diagnostics":{"EK4905":"error"}}`
	for _, tc := range []struct {
		name, source, compilerOpts string
	}{
		{
			"subpath namespace imports are clean",
			"import * as Effect from \"effect/Effect\"\nimport * as Schema from \"effect/Schema\"\nimport { pipe } from \"effect/Function\"\nexport const x = pipe(1, (n) => Effect.succeed(n))\nexport const s = Schema.String\n",
			opts,
		},
		{
			"default config keeps legacy barrel imports off for backwards compatibility",
			"import { Effect } from \"effect\"\nexport const e = Effect.succeed(1)\n",
			"",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if ds := effectCheckDiagnostics(t, tc.source, tc.compilerOpts, EK4905.Code); len(ds) != 0 {
				t.Fatalf("unexpected EK4905: %v", ds)
			}
		})
	}
}

// ============================================================================
// Rule 6 (EK4906): Require "-- <reason>" on diagnostic suppression directives
// ============================================================================

func TestEK4906SuppressionDirectiveReason(t *testing.T) {
	opts := `"vibelang":{"diagnostics":{"EK4906":"error"}}`

	t.Run("vibelang-ignore without reason is always an error", func(t *testing.T) {
		src := strings.Join([]string{
			`// vibelang-ignore EK4901`,
			`export const a = 1`,
			`// @vibelang-ignore EK4901 --`,
			`export const b = 2`,
			`// vibelang-ignore EK4901 -- valid reason here`,
			`export const c = 3`,
		}, "\n")
		// Note: default compilerOptions (no opt-in needed for vibelang-ignore!)
		ds := effectCheckDiagnostics(t, src, "", EK4906.Code)
		if len(ds) != 2 {
			t.Fatalf("got %d EK4906 diagnostics %v; want 2", len(ds), ds)
		}
	})

	t.Run("all suppression directive styles checked when EK4906 enabled", func(t *testing.T) {
		src := strings.Join([]string{
			`// @vibelang-diagnostics-next-line EK4801:off`,
			`export const a = 1`,
			`// @vibelang-diagnostics EK4801:off reason without dashes`,
			`export const b = 2`,
			`// @effect-diagnostics-next-line floatingEffect:off`,
			`export const c = 3`,
			`// @ts-expect-error`,
			`export const d: number = "x"`,
			`// @ts-ignore missing dashes`,
			`export const e: number = "y"`,
			`// @ts-nocheck`,
			`export const f = 4`,
		}, "\n")
		ds := effectCheckDiagnostics(t, src, opts, EK4906.Code)
		if len(ds) != 6 {
			t.Fatalf("got %d EK4906 diagnostics %v; want 6", len(ds), ds)
		}
		for _, d := range ds {
			if d.Category() != diagnostics.CategoryError {
				t.Errorf("EK4906 category = %v; want error", d.Category())
			}
		}
	})

	t.Run("valid reasoned suppressions, non-suppressing directives, and string literals", func(t *testing.T) {
		src := strings.Join([]string{
			`// @vibelang-diagnostics-next-line EK4801:off -- intentionally detached effect`,
			`export const a = 1`,
			`// @vibelang-diagnostics EK4818:warning`,
			`export const b = 2`,
			`// @effect-diagnostics-next-line floatingEffect:off -- handled by caller`,
			`export const c = 3`,
			`// @ts-expect-error -- verifying type mismatch intentionally`,
			`export const d: number = "x"`,
			`// @ts-ignore -- upstream declaration bug`,
			`export const e: number = "y"`,
			`// vibelang-ignore EK4901 -- dynamic schema`,
			`export const s1 = "// vibelang-ignore"`,
			"export const s2 = `\n// @ts-expect-error\n// @vibelang-diagnostics *:off\n`",
		}, "\n")
		if ds := effectCheckDiagnostics(t, src, opts, EK4906.Code); len(ds) != 0 {
			t.Fatalf("unexpected EK4906 on valid directives/strings: %v", ds)
		}
	})

	t.Run("reason after -- does not break @vibelang-diagnostics suppression", func(t *testing.T) {
		src := strings.Join([]string{
			`export effect function work() {`,
			`  // @vibelang-diagnostics-next-line EK4801:off -- note: EK4801:error mentioned in prose`,
			`  Effect.succeed(1)`,
			`}`,
		}, "\n")
		if ds := effectCheckDiagnostics(t, src, opts, EK4801.Code); len(ds) != 0 {
			t.Fatalf("suppression with -- reason did not silence EK4801: %v", ds)
		}
		if ds := effectCheckDiagnostics(t, src, opts, EK4906.Code); len(ds) != 0 {
			t.Fatalf("unexpected EK4906: %v", ds)
		}
	})
}

// ============================================================================
// LSP QuickFix & CLI flag tests
// ============================================================================

func TestEffectChecksLSPQuickFixes(t *testing.T) {
	tsconfig := effectCheckTsconfig(`"vibelang":{"diagnostics":{"EK4901":"error","EK4905":"error"}}`)

	for _, tc := range []struct {
		name string
		code int32
		src  string
		want string
	}{
		{
			name: "EK4903 Layer.effect to Layer.succeed",
			code: EK4903.Code,
			src:  "service S { readonly n: number }\nexport const L = Layer.effect(S, Effect.succeed({ n: 1 }))\n",
			want: "service S { readonly n: number }\nexport const L = Layer.succeed(S, { n: 1 })\n",
		},
		{
			name: "EK4904 Schema.is wrapper lambda",
			code: EK4904.Code,
			src:  "schema User { readonly id: string }\ndeclare const xs: unknown[]\nexport const ys = xs.filter((x) => Schema.is(User)(x))\n",
			want: "schema User { readonly id: string }\ndeclare const xs: unknown[]\nexport const ys = xs.filter(Schema.is(User))\n",
		},
		{
			name: "EK4905 barrel effect import",
			code: EK4905.Code,
			src:  "import { Effect } from \"effect\"\nexport const e = Effect.succeed(1)\n",
			want: "import * as Effect from \"effect/Effect\"\nexport const e = Effect.succeed(1)\n",
		},
		{
			name: "EK4901 hoist inline Schema compilation",
			code: EK4901.Code,
			src:  "schema User { readonly id: string }\nexport function f(x: unknown) { return Schema.decodeUnknownSync(User)(x) }\n",
			want: "schema User { readonly id: string }\nconst decodeUser = Schema.decodeUnknownSync(User)\nexport function f(x: unknown) { return decodeUser(x) }\n",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			program, file, service, converters := editorProgramConfig(t, tc.src, editorPackageJSON, editorPackages, tsconfig)
			var target *ast.Diagnostic
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Source() == diagnosticSource && d.Code() == tc.code {
					target = d
					break
				}
			}
			if target == nil {
				t.Fatalf("missing EK%04d", tc.code)
			}
			pushed := lsconv.DiagnosticToLSPPush(t.Context(), converters, target)
			only := []lsproto.CodeActionKind{lsproto.CodeActionKindQuickFix}
			uri := lsconv.FileNameToDocumentURI(file.FileName())
			resp, err := service.ProvideCodeActions(t.Context(), &lsproto.CodeActionParams{
				TextDocument: lsproto.TextDocumentIdentifier{Uri: uri},
				Range:        pushed.Range,
				Context:      &lsproto.CodeActionContext{Diagnostics: []*lsproto.Diagnostic{pushed}, Only: &only},
			})
			if err != nil {
				t.Fatal(err)
			}
			if resp.CommandOrCodeActionArray == nil || len(*resp.CommandOrCodeActionArray) == 0 {
				t.Fatalf("expected QuickFix for EK%04d, got none", tc.code)
			}
			action := (*resp.CommandOrCodeActionArray)[0].CodeAction
			if action == nil || action.Edit == nil || action.Edit.Changes == nil {
				t.Fatalf("QuickFix missing workspace edits: %+v", action)
			}
			textEdits := (*action.Edit.Changes)[uri]
			var edits []sourceEdit
			for _, te := range textEdits {
				mapped := converters.FromLSPRange(file, te.Range, spanmap.FeatureCodeActions)
				edits = append(edits, sourceEdit{start: mapped[0].Span.Pos(), end: mapped[0].Span.End(), text: te.NewText})
			}
			if got := applyEdits(tc.src, edits); got != tc.want {
				t.Fatalf("LSP QuickFix mismatch:\ngot:\n%s\nwant:\n%s", got, tc.want)
			}
		})
	}
}

func TestEffectCheckArgumentsParsing(t *testing.T) {
	remaining, fix, strict, requireReason := EffectCheckArguments([]string{"-p", "tsconfig.json", "--fix", "--strict-effect-checks", "--require-suppression-reason", "--noEmit"})
	if !fix || !strict || !requireReason {
		t.Fatalf("flags = (%v, %v, %v); want (true, true, true)", fix, strict, requireReason)
	}
	want := []string{"-p", "tsconfig.json", "--noEmit"}
	if !slices.Equal(remaining, want) {
		t.Fatalf("remaining = %v; want %v", remaining, want)
	}
}

func TestStrictEffectChecksProcessFlag(t *testing.T) {
	SetStrictEffectChecks(true)
	t.Cleanup(func() { SetStrictEffectChecks(false) })

	src := strings.Join([]string{
		`import { Effect } from "effect"`,
		`schema User { readonly id: string }`,
		`// @vibelang-diagnostics-next-line EK4801:off`,
		`export function f(x: unknown) { return Schema.decodeUnknownSync(User)(x) }`,
		`export const e = Effect.succeed(1)`,
	}, "\n")
	for _, code := range []int32{EK4901.Code, EK4905.Code, EK4906.Code} {
		if ds := effectCheckDiagnostics(t, src, "", code); len(ds) != 1 {
			t.Errorf("with --strict-effect-checks: got %d EK%04d diagnostics %v; want 1", len(ds), code, ds)
		}
	}
}
