package vibelang

import (
	"maps"
	"slices"
	"strconv"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// proveErrors returns what step 1 of vibelang prove reports for the program
// of sources beyond the ordinary compile: each error of rules 4312 and 4313
// as code@file:line, in report order.
func proveErrors(t *testing.T, sources map[string]string) []string {
	t.Helper()
	files := computedKeyFiles(false)
	files["/workspace/x/src/tsconfig.json"] = `{"compilerOptions":{"strict":true,"target":"ESNext","module":"NodeNext"},"include":["*.vibe","*.ts"]}`
	for name, text := range sources {
		files["/workspace/x/src/"+name] = text
	}
	p := computedKeyProgram(t, files)
	c, done := p.GetTypeChecker(t.Context())
	defer done()
	var found []string
	for _, d := range VerifiedCodeDiagnostics(p, c, "/workspace/x/src") {
		if d.Category() == diagnostics.CategoryError {
			line := scanner.GetECMALineOfPosition(d.File(), d.Pos()) + 1
			found = append(found, d.Source()+strconv.Itoa(int(d.Code()))+"@"+tspath.GetBaseFileName(d.File().FileName().AsString())+":"+strconv.Itoa(line))
		}
	}
	return found
}

// proveErrorCodes returns the codes of the errors that step 1 of vibelang
// prove reports for the program of sources, the ordinary compile's and those
// of rules 4312 and 4313, sorted and without repeats.
func proveErrorCodes(t *testing.T, sources map[string]string) []string {
	t.Helper()
	codes := proofErrorCodes(t, sources)
	for _, found := range proveErrors(t, sources) {
		if code := found[:6]; !slices.Contains(codes, code) {
			codes = append(codes, code)
		}
	}
	slices.Sort(codes)
	return codes
}

// Rules 4312 and 4313 are vibelang prove's: the ordinary compile accepts
// what it accepted before they had a check, and step 1 of the command
// rejects the same source.
func TestVerifiedCodeIsCheckedByProveOnly(t *testing.T) {
	t.Parallel()
	sources := map[string]string{"main.vibe": `export function f(xs: number[]): number { proof { assert(xs.length >= 0) }
xs.push(1); return xs.length }
interface P { readonly x: number }
theorem t(a: P, b: P) { assert(a === b || a.x === a.x) }`}
	if got := proofErrorCodes(t, sources); len(got) != 0 {
		t.Errorf("the ordinary compile: got %v, want no errors", got)
	}
	want := []string{"EK4313@main.vibe:2", "EK4312@main.vibe:4", "EK4312@main.vibe:4"}
	if got := proveErrors(t, sources); !slices.Equal(got, want) {
		t.Errorf("vibelang prove, step 1: got %v, want %v", got, want)
	}
}

// Appendix F "The verified subset": rules 4312 and 4313 hold for the code a
// root reaches, and for no other code.
func TestVerifiedCodeRules(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name   string
		source string
		want   []string
	}{
		{"unreached code keeps every form", `export function f(xs: number[]): number { xs.push(1 % 2); return xs[0] == null ? 0.5 : 1 }`, nil},
		{"a reached function is verified code", `function f(n: number): number { return n % 2 }
theorem t(n: number) { assert(f(n) < 2 || n < 0) }`, []string{"EK4313"}},
		{"a function with a proof block is a root", `export function f(xs: number[]): number { proof { assert(xs.length >= 0) }
xs.push(1); return xs.length }`, []string{"EK4313"}},
		{"reach is transitive", `function g(n: number): number { return n | 0 }
function f(n: number): number { return g(n) }
theorem t(n: number) { assert(f(n) === n || n < 0) }`, []string{"EK4313"}},
		{"loose equality in code", `spec function f(a: number, b: number): boolean { return a == b }`, []string{"EK4312"}},
		{"object identity", `interface P { readonly x: number }
theorem t(a: P, b: P) { assert(a === b || a.x === a.x) }`, []string{"EK4312"}},
		{"a type parameter is not primitive", `theorem t<T>(a: T) { assert(a === a) }`, []string{"EK4312"}},
		{"an effect function is not callable", `effect function load(n: number) { return n }
spec function f(n: number): number { const e = load(n)
return n }`, []string{"EK4313"}},
		{"a mutable trusted signature", `declare function f(xs: number[]): number
theorem t(n: number) { assert(f([n]) === f([n])) }`, []string{"EK4313"}},
		{"a reached module variable", `let counter = 0
theorem t(n: number) { assert(n + counter >= n || n < 0) }`, []string{"EK4313"}},
		{"a primitive module constant", `const limit = 10
theorem t(n: number) { assume(n < limit)
assert(n < limit + 1) }`, nil},
		{"the subset itself", `function sum(xs: readonly number[]): number { return xs.length === 0 ? 0 : xs[0] + sum(xs.slice(1)) }
theorem t(xs: readonly number[]) { assume(xs.every((x) => x >= 0))
assert(sum(xs) >= 0 && Math.floor(sum(xs) / 2) <= sum(xs)) }`, nil},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got := proveErrorCodes(t, map[string]string{"main.vibe": test.source})
			if !slices.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

// A construct of another module is reported in the module whose root
// reaches it, at the reference, and a TypeScript function's mutable
// signature at the call.
func TestVerifiedCodeAcrossModules(t *testing.T) {
	t.Parallel()
	acrossModules := map[string]string{
		"lib.vibe":  `export function half(n: number): number { return n / 2 }`,
		"helper.ts": `export function sortInPlace(xs: number[]): number { return xs.sort().length }`,
		"main.vibe": `import { half } from "./lib.js"
import { sortInPlace } from "./helper.js"
theorem halves(n: number) { assert(half(n) <= n || n < 0) }
theorem sorts(n: number) { const sorted = sortInPlace([n])
assert(sorted === 1) }`,
	}
	got := proveErrorCodes(t, acrossModules)
	if want := []string{"EK4313"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// Both defects are reported, each at the reference in main.vibe.
	if got, want := proveErrors(t, acrossModules), []string{"EK4313@main.vibe:3", "EK4313@main.vibe:4"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// lib.vibe alone declares no root, so its division is ordinary code.
	if got := proveErrorCodes(t, map[string]string{"lib.vibe": `export function half(n: number): number { return n / 2 }`}); len(got) != 0 {
		t.Errorf("got %v, want no errors", got)
	}
}

// Review round 1: the checks resolve what a spelling names. An alias does
// not hide a mutable collection in a trusted signature; a bracket call and a
// destructuring target mutate as the dot call and the plain assignment do;
// and only the standard library's Map, Set and Math.floor are the ones the
// rules name.
func TestVerifiedCodeResolvesNames(t *testing.T) {
	t.Parallel()
	const trustedUse = "\ntheorem t(n: number) { assert(consume([n]) === consume([n])) }"
	tests := []struct {
		name   string
		source string
		want   []string
	}{
		{"an alias of a mutable array in a trusted signature", `type Items = number[]
declare function consume(xs: Items): number` + trustedUse, []string{"EK4313"}},
		{"an alias nested in a readonly container", `type Items = number[]
declare function consume(xs: readonly Items[]): number
theorem t(n: number) { assert(consume([[n]]) === consume([[n]])) }`, []string{"EK4313"}},
		{"an interface that holds a mutable array", `interface Box { readonly items: number[] }
declare function consume(box: Box): number
theorem t(n: number) { assert(consume({ items: [n] }) === consume({ items: [n] })) }`, []string{"EK4313"}},
		{"an alias of a mutable Map in a trusted return type", `type Table = Map<string, number>
declare function build(n: number): Table
theorem t(n: number) { assert(build(n).size === build(n).size) }`, []string{"EK4313"}},
		{"an alias of a readonly array is readonly", `type Items = readonly number[]
interface Box { readonly items: Items; readonly next?: Box }
declare function consume(xs: Items, box: Box): number
theorem t(n: number) { assert(consume([n], { items: [n] }) === consume([n], { items: [n] })) }`, nil},
		{"a user type named Map in a trusted signature", `type Map<K> = { readonly value: K }
declare function consume(m: Map<number>): number
theorem t(n: number) { assert(consume({ value: n }) === consume({ value: n })) }`, nil},
		{"a bracket call of an array mutator", `export function f(xs: number[]): number { proof { assert(xs.length >= 0) }
xs["push"](1)
return xs.length }`, []string{"EK4313"}},
		{"a bracket call of a search by identity", `function f(rows: readonly (readonly number[])[]): boolean { return rows["includes"]([]) }
theorem t(n: number) { assert(f([[n]]) || n === n) }`, []string{"EK4312"}},
		{"a destructuring assignment to an element", `export function f(xs: number[]): number { proof { assert(xs.length >= 0) }
[xs[0]] = [1]
return xs.length }`, []string{"EK4313"}},
		{"a nested destructuring assignment to a property", `interface Box { value: number }
export function f(box: Box, n: number): number { proof { assert(n === n) }
let a = 0;
({ a, b: [box.value = 2] } = { a: n, b: [n] })
return a }`, []string{"EK4313"}},
		{"a destructuring assignment to locals", `export function f(n: number): number { proof { assert(n === n) }
let a = 0
let b = 0;
[a, b] = [n, n]
return a + b }`, nil},
		{"a for-of loop that assigns an element", `export function f(xs: number[], ys: readonly number[]): number { proof { assert(xs.length >= 0) }
for (xs[0] of ys) { }
return xs.length }`, []string{"EK4313"}},
		{"a user type named Map has no key", `type Map<K> = { readonly value: K }
function f(m: Map<{ readonly n: number }>): number { return m.value.n }
theorem t(n: number) { assert(f({ value: { n } }) === n) }`, nil},
		{"the standard library's Map has a primitive key", `function f(m: ReadonlyMap<{ readonly n: number }, number>): number { return m.size }
theorem t(m: ReadonlyMap<{ readonly n: number }, number>) { assert(f(m) === m.size) }`, []string{"EK4312"}},
		{"a mutable member inherited through an empty interface", `interface Base { items: number[] }
interface Box extends Base {}
declare function consume(box: Box): number
theorem t(n: number) { assert(consume({ items: [n] }) === consume({ items: [n] })) }`, []string{"EK4313"}},
		{"an interface that extends Array", `interface Items extends Array<number> {}
declare function consume(xs: Items): number
theorem t(xs: Items) { assert(consume(xs) === consume(xs)) }`, []string{"EK4313"}},
		{"readonly members inherited through an interface", `interface Base { readonly items: readonly number[] }
interface Box extends Base {}
interface Items extends ReadonlyArray<number> {}
declare function consume(box: Box, xs: Items): number
theorem t(n: number) { assert(consume({ items: [n] }, [n]) === consume({ items: [n] }, [n])) }`, nil},
		{"a bracket call whose key is a conditional", `export function f(xs: number[], first: boolean): number { proof { assert(xs.length >= 0) }
xs[first ? "pop" : "shift"]()
return xs.length }`, []string{"EK4313"}},
		{"a bracket call whose key has a union type", `export function f(xs: number[], key: "push" | "unshift"): number { proof { assert(xs.length >= 0) }
xs[key](1)
return xs.length }`, []string{"EK4313"}},
		{"a bracket call whose key names a search by identity", `function f(rows: readonly (readonly number[])[], key: "indexOf" | "lastIndexOf"): number { return rows[key]([]) }
theorem t(n: number) { assert(f([[n]], "indexOf") < 1) }`, []string{"EK4312"}},
		{"a bracket call whose key names no mutator", `function f(xs: readonly number[], key: "indexOf" | "lastIndexOf"): number { return xs[key](1) }
theorem t(n: number) { assert(f([n], "indexOf") < 1) }`, nil},
		{"a constant that hides a module-level let", `let current = 1
const limit = current
theorem t(n: number) { assert(n < limit || n >= limit) }`, []string{"EK4313"}},
		{"a constant built from another constant", `const base = 1
const limit = base + 1
const none = undefined
theorem t(n: number) { assert(n < limit || n >= limit || none === undefined) }`, nil},
		{"a qualified standard-library Map has a primitive key", `function f(m: globalThis.ReadonlyMap<{ readonly n: number }, number>): number { return m.size }
theorem t(m: globalThis.ReadonlyMap<{ readonly n: number }, number>) { assert(f(m) === m.size) }`, []string{"EK4312"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got := proveErrorCodes(t, map[string]string{"main.vibe": test.source})
			if !slices.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

// A declare global block that adds a member to Map or Math leaves them the
// standard library's: the mutation and key rules still hold, and Math.floor
// still takes a division.
func TestVerifiedCodeGlobalAugmentation(t *testing.T) {
	t.Parallel()
	got := proveErrors(t, map[string]string{
		"globals.ts": `export {}
declare global { interface Map<K, V> { tag?: string } interface ReadonlyMap<K, V> { tag?: string } interface Math { extra?: number } }`,
		"main.vibe": `export function f(ages: Map<string, number>, n: number): number { proof { assert(n === n) }
ages.set("a", 1)
return Math.floor(n / 2) }
function g(m: ReadonlyMap<{ readonly n: number }, number>): number { return m.size }
theorem t(m: ReadonlyMap<{ readonly n: number }, number>) { assert(g(m) === m.size) }`,
	})
	// f, then the theorem, then g, which the theorem reaches.
	want := []string{"EK4313@main.vibe:2", "EK4312@main.vibe:5", "EK4312@main.vibe:4"}
	if !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

// mutatorCall names a call of the standard library's set, and not a call of
// a method named set that a type of the program declares.
func TestMutatorCallResolvesTheReceiver(t *testing.T) {
	t.Parallel()
	files := computedKeyFiles(false)
	files["/workspace/x/src/tsconfig.json"] = `{"compilerOptions":{"strict":true,"target":"ESNext","module":"NodeNext"},"include":["*.vibe"]}`
	files["/workspace/x/src/main.vibe"] = `interface Table { set(key: string, value: number): Table; add(n: number): Table; push(n: number): number }
export function f(own: Table, ages: Map<string, number>, seen: Set<number>, xs: number[]): number {
  own.set("a", 1); own.add(1); own.push(1); own["set"]("a", 1)
  ages.set("a", 1); seen.add(1); xs.push(1); ages["set"]("a", 1)
  return ages.size
}`
	p := computedKeyProgram(t, files)
	c, done := p.GetTypeChecker(t.Context())
	defer done()
	got := map[string]bool{}
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsCallExpression(n) {
			got[sourceTextOf(n.Expression())] = mutatorCall(c, n) != ""
		}
		return n.ForEachChild(visit)
	}
	p.GetSourceFile("/workspace/x/src/main.vibe").AsNode().ForEachChild(visit)
	want := map[string]bool{`own.set`: false, `own.add`: false, `own.push`: false, `own["set"]`: false, `ages.set`: true, `seen.add`: true, `xs.push`: true, `ages["set"]`: true}
	if !maps.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
}

// Math.floor(A / B) is the one place / appears, and it is the standard
// library's Math.floor: a module imported as Math has no such exception, in
// code, in a module constant or in a verification expression.
func TestVerifiedCodeShadowedMathFloor(t *testing.T) {
	t.Parallel()
	lib := `export function floor(n: number): number { return n }`
	tests := []struct {
		name   string
		source string
		want   []string
	}{
		{"in code", `import * as Math from "./lib.js"
function half(n: number): number { return Math.floor(n / 2) }
theorem t(n: number) { assert(half(n) <= n || n < 0) }`, []string{"EK4313"}},
		{"in a verification expression", `import * as Math from "./lib.js"
theorem t(n: number) { assert(Math.floor(n / 2) <= n || n < 0) }`, []string{"EK4311"}},
		{"in a module constant", `import * as Math from "./lib.js"
const half = Math.floor(5 / 2)
theorem t(n: number) { assert(half === 2 || n === n) }`, []string{"EK4313"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			got := proveErrorCodes(t, map[string]string{"lib.vibe": lib, "main.vibe": test.source})
			if !slices.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
	if got := proveErrorCodes(t, map[string]string{"main.vibe": `const half = Math.floor(5 / 2)
function f(n: number): number { return Math.floor(n / 2) }
theorem t(n: number) { assert(f(n) <= n || n < 0 || half === 2 || Math.floor(n / 2) <= n) }`}); len(got) != 0 {
		t.Errorf("the standard library's Math.floor: got %v, want no errors", got)
	}
}
