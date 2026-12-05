package namescan

import (
	"os"
	"path/filepath"
	"testing"
)

// TestMatchedNamesFindsEveryPattern checks each matching pattern the scan
// recognizes, and that dotted names and test files are skipped.
func TestMatchedNamesFindsEveryPattern(t *testing.T) {
	dir := t.TempDir()
	src := `package x
func f(name, q string) bool {
	return pkg.IsNamedCall(nil, "sync") || name == "succeed" || q == "Number" || q == "console.log"
}
func isEffectBuiltinName(n string) bool {
	switch n {
	case "race", "any":
		return true
	}
	return false
}
`
	if err := os.WriteFile(filepath.Join(dir, "x.go"), []byte(src), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "x_test.go"), []byte("package x\nvar _ = name == \"skipped\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := MatchedNames(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"sync", "succeed", "Number", "race", "any"} {
		if got[want] == "" {
			t.Errorf("missing %q in %v", want, got)
		}
	}
	if len(got) != 5 {
		t.Errorf("got %d names, want 5: %v", len(got), got)
	}
}
