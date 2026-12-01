package vibelang

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Appendix F "Source locations": the member that holds a Dafny line is the
// nearest member line at or above it, and a clause is the n-th line of its
// word in that member.
func TestDafnyClauseAt(t *testing.T) {
	t.Parallel()
	lines := []string{
		"function clamp(x: int): int",         // 1
		"{",                                   // 2
		"  x",                                 // 3
		"}",                                   // 4
		"",                                    // 5
		"lemma {:induction xs} sum_ensures()", // 6
		"  requires 0 <= 1",                   // 7
		"  ensures true",                      // 8
		"  ensures 1 == 1",                    // 9
		"{",                                   // 10
		"}",                                   // 11
		"ghost method search() returns (res: int)", // 12
		"  ensures res < 1",                        // 13
		"{",                                        // 14
		"  while true",                             // 15
		"    invariant 0 <= 1",                     // 16
		"    invariant 1 <= 2",                     // 17
		"    decreases 1",                          // 18
		"  {",                                      // 19
		"    assert true;",                         // 20
		"  }",                                      // 21
		"}",                                        // 22
	}
	for _, test := range []struct {
		line int
		want dafnyClause
	}{
		{3, dafnyClause{member: "clamp"}},
		{7, dafnyClause{member: "sum_ensures", word: "requires", index: 0, count: 1}},
		{9, dafnyClause{member: "sum_ensures", word: "ensures", index: 1, count: 2}},
		{13, dafnyClause{member: "search", word: "ensures", index: 0, count: 1}},
		{17, dafnyClause{member: "search", word: "invariant", index: 1, count: 2}},
		{18, dafnyClause{member: "search", word: "decreases", index: 0, count: 1}},
		{20, dafnyClause{member: "search", word: "assert", index: 0, count: 1}},
		{21, dafnyClause{member: "search"}},
	} {
		if got := dafnyClauseAt(lines, test.line); got != test.want {
			t.Errorf("line %d: got %+v, want %+v", test.line, got, test.want)
		}
	}
	// A line number past the end of the file, or before its start, is in no
	// member: Dafny reported it for another file.
	for _, line := range []int{len(lines) + 1, len(lines) + 40, 0, -3} {
		if got := dafnyClauseAt(lines, line); got != (dafnyClause{}) {
			t.Errorf("line %d, outside the file: got %+v", line, got)
		}
	}
	if got := dafnyClauseAt([]string{"// a comment", "const x := 1"}, 2); got != (dafnyClause{}) {
		t.Errorf("a line outside every member: got %+v", got)
	}
}

// The n-th clause of a kind maps to the n-th line the lowering wrote, and a
// member with a different number of them maps to the declaration's name.
func TestDafnyErrorSource(t *testing.T) {
	t.Parallel()
	modules := lowerProofsOf(t, map[string]string{"search.vibe": `export function find(xs: readonly number[], target: number): number {
  proof {
    assume(xs.length >= 0 && target === target)
    ensures((r) => r < xs.length && r >= -1)
  }
  let i = 0
  while (i < xs.length) {
    proof {
      invariant(0 <= i)
      decreases(xs.length - i)
    }
    i += 1
  }
  return -1
}
theorem found(xs: readonly number[], target: number) {
  const index = find(xs, target)
  if (index >= 0) assert(index < xs.length)
}`})
	if len(modules) != 1 {
		t.Fatalf("got %d modules, want 1", len(modules))
	}
	module := modules[0]
	// LemmaScript names find's postcondition lemma find_post and found's
	// lemma by the default, found_ensures.
	info := lemmaScriptInfo{}
	info.Dafny.EmittedNames = map[string]string{"find_ensures": "find_post"}
	functions := dafnyMemberFunctions(module, info)
	text := func(clause dafnyClause) string {
		_, node, _ := dafnyErrorSource(module, functions, clause)
		return sourceTextOf(node)
	}
	for _, test := range []struct {
		clause dafnyClause
		want   string
	}{
		{dafnyClause{member: "find", word: "requires", index: 1, count: 2}, "target === target"},
		{dafnyClause{member: "find", word: "ensures", index: 0, count: 2}, "r < xs.length"},
		{dafnyClause{member: "find", word: "ensures", index: 1, count: 2}, "r >= -1"},
		{dafnyClause{member: "find", word: "invariant", index: 0, count: 1}, "0 <= i"},
		{dafnyClause{member: "find", word: "decreases", index: 0, count: 1}, "xs.length - i"},
		{dafnyClause{member: "found", word: "assert", index: 0, count: 1}, "index < xs.length"},
		// LemmaScript wrote a different number of clauses: the declaration.
		{dafnyClause{member: "find", word: "ensures", index: 0, count: 3}, "find"},
		{dafnyClause{member: "find"}, "find"},
		{dafnyClause{member: "found_ensures"}, "found"},
		// A postcondition lemma under the name LemmaScript emitted for it
		// maps to its own function, not to the module's first root.
		{dafnyClause{member: "find_post"}, "find"},
		{dafnyClause{member: "find_post", word: "ensures", index: 1, count: 2}, "r >= -1"},
		// A helper of LemmaScript's: the module's first root.
		{dafnyClause{member: "SeqHelper", word: "ensures", index: 0, count: 1}, "find"},
	} {
		if got := text(test.clause); got != test.want {
			t.Errorf("%+v: got %q, want %q", test.clause, got, test.want)
		}
	}
}

