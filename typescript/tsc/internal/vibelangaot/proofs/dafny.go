package proofs

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// forbiddenDafny lists constructs that would let a Dafny file "prove" a
// lemma without proving it.
var forbiddenDafny = []string{"assume", "{:axiom}", "{:verify false}", "{:extern}", "expect "}

var (
	dafnyDecl     = regexp.MustCompile(`(?m)^\s*(lemma|method)\s+([A-Za-z_][A-Za-z0-9_]*)`)
	dafnyBodyOpen = regexp.MustCompile(`(?m)^\s*\{\s*$`)
)

// DafnyReport summarises the structural validation of one Dafny file.
type DafnyReport struct {
	// File is the Dafny file name.
	File string
	// Lemmas counts lemma and method declarations.
	Lemmas int
	// Ensures counts ensures clauses across the file.
	Ensures int
}

// ValidateDafny checks a Dafny proof file structurally. It does not replace
// `dafny verify`; it guarantees the file declares the expected module and
// lemmas, that every lemma states at least one ensures clause before its
// body, that delimiters balance, and that no proof-bypassing construct
// (assume, axiom, verify false) appears.
func ValidateDafny(th Theorem, source string) (DafnyReport, error) {
	report := DafnyReport{File: th.DafnyFile}
	code := stripDafnyComments(source)
	if !regexp.MustCompile(`(?m)^module\s+` + regexp.QuoteMeta(th.DafnyModule) + `\s*\{`).MatchString(code) {
		return report, fmt.Errorf("%s: module %s not declared", th.DafnyFile, th.DafnyModule)
	}
	for _, bad := range forbiddenDafny {
		if strings.Contains(code, bad) {
			return report, fmt.Errorf("%s: forbidden construct %q", th.DafnyFile, bad)
		}
	}
	if err := balanced(code); err != nil {
		return report, fmt.Errorf("%s: %w", th.DafnyFile, err)
	}
	declared := map[string]bool{}
	for _, m := range dafnyDecl.FindAllStringSubmatchIndex(code, -1) {
		name := code[m[4]:m[5]]
		declared[name] = true
		report.Lemmas++
		body := dafnyBodyOpen.FindStringIndex(code[m[1]:])
		if body == nil {
			return report, fmt.Errorf("%s: %s has no body", th.DafnyFile, name)
		}
		header := code[m[1] : m[1]+body[0]]
		if !strings.Contains(header, "ensures") {
			return report, fmt.Errorf("%s: %s states no ensures clause", th.DafnyFile, name)
		}
	}
	for _, want := range th.DafnyLemmas {
		if !declared[want] {
			return report, fmt.Errorf("%s: required lemma %s missing", th.DafnyFile, want)
		}
	}
	report.Ensures = strings.Count(code, "ensures")
	return report, nil
}

func stripDafnyComments(source string) string {
	var b strings.Builder
	for _, line := range strings.Split(source, "\n") {
		if i := strings.Index(line, "//"); i >= 0 {
			line = line[:i]
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

func balanced(code string) error {
	closers := map[rune]rune{')': '(', ']': '[', '}': '{'}
	var stack []rune
	for _, r := range code {
		switch r {
		case '(', '[', '{':
			stack = append(stack, r)
		case ')', ']', '}':
			if len(stack) == 0 || stack[len(stack)-1] != closers[r] {
				return fmt.Errorf("unbalanced %q", r)
			}
			stack = stack[:len(stack)-1]
		}
	}
	if len(stack) != 0 {
		return fmt.Errorf("unclosed %q", stack[len(stack)-1])
	}
	return nil
}

// FindDafny returns the dafny binary in PATH.
func FindDafny() (string, error) {
	path, err := exec.LookPath("dafny")
	if err != nil {
		return "", ErrDafnyNotFound
	}
	return path, nil
}

// RunDafny writes the theorem's embedded Dafny file to a temporary directory
// and runs `dafny verify` on it. It returns Dafny's combined output.
func RunDafny(ctx context.Context, dafnyPath string, th Theorem) (string, error) {
	source, err := Source(th.DafnyFile)
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "vibelang-aot-proofs-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, th.DafnyFile)
	if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, SolverTimeout)
	defer cancel()
	var out bytes.Buffer
	cmd := exec.CommandContext(ctx, dafnyPath, "verify", path)
	cmd.Stdout = &out
	cmd.Stderr = &out
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("%s: dafny verify failed: %w\n%s", th.DafnyFile, err, out.String())
	}
	if !strings.Contains(out.String(), " 0 errors") {
		return out.String(), fmt.Errorf("%s: dafny did not report 0 errors:\n%s", th.DafnyFile, out.String())
	}
	return out.String(), nil
}
