package vibelang

import (
	"slices"
	"testing"
)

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
			got := proofErrorCodes(t, map[string]string{"main.vibe": test.source})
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
	got := proofErrorCodes(t, map[string]string{
		"lib.vibe":  `export function half(n: number): number { return n / 2 }`,
		"helper.ts": `export function sortInPlace(xs: number[]): number { return xs.sort().length }`,
		"main.vibe": `import { half } from "./lib.js"
import { sortInPlace } from "./helper.js"
theorem halves(n: number) { assert(half(n) <= n || n < 0) }
theorem sorts(n: number) { const sorted = sortInPlace([n])
assert(sorted === 1) }`,
	})
	if want := []string{"EK4313"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// lib.vibe alone declares no root, so its division is ordinary code.
	if got := proofErrorCodes(t, map[string]string{"lib.vibe": `export function half(n: number): number { return n / 2 }`}); len(got) != 0 {
		t.Errorf("got %v, want no errors", got)
	}
}
