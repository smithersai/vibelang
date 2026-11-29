package vibelangfuzz

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

func aotOracleForTest(t testing.TB) aotOracle {
	t.Helper()
	bun := os.Getenv("BUN_AOT_BIN")
	if bun == "" {
		bun = "bun"
	}
	bin, err := exec.LookPath(bun)
	if err != nil {
		if os.Getenv("BUN_AOT_BIN") != "" {
			t.Fatalf("BUN_AOT_BIN: %v", err)
		}
		t.Skipf("Bun is unavailable: %v", err)
	}
	bin, err = filepath.Abs(bin)
	if err != nil {
		t.Fatal(err)
	}
	root, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for dir := root; ; dir = filepath.Dir(dir) {
		modules := filepath.Join(dir, "experiments", "node_modules")
		pkg := filepath.Join(modules, "effect")
		if _, err := os.Stat(filepath.Join(pkg, "dist", "index.js")); err == nil {
			var manifest struct{ Version string }
			data, err := os.ReadFile(filepath.Join(pkg, "package.json"))
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(data, &manifest); err != nil {
				t.Fatal(err)
			}
			if manifest.Version != "4.1.6" {
				t.Fatalf("Effect baseline version = %q, want 4.1.6", manifest.Version)
			}
			return aotOracle{bun: bin, nodeModules: modules}
		}
		if filepath.Dir(dir) == dir {
			t.Skip("Effect 4 baseline unavailable at experiments/node_modules/effect/dist/index.js")
		}
	}
}

func aotCompareBinary(o aotOracle, dir string, want vibelangaot.DiffOracleResult) error {
	binary := filepath.Join(dir, "aot-oracle")
	_, err := aotCommand(dir, o.bun, "compile", "main.aot.ts", "--trim", "--outfile", binary,
		"--disallow-code-generation-from-strings=strict")
	if err != nil {
		return fmt.Errorf("bun compile: %w", err)
	}
	got, err := runAOTDiffJSON(dir, binary, "Bun AOT binary")
	if err != nil {
		return err
	}
	if err := CompareDiffOracleResults(want, got); err != nil {
		return fmt.Errorf("Bun AOT binary: %w", err)
	}
	return nil
}

func aotMatrixFailure(tag, fields string) string {
	return fmt.Sprintf(`{"_tag":"Failure","reasons":[{"_tag":"Fail","error":{"_tag":%q,"fields":%s}}]}`, tag, fields)
}

// TestAOTDifferentialMatrix checks generated pairs and their expected outcomes.
func TestAOTDifferentialMatrix(t *testing.T) {
	oracle := aotOracleForTest(t)
	var canary bool
	if os.Getenv("BUN_AOT_BIN") != "" {
		revision, err := aotCommand("", oracle.bun, "--revision")
		if err != nil {
			t.Fatal(err)
		}
		canary = strings.HasPrefix(string(revision), "1.4.6-canary")
	}
	finalizers := []string{"acquire:4", "acquire:5", "acquire:6", "body", "release:6", "release:5", "release:4"}
	tests := []struct {
		name    string
		seed    []byte
		value   any
		failure string
		trace   []string
	}{
		{name: "nested-catches", seed: []byte{0, 0, 4}, value: 18, trace: []string{"outer-recovery", "leaf:4"}},
		{name: "nested-success", seed: []byte{0, 1, 5}, value: 10, trace: []string{"leaf:5"}},
		{name: "merged-services", seed: []byte{1, 2, 5}, value: 32, trace: []string{"read:8"}},
		{name: "scoped-success", seed: []byte{2, 1, 4}, value: 15, trace: finalizers},
		{name: "scoped-failure", seed: []byte{2, 0, 4}, failure: aotMatrixFailure("Invalid", `{"code":5,"detail":"scope"}`), trace: finalizers},
		{name: "recursion-unwind", seed: []byte{3, 0, 3}, value: 9, trace: []string{"down:3", "down:2", "down:1", "down:0", "up:1", "up:2", "up:3"}},
		{name: "recursion-failure", seed: []byte{3, 2, 3}, failure: aotMatrixFailure("Missing", `{"id":1}`), trace: []string{"down:3", "down:2", "down:1"}},
		{name: "match-invalid", seed: []byte{4, 0, 5}, value: "bad:5", trace: []string{"dispatch:0"}},
		{name: "match-missing", seed: []byte{4, 1, 5}, value: "missing:6", trace: []string{"dispatch:1"}},
		{name: "match-denied", seed: []byte{4, 2, 5}, value: "role-5", trace: []string{"dispatch:2"}},
		{name: "match-success", seed: []byte{4, 3, 5}, value: "ok", trace: []string{"dispatch:3"}},
		{name: "sendable-parallel", seed: []byte{5, 1, 1}, value: []int{1090, 71909, 1158}, trace: []string{"parallel:start", "parallel:end"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pair := GenerateAOTDiffPair(tt.seed)
			err := oracle.run(pair, func(dir string, baseline vibelangaot.DiffOracleResult) error {
				var exit any = map[string]any{"_tag": "Success", "value": tt.value}
				if tt.failure != "" {
					exit = json.RawMessage(tt.failure)
				}
				want := vibelangaot.DiffOracleResult{Kind: "effect", Exit: exit, Called: []string{}, Events: tt.trace}
				if err := CompareDiffOracleResults(want, baseline); err != nil {
					return fmt.Errorf("Effect 4 baseline expectation: %w", err)
				}
				if canary && tt.name == "scoped-failure" {
					t.Run("compiled-binary", func(t *testing.T) {
						if err := aotCompareBinary(oracle, dir, baseline); err != nil {
							t.Fatal(err)
						}
					})
				}
				return nil
			})
			if err != nil {
				t.Fatalf("seed %x: %v\nVibeLang:%s", tt.seed, err, pair.VibeSource)
			}
		})
	}
}

// FuzzAOTDifferential compares Bun AOT execution with Effect 4 for bounded programs.
func FuzzAOTDifferential(f *testing.F) {
	oracle := aotOracleForTest(f)
	f.Add([]byte{})
	for scenario := range aotPairs {
		for mode, input := range []byte{4, 129, 255, 0} {
			f.Add([]byte{byte(scenario), byte(mode), input})
		}
	}
	f.Fuzz(func(t *testing.T, seed []byte) {
		pair := GenerateAOTDiffPair(seed)
		if err := oracle.run(pair, nil); err != nil {
			t.Fatalf("seed %x: %v\nVibeLang:%s\nEffect 4:\n%s", seed, err, pair.VibeSource, pair.Effect4Source)
		}
	})
}
