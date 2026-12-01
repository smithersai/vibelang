package vibelang

import (
	"strings"
	"testing"
)

// TS2367 for the comparison a pattern lowers to stands at that pattern, not
// at the match keyword its subject is anchored to; a written comparison
// keeps its own range.
func TestMatchComparisonErrorStandsAtThePattern(t *testing.T) {
	for _, tc := range []struct {
		name, source string
		at           []string
	}{
		{"field", "type S = { readonly status: \"a\" } | { readonly status: \"b\" }\nexport function f(s: S) { return match (s) { when { status: \"a\" }: 1; when { status: \"bb\" }: 2; } }\n", []string{`"bb"`}},
		{"two arms", "type S = { readonly _tag: \"a\" } | { readonly _tag: \"b\" } | { readonly _tag: \"c\" }\nexport function f(s: S) { return match (s) { when { _tag: \"a\" }: 1; when { _tag: \"bb\" }: 2; when { _tag: \"cc\" }: 3; } }\n", []string{`"bb"`, `"cc"`}},
		{"primitive", "export function f(x: boolean) { return match (x) { when true and true: 1; when true: 2; when false: 0; } }\n", []string{"true: 2"}},
		{"written", "export function f(s: \"a\" | \"b\") { return s === \"bb\" }\n", []string{`s === "bb"`}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			program, file, _, _ := editorProgram(t, tc.source)
			var got []int
			for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
				if d.Code() == 2367 {
					got = append(got, d.Pos())
				}
			}
			if len(got) != len(tc.at) {
				t.Fatalf("TS2367 at %v, want %d of them", got, len(tc.at))
			}
			for i, text := range tc.at {
				if want := strings.Index(tc.source, text); got[i] != want {
					t.Errorf("TS2367 at %d, want %d (%s)", got[i], want, text)
				}
			}
		})
	}
}
