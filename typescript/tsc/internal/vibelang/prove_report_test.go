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
	functions := map[string]ProofFunction{}
	for _, fn := range module.Functions {
		functions[fn.Name] = fn
	}
	text := func(clause dafnyClause) string {
		_, node := dafnyErrorSource(module, functions, clause)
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
