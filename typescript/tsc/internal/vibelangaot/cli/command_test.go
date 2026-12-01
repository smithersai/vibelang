package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseOptionsAndEmitOnly(t *testing.T) {
	opts, err := parseOptions([]string{"app.vibe", "--target=native", "--threads", "4", "--emit-only", "--report", "-o", "out.c"})
	if err != nil {
		t.Fatalf("parseOptions: %v", err)
	}
	if opts.EntryFile != "app.vibe" || opts.Target != "native" || opts.Threads != 4 || !opts.EmitOnly || !opts.ShowReport || opts.OutFile != "out.c" {
		t.Fatalf("unexpected parsed options: %+v", opts)
	}

	tmp := t.TempDir()
	entry := filepath.Join(tmp, "hello.vibe")
	src := `error Empty { msg: string }
service Greeter { prefix(): string }
const Live = Layer.succeed(Greeter, { prefix: () => succeed("Hi") })
effect function greet(n: string): string!Empty!Greeter {
  if (n === "") throw new Empty({ msg: "empty" })
  const g = try Greeter
  return (try g.prefix()) + " " + n
}
`
	if err := os.WriteFile(entry, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	outTS := filepath.Join(tmp, "hello.aot.ts")
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, Options{
		EntryFile:  entry,
		Target:     "bun",
		OutFile:    outTS,
		EmitOnly:   true,
		Threads:    4,
		ShowReport: true,
	})
	if err != nil {
		t.Fatalf("runAOT(bun): %v", err)
	}
	if !strings.Contains(stdout.String(), "monomorphic services:1") {
		t.Errorf("report missing monomorphic service count:\n%s", stdout.String())
	}
	raw, err := os.ReadFile(outTS)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `from "effect"`) || !strings.Contains(string(raw), "class $SvcImpl_Greeter") {
		t.Errorf("unexpected Bun AOT output:\n%s", string(raw))
	}
}
