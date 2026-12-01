package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestNativeTargetNeedsPreviewFlag checks that --target=native, which has no
// differential oracle, refuses to run without the explicit preview opt-in.
func TestNativeTargetNeedsPreviewFlag(t *testing.T) {
	opts, err := parseOptions([]string{"app.vibe", "--target=native"})
	if err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, opts)
	if err == nil || !strings.Contains(err.Error(), "--preview-native") {
		t.Fatalf("expected --target=native to require --preview-native, got %v", err)
	}
	opts, err = parseOptions([]string{"app.vibe", "--target=native", "--preview-native"})
	if err != nil || !opts.PreviewNative {
		t.Fatalf("--preview-native not parsed: %+v, %v", opts, err)
	}
}

// TestNativeTargetRunsBunChecks checks that a form the Bun backend cannot
// lower is a diagnostic on the native target too.
func TestNativeTargetRunsBunChecks(t *testing.T) {
	tmp := t.TempDir()
	entry := filepath.Join(tmp, "main.vibe")
	src := "effect function main(): void {\n  try Console.log(\"hi\")\n}\nrunPromise(main())\n"
	if err := os.WriteFile(entry, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(tmp, "main.aot.c")
	var stdout, stderr bytes.Buffer
	err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "native", PreviewNative: true, OutFile: out, EmitOnly: true, Threads: 1})
	if err == nil || !strings.Contains(stderr.String(), "AOT003") {
		t.Fatalf("expected an AOT003 diagnostic, got err=%v stderr=%s", err, stderr.String())
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatalf("expected no output file, stat err = %v", err)
	}
}
