package vibelangaot_test

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// corpusEmittedPin lists every corpus case that AOT emits and type-checks
// today. A case that leaves the list, by becoming a diagnostic or a module
// graph AOT rejects, fails the corpus gate, so static coverage cannot erode
// while the runnable subset stays green.
const corpusEmittedPin = "testdata/aot-corpus-emitted.txt"

// corpusPinUpdateEnv rewrites corpusEmittedPin from the current run.
const corpusPinUpdateEnv = "VIBELANG_AOT_UPDATE_CORPUS_PIN"

// assertEmittedPin compares the cases that emitted in this run with the pin.
// Newly emitted cases are reported too, so the pin is extended on purpose.
func assertEmittedPin(t *testing.T, emitted []string) {
	t.Helper()
	slices.Sort(emitted)
	if os.Getenv(corpusPinUpdateEnv) != "" {
		if err := os.MkdirAll(filepath.Dir(corpusEmittedPin), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(corpusEmittedPin, []byte(strings.Join(emitted, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	raw, err := os.ReadFile(corpusEmittedPin)
	if err != nil {
		t.Fatalf("read %s: %v (run with %s=1 to create it)", corpusEmittedPin, err, corpusPinUpdateEnv)
	}
	for _, msg := range emittedPinErrors(strings.Fields(string(raw)), emitted) {
		t.Error(msg)
	}
}

// emittedPinErrors explains how emitted differs from pinned: pinned cases
// that no longer emit, and emitting cases nobody pinned.
func emittedPinErrors(pinned, emitted []string) []string {
	var out []string
	if lost := setDifference(pinned, emitted); len(lost) > 0 {
		out = append(out, fmt.Sprintf("%d pinned corpus case(s) no longer emit: %s", len(lost), strings.Join(lost, ", ")))
	}
	if gained := setDifference(emitted, pinned); len(gained) > 0 {
		out = append(out, fmt.Sprintf("%d corpus case(s) now emit but are not pinned; rerun with %s=1 to pin them: %s", len(gained), corpusPinUpdateEnv, strings.Join(gained, ", ")))
	}
	return out
}

// setDifference returns the elements of a missing from b.
func setDifference(a, b []string) []string {
	in := make(map[string]bool, len(b))
	for _, s := range b {
		in[s] = true
	}
	var out []string
	for _, s := range a {
		if !in[s] {
			out = append(out, s)
		}
	}
	return out
}

// TestEmittedPinReportsLostCases checks the pin comparison itself: losing
// one pinned case fails the gate even though the run still emits as many
// cases as before, and an exact match passes.
func TestEmittedPinReportsLostCases(t *testing.T) {
	pinned := []string{"a", "b", "c"}
	if errs := emittedPinErrors(pinned, []string{"a", "c", "d"}); len(errs) != 2 || !strings.Contains(errs[0], "no longer emit: b") {
		t.Fatalf("emittedPinErrors = %q, want a lost b and an unpinned d", errs)
	}
	if errs := emittedPinErrors(pinned, []string{"c", "a", "b"}); len(errs) != 0 {
		t.Fatalf("emittedPinErrors = %q, want none", errs)
	}
}
