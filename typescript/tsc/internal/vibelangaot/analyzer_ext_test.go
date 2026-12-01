package vibelangaot

import (
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

func analyzeSource(t *testing.T, src string) *Program {
	t.Helper()
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/t.vibe", PathKey: "/t.vibe"}, src)
	p, err := Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	return p
}

func TestMultiModuleTopologicalOrderAndEffectBridge(t *testing.T) {
	files := map[string]string{
		"/app/main.vibe": `import { helper } from "./util"
import { lib } from "../shared/lib.ts"
effect function main(): number { return helper(1) }`,
		"/app/util.vibe": `import { base } from "./base.vibe"
export function helper(n: number): number { return base(n) + 1 }`,
		"/app/base.vibe": `export function base(n: number): number { return n }`,
		"/shared/lib.ts": `import { Effect } from "effect"
export function lib(): Effect.Effect<number> { return Effect.succeed(1) }`,
	}
	p, err := AnalyzeFiles(files, "/app/main.vibe", AnalyzeOptions{})
	if err != nil {
		t.Fatalf("AnalyzeFiles: %v", err)
	}
	var order []string
	for _, f := range p.SourceFiles {
		order = append(order, string(f.FileName()))
	}
	want := []string{"/app/base.vibe", "/app/util.vibe", "/shared/lib.ts", "/app/main.vibe"}
	if !slices.Equal(order, want) {
		t.Fatalf("order = %v, want %v", order, want)
	}
	if string(p.EntryFile.FileName()) != "/app/main.vibe" {
		t.Errorf("entry = %s", p.EntryFile.FileName())
	}
	for _, name := range []string{"base", "helper", "lib"} {
		if p.PlainFnByName[name] == nil {
			t.Errorf("missing merged function %s", name)
		}
	}
	if p.EffectFnByName["main"] == nil {
		t.Error("missing effect function main")
	}
	if !p.UsesEffectBridge {
		t.Error("import from \"effect\" must set UsesEffectBridge")
	}
	for _, s := range p.TopLevelStmts {
		if isLocalSpecifier(moduleSpecifierOf(s)) {
			t.Errorf("relative import kept after merge: %s", SourceSlice(ast.GetSourceFileOfNode(s), s))
		}
	}
}

func TestMultiModuleDiagnostics(t *testing.T) {
	cases := map[string]struct {
		files map[string]string
		want  string
	}{
		"cycle": {map[string]string{
			"/a.vibe": `import { b } from "./b"
export function a(): number { return 1 }`,
			"/b.vibe": `import { a } from "./a"
export function b(): number { return 2 }`,
		}, "import cycle: /a.vibe -> /b.vibe -> /a.vibe"},
		"missing": {map[string]string{"/a.vibe": `import { x } from "./nope"`}, `cannot resolve import "./nope"`},
		"duplicate": {map[string]string{
			"/a.vibe": `import { f } from "./b"
function g(): number { return 1 }`,
			"/b.vibe": `export function g(): number { return 2 }`,
		}, `duplicate top-level declaration "g"`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := AnalyzeFiles(tc.files, "/a.vibe", AnalyzeOptions{})
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want %q", err, tc.want)
			}
		})
	}
}

func TestDataSchemaWireLayouts(t *testing.T) {
	p := analyzeSource(t, `
data Shape {
  Circle { radius: number }
  Rect { w: int32; h: int32 }
}
schema User { id: int32; score: number; ok: boolean }
schema Code = "a" | "b"
`)
	shape := p.DataByName["Shape"]
	if shape == nil || len(shape.Variants) != 2 || shape.Variants[1].Name != "Rect" || shape.Variants[1].TagID != 2 {
		t.Fatalf("Shape = %+v", shape)
	}
	rect := ComputeWireLayout("Rect", 2, shape.Variants[1].Fields)
	if rect.Fields[0].Offset != 4 || rect.Fields[1].Offset != 8 || rect.ByteSize != 12 {
		t.Errorf("Rect layout = %+v", rect)
	}
	if l := DataWireLayout(shape); l.TypeName != "Shape.Circle" || l.ByteSize != 16 || l.Fields[0].Offset != 8 {
		t.Errorf("Shape stride layout = %+v", l)
	}
	user := p.SchemaByName["User"]
	if user == nil || len(user.Fields) != 3 {
		t.Fatalf("User = %+v", user)
	}
	got := []int{user.WireLayout.Fields[0].Offset, user.WireLayout.Fields[1].Offset, user.WireLayout.Fields[2].Offset}
	if !slices.Equal(got, []int{4, 8, 16}) || user.WireLayout.ByteSize != 24 || user.WireLayout.Alignment != 8 {
		t.Errorf("User layout = %+v", user.WireLayout)
	}
	if code := p.SchemaByName["Code"]; code == nil || code.AliasText == "" {
		t.Errorf("Code alias = %+v", code)
	}
}

