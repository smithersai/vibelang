package proofs

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// requireSolversEnv makes a missing Z3 a failure instead of a skip.
const requireSolversEnv = "VIBELANG_AOT_REQUIRE_Z3"

// requireDafnyEnv makes a missing Dafny a failure instead of a skip.
const requireDafnyEnv = "VIBELANG_AOT_REQUIRE_DAFNY"

func z3OrSkip(t *testing.T) string {
	t.Helper()
	path, err := FindZ3()
	if err != nil {
		if os.Getenv(requireSolversEnv) != "" {
			t.Fatalf("%v (required by %s)", err, requireSolversEnv)
		}
		t.Skipf("SMT PROOFS NOT CHECKED: %v", err)
	}
	return path
}

func TestEmbeddedProofFiles(t *testing.T) {
	names, err := EmbeddedFiles()
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"error_slot.dfy", "error_slot.smt2", "scope_mask.dfy", "scope_mask.smt2",
		"sendability.dfy", "sendability.smt2", "trampoline_bound.dfy", "trampoline_bound.smt2",
	}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("embedded files %v, want %v", names, want)
	}
	if len(Theorems()) != 4 {
		t.Fatalf("%d theorems, want 4", len(Theorems()))
	}
}

// TestSMTScriptsAreWellFormed needs no solver: it checks the proof structure.
func TestSMTScriptsAreWellFormed(t *testing.T) {
	for _, th := range Theorems() {
		script, err := Source(th.SMTFile)
		if err != nil {
			t.Fatal(err)
		}
		checks, err := ParseScript(script)
		if err != nil {
			t.Fatalf("%s: %v", th.SMTFile, err)
		}
		if checks[0].Kind != KindSanity {
			t.Fatalf("%s: first check is %s", th.SMTFile, checks[0].Kind)
		}
		if err := CoversObligations(checks, th.Obligations); err != nil {
			t.Fatalf("%s: %v", th.SMTFile, err)
		}
		got := 0
		for _, line := range strings.Split(script, "\n") {
			if stripSMTComment(line) == "(check-sat)" {
				got++
			}
		}
		if got != len(checks) {
			t.Fatalf("%s: %d (check-sat) commands but %d announced checks", th.SMTFile, got, len(checks))
		}
	}
}

// TestZ3ProvesAllObligations is the machine check of Theorems 1-4.
func TestZ3ProvesAllObligations(t *testing.T) {
	z3 := z3OrSkip(t)
	sanity, premises, obligations := 0, 0, 0
	for _, th := range Theorems() {
		report, err := VerifyTheoremSMT(context.Background(), z3, th)
		if err != nil {
			t.Fatalf("theorem %d: %v\nz3 stdout:\n%s", th.Number, err, report.Stdout)
		}
		for _, c := range report.Checks {
			t.Logf("theorem %d  %-10s %-58s z3=%s", th.Number, c.Kind, c.ID, c.Got)
		}
		t.Logf("theorem %d (%s) %s: sanity sat=%d, premise sat=%d, obligation unsat=%d",
			th.Number, th.Title, th.SMTFile, report.SanitySat, report.PremiseSat, report.ObligationUnsat)
		if report.SanitySat != 1 || report.ObligationUnsat == 0 || report.PremiseSat != report.ObligationUnsat {
			t.Fatalf("theorem %d: unexpected proof shape %+v", th.Number, report)
		}
		sanity += report.SanitySat
		premises += report.PremiseSat
		obligations += report.ObligationUnsat
	}
	t.Logf("TOTAL via %s: %d sanity sat, %d premise sat, %d obligation unsat, 0 failures", z3, sanity, premises, obligations)
	if sanity != 4 {
		t.Fatalf("%d sanity checks, want 4", sanity)
	}
}

const scriptHead = "(declare-const x Int)\n(push)\n(echo \"@check sanity s sat\")\n(assert (> x 0))\n(check-sat)\n(pop)\n"

