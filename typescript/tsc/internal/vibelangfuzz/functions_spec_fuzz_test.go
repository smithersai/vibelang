package vibelangfuzz

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// functionsLegacyRow names the row of chapter 1's diagnostics table that gives
// the code for every banned use of legacy JavaScript.
const functionsLegacyRow = "A banned use of `eval`, `Function`, `arguments`, `var` or `with`"

// chapterCode reads the EK code of the line naming needle, preferring a table
// row, so a renumbering moves the oracle with the chapter.
func chapterCode(f *testing.F, chapter []byte, needle string) int32 {
	f.Helper()
	var prose int32
	for line := range strings.Lines(string(chapter)) {
		if !strings.Contains(line, needle) {
			continue
		}
		matches := ekCode.FindAllStringSubmatch(line, -1)
		if len(matches) == 0 {
			continue
		}
		code, err := strconv.ParseInt(matches[len(matches)-1][1], 10, 32)
		if err != nil {
			f.Fatal(err)
		}
		if strings.HasPrefix(line, "|") {
			return int32(code)
		}
		if prose == 0 {
			prose = int32(code)
		}
	}
	if prose == 0 {
		f.Fatalf("no line of the chapter gives an EK code for %q", needle)
	}
	return prose
}

// FuzzFunctionsSpec reads the current chapter, rather than a retired rules
// table. Each input selects one violation and one source function kind.
// functionsSpecRules are FuzzFunctionsSpec's rules, each with the chapter 1
// text it cites (TestFunctionsSpecQuotes).
var functionsSpecRules = []struct{ key, quote, source string }{
	{"arguments", "every `IdentifierReference` named `arguments`", "return arguments.length"},
	{"var", "every `var` declaration", "var x = 1; return x"},
	{"eval", "every `IdentifierReference` named `eval`", "return (0, eval)(\"1\")"},
	{"function-alias", "every `IdentifierReference` resolving to the global `Function` constructor", "const F = Function; return F"},
	{"with", "every `with` statement", "with ({x: 1}) { x }"},
	{"await", "`await`, `for await` or `await using` in effect code: an `effect` function, a producer or an `effect` block", "await Promise.resolve(1)"},
	{"var-loop", "`for (var …)` included", "for (var x of [1, 2]) {} return 0"},
}

// functionBoundaryCases are FuzzFunctionBoundaries' cases, each with the
// chapter 1 text it cites (TestFunctionsSpecQuotes).
var functionBoundaryCases = []struct{ key, quote, source string }{
	{"shorthand", "There is no top-level shorthand", "effect load() {}"},
	{"async-shorthand", "There is no top-level shorthand", "async load() {}"},
	{"await-using", "`await`, `for await` or `await using` in effect code: an `effect` function, a producer or an `effect` block", "effect function f() { await using r = { [Symbol.asyncDispose]: async () => {} } }"},
	{"for-await", "`await`, `for await` or `await using` in effect code: an `effect` function, a producer or an `effect` block", "effect function f() { for await (const x of []) {} }"},
	{"await-effect", "`await` on an Effect, by the [Result test](002-running.md#result-tests)", "async function f() { await Effect.succeed(1) }"},
	{"getter", "`effect` on a getter, setter or constructor", "class C { effect get x() { return 1 } }"},
	{"setter", "`effect` on a getter, setter or constructor", "class C { effect set x(v: number) {} }"},
	{"constructor", "`effect` on a getter, setter or constructor", "class C { effect constructor() {} }"},
	{"both", "`effect` and `async` on one function", "effect async function f() {}"},
	{"return-type", "A written return type of an `effect` function that is a union containing an `Effect.Effect` member", "effect function f(): (number!!) | (string!!) { return 1 }"},
	{"arguments-default", "every `IdentifierReference` named `arguments`", "function f(p = arguments.length) {}"},
	{"await-effect-top", "`await` on an Effect, by the [Result test](002-running.md#result-tests)", "await Effect.succeed(1)"},
	{"await-effect-union", "`await` on an Effect, by the [Result test](002-running.md#result-tests)", "async function f(x: number | (number!!)) { await x }"},
	{"return-type-mixed-union", "A written return type of an `effect` function that is a union containing an `Effect.Effect` member", "effect function f(): (number!!) | string { return \"ok\" }"},
	{"return-type-infer", "A written return type of an `effect` function that is a union containing an `Effect.Effect` member", "effect function f(): infer _ { return 1 }"},
	{"await-effect-subtype", "`await` on an Effect, by the [Result test](002-running.md#result-tests)", "import { Exit } from \"effect\"\nasync function f() { await Exit.succeed(1) }"},
}