func TestAnalyzeExoticNames(t *testing.T) {
	t.Run("error fields", func(t *testing.T) {
		p := analyzeSource(t, `
const dynamic = Symbol()
error Broken { ["tag"]: number; "quoted key": string; 7: number; [dynamic]: string }
`)
		var names []string
		for _, field := range p.ErrorByName["Broken"].Fields {
			names = append(names, field.Name)
		}
		if want := []string{"tag", "quoted key", "7"}; !slices.Equal(names, want) {
			t.Errorf("error fields = %q, want %q", names, want)
		}
	})
	t.Run("schema keys", func(t *testing.T) {
		p := analyzeSource(t, `
const dynamic = "other"
schema Row { readonly [("literal")]: number; readonly [dynamic]: number }
const Signed = Schema.Struct({ [-7]: Schema.Number })
`)
		for name, want := range map[string]string{"Row": "literal", "Signed": "-7"} {
			if fields := p.SchemaByName[name].Fields; len(fields) != 1 || fields[0].Name != want {
				t.Errorf("schema %s fields = %+v, want %q", name, fields, want)
			}
		}
	})
	t.Run("service members and providers", func(t *testing.T) {
		p := analyzeSource(t, `
const dynamic = Symbol()
service Counter {
  static readonly key = "app/Counter";
  [dynamic]: number
  ["read"](): number
  [Symbol.iterator](): number
}
const ns = { Counter }
effect function main(): number {
  provide ns.Counter = { read: () => 1 } { return 1 }
}
`)
		svc := p.ServiceByName["Counter"]
		if svc.Key != "app/Counter" || len(svc.Methods) != 1 || svc.Methods[0].Name != "read" {
			t.Errorf("service = %+v", svc)
		}
		if len(p.ServiceImpls) != 0 {
			t.Errorf("qualified provider registered as a local service: %v", p.ServiceImpls)
		}
	})
	t.Run("destructuring and private member", func(t *testing.T) {
		p := analyzeSource(t, `
const { unused } = { unused: 0 }
let unset: number
function kernel({ item }, [offset]): number { return item + offset }
function readsUnset(): number { return unset }
class Box { #read(): number { return 1 } read(): number { return this.#read() } }
`)
		if got := p.ClassifySendability("kernel"); got.Kind != SendablePure {
			t.Errorf("kernel = %+v, want SendablePure", got)
		}
		if got := p.ClassifySendability("readsUnset"); got.Kind != NotSendableMutableCapture {
			t.Errorf("readsUnset = %+v, want NotSendableMutableCapture", got)
		}
	})
}

func TestLayerFormsScopesAndMasks(t *testing.T) {
	p := analyzeSource(t, `
service Clock {
  now(): number
}
service Log {
  write(s: string): number
}
const ClockLive = Layer.effect(Clock, effect { return { now: () => 1 } })
const LogLive = Layer.succeed(Log, { write: (s: string) => 0 })
const AppLive = Layer.mergeAll(ClockLive, LogLive)

effect function g(): number { return 1 }

effect function masked(): number {
  uninterruptible {
    const x = try restore(g())
  }
  return 1
}

effect function inlineScope(id: number): number {
  return try scoped(effect {
    const r = try acquireRelease(sync(() => id), (x) => sync(() => {}))
    return r
  })
}

effect function asyncScope(id: number): number {
  return try scoped(effect {
    const r = try acquireRelease(sync(() => id), (x) => sleep(1))
    return r
  })
}
`)
	if got := p.LayerAliases["AppLive"]; !slices.Equal(got, []string{"Clock", "Log"}) {
		t.Errorf("AppLive provides %v", got)
	}
	if impl := p.ServiceImpls["Clock"]; impl == nil || impl.LayerName != "ClockLive" || !IsEffectBlock(impl.ImplExpr) {
		t.Errorf("Clock impl = %+v", impl)
	}
	if len(p.MaskSpecs) != 2 || p.MaskSpecs[0].Kind != "uninterruptible" || p.MaskSpecs[0].Depth != 1 ||
		p.MaskSpecs[1].Kind != "restore" || p.MaskSpecs[1].Depth != 2 {
		t.Errorf("masks = %+v", p.MaskSpecs)
	}
	if len(p.ScopeSpecs) != 2 {
		t.Fatalf("scopes = %+v", p.ScopeSpecs)
	}
	if s := p.ScopeSpecs[0]; !s.InlineTryFinal || s.HasAsyncRelease || s.ReleaseCount != 1 {
		t.Errorf("inline scope = %+v", s)
	}
	if s := p.ScopeSpecs[1]; s.InlineTryFinal || !s.HasAsyncRelease {
		t.Errorf("async scope = %+v", s)
	}
}

