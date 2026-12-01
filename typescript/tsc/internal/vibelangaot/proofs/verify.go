// Package proofs holds the machine-checked proofs of the four theorems frozen
// in vibelangaot/spec/proof-obligations.md, and the code that checks them.
//
// Each theorem has three independent artifacts:
//
//   - an SMT-LIB2 script (*.smt2) that Z3 decides: one satisfiable sanity
//     check of the transition model, then for every obligation a satisfiable
//     premise check and an unsatisfiable negated-goal check;
//   - a Dafny module (*.dfy) stating the same obligations as lemmas, validated
//     structurally here and verified by `dafny verify` when Dafny is installed;
//   - an exhaustive finite-state exploration (model_*_test.go), which runs
//     the transcribed runtime operations and refutes seeded bugs.
//
// The package deliberately imports nothing from vibelangaot. The ABI constants
// it needs are restated in abi.go and compared against the spec by hand.
package proofs

import (
	"bytes"
	"context"
	"embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strings"
	"time"
)

//go:embed *.smt2 *.dfy
var proofFiles embed.FS

// HomebrewZ3 is the Z3 location tried before PATH.
const HomebrewZ3 = "/opt/homebrew/bin/z3"

// SolverTimeout bounds one Z3 or Dafny invocation.
const SolverTimeout = 120 * time.Second

// ErrZ3NotFound reports that no Z3 binary is available.
var ErrZ3NotFound = errors.New("z3 not found at " + HomebrewZ3 + " or in PATH")

// ErrDafnyNotFound reports that no Dafny binary is available.
var ErrDafnyNotFound = errors.New("dafny not found in PATH")

// Theorem describes one theorem of spec/proof-obligations.md and the
// artifacts that prove it.
type Theorem struct {
	// Number is the theorem number in the spec, 1 through 4.
	Number int
	// Title is the theorem title in the spec.
	Title string
	// SMTFile is the embedded SMT-LIB2 script.
	SMTFile string
	// DafnyFile is the embedded Dafny module.
	DafnyFile string
	// DafnyModule is the module name the Dafny file must declare.
	DafnyModule string
	// Obligations lists the spec obligation labels, such as "1A". Every label
	// needs at least one proved SMT obligation whose id starts with it.
	Obligations []string
	// DafnyLemmas lists the lemmas and methods the Dafny file must declare.
	DafnyLemmas []string
}

// Theorems returns the four theorems in spec order.
func Theorems() []Theorem {
	return []Theorem{
		{
			Number: 1, Title: "Error-Slot Isolation & Non-Clobbering",
			SMTFile: "error_slot.smt2", DafnyFile: "error_slot.dfy", DafnyModule: "ErrorSlot",
			Obligations: []string{"1A", "1B"},
			DafnyLemmas: []string{
				"SecondFailKeepsFirstPrimary", "DieOutranksFail", "UnboxedAndBoxedAgree",
				"NestedCatchPreservesOuter", "RestoreIsolatesAnyInnerRun",
				"TwoLevelNestingRestoresBoth", "InnerRecoveryLeavesNoResidue",
				"MergeBothFail", "MergeFailThenDie", "MergeDieThenFail",
				"MergeIsCompleteAndChronological", "MergePrimaryFollowsClassRule",
				"CleanFinalizerKeepsBodyFailure", "FinalizerFailureSurfaces",
				"RestoreReloadsPayloadRegister",
			},
		},
		{
			Number: 2, Title: "LIFO Scope Unwinding & Uninterruptible Mask Restoration",
			SMTFile: "scope_mask.smt2", DafnyFile: "scope_mask.dfy", DafnyModule: "ScopeMask",
			Obligations: []string{"2A", "2B", "2C"},
			DafnyLemmas: []string{
				"CloseTo", "SettlementPrecedesNextInvoke", "RestoreMaskIsAbsolute",
				"RestoreMaskEqualsExitWhenBalanced", "MaskedInterruptIsDeferred",
				"PendingInterruptIsNeverLost", "DeliveryWhenMaskReachesZero",
				"NoDeliveryUnderOuterMask",
			},
		},
		{
			Number: 3, Title: "Sendability & Multi-Core Worker Isolation",
			SMTFile: "sendability.smt2", DafnyFile: "sendability.dfy", DafnyModule: "Sendability",
			Obligations: []string{"3A", "3B"},
			DafnyLemmas: []string{
				"AcceptedReferencesAreSendable", "NoSharedMutableHeapReference",
				"MutableCaptureIsRejected", "OutputSlicesAreDisjoint",
				"OutputSlicesMissHeader", "Int32CursorClaimsAreUnique",
				"NextGenFlipsParity", "FenceIsInductive",
				"CancelFlagIsMonotone", "CancelFlagStaysSet",
				"EveryPollingWorkerObservesCancel",
			},
		},
		{
			Number: 4, Title: "Bounded Native Stack Trampoline Safety",
			SMTFile: "trampoline_bound.smt2", DafnyFile: "trampoline_bound.dfy", DafnyModule: "TrampolineBound",
			Obligations: []string{"4A", "4B"},
			DafnyLemmas: []string{
				"StackDepthIsBounded", "DirectRecursionIsUnbounded",
				"LimitSuspendsAndResetsDepth", "DeepFramesLiveOnTheHeap",
				"TrampolineEqualsDirect", "EveryFinallyRunsOnce",
				"ThrowUnwindsEveryFrame", "TrampolineIsSafe",
			},
		},
	}
}