// TestVerifierRejectsBadScripts checks the checker: structural defects fail
// without a solver, and wrong verdicts fail with one.
func TestVerifierRejectsBadScripts(t *testing.T) {
	structural := map[string]string{
		"no announcement":      "(push)\n(check-sat)\n(pop)\n",
		"obligation first":     "(push)\n(echo \"@check obligation a unsat\")\n(assert false)\n(check-sat)\n(pop)\n",
		"no obligation":        scriptHead,
		"obligation w/o goal":  scriptHead + "(push)\n(assert (> x 1))\n(echo \"@check premise a sat\")\n(check-sat)\n(echo \"@check obligation a unsat\")\n(check-sat)\n(pop)\n",
		"obligation w/o prem":  scriptHead + "(push)\n(assert false)\n(echo \"@check obligation a unsat\")\n(check-sat)\n(pop)\n",
		"sanity expects unsat": "(push)\n(echo \"@check sanity s unsat\")\n(check-sat)\n(pop)\n",
		"unbalanced push":      scriptHead + "(push)\n",
		"check outside push":   "(echo \"@check sanity s sat\")\n(check-sat)\n",
		"stray echo":           scriptHead + "(echo \"unsat\")\n",
	}
	for name, script := range structural {
		if _, err := ParseScript(script); err == nil {
			t.Errorf("%s: ParseScript accepted a defective script", name)
		}
	}
	good := scriptHead + "(push)\n(assert (> x 1))\n(echo \"@check premise a sat\")\n(check-sat)\n(assert (not (> x 0)))\n(echo \"@check obligation a unsat\")\n(check-sat)\n(pop)\n"
	checks, err := ParseScript(good)
	if err != nil || len(checks) != 3 {
		t.Fatalf("good script rejected: %v (%d checks)", err, len(checks))
	}
	for name, stdout := range map[string]string{
		"unknown verdict": "@check sanity s sat\nsat\n@check premise a sat\nsat\n@check obligation a unsat\nunknown\n",
		"sat obligation":  "@check sanity s sat\nsat\n@check premise a sat\nsat\n@check obligation a unsat\nsat\n",
		"truncated":       "@check sanity s sat\nsat\n",
		"extra line":      "@check sanity s sat\nsat\n@check premise a sat\nsat\n@check obligation a unsat\nunsat\n(error \"x\")\n",
		"solver error":    "@check sanity s sat\n(error \"line 3: unknown constant\")\n",
	} {
		if _, err := MatchOutput(checks, stdout); err == nil {
			t.Errorf("%s: MatchOutput accepted bad solver output", name)
		}
	}
	z3 := z3OrSkip(t)
	if _, err := RunSMT(context.Background(), z3, "good", good); err != nil {
		t.Fatalf("good script failed: %v", err)
	}
	falseClaim := strings.Replace(good, "(assert (not (> x 0)))", "(assert (not (> x 5)))", 1)
	if _, err := RunSMT(context.Background(), z3, "false-claim", falseClaim); err == nil {
		t.Fatal("a false obligation was reported as proved")
	}
	vacuous := strings.Replace(good, "(assert (> x 1))", "(assert (< x 0))\n(assert (> x 1))", 1)
	if _, err := RunSMT(context.Background(), z3, "vacuous", vacuous); err == nil {
		t.Fatal("an obligation with contradictory premises was reported as proved")
	}
}

func TestDafnyFilesAreStructurallyValid(t *testing.T) {
	for _, th := range Theorems() {
		source, err := Source(th.DafnyFile)
		if err != nil {
			t.Fatal(err)
		}
		report, err := ValidateDafny(th, source)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("theorem %d %s: module %s, %d lemmas/methods, %d ensures clauses",
			th.Number, th.DafnyFile, th.DafnyModule, report.Lemmas, report.Ensures)
		if report.Lemmas < len(th.DafnyLemmas) || report.Ensures < report.Lemmas {
			t.Fatalf("%s: thin proof file %+v", th.DafnyFile, report)
		}
	}
}

