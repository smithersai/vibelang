package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"
)

const nestedPrimitiveCoverageQuote = "a property type that admits `null`, `undefined` or a primitive leaves the arm uncounted"

// nestedCoverageShapes are types for the property a nested object pattern
// matches, the keys the pattern names, a well-typed value of the type, and
// whether the type admits a primitive (the value is then that primitive, so
// the compiler itself confirms the row).
var nestedCoverageShapes = [...]struct {
	typ     string
	keys    []string
	witness string
	admits  bool
}{
	{"{ readonly x: string }", []string{"x"}, `{ x: "v" }`, false},
	{"{ readonly length: number }", []string{"length"}, `"abc"`, true},
	{"{ readonly toFixed: (digits?: number) => string }", []string{"toFixed"}, `5`, true},
	{"{ readonly valueOf: () => boolean }", []string{"valueOf"}, `true`, true},
	{"{ readonly description: string | undefined }", []string{"description"}, `Symbol("d")`, true},
	{"{ readonly toString: () => string }", []string{"toString"}, `7n`, true},
	{"{ readonly length: number; readonly x: string }", []string{"length", "x"}, `{ length: 1, x: "v" }`, false},
	{"{ readonly x: string } | { readonly x: number }", []string{"x"}, `{ x: 1 }`, false},
	{"ReadonlyArray<number>", []string{"length"}, `[1, 2]`, false},
	{"HasLength", []string{"length"}, `"abc"`, true},
	{"{ readonly length: number } & { readonly x: string }", []string{"length", "x"}, `{ length: 1, x: "v" }`, false},
	{"{ readonly x: string } | { readonly x: number; readonly length: number }", []string{"x"}, `{ x: "v" }`, false},
	{"{ readonly length: number } | { readonly length: string }", []string{"length"}, `"abc"`, true},
	{"Lengthy<number>", []string{"length"}, `"abc"`, true},
	{"Box", []string{"x"}, `new Box()`, false},
}

const nestedCoverageDeclarations = `interface HasLength { readonly length: number }
type Lengthy<A> = { readonly length: A }
class Box { readonly x = "v" }
`

func TestNestedPrimitiveCoverageQuoted(t *testing.T) {
	r4Quoted(t, "004-match.md", nestedPrimitiveCoverageQuote)
}

// FuzzNestedPrimitiveCoverage generates matches around a P0 review finding:
// a nested object pattern that tests no value, on a property whose type is a
// structural type, an interface, an alias, an intersection, a union, an
// array or a class, zero to two levels deep. The arm covers its member (no
// EK4701) exactly when no primitive is assignable to the property's type,
// because the pattern's object test rejects a primitive at run time.
func FuzzNestedPrimitiveCoverage(f *testing.F) {
	startShortBudget(f)
	r4Quoted(f, "004-match.md", nestedPrimitiveCoverageQuote)
	p0Seeds(f.Add, len(nestedCoverageShapes), []byte{0, 0, 0, 0}, []byte{1, 1, 1, 1}, []byte{2, 0, 1, 0})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, seed []byte) {
		b := &p0Bytes{data: seed}
		shape := nestedCoverageShapes[b.pick(len(nestedCoverageShapes))]
		depth, bFirst := b.pick(3), b.flag()
		keys := make([]string, len(shape.keys))
		for i, key := range shape.keys {
			keys[i] = map[bool]string{true: "let " + key, false: key}[b.flag()]
		}
		typ, pattern, witness := shape.typ, "{ "+strings.Join(keys, ", ")+" }", shape.witness
		for range depth {
			typ, pattern, witness = "{ readonly a: "+typ+" }", "{ a: "+pattern+" }", "{ a: "+witness+" }"
		}
		arms := []string{fmt.Sprintf("  when { _tag: \"A\", inner: %s }: 1;\n", pattern), "  when { _tag: \"B\" }: 2;\n"}
		if bFirst {
			arms[0], arms[1] = arms[1], arms[0]
		}
		source := nestedCoverageDeclarations + "type T = { readonly _tag: \"A\"; readonly inner: " + typ + " } | { readonly _tag: \"B\" }\n" +
			"export const f = (t: T) => match (t) {\n" + arms[0] + arms[1] + "}\n" +
			"export const witness: T = { _tag: \"A\", inner: " + witness + " }\n"
		config := strings.TrimSuffix(DefaultConfig, "\n  }\n}") + ",\n    \"noEmit\": true\n  },\n  \"files\": [\"main.vibe\"]\n}"
		r, err := w.Compile(t.Context(), Project{Files: map[string]string{"main.vibe": source}, Config: config})
		if err != nil {
			t.Fatal(err)
		}
		defer r.Remove()
		errs := r4Errors(r.Diagnostics)
		uncovered := len(errs) == 1 && errs[0] == "EK4701"
		if len(errs) != 0 && !uncovered {
			t.Fatalf("seed %x: unexpected %v\n%s", seed, errs, source)
		}
		if uncovered != shape.admits {
			t.Fatalf("seed %x: 004-match: %s; inner: %s takes the primitive-typed value %s: %t, EK4701 reported: %t\n%s",
				seed, nestedPrimitiveCoverageQuote, shape.typ, shape.witness, shape.admits, uncovered, source)
		}
	})
}