// A Dafny error is rule 4315 at the clause it came from, and carries the
// P.dfy location as related information.
func TestReportDafnyErrors(t *testing.T) {
	t.Parallel()
	modules := lowerProofsOf(t, map[string]string{"main.vibe": `export function total(n: number): number {
  proof {
    assume(0 <= n)
    ensures((r) => r >= 0)
  }
  return n
}`})
	directory := t.TempDir()
	dfy := "method total(n: int) returns (res: int)\n  requires 0 <= n\n  ensures res >= 0\n{\n  res := n;\n}\n"
	if err := os.WriteFile(filepath.Join(directory, "main.vibe.dfy"), []byte(dfy), 0o644); err != nil {
		t.Fatal(err)
	}
	var reported []*ast.Diagnostic
	reportDafnyErrors(directory, modules[0], lemmaScriptInfo{}, "main.vibe.dfy(3,10): Error: a postcondition could not be proved on this return path\n", func(d *ast.Diagnostic) {
		reported = append(reported, d)
	})
	if len(reported) != 1 {
		t.Fatalf("got %d diagnostics, want 1", len(reported))
	}
	d := reported[0]
	if got := d.File().Text()[d.Pos():d.End()]; got != "r >= 0" {
		t.Errorf("reported at %q, want the postcondition r >= 0", got)
	}
	if d.Code() != EK4315.Code {
		t.Errorf("got code %d, want %d", d.Code(), EK4315.Code)
	}
	related := d.RelatedInformation()
	if len(related) != 1 || related[0].String() == "" || !strings.Contains(related[0].MessageText(), "main.vibe.dfy(3,10)") {
		t.Errorf("related information does not name main.vibe.dfy(3,10): %v", related)
	}
}

// reportedAt runs reportDafnyErrors for the one module of source, whose
// P.dfy holds dfy, and returns the source text each diagnostic is placed at.
func reportedAt(t *testing.T, source string, dfy string, output string) ([]string, []*ast.Diagnostic) {
	t.Helper()
	modules := lowerProofsOf(t, map[string]string{"main.vibe": source})
	directory := t.TempDir()
	if err := os.WriteFile(filepath.Join(directory, "main.vibe.dfy"), []byte(dfy), 0o644); err != nil {
		t.Fatal(err)
	}
	var texts []string
	var reported []*ast.Diagnostic
	reportDafnyErrors(directory, modules[0], lemmaScriptInfo{}, output, func(d *ast.Diagnostic) {
		reported = append(reported, d)
		texts = append(texts, d.File().Text()[d.Pos():d.End()])
	})
	return texts, reported
}

const totalSource = `export function total(n: number): number {
  proof {
    assume(0 <= n)
    ensures((r) => r >= 0)
  }
  return n
}`

const totalDafny = "method total(n: int) returns (res: int)\n  requires 0 <= n\n  ensures res >= 0\n{\n  res := n;\n}\n"