// The sentences the function targets cite outside their tables: chapter 1
// (functionSyntaxQuote, recursiveInferenceQuote, effectInferenceQuote),
// chapter 2 (restoreBoundaryQuote) and VIP-1 (constructionErrorQuote).
const (
	functionSyntaxQuote     = "`effect` and the function, name or parameters it modifies are on one line, and an arrow's `=>` is on the line its parameters end"
	recursiveInferenceQuote = "A recursive function whose type can't be inferred gets TypeScript's own TS7022, TS7023 or TS7024, and no VibeLang diagnostic"
	effectInferenceQuote    = "An inferred type takes its success from what the function returns, a `return` in a parameter default included, and its errors and requirements from the Effects its body runs"
	restoreBoundaryQuote    = "the nested Effect, or each item's Effect, is outside the enclosing mask's control"
	constructionErrorQuote  = "TypeScript's own error only, with no stricter VibeLang check"
)

// TestFunctionsSpecQuotes checks every sentence the function targets cite.
// It runs in the spec-tests step, which the merge gate runs whenever
// docs/design changes, so a spec edit that rewrites a cited sentence fails
// there, naming the quote, instead of stopping a target in post-merge.
func TestFunctionsSpecQuotes(t *testing.T) {
	read := func(chapter string) string {
		data, err := os.ReadFile(filepath.Join(Root(), "docs/design/src", chapter))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	functions, running := read("001-functions.md"), read("002-running.md")
	vip, err := vipText(1)
	if err != nil {
		t.Fatal(err)
	}
	quotes := []string{functionSyntaxQuote, recursiveInferenceQuote, effectInferenceQuote, "Plain functions have JavaScript's stack limit"}
	for _, r := range functionsSpecRules {
		quotes = append(quotes, r.quote)
	}
	for _, c := range functionBoundaryCases {
		quotes = append(quotes, c.quote)
	}
	for _, quote := range quotes {
		if !strings.Contains(functions, quote) {
			t.Errorf("chapter 1 no longer says %q; update the function targets' quote", quote)
		}
	}
	if !strings.Contains(running, restoreBoundaryQuote) {
		t.Errorf("chapter 2 no longer says %q; update FuzzRestoreFunctionBoundary's quote", restoreBoundaryQuote)
	}
	if !strings.Contains(vip, constructionErrorQuote) {
		t.Errorf("VIP-1 no longer says %q; update FuzzFunctionTypeScriptRules' quote", constructionErrorQuote)
	}
}

func FuzzFunctionsSpec(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#7374b9968339f8d3
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#b47f980f91157496
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#885485e5c022c86f
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#48edb64bae085b16
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#457797e3c1a98579
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#2e5f7bb8090ddf64
	// Chapter 001: legacy bans run in ordinary and Effect source homes (FuzzFunctionsSpec).

	// Spec rule: docs/design/src/001-functions.md#2594bc43a4b816ef
	// Chapter 001: banned legacy JavaScript witnesses across plain, async and effect source homes (FuzzFunctionsSpec).

	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	rules := functionsSpecRules
	codes := map[string]int32{}
	for _, r := range rules {
		if !strings.Contains(string(chapter), r.quote) {
			f.Fatalf("chapter 1 no longer says %q", r.quote)
		}
		row := functionsLegacyRow
		if r.key == "await" {
			row = r.quote
		}
		codes[r.key] = chapterCode(f, chapter, row)
	}
	w := NewWorkspace(f)
	for i := range rules {
		for form := range 5 {
			f.Add(uint8(i), uint8(form))
		}
	}
	f.Fuzz(func(t *testing.T, ri, form uint8) {
		r := rules[int(ri)%len(rules)]
		head, tail := "export effect function main() {", "}"
		if r.key != "await" {
			switch form % 5 {
			case 1:
				head = "export function main() {"
			case 2:
				head = "export const main = () => {"
			case 3:
				head = "export async function main() {"
			case 4:
				head, tail = "export {};\n", ""
			}
		}
		body := r.source
		if tail == "" {
			body = strings.ReplaceAll(body, "return ", "void ")
		}
		source := head + body + tail
		result, err := w.Compile(context.Background(), Single(source))
		if err != nil {
			t.Fatal(err)
		}
		defer result.Remove()
		found := false
		var got []string
		code := codes[r.key]
		for _, d := range result.Diagnostics {
			got = append(got, fmt.Sprintf("%s: %s", diagnosticCodeName(d.Source(), d.Code()), d.String()))
			if d.Source() == "EK" && d.Code() == code && d.Category() == diagnostics.CategoryError {
				found = true
			}
		}
		key := "rule:" + r.key
		if !found {
			Gap(t, "FuzzFunctionsSpec", key, "%s; expected EK%04d\n%s\n%v", r.quote, code, source, got)
		}
		ExpectPending(t, "FuzzFunctionsSpec", key)
	})
}

// FuzzFunctionBoundaries checks the independent static boundaries in chapter
// 1. A feature key names precisely the syntax rejected by its rule.
func FuzzFunctionBoundaries(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#16a7004079a7a8e5
	// Chapter 001: shorthand, accessors, constructors and await execution boundaries (FuzzFunctionBoundaries).

	// Spec rule: docs/design/src/001-functions.md#177a654ee380f393
	// Chapter 001: shorthand, accessors, constructors and await execution boundaries (FuzzFunctionBoundaries).

	// Spec rule: docs/design/src/001-functions.md#90662dd011b09a84
	// Chapter 001: shorthand, accessors, constructors and await execution boundaries (FuzzFunctionBoundaries).

	// Spec rule: docs/design/src/001-functions.md#41a535a2a8205383
	// Chapter 001: shorthand, accessors, constructors and await execution boundaries (FuzzFunctionBoundaries).

	// Spec rule: docs/design/src/001-functions.md#add3e51087eb1cdb
	// Chapter 001: shorthand, accessors, constructors and await execution boundaries (FuzzFunctionBoundaries).

	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	cases := functionBoundaryCases
	codes := map[string]int32{}
	for _, c := range cases {
		if !strings.Contains(string(chapter), c.quote) {
			f.Fatalf("chapter 1 no longer says %q", c.quote)
		}
		row := c.quote
		if c.key == "arguments-default" {
			row = functionsLegacyRow
		}
		codes[c.key] = chapterCode(f, chapter, row)
	}
	w := NewWorkspace(f)
	for i := range cases {
		f.Add(uint8(i))
	}
	f.Fuzz(func(t *testing.T, n uint8) {
		c := cases[int(n)%len(cases)]
		result, err := w.Compile(context.Background(), Single("import { Effect } from \"effect\";\n"+c.source+"\nexport {}"))
		if err != nil {
			t.Fatal(err)
		}
		defer result.Remove()
		var got []string
		found := false
		code := codes[c.key]
		for _, d := range result.Diagnostics {
			got = append(got, d.String())
			if IsEK(d) && d.Code() == code && d.Category() == diagnostics.CategoryError {
				found = true
			}
		}
		key := "rule:" + c.key
		if !found {
			Gap(t, "FuzzFunctionBoundaries", key, "%s; expected EK%04d\n%s\n%v", c.quote, code, c.source, got)
		}
		ExpectPending(t, "FuzzFunctionBoundaries", key)
	})
}

func FuzzFunctionSyntax(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#6eb3bf0bfe4c9e09
	// Chapter 001: generic private/static methods, ordinary identifiers/property names and line breaks (FuzzFunctionSyntax).

	// Spec rule: docs/design/src/001-functions.md#17b01bf4381d3da8
	// Chapter 001: generic private/static methods, ordinary identifiers/property names and line breaks (FuzzFunctionSyntax).

	// Spec rule: docs/design/src/001-functions.md#5fcceb4850ec0253
	// Chapter 001: generic private/static methods, ordinary identifiers/property names and line breaks (FuzzFunctionSyntax).

	// Spec rule: docs/design/src/001-functions.md#c2f99e550ab9da2e
	// Chapter 001: generic private/static methods, ordinary identifiers/property names and line breaks (FuzzFunctionSyntax).

	// Spec rule: docs/design/src/001-functions.md#12bc0bff491e1510
	// Chapter 001: generic private/static methods, ordinary identifiers/property names and line breaks (FuzzFunctionSyntax).

	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	const quote = functionSyntaxQuote
	if !strings.Contains(string(chapter), quote) {
		f.Fatalf("stale chapter 1 citation: %s", quote)
	}
	cases := []struct {
		key, source string
		allowed     bool
	}{
		{"identifier", "const effect = (n: number) => n; effect(1)", true},
		{"function-positions", "const f: Function = () => 0; const x = f instanceof Function; const p = Function.prototype", true},
		{"property-names", "const o = { arguments: 1, eval: 2, var: 3 }; o.arguments + o.eval + o.var", true},
		{"method-name", "const o = { effect() { return 1 } }; o.effect()", true},
		{"generic-private", "class C { effect #m<T>(x: T) { return x }; static effect m<T>(x: T) { return x } }", true},
		{"bare-arrow", "const f: (x: number) => Effect.Effect<number> = effect x => x", true},
		{"assertion", "const effect: unknown = 1; const x = effect as (number)", true},
		{"newline-function", "const effect = 1; effect\nfunction f() { return 1 }", true},
		{"arrow-newline", "const f = effect (x: number)\n=> x", false},
	}
	w := NewWorkspace(f)
	for i := range cases {
		f.Add(uint8(i))
	}
	f.Fuzz(func(t *testing.T, n uint8) {
		c := cases[int(n)%len(cases)]
		if !c.allowed {
			for _, control := range cases {
				if control.key != "bare-arrow" {
					continue
				}
				result, err := w.Compile(context.Background(), Single("import { Effect } from \"effect\";\n"+control.source+"\nexport {}"))
				if err != nil {
					t.Fatal(err)
				}
				defer result.Remove()
				if HasError(result.Diagnostics) {
					Gap(t, "FuzzFunctionSyntax", "syntax:bare-arrow", "valid arrow control rejected before checking the line break: %v", Keys(result.Dir, result.Diagnostics))
				}
				ExpectPending(t, "FuzzFunctionSyntax", "syntax:bare-arrow")
			}
		}
		source := "import { Effect } from \"effect\";\n" + c.source + "\nexport {}"
		result, err := w.Compile(context.Background(), Single(source))
		if err != nil {
			t.Fatal(err)
		}
		defer result.Remove()
		key := "syntax:" + c.key
		if HasError(result.Diagnostics) == c.allowed {
			Gap(t, "FuzzFunctionSyntax", key, "%s; allowed=%v\n%s\n%v", quote, c.allowed, source, Keys(result.Dir, result.Diagnostics))
		}
		ExpectPending(t, "FuzzFunctionSyntax", key)
	})
}

// These two amendments deliberately delegate errors to TypeScript.
func FuzzFunctionTypeScriptRules(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#af0d109226341bb8
	// Chapter 001: ordinary recursive-inference diagnostics remain TypeScript errors (FuzzFunctionTypeScriptRules).

	// Spec rule: docs/design/src/001-functions.md#9c97a81fa72be987
	// Chapter 001: construction and recursive inference retain native TS diagnostics (FuzzFunctionTypeScriptRules).

	// Spec rule: docs/design/src/001-functions.md#40d3d16d31ad7b40
	// Chapter 001: construction and recursive inference retain native TS diagnostics (FuzzFunctionTypeScriptRules).

	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	const quote = recursiveInferenceQuote
	if !strings.Contains(string(chapter), quote) {
		f.Fatal("stale recursive-inference quote")
	}
	vip, err := vipText(1)
	if err != nil {
		f.Fatal(err)
	}
	if !strings.Contains(vip, constructionErrorQuote) {
		f.Fatal("stale VIP-1 construction-error citation")
	}
	w := NewWorkspace(f)
	f.Add(false)
	f.Add(true)
	f.Fuzz(func(t *testing.T, recursive bool) {
		source := "effect function f() { return 1 }; new f(); export {}"
		key := "typescript:new"
		if recursive {
			source = "effect function f(n: number) { return n ? try f(n-1) : 0 }; export {}"
			key = "typescript:recursive"
		}
		result, err := w.Compile(context.Background(), Single(source))
		if err != nil {
			t.Fatal(err)
		}
		defer result.Remove()
		found := false
		for _, d := range result.Diagnostics {
			if IsEK(d) {
				Gap(t, "FuzzFunctionTypeScriptRules", key, "VIP-1 delegates to TypeScript; got %v\n%s", Keys(result.Dir, result.Diagnostics), source)
			}
			if !IsEK(d) && (recursive && (d.Code() == 7022 || d.Code() == 7023 || d.Code() == 7024) || !recursive && (d.Code() == 2350 || d.Code() == 7009)) {
				found = true
			}
		}
		if !found {
			Gap(t, "FuzzFunctionTypeScriptRules", key, "expected TypeScript diagnostic\n%s\n%v", source, Keys(result.Dir, result.Diagnostics))
		}
		ExpectPending(t, "FuzzFunctionTypeScriptRules", key)
		if recursive {
			control := "import { Effect } from \"effect\"; effect function f(n: number): Effect.Effect<number> { return n ? try f(n-1) : 0 }; export {}"
			typed, err := w.Compile(context.Background(), Single(control))
			if err != nil {
				t.Fatal(err)
			}
			defer typed.Remove()
			if HasError(typed.Diagnostics) {
				Gap(t, "FuzzFunctionTypeScriptRules", "typescript:recursive-annotated", "VIP-1 says writing the return type fixes recursive inference\n%s\n%v", control, Keys(typed.Dir, typed.Diagnostics))
			}
			ExpectPending(t, "FuzzFunctionTypeScriptRules", "typescript:recursive-annotated")
		}
	})
}

// The positive control is essential: an unimplemented effect-function parser
// must not make rejection of a nested restore look like conformance.
func FuzzRestoreFunctionBoundary(f *testing.F) {
	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/002-running.md"))
	if err != nil {
		f.Fatal(err)
	}
	const quote = restoreBoundaryQuote
	if !strings.Contains(string(chapter), quote) {
		f.Fatal("stale restore boundary citation")
	}
	code := chapterCode(f, chapter, quote)
	w := NewWorkspace(f)
	nested := []struct{ key, body string }{
		{"arrow", "const e = effect () => { restore {} }"},
		{"block", "const e = effect { restore {} }"},
		{"function", "effect function g() { restore {} }"},
		{"method", "const o = { effect m() { restore {} } }"},
		{"producer", "effect function* g() { restore {} }"},
		{"concurrent", "for concurrent (const x of [1]) { restore {} }"},
	}
	for i := range nested {
		f.Add(uint8(i))
	}
	f.Fuzz(func(t *testing.T, n uint8) {
		compile := func(source string) *Result {
			r, err := w.Compile(context.Background(), Single(source+"\nexport {}"))
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		control := compile("effect function f() { uninterruptible { restore {} interruptible { restore {} } } }")
		defer control.Remove()
		if HasError(control.Diagnostics) {
			Gap(t, "FuzzRestoreFunctionBoundary", "feature:mask-control", "valid lexical control rejected: %v", Keys(control.Dir, control.Diagnostics))
		}
		ExpectPending(t, "FuzzRestoreFunctionBoundary", "feature:mask-control")
		c := nested[int(n)%len(nested)]
		key := "rule:" + c.key
		source := "effect function f() { uninterruptible { " + c.body + " } }"
		r := compile(source)
		defer r.Remove()
		found := false
		for _, d := range r.Diagnostics {
			if IsEK(d) && d.Code() == code && d.Category() == diagnostics.CategoryError {
				found = true
			}
		}
		if !found {
			Gap(t, "FuzzRestoreFunctionBoundary", key, "%s; expected EK%04d\n%s\n%v", quote, code, source, Keys(r.Dir, r.Diagnostics))
		}
		ExpectPending(t, "FuzzRestoreFunctionBoundary", key)
	})
}

// Check type information too: runtime Exit equality alone cannot observe a
// compiler silently dropping an Effect's error or requirement type.
func FuzzFunctionEffectInference(f *testing.F) {
	// Spec rule: docs/design/src/001-functions.md#0a04ca671d35f770
	// Chapter 001: positive native type control and negative success/error/requirement assignments (FuzzFunctionEffectInference).

	startShortBudget(f)
	chapter, err := os.ReadFile(filepath.Join(Root(), "docs/design/src/001-functions.md"))
	if err != nil {
		f.Fatal(err)
	}
	const quote = effectInferenceQuote
	if !strings.Contains(string(chapter), quote) {
		f.Fatal("stale Effect inference citation")
	}
	w := NewWorkspace(f)
	for _, n := range []uint8{0, 1, 2, 4, 5, 6} {
		f.Add(n)
	}
	f.Fuzz(func(t *testing.T, n uint8) {
		slot := int(n&3) % 3
		mode, annotation := "inferred", ""
		expected := "Effect.Effect<number, \"bad\", S>"
		if n&4 != 0 {
			mode, annotation = "written", ": "+expected
		}
		header := "import { Effect } from \"effect\"; interface S { readonly brand: unique symbol }; declare const input: " + expected + ";\n"
		source := header + "effect function f()" + annotation + " { return try input }\n"
		reference := header + "function f()" + annotation + " { return Effect.gen(function* () { return yield* input }) }\n"
		bad := []string{"Effect.Effect<string, \"bad\", S>", "Effect.Effect<number, never, S>", "Effect.Effect<number, \"bad\", never>"}[slot]
		compile := func(text string, ts bool) *Result {
			filename := "main.vibe"
			if ts {
				filename = "main.ts"
			}
			r, err := w.Compile(context.Background(), Project{Files: map[string]string{filename: text}})
			if err != nil {
				t.Fatal(err)
			}
			return r
		}
		hasAssign := func(r *Result) bool {
			for _, d := range r.Diagnostics {
				if !IsEK(d) && d.Code() == 2322 && d.Category() == diagnostics.CategoryError {
					return true
				}
			}
			return false
		}
		good := "const value: " + expected + " = f();\n"
		wrong := "const value: " + bad + " = f();\n"
		refGood := compile(reference+good, true)
		defer refGood.Remove()
		refBad := compile(reference+wrong, true)
		defer refBad.Remove()
		if HasError(refGood.Diagnostics) || !hasAssign(refBad) {
			t.Fatalf("invalid Effect TypeScript witness: %v / %v", Keys(refGood.Dir, refGood.Diagnostics), Keys(refBad.Dir, refBad.Diagnostics))
		}
		control := compile(source+good, false)
		defer control.Remove()
		key := "feature:" + mode + "-control"
		if HasError(control.Diagnostics) {
			Gap(t, "FuzzFunctionEffectInference", key, "%s\n%s\n%v", quote, source+good, Keys(control.Dir, control.Diagnostics))
		}
		ExpectPending(t, "FuzzFunctionEffectInference", key)
		r := compile(source+wrong, false)
		defer r.Remove()
		key = "type:" + mode + "-" + []string{"success", "error", "requirements"}[slot]
		if !hasAssign(r) {
			Gap(t, "FuzzFunctionEffectInference", key, "the specified Effect.gen rejects this assignment with TS2322\n%s\n%v", source+wrong, Keys(r.Dir, r.Diagnostics))
		}
		ExpectPending(t, "FuzzFunctionEffectInference", key)
	})
}