const sendabilityProgram = `
data Vec {
  Vec2 { x: number; y: number }
}
schema Pt { x: number; y: number }
schema Tagged { name: string; inner: Pt }
let counter = 0
const table = [1, 2]
const LIMIT = 10
service Db {
  get(id: number): number
}
function helperFn(n: number): number { return n * 2 }

effect function numK(a: number, b: int32): number { return helperFn(a) * b }
effect function structK(p: Pt, v: Vec): number { return p.x + p.y }
effect function arrK(xs: Int32Array): number { return xs[0] }
effect function mutK(a: number): number { counter += a; return counter }
effect function constK(): number { return LIMIT }
effect function svcK(a: number): number {
  const db = try Db
  return a
}
effect function heapK(a: number): number { return table[a] }
effect function globalK(a: number): number { globalThis.last = a; return a }
effect function foreignK(a: number): number { return externalFn(a) }
effect function fnValueK(a: number): number {
  const f = helperFn
  return f(a)
}
effect function nestedStructK(t: Tagged): number { return 1 }

effect function runGood(n: number): number {
  const r = try.all [numK(1, 2), numK(3, 4)]
  return r[0]
}
effect function runBad(n: number): number {
  const r = try.all [mutK(1), mutK(2)]
  return r[0]
}
effect function closures(n: number): number {
  let total = 0
  const racy = (i: number) => { total += i; return i }
  const clean = (i: number) => i * n
  return racy(n) + clean(n)
}
`

func TestSendabilityChecker(t *testing.T) {
	p := analyzeSource(t, sendabilityProgram)
	accept := map[string]SendabilityKind{"numK": SendablePure, "structK": SendableValue, "arrK": SendableValue}
	for name, want := range accept {
		if got := p.ClassifySendability(name); got.Kind != want {
			t.Errorf("%s = %+v, want %v", name, got, want)
		}
	}
	if got := p.ClassifySendability("structK"); got.ArgLayout == nil || got.ArgLayout.TypeName != "Vec.Vec2" || got.ArgLayout.ByteSize != 24 {
		t.Errorf("structK layout = %+v", got.ArgLayout)
	}
	reject := map[string]struct {
		kind   SendabilityKind
		reason string
	}{
		"mutK":          {NotSendableMutableCapture, "mutable module binding `counter`"},
		"svcK":          {NotSendableService, "non-sendable service `Db`"},
		"heapK":         {NotSendableMutableCapture, "module constant `table`"},
		"constK":        {NotSendableMutableCapture, "module constant `LIMIT`"},
		"globalK":       {NotSendableService, "host global `globalThis`"},
		"foreignK":      {NotSendableForeignEffect, "unanalyzed external function `externalFn`"},
		"fnValueK":      {NotSendableMutableCapture, "function closure `helperFn`"},
		"nestedStructK": {NotSendableForeignEffect, "field `inner`"},
	}
	for name, want := range reject {
		got := p.ClassifySendability(name)
		if got.Kind != want.kind || !strings.Contains(got.Reason, want.reason) || got.Symbol != name {
			t.Errorf("%s = %+v, want %v containing %q", name, got, want.kind, want.reason)
		}
	}
	if len(p.ParallelKernels) != 1 || p.ParallelKernels[0].CalleeName != "numK" ||
		p.ParallelKernels[0].Sendability.Kind != SendablePure {
		t.Errorf("kernels = %+v", p.ParallelKernels)
	}
}

func TestClassifyClosureCaptures(t *testing.T) {
	p := analyzeSource(t, sendabilityProgram)
	arrows := map[string]*ast.Node{}
	var walk func(n *ast.Node)
	walk = func(n *ast.Node) {
		if n.Kind == ast.KindVariableDeclaration && n.Initializer() != nil && n.Initializer().Kind == ast.KindArrowFunction {
			arrows[n.Name().Text()] = n.Initializer()
		}
		n.ForEachChild(func(ch *ast.Node) bool { walk(ch); return false })
	}
	walk(p.EffectFnByName["closures"].Node)
	if got := p.ClassifyClosure(arrows["racy"]); got.Kind != NotSendableMutableCapture || !strings.Contains(got.Reason, "`total`") {
		t.Errorf("racy = %+v", got)
	}
	if got := p.ClassifyClosure(arrows["clean"]); got.Kind != SendablePure {
		t.Errorf("clean = %+v", got)
	}
}

