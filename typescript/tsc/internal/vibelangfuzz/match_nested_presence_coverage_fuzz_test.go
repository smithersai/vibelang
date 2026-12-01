package vibelangfuzz

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

const matchNestedPresenceTarget = "FuzzMatchNestedPresenceCoverage"

// Chapter 4, Coverage: a nested object pattern that tests no value covers
// its member only where no value of the property's type can fail it.
const matchNestedPresenceQuote = "every member of the property's type is an object type that declares each named key as required and that no string, number, bigint, boolean or symbol is assignable to"
const matchNestedPresenceDepthQuote = "The nesting has no depth limit beyond the pattern as written."

func TestMatchNestedPresenceCoverageQuoted(t *testing.T) {
	for _, quote := range []string{matchNestedPresenceQuote, matchNestedPresenceDepthQuote} {
		if !strings.Contains(SpecText("004-match.md"), quote) {
			t.Fatalf("Chapter 4 no longer says %q; review the nested coverage oracle", quote)
		}
	}
}

// A matchNestedLeaf is a property type, a pattern on it that tests no value,
// and values of that type. covers is "yes" where the rule counts the pattern,
// "no" where one of the witnesses fails the pattern's object test, and ""
// where the rule may answer either way and only the run decides.
type matchNestedLeaf struct {
	key, leafType, pattern string
	witnesses              []string
	covers                 string
}

func matchNestedLeaves() []matchNestedLeaf {
	return []matchNestedLeaf{
		{"key", "{ readonly x: string }", "{ x }", []string{`{ x: "s" }`}, "yes"},
		{"let", "{ readonly x: string }", "{ let x }", []string{`{ x: "s" }`}, "yes"},
		{"const", "{ readonly x: string }", "{ const x }", []string{`{ x: "s" }`}, "yes"},
		{"union", "{ readonly x: string } | { readonly x: number }", "{ let x }", []string{`{ x: "s" }`, `{ x: 1 }`}, "yes"},
		{"two-keys", "{ readonly x: string; readonly y: number }", "{ x, let y }", []string{`{ x: "s", y: 1 }`}, "yes"},
		{"function-value", "{ readonly name: string }", "{ name }", []string{`{ name: "n" }`, `function named() {}`}, ""},
		{"undefined-value", "{ readonly x: string | undefined }", "{ x }", []string{`{ x: undefined }`, `{ x: "s" }`}, ""},
		{"string-length", "{ readonly length: number }", "{ length }", []string{`"abc"`, `[1]`, `{ length: 2 }`}, "no"},
		{"empty", "{}", "{}", []string{`1`, `"s"`, `true`, `10n`, `{}`}, "no"},
		{"to-string", "{ toString(): string }", "{ toString }", []string{`1`, `{ toString() { return "" } }`}, "no"},
		{"number-only", "{ toFixed(digits?: number): string }", "{ toFixed }", []string{`1`}, "no"},
		{"boolean-only", "{ valueOf(): boolean }", "{ valueOf }", []string{`true`}, "no"},
		{"bigint-only", "{ valueOf(): bigint }", "{ valueOf }", []string{`10n`}, "no"},
		{"symbol-only", "{ readonly description: string | undefined }", "{ description }", []string{`Symbol("d")`, `{ description: "d" }`}, "no"},
		{"string-member", "{ readonly length: number } | ReadonlyArray<number>", "{ length }", []string{`"s"`, `[1]`}, "no"},
		{"primitive", "string", "{ length }", []string{`"s"`}, "no"},
		{"null", "{ readonly x: string } | null", "{ let x }", []string{`null`, `{ x: "s" }`}, "no"},
		{"undefined", "{ readonly x: string } | undefined", "{ let x }", []string{`undefined`, `{ x: "s" }`}, "no"},
		{"optional", "{ readonly x?: string }", "{ let x }", []string{`{}`, `{ x: "s" }`}, "no"},
		{"missing-key", "{ readonly x: string } | { readonly y: number }", "{ x }", []string{`{ y: 1 }`, `{ x: "s" }`}, "no"},
	}
}

