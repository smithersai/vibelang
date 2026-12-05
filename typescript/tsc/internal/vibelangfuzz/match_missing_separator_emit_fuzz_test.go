package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"
)

const matchMissingSeparatorTarget = "FuzzMatchMissingSeparatorEmit"

// Chapter 4, Syntax and meaning.
const matchMissingSeparatorQuote = "Separate arms with `;`, including the final arm; a missing separator is `EK0701` (insert `;`). A newline alone is not a separator."

func TestMatchMissingSeparatorQuoted(t *testing.T) {
	if !strings.Contains(SpecText("004-match.md"), matchMissingSeparatorQuote) {
		t.Fatalf("Chapter 4 no longer says %q; review the separator oracle", matchMissingSeparatorQuote)
	}
}

// matchSeparatorBodies are arm bodies of each expression kind an arm ends in:
// the last character before the missing separator is a digit, a quote, a
// parenthesis, a bracket, a brace, a backtick, a name or a regular
// expression's closing slash or flag.
func matchSeparatorBodies() []string {
	return []string{
		"1", `"text"`, "size(x)", "[x, 1]", "({ value: x })", "`template`", "x", "-1.5e3", "size(x) === 1 ? 2 : 3",
		"(y: number) => y + 1", "size", "/re/.test(String(x))", "true",
		"match (size(x)) { when 1: \"one\"; default: \"other\"; }", "x as unknown", "typeof x", "null", "[]",
		"/re/", "/re/g",
	}
}

// matchSeparatorProgram writes a match of the generated arms, each ending in
// `;`, and removes the separator of one arm. replaced is what stands in its
// place: nothing, a new line or a comma, after an optional comment that
// touches the arm (a regular expression's closing slash then reads as the
// start of // or /*). at is where EK0701 belongs: the empty range after the
// arm, or the comma.
func matchSeparatorProgram(data []byte) (source string, at, end int, key string) {
	pick := func(i int) int {
		if i < len(data) {
			return int(data[i])
		}
		return 0
	}
	bodies := matchSeparatorBodies()
	patterns := []string{"1", `"a"`, "[let first, ...]", "{ kind: \"k\" }", "null", "let other and if (other === 4)", "2 or 3"}
	count := 1 + pick(0)%4
	removed := pick(1) % count
	replaced := []string{"", "\n", ","}[pick(2)%3]
	glue := []string{" ", "\n    "}[pick(3)%2]
	comment := []string{"", "/* c */", "// c\n"}[pick(13)%3]
	var text strings.Builder
	text.WriteString("declare function size(value: unknown): number\nexport function probe(x: unknown): unknown {\n  return match (x) {" + glue)
	for arm := 0; arm < count; arm++ {
		body := bodies[pick(4+arm)%len(bodies)]
		head := "when " + patterns[(pick(8+arm)+arm)%len(patterns)] + ": "
		if arm == count-1 && pick(12)%2 == 0 {
			head = "default: "
		}
		text.WriteString(head + body)
		if arm != removed {
			text.WriteString(";" + glue)
			continue
		}
		at = text.Len()
		text.WriteString(comment)
		if replaced == "," {
			at = text.Len()
		}
		end = at + len(strings.TrimSuffix(replaced, "\n"))
		key = fmt.Sprintf("body:%d", pick(4+arm)%len(bodies))
		text.WriteString(replaced + glue)
	}
	text.WriteString("}\n}\nexport effect function loaded() { return \"loaded\" }\n")
	return text.String(), at, end, key
}

// FuzzMatchMissingSeparatorEmit generates a match, deletes the `;` of one of
// its arms or writes a comma or a new line there, and requires EK0701 alone,
// at the deletion, and emitted JavaScript that an engine loads (#690: the
// error's statement printed as `();`).
func FuzzMatchMissingSeparatorEmit(f *testing.F) {
	startShortBudget(f)
	bodies := matchSeparatorBodies()
	for body := range bodies {
		for form := 0; form < 3; form++ {
			// One arm, then the first, a middle and the last of several.
			f.Add([]byte{0, 0, byte(form), byte(body), byte(body)})
			f.Add([]byte{3, byte(body), byte(form), byte(body + form), byte(body), byte(body + 1), byte(body + 2), byte(body + 3), 0, 1, 2, 3, byte(body)})
			// The arm touches a block or a line comment.
			for comment := byte(1); comment < 3; comment++ {
				f.Add([]byte{0, 0, byte(form), byte(body), byte(body), 0, 0, 0, 0, 0, 0, 0, 0, comment})
			}
		}
	}
	w := NewWorkspace(f)
	node, err := NewNode(w.Dir)
	if err != nil {
		f.Fatal(err)
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		TestMatchMissingSeparatorQuoted(t)
		source, at, end, key := matchSeparatorProgram(data)
		var result *Result
		var compileErr error
		within(t, "compile missing separator", func() { result, compileErr = w.Compile(t.Context(), Single(source)) })
		if compileErr != nil {
			t.Fatal(compileErr)
		}
		defer result.Remove()
		reported := 0
		for _, d := range result.Diagnostics {
			if !IsEK(d) || d.Code() != 701 {
				Gap(t, matchMissingSeparatorTarget, key, "%s: a second diagnostic %v\n%s", matchMissingSeparatorQuote, d, source)
				return
			}
			reported++
			if d.Pos() != at || d.End() != end {
				Gap(t, matchMissingSeparatorTarget, key, "EK0701 at [%d,%d), want the missing separator at [%d,%d)\n%s", d.Pos(), d.End(), at, end, source)
				return
			}
		}
		if reported != 1 {
			Gap(t, matchMissingSeparatorTarget, key, "%s: %d EK0701, want 1\n%s", matchMissingSeparatorQuote, reported, source)
			return
		}
		emitted := result.Outputs["out/main.js"]
		outcome := node.Run(result, "out/main.js", "loaded")
		if outcome.Kind != "success" || string(outcome.Value) != `"loaded"` {
			Gap(t, matchMissingSeparatorTarget, key, "the emitted JavaScript does not load: %+v\n%s\n%s", outcome, source, emitted)
			return
		}
		ExpectPending(t, matchMissingSeparatorTarget, key)
	})
}