// Dafny 4 reports a failed postcondition at the return path and names the
// ensures line in a Related location line. The diagnostic lands on the
// postcondition, and carries both places.
func TestReportDafnyErrorsRelatedLocation(t *testing.T) {
	t.Parallel()
	output := "main.vibe.dfy(5,2): Error: a postcondition could not be proved on this return path\n" +
		"  |\n5 |   res := n;\n  |   ^^^\n\n" +
		"main.vibe.dfy(3,14): Related location: this is the postcondition that could not be proved\n" +
		"  |\n3 |   ensures res >= 0\n  |               ^^\n\n" +
		"Dafny program verifier finished with 0 verified, 1 error\n"
	texts, reported := reportedAt(t, totalSource, totalDafny, output)
	if len(texts) != 1 || texts[0] != "r >= 0" {
		t.Fatalf("reported at %q, want the postcondition r >= 0", texts)
	}
	related := reported[0].RelatedInformation()
	if len(related) != 2 || !strings.Contains(related[0].MessageText(), "main.vibe.dfy(5,2)") || !strings.Contains(related[1].MessageText(), "main.vibe.dfy(3,14): this is the postcondition that could not be proved") {
		t.Errorf("related information does not name both places: %v", related)
	}
}

// A failed precondition is reported at the call, in the caller; the related
// requires line is the callee's, so the diagnostic stays on the caller.
func TestReportDafnyErrorsPreconditionStaysAtCaller(t *testing.T) {
	t.Parallel()
	source := `function positive(n: number): number {
  proof { assume(n > 0) }
  return n
}
export function caller(n: number): number {
  proof { ensures((r) => r === n) }
  return positive(n)
}`
	dfy := "function positive(n: int): int\n  requires n > 0\n{\n  n\n}\n\nmethod caller(n: int) returns (res: int)\n  ensures res == n\n{\n  res := positive(n);\n}\n"
	output := "main.vibe.dfy(10,17): Error: function precondition could not be proved\n" +
		"main.vibe.dfy(2,13): Related location: this proposition could not be proved\n"
	texts, _ := reportedAt(t, source, dfy, output)
	if len(texts) != 1 || texts[0] != "caller" {
		t.Errorf("reported at %q, want the declaration name caller", texts)
	}
}

// An error whose line is past the end of P.dfy, or in another file, maps to
// the module's first root and does not index past the file.
func TestReportDafnyErrorsOutsideTheFile(t *testing.T) {
	t.Parallel()
	for _, output := range []string{
		"main.vibe.dfy(11,3): Error: out of range\n",
		"main.vibe.dfy(4000,1): Error: far out of range\n",
		// Line 3 of another file is not the ensures line of main.vibe.dfy.
		"/elsewhere/helper.dfy(3,10): Error: a postcondition could not be proved on this return path\n",
		// Nor is line 3 of a file of the same name in another directory.
		"/other/proofs/main.vibe.dfy(3,10): Error: a postcondition could not be proved on this return path\n",
	} {
		texts, _ := reportedAt(t, totalSource, totalDafny+"\n\n\n", output)
		if len(texts) != 1 || texts[0] != "total" {
			t.Errorf("%q: reported at %q, want the first root's name total", output, texts)
		}
	}
}

// A path Dafny prints names P.dfy when it is that file: its bare name, its
// path relative to the proof directory, where LemmaScript runs, or its
// absolute path. A file of the same name in another directory is another
// file.
func TestIsDafnyFileOf(t *testing.T) {
	t.Parallel()
	tests := []struct {
		source, file string
		want         bool
	}{
		{"main.vibe", "main.vibe.dfy", true},
		{"main.vibe", "./main.vibe.dfy", true},
		{"main.vibe", "/work/proofs/main.vibe.dfy", true},
		{"main.vibe", "/work/proofs/../proofs/main.vibe.dfy", true},
		{"main.vibe", "/other/proofs/main.vibe.dfy", false},
		{"main.vibe", "other/main.vibe.dfy", false},
		{"main.vibe", "helper.dfy", false},
		{"src/a.vibe", "src/a.vibe.dfy", true},
		{"src/a.vibe", "a.vibe.dfy", true},
		{"src/a.vibe", "/work/proofs/src/a.vibe.dfy", true},
		{"src/a.vibe", "/other/src/a.vibe.dfy", false},
		{"src/a.vibe", "lib/src/a.vibe.dfy", false},
	}
	for _, test := range tests {
		if got := isDafnyFileOf("/work/proofs", ProofModule{Source: test.source}, test.file); got != test.want {
			t.Errorf("%s, %s: got %v, want %v", test.source, test.file, got, test.want)
		}
	}
}