// Source returns the text of one embedded proof file.
func Source(name string) (string, error) {
	data, err := proofFiles.ReadFile(name)
	if err != nil {
		return "", fmt.Errorf("embedded proof file %s: %w", name, err)
	}
	return string(data), nil
}

// EmbeddedFiles returns the sorted names of every embedded proof file.
func EmbeddedFiles() ([]string, error) {
	entries, err := proofFiles.ReadDir(".")
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	return names, nil
}

// FindZ3 returns the Z3 binary: the Homebrew path when it exists, otherwise
// the first z3 in PATH.
func FindZ3() (string, error) {
	if info, err := os.Stat(HomebrewZ3); err == nil && !info.IsDir() {
		return HomebrewZ3, nil
	}
	if path, err := exec.LookPath("z3"); err == nil {
		return path, nil
	}
	return "", ErrZ3NotFound
}

// SMTReport is the outcome of running one SMT-LIB2 script through Z3.
type SMTReport struct {
	// File is the script name.
	File string
	// Stdout is Z3's exact standard output.
	Stdout string
	// Checks holds every announced check with the verdict Z3 returned.
	Checks []Check
	// SanitySat counts sanity checks that returned sat.
	SanitySat int
	// PremiseSat counts premise checks that returned sat.
	PremiseSat int
	// ObligationUnsat counts obligations whose negation returned unsat.
	ObligationUnsat int
}

// RunSMT validates the structure of one script, runs it through Z3, and
// matches Z3's stdout line by line against the announced expectations. It
// returns an error on any structural defect, solver error, timeout, `unknown`
// verdict, or verdict that differs from the announcement.
func RunSMT(ctx context.Context, z3Path, name, script string) (SMTReport, error) {
	report := SMTReport{File: name}
	checks, err := ParseScript(script)
	if err != nil {
		return report, fmt.Errorf("%s: %w", name, err)
	}
	ctx, cancel := context.WithTimeout(ctx, SolverTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, z3Path, "-smt2", "-in", fmt.Sprintf("-T:%d", int(SolverTimeout.Seconds())))
	cmd.Stdin = strings.NewReader(script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	report.Stdout = stdout.String()
	report.Checks, err = MatchOutput(checks, report.Stdout)
	if err != nil {
		return report, fmt.Errorf("%s: %w", name, err)
	}
	if runErr != nil {
		return report, fmt.Errorf("%s: z3 failed: %w (stderr: %s)", name, runErr, strings.TrimSpace(stderr.String()))
	}
	for _, c := range report.Checks {
		switch c.Kind {
		case KindSanity:
			report.SanitySat++
		case KindPremise:
			report.PremiseSat++
		case KindObligation:
			report.ObligationUnsat++
		}
	}
	return report, nil
}

// VerifyTheoremSMT runs the theorem's embedded script and additionally checks
// that every spec obligation label is covered by a proved obligation.
func VerifyTheoremSMT(ctx context.Context, z3Path string, th Theorem) (SMTReport, error) {
	script, err := Source(th.SMTFile)
	if err != nil {
		return SMTReport{File: th.SMTFile}, err
	}
	report, err := RunSMT(ctx, z3Path, th.SMTFile, script)
	if err != nil {
		return report, err
	}
	if err := CoversObligations(report.Checks, th.Obligations); err != nil {
		return report, fmt.Errorf("%s: %w", th.SMTFile, err)
	}
	return report, nil
}

// VerifyAllSMT runs every theorem's script and returns one report per
// theorem. It stops at the first failure.
func VerifyAllSMT(ctx context.Context, z3Path string) ([]SMTReport, error) {
	var reports []SMTReport
	for _, th := range Theorems() {
		report, err := VerifyTheoremSMT(ctx, z3Path, th)
		reports = append(reports, report)
		if err != nil {
			return reports, fmt.Errorf("theorem %d: %w", th.Number, err)
		}
	}
	return reports, nil
}

// CoversObligations reports an error when a spec obligation label has no
// obligation check whose id starts with "<label>.".
func CoversObligations(checks []Check, labels []string) error {
	for _, label := range labels {
		found := false
		for _, c := range checks {
			if c.Kind == KindObligation && strings.HasPrefix(c.ID, label+".") {
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("spec obligation %s has no proved SMT obligation", label)
		}
	}
	return nil
}