func TestColdEscapeSites(t *testing.T) {
	p := analyzeSource(t, `
effect function work(n: number): number { return n }
effect function deferred(): number {
  const eff = effect { return 1 }
  const later = work(2)
  return try work(3)
}
effect function returnsEff(): number { return work(4) }
effect function immediate(): number {
  const a = try work(5)
  const b = try scoped(effect { return 6 })
  return a + b
}
effect function bridged(): number { return try Effect.succeed(7) }
`)
	got := map[string]string{}
	for _, e := range p.ColdEscapes {
		got[SourceSlice(ast.GetSourceFileOfNode(e.Node), e.Node)] = e.FnName + ": " + e.Reason
	}
	want := map[string]string{
		"effect { return 1 }":   "effect: stored in variable `eff` without try",
		"work(2)":               "work: stored in variable `later` without try",
		"work(4)":               "work: returned as a cold effect value",
		"try Effect.succeed(7)": "Effect.succeed: foreign Effect 4 call `Effect.succeed` runs through EffectBridge",
	}
	for src, reason := range want {
		if got[src] != reason {
			t.Errorf("escape %q = %q, want %q", src, got[src], reason)
		}
	}
	if len(got) != len(want) {
		t.Errorf("unexpected escapes: %v", got)
	}
	if !p.EffectFnByName["work"].EscapesAsValue || !p.UsesEffectBridge {
		t.Error("work must escape as value and Effect.succeed must use the bridge")
	}
}

func TestSendabilityScopedBindingsAndWorkerResult(t *testing.T) {
	p := analyzeSource(t, `
let scale = 2
schema Point { x: number }
schema Label { text: string }
function readsScale(): number { { const scale = 1 }; return scale }
function localOnly(): number { const scale = 3; { const scale = 1 }; return scale }
function assignProperty(p: Point): number { p.x = 1; return p.x }
function updateProperty(p: Point): number { p.x++; return p.x }
function assignIndex(p: Int32Array): number { p[0] = 1; return p[0] }
function updateAlias(p: Point): number { const alias = p; return ++alias.x }
function text(): string { return "text" }
function label(): Label { return { text: "text" } }
function point(): Point { return { x: 1 } }
`)
	for _, name := range []string{"readsScale", "assignProperty", "updateProperty", "assignIndex", "updateAlias", "text", "label"} {
		if got := p.ClassifySendability(name); got.Kind.IsSendable() {
			t.Errorf("%s was accepted: %+v", name, got)
		}
	}
	for _, name := range []string{"localOnly", "point"} {
		if got := p.ClassifySendability(name); !got.Kind.IsSendable() {
			t.Errorf("%s was rejected: %+v", name, got)
		}
	}
}

func TestMultiModuleTypeOnlyAndDuplicateImports(t *testing.T) {
	p, err := AnalyzeFiles(map[string]string{
		"/main.vibe": `import "./dep"
import { inspect } from "node:util";
import type { Effect } from "effect"
import { type Context } from "effect"
export const output = inspect(1)`,
		"/dep.vibe": `import {inspect} from "node:util";
import { type Layer as LayerType } from "effect"
export const dep = inspect(2)`,
	}, "/main.vibe", AnalyzeOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if p.UsesEffectBridge {
		t.Fatal("type-only imports activated the Effect bridge")
	}
	external := 0
	for _, file := range p.SourceFiles {
		for _, stmt := range file.Statements.Nodes {
			if moduleSpecifierOf(stmt) == "node:util" {
				external++
			}
		}
	}
	if external != 1 {
		t.Fatalf("found %d import declarations, want one", external)
	}
	mixed := analyzeSource(t, `import { type Context, Effect as FX } from "effect"
effect function main() { return try FX.succeed(1) }`)
	if !mixed.UsesEffectBridge {
		t.Fatal("mixed import lost its runtime Effect binding")
	}
}

func TestMultiModuleLocalNamedAlias(t *testing.T) {
	p, err := AnalyzeFiles(map[string]string{
		"/main.vibe": `import { square as s } from "./math"
effect function main() { const object = { s }; return try s(2) }
function shadow(s: number) { return s }`,
		"/math.vibe": `export effect function square(n: number): number { return n * n }`,
	}, "/main.vibe", AnalyzeOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := p.EffectFnByName["main"].Callees; !slices.Equal(got, []string{"square"}) {
		t.Errorf("alias call graph = %v", got)
	}
	for _, source := range []string{"{ s: square }", "function shadow(s: number) { return s }"} {
		if !strings.Contains(p.EntryFile.Text(), source) {
			t.Errorf("flattened entry is missing %q:\n%s", source, p.EntryFile.Text())
		}
	}
}
