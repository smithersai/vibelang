package vibelang

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
)

// What vibelang prove reports (VIP-43, Appendix F "Output" and "Source
// locations"): rule 4315 for each Dafny error, and the summary.

// reportDafnyErrors reports rule 4315 for each Dafny error in output
// (Appendix F "Source locations"): at the conjunct, proof statement or
// assertion its clause came from, or else at the name of the declaration
// whose Dafny member holds its line, with the P.dfy location as related
// information. Dafny reports a failed postcondition at the return path and
// names the ensures line in a Related location line, so a related line of
// the same declaration gives the clause when the error's own line gives
// none. info gives each declaration's Dafny name.
func reportDafnyErrors(proofDirectory string, module ProofModule, info lemmaScriptInfo, output string, report func(*ast.Diagnostic)) {
	dfy, _ := os.ReadFile(filepath.Join(proofDirectory, filepath.FromSlash(module.Source)+".dfy"))
	lines := strings.Split(string(dfy), "\n")
	functions := dafnyMemberFunctions(module, info)
	// A theorem that is not proved names the procedures it knows nothing of.
	noted := func(at ProofDeclaration, text string) string {
		if at.Note != "" {
			return text + ". " + at.Note
		}
		return text
	}
	// locate maps a location Dafny printed; a location in another file, or
	// past the end of P.dfy, is in no member.
	locate := func(l dafnyLocation) (ProofDeclaration, *ast.Node, bool) {
		clause := dafnyClause{}
		if isDafnyFileOf(proofDirectory, module, l.file) {
			clause = dafnyClauseAt(lines, l.line)
		}
		return dafnyErrorSource(module, functions, clause)
	}
	errors := dafnyErrors(output)
	for _, e := range errors {
		at, node, _ := locate(e.dafnyLocation)
		for _, related := range e.related {
			if relatedAt, relatedNode, isClause := locate(related); isClause && relatedAt.Node == at.Node && node == at.Node.Name() {
				node = relatedNode
			}
		}
		d := proveDiagnostic(at.File, node, EK4315, at.Name, noted(at, e.message))
		for _, l := range append([]dafnyLocation{e.dafnyLocation}, e.related...) {
			text := "Dafny reports this at " + l.text + "."
			if l.message != "" {
				text = "Dafny relates this to " + l.text + ": " + l.message + "."
			}
			d.AddRelatedInfo(ast.NewExternalDiagnostic(nil, core.TextRange{}, diagnosticSource, diagnostics.CategoryMessage, 0, text))
		}
		report(d)
	}
	if len(errors) == 0 {
		at := module.Roots[0]
		report(proveDiagnostic(at.File, at.Node.Name(), EK4315, at.Name, noted(at, firstLine(output))))
	}
}

// dafnyLocation is a place Dafny printed: file(line,column). message is the
// text of a Related location line, and "" for an error's own place.
type dafnyLocation struct {
	file    string
	line    int
	text    string
	message string
}

// dafnyReportedError is one error of Dafny's output with the Related
// location lines that follow it.
type dafnyReportedError struct {
	dafnyLocation
	message string
	related []dafnyLocation
}

// dafnyRelated matches a line that follows a Dafny error and names a second
// place: P.dfy(L,C): Related location: M.
var dafnyRelated = regexp.MustCompile(`^(.*\.dfy)\((\d+),(\d+)\): Related location:? ?(.*)$`)

// dafnyErrors returns the errors in output, Dafny's output, in order.
func dafnyErrors(output string) []dafnyReportedError {
	var errors []dafnyReportedError
	place := func(m []string) dafnyLocation {
		n, _ := strconv.Atoi(m[2])
		return dafnyLocation{file: m[1], line: n, text: filepath.Base(filepath.FromSlash(m[1])) + "(" + m[2] + "," + m[3] + ")"}
	}
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if m := dafnyError.FindStringSubmatch(line); m != nil {
			errors = append(errors, dafnyReportedError{dafnyLocation: place(m), message: m[4]})
		} else if m := dafnyRelated.FindStringSubmatch(line); m != nil && len(errors) > 0 {
			l := place(m)
			l.message = strings.TrimSuffix(m[4], ".")
			last := &errors[len(errors)-1]
			last.related = append(last.related, l)
		}
	}
	return errors
}

// isDafnyFileOf reports whether file, a path Dafny printed, names module's
// P.dfy in proofDirectory; a line number in any other file says nothing
// about P.dfy's lines. LemmaScript runs in the proof directory, so a
// relative path is read from there. A bare file name is P.dfy's own when it
// is its base name, since the run verified one file; an absolute path is
// P.dfy's only when it is that path, and /other/proofs/main.vibe.dfy is not
// /work/proofs/main.vibe.dfy.
func isDafnyFileOf(proofDirectory string, module ProofModule, file string) bool {
	lowering := filepath.Join(proofDirectory, filepath.FromSlash(module.Source+".dfy"))
	file = filepath.FromSlash(file)
	if !strings.ContainsRune(file, filepath.Separator) {
		return file == filepath.Base(lowering)
	}
	if !filepath.IsAbs(file) {
		file = filepath.Join(proofDirectory, file)
	}
	return filepath.Clean(file) == filepath.Clean(lowering)
}

