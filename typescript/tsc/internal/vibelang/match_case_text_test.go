package vibelang

import (
	"strings"
	"testing"
)

// #691: EK4701 names a case that has no type name by its literal fields and
// the subject by the name its annotation writes. A named type keeps its name.
func TestMatchCaseTextNamesDiscriminant(t *testing.T) {
	const union = "type S = { readonly status: \"a\"; readonly x: string } | { readonly status: \"b\"; readonly y: number } | { readonly status: \"c\"; readonly z: boolean }\n"
	for _, tc := range []struct{ name, source, want string }{
		{"computed alias",
			"type Mutable<T> = { -readonly [K in keyof T]: T[K] }\n" + union +
				"type D = S extends infer U ? (U extends S ? Mutable<U> : never) : never\n" +
				"export function f(s: D) { return match (s) { when { status: \"a\" }: 1; when { status: \"b\" }: 2; } }\n",
			"This match does not handle every case of D: status: \"c\" is left."},
		{"anonymous member",
			union + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"b\" }: 2; } }\n",
			"This match does not handle every case of S: status: \"c\" is left."},
		{"tag",
			"type T = { readonly _tag: \"A\"; readonly x: string } | { readonly _tag: \"B\"; readonly y: number }\n" +
				"export function f(s: T) { return match (s) { when { _tag: \"A\" }: 1; } }\n",
			"This match does not handle every case of T: _tag: \"B\" is left."},
		{"unnamed subject",
			"export function f(s: { readonly _tag: \"A\" } | { readonly _tag: \"B\"; readonly y: number }) { return match (s) { when { _tag: \"A\" }: 1; } }\n",
			"This match does not handle every case of _tag: \"A\" | _tag: \"B\": _tag: \"B\" is left."},
		{"narrowed before the match",
			union + "export function f(s: S) { if (s.status === \"a\") return 0; return match (s) { when { status: \"b\" }: 2; } }\n",
			"This match does not handle every case of status: \"b\" | status: \"c\": status: \"c\" is left."},
		{"named members keep their names",
			"interface A { readonly _tag: \"A\" }\ninterface B { readonly _tag: \"B\" }\n" +
				"export function f(s: A | B) { return match (s) { when { _tag: \"A\" }: 1; } }\n",
			"This match does not handle every case of A | B: B is left."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			program, file, _, _ := editorProgram(t, tc.source)
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Source() != "EK" || d.Code() != 4701 {
					continue
				}
				if !strings.Contains(d.String(), tc.want) {
					t.Fatalf("EK4701 text %q, want %q", d.String(), tc.want)
				}
				return
			}
			t.Fatal("no EK4701")
		})
	}
}

// #691: an arm whose literal is no case of the subject is TS2367. When each
// case left has such an arm to stand for it, the match reports the
// comparisons alone: EK4701 would name the case the arm was meant to cover as
// if no arm stood for it. A case beyond those is still missing (EK4701), and
// so is every case when the arm's literal is null or undefined, which
// TypeScript compares without TS2367.
func TestMatchMistypedArmReportsTheComparisonAlone(t *testing.T) {
	const two = "type S = { readonly status: \"a\" } | { readonly status: \"b\" }\n"
	const three = "type S = { readonly status: \"a\" } | { readonly status: \"b\" } | { readonly status: \"c\" }\n"
	const tags = "type S = { readonly _tag: \"a\" } | { readonly _tag: \"b\" } | { readonly _tag: \"c\" }\n"
	for _, tc := range []struct {
		name, source        string
		missing, comparison bool
	}{
		{"field", two + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"bb\" }: 2; } }\n", false, true},
		{"tag", "type S = { readonly _tag: \"a\" } | { readonly _tag: \"b\" }\nexport function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: \"bb\" }: 2; } }\n", false, true},
		{"repeated case", two + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"a\" }: 2; } }\n", true, true},
		{"field, a second case left", three + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"bb\" }: 2; } }\n", true, true},
		{"tag, a second case left", tags + "export function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: \"bb\" }: 2; } }\n", true, true},
		{"one member's tag, a second case left", "type S = { readonly _tag: \"a\" | \"b\" | \"c\" }\nexport function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: \"bb\" }: 2; } }\n", true, true},
		{"field, two mistyped", three + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"bb\" }: 2; when { status: \"cc\" }: 3; } }\n", false, true},
		{"tag, two mistyped", tags + "export function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: \"bb\" }: 2; when { _tag: \"cc\" }: 3; } }\n", false, true},
		{"field, the case left differs on another key", "type S = { readonly status: \"a\"; readonly mode: \"m1\" | \"m2\" } | { readonly status: \"b\" }\nexport function f(s: S) { return match (s) { when { status: \"a\", mode: \"m1\" }: 1; when { status: \"b\" }: 2; when { status: \"bb\" }: 3; } }\n", true, true},
		{"tag, the case left differs on another key", "type S = { readonly _tag: \"a\"; readonly mode: \"m1\" | \"m2\" } | { readonly _tag: \"b\" }\nexport function f(s: S) { return match (s) { when { _tag: \"a\", mode: \"m1\" }: 1; when { _tag: \"b\" }: 2; when { _tag: \"bb\" }: 3; } }\n", true, true},
		{"field, the mistyped key is the second", "type S = { readonly status: \"a\"; readonly mode: \"m1\" | \"m2\" } | { readonly status: \"b\" }\nexport function f(s: S) { return match (s) { when { status: \"a\", mode: \"m1\" }: 1; when { status: \"b\" }: 2; when { status: \"a\", mode: \"m22\" }: 3; } }\n", false, true},
		{"null field", two + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: null }: 2; } }\n", true, false},
		{"undefined field", two + "export function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: undefined }: 2; } }\n", true, false},
		{"null tag", "type S = { readonly _tag: \"a\" } | { readonly _tag: \"b\" }\nexport function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: null }: 2; } }\n", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			program, file, _, _ := editorProgram(t, tc.source)
			missing, comparison := false, false
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				missing = missing || d.Source() == "EK" && d.Code() == 4701
				comparison = comparison || d.Code() == 2367
			}
			if missing != tc.missing || comparison != tc.comparison {
				t.Fatalf("EK4701=%v, want %v; TS2367=%v, want %v", missing, tc.missing, comparison, tc.comparison)
			}
		})
	}
}