// matchNestedProgram nests the leaf under depth more properties of member A,
// so that the arm for A is { tag: "A", inner: { p1: { p2: pattern } } }, and
// returns the source with the result of running it on every witness.
func matchNestedProgram(leaf matchNestedLeaf, depth, flags uint8) (source string, want []int) {
	tag := "_tag"
	if flags&1 != 0 {
		tag = "kind"
	}
	wrap := func(inner string, format string) string {
		for level := int(depth % 5); level > 0; level-- {
			inner = fmt.Sprintf(format, level, inner)
		}
		return inner
	}
	leafType := wrap(leaf.leafType, "{ readonly p%d: %s }")
	pattern := wrap(leaf.pattern, "{ p%d: %s }")
	arms := []string{
		fmt.Sprintf("when { %s: \"A\", inner: %s }: 1;", tag, pattern),
		fmt.Sprintf("when { %s: \"B\" }: 2;", tag),
	}
	members := fmt.Sprintf("{ readonly %s: \"A\"; readonly inner: %s } | { readonly %s: \"B\" }", tag, leafType, tag)
	var values []string
	for _, witness := range leaf.witnesses {
		values = append(values, fmt.Sprintf("{ %s: \"A\", inner: %s }", tag, wrap(witness, "{ p%d: %s }")))
		want = append(want, 1)
	}
	values = append(values, fmt.Sprintf("{ %s: \"B\" }", tag))
	want = append(want, 2)
	if flags&2 != 0 {
		members += fmt.Sprintf(" | { readonly %s: \"C\"; readonly extra: number }", tag)
		arms = append(arms, fmt.Sprintf("when { %s: \"C\", let extra }: extra;", tag))
		values = append(values, fmt.Sprintf("{ %s: \"C\", extra: 3 }", tag))
		want = append(want, 3)
	}
	if flags&4 != 0 {
		arms[0], arms[len(arms)-1] = arms[len(arms)-1], arms[0]
	}
	source = "type T = " + members + "\n" +
		"const witnesses: ReadonlyArray<T> = [" + strings.Join(values, ", ") + "]\n" +
		"function probe(t: T): number { return match (t) { " + strings.Join(arms, " ") + " } }\n" +
		"export effect function main() { return witnesses.map(probe) }\n"
	return source, want
}

// FuzzMatchNestedPresenceCoverage generates a tagged member whose property a
// nested object pattern matches, at a generated depth, under either
// discriminant, with the arms in either order. A match the compiler accepts
// as exhaustive must match every well-typed value, among them the string,
// number, boolean, bigint and symbol that a structural type admits and the
// pattern's object test rejects; a pattern no value can fail must count.
func FuzzMatchNestedPresenceCoverage(f *testing.F) {
	startShortBudget(f)
	leaves := matchNestedLeaves()
	for index := range leaves {
		f.Add(uint8(index), uint8(index%3), uint8(index%4*2))
		f.Add(uint8(index), uint8(4), uint8((index+1)%4*2))
		f.Add(uint8(index), uint8(index%2), uint8(index%4*2+1))
		f.Add(uint8(index), uint8(3), uint8((index+1)%4*2+1))
	}
	w := NewWorkspace(f)
	node, err := NewNode(w.Dir)
	if err != nil {
		f.Fatal(err)
	}
	f.Fuzz(func(t *testing.T, row, depth, flags uint8) {
		TestMatchNestedPresenceCoverageQuoted(t)
		leaf := leaves[int(row)%len(leaves)]
		source, want := matchNestedProgram(leaf, depth, flags)
		key := fmt.Sprintf("%s:%d:%d", leaf.key, depth%5, flags%8)
		if flags&1 != 0 {
			// The other discriminants share one advisory proof per leaf.
			key = "literal-discriminant:" + leaf.key
		}
		var result *Result
		var compileErr error
		within(t, "compile nested presence coverage", func() { result, compileErr = w.Compile(t.Context(), Single(source)) })
		if compileErr != nil {
			t.Fatal(compileErr)
		}
		defer result.Remove()
		missing := false
		for _, d := range result.Diagnostics {
			if IsEK(d) && d.Code() == 4701 {
				missing = true
			} else {
				// Every witness is well typed, so nothing else is reported.
				t.Fatalf("unexpected diagnostic %v\n%s", d, source)
			}
		}
		if missing {
			if leaf.covers == "yes" {
				Gap(t, matchNestedPresenceTarget, key, "%s: EK4701 for a pattern no value can fail\n%s", matchNestedPresenceQuote, source)
			}
			return
		}
		// The accepted program runs on every witness before anything is
		// recorded, so an unsound acceptance is seen to fail its match.
		outcome := node.Run(result, "out/main.js", "main")
		var got []int
		ran := outcome.Kind == "success" && json.Unmarshal(outcome.Value, &got) == nil && fmt.Sprint(got) == fmt.Sprint(want)
		if leaf.covers == "no" {
			Gap(t, matchNestedPresenceTarget, key, "%s: no EK4701, and running the witnesses gave %+v (matched all: %v)\n%s", matchNestedPresenceQuote, outcome, ran, source)
			return
		}
		if !ran {
			Gap(t, matchNestedPresenceTarget, key, "a match accepted as exhaustive ran to %+v, want %v\n%s", outcome, want, source)
			return
		}
		ExpectPending(t, matchNestedPresenceTarget, key)
	})
}