// dafnyMemberFunctions maps each Dafny member name that LemmaScript emits
// for a lowered function of module to that function: the member itself and
// its postcondition lemma, whose name the audit reads the same way
// (auditGeneratedDafny).
func dafnyMemberFunctions(module ProofModule, info lemmaScriptInfo) map[string]ProofFunction {
	functions := map[string]ProofFunction{}
	for _, fn := range module.Functions {
		name := info.dafnyName(fn.nameInLowering())
		functions[name] = fn
		if emitted := info.Dafny.EmittedNames[fn.nameInLowering()+"_ensures"]; emitted != "" {
			functions[emitted] = fn
		}
	}
	for _, fn := range module.Functions {
		if lemma := info.dafnyName(fn.nameInLowering()) + "_ensures"; functions[lemma].Node == nil {
			functions[lemma] = fn
		}
	}
	return functions
}

// dafnyErrorSource returns the declaration and the node a Dafny error at
// clause maps to, and whether the node is the source of the clause. A member
// that matches no lowered function, such as one of LemmaScript's helpers,
// maps to the module's first root.
func dafnyErrorSource(module ProofModule, functions map[string]ProofFunction, clause dafnyClause) (ProofDeclaration, *ast.Node, bool) {
	fn, ok := functions[clause.member]
	if !ok {
		return module.Roots[0], module.Roots[0].Node.Name(), false
	}
	// The n-th line of a kind maps to the n-th line the lowering wrote, when
	// the member holds as many as the lowering wrote.
	if sources := fn.Clauses[clause.word]; clause.word != "" && len(sources) == clause.count && clause.index < len(sources) {
		return fn.ProofDeclaration, sources[clause.index], true
	}
	return fn.ProofDeclaration, fn.Node.Name(), false
}

// dafnyClause is where a line of a Dafny file stands: the member that holds
// it and, when the line states a clause, the clause's word, its index among
// the member's lines of that word, and how many of them the member has.
type dafnyClause struct {
	member string
	word   string
	index  int
	count  int
}

// dafnyClauseWords are the words that start the clauses the lowering writes.
var dafnyClauseWords = map[string]bool{"requires": true, "ensures": true, "invariant": true, "decreases": true, "assert": true}

// dafnyClauseAt locates line n, 1-based, of lines. A line number outside
// lines is in no member.
func dafnyClauseAt(lines []string, n int) dafnyClause {
	if n < 1 || n > len(lines) {
		return dafnyClause{}
	}
	start := -1
	for i := n - 1; i >= 0; i-- {
		if dafnyMember.MatchString(lines[i]) {
			start = i
			break
		}
	}
	if start < 0 {
		return dafnyClause{}
	}
	clause := dafnyClause{member: dafnyMember.FindStringSubmatch(lines[start])[1]}
	firstWord := func(line string) string {
		word, _, _ := strings.Cut(strings.TrimSpace(line), " ")
		return word
	}
	if word := firstWord(lines[n-1]); dafnyClauseWords[word] {
		clause.word = word
	}
	for i := start; i < len(lines) && (i == start || !dafnyMember.MatchString(lines[i])); i++ {
		if clause.word != "" && firstWord(lines[i]) == clause.word {
			if i == n-1 {
				clause.index = clause.count
			}
			clause.count++
		}
	}
	return clause
}

// dafnyMember matches the first line of a Dafny member.
var dafnyMember = regexp.MustCompile(`^(?:(?:ghost|opaque|static)\s+)*(?:function|predicate|method|lemma)\s+(?:\{[^}]*\}\s*)*([A-Za-z_][A-Za-z0-9_]*)`)

// dafnyMemberAt returns the name of the member that holds line n, 1-based.
func dafnyMemberAt(lines []string, n int) string {
	for i := min(n, len(lines)) - 1; i >= 0; i-- {
		if m := dafnyMember.FindStringSubmatch(lines[i]); m != nil {
			return m[1]
		}
	}
	return ""
}

// printProofSummary prints one line per root and trusted function, the
// summary, the model and the credit, and returns the exit status.
func printProofSummary(sys tsc.System, configDirectory string, modules []ProofModule, proved map[*ast.Node]bool, lemmaScript string, dafny string) int {
	type row struct{ status, name, at string }
	var rows []row
	var trusted []string
	provedCount, failedCount := 0, 0
	for _, module := range modules {
		for _, root := range module.Roots {
			status := "failed"
			if proved[root.Node] {
				status = "proved"
				provedCount++
			} else {
				failedCount++
			}
			rows = append(rows, row{status, root.Name, relativeProofPath(root.File, configDirectory) + ":" + strconv.Itoa(root.Line)})
		}
	}
	seen := map[*ast.Node]bool{}
	for _, module := range modules {
		for _, t := range module.Trusted {
			if !seen[t.Node] {
				seen[t.Node] = true
				trusted = append(trusted, t.Name)
				rows = append(rows, row{"trusted", t.Name, relativeProofPath(t.File, configDirectory) + ":" + strconv.Itoa(t.Line)})
			}
		}
	}
	width := 0
	for _, r := range rows {
		width = max(width, len(r.name))
	}
	w := sys.Writer()
	for _, r := range rows {
		fmt.Fprintf(w, "%-8s%-*s%s\n", r.status, width+2, r.name, r.at)
	}
	summary := fmt.Sprintf("%d proved, %d not proved, %d trusted", provedCount, failedCount, len(trusted))
	if len(trusted) > 0 {
		summary += ": " + strings.Join(trusted, ", ")
	}
	fmt.Fprintln(w, summary+".")
	fmt.Fprintln(w, "Model: number is an unbounded integer: NaN, infinities, -0, fractions and the 2^53 limit are outside these proofs.")
	fmt.Fprintf(w, "Verified by LemmaScript %s (MIT, Midspiral, https://github.com/midspiral/LemmaScript) with Dafny %s.\n", lemmaScript, dafny)
	if failedCount > 0 {
		return 1
	}
	return 0
}