func TestDafnyValidatorRejectsBypasses(t *testing.T) {
	th := Theorems()[3]
	source, err := Source(th.DafnyFile)
	if err != nil {
		t.Fatal(err)
	}
	bad := map[string]string{
		"assume":         strings.Replace(source, "StackDepthIsBounded(n - 1, 0, true);", "assume false;", 1),
		"missing lemma":  strings.Replace(source, "lemma TrampolineIsSafe", "lemma Renamed", 1),
		"no ensures":     strings.Replace(source, "    ensures DirectPeak(n) == n + 1\n", "", 1),
		"wrong module":   strings.Replace(source, "module TrampolineBound", "module Other", 1),
		"unbalanced":     source + "}\n",
		"verify false":   strings.Replace(source, "lemma TrampolineIsSafe", "lemma {:verify false} TrampolineIsSafe", 1),
		"axiom modifier": strings.Replace(source, "lemma TrampolineIsSafe", "lemma {:axiom} TrampolineIsSafe", 1),
	}
	for name, src := range bad {
		if src == source {
			t.Fatalf("%s: mutation did not apply", name)
		}
		if _, err := ValidateDafny(th, src); err == nil {
			t.Errorf("%s: ValidateDafny accepted a defective file", name)
		}
	}
}

// TestDafnyVerifies runs `dafny verify` on every file when Dafny is installed.
// The landing tier sets VIBELANG_AOT_REQUIRE_DAFNY so a missing Dafny fails.
func TestDafnyVerifies(t *testing.T) {
	dafny, err := FindDafny()
	if errors.Is(err, ErrDafnyNotFound) {
		if os.Getenv(requireDafnyEnv) != "" {
			t.Fatalf("%v (required by %s)", err, requireDafnyEnv)
		}
		t.Skipf("DAFNY PROOFS NOT MACHINE-CHECKED: %v (structural validation only)", err)
	}
	for _, th := range Theorems() {
		out, err := RunDafny(context.Background(), dafny, th)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s: %s", th.DafnyFile, strings.TrimSpace(out))
	}
}

// TestABIConstantsMatchContracts reads ../contracts.go as text, so the proofs
// stay decoupled from the vibelangaot package yet fail when the ABI drifts.
func TestABIConstantsMatchContracts(t *testing.T) {
	data, err := os.ReadFile("../contracts.go")
	if err != nil {
		t.Skipf("contracts.go not readable: %v", err)
	}
	want := map[string]int{
		"MaxSyncRecursionDepth": MaxSyncDepth,
		"SABWordGeneration":     SABWordGeneration,
		"SABWordNextTask":       SABWordNextTask,
		"SABWordCancelFlag":     SABWordCancelFlag,
		"SABHeaderBytes":        SABHeaderBytes,
	}
	for name, value := range want {
		m := regexp.MustCompile(`(?m)^\s*(?:const\s+)?` + name + `\s*=\s*(\d+)`).FindSubmatch(data)
		if m == nil {
			t.Fatalf("contracts.go no longer defines %s", name)
		}
		if got, _ := strconv.Atoi(string(m[1])); got != value {
			t.Fatalf("%s is %d in contracts.go but %d in the proofs", name, got, value)
		}
	}
	for file, needle := range map[string]string{
		"trampoline_bound.smt2": "(define-const MAX_SYNC_DEPTH Int " + strconv.Itoa(MaxSyncDepth) + ")",
		"trampoline_bound.dfy":  "const MaxSyncDepth: nat := " + strconv.Itoa(MaxSyncDepth),
		"sendability.smt2":      "(define-const SAB_CANCEL Int " + strconv.Itoa(SABWordCancelFlag) + ")",
		"sendability.dfy":       "const HeaderBytes: nat := " + strconv.Itoa(SABHeaderBytes),
	} {
		src, err := Source(file)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(src, needle) {
			t.Fatalf("%s does not contain %q", file, needle)
		}
	}
}
