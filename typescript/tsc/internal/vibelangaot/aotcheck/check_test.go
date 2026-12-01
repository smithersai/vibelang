package aotcheck

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit"
)

// check analyzes and emits files, then runs both AOT checks.
func check(t *testing.T, files map[string]string, entry string) []Diagnostic {
	t.Helper()
	prog, err := vibelangaot.AnalyzeFiles(files, entry, vibelangaot.AnalyzeOptions{})
	if err != nil {
		t.Fatalf("AnalyzeFiles: %v", err)
	}
	if diags := CheckSources(prog); len(diags) > 0 {
		return diags
	}
	out := bunemit.Emit(prog, bunemit.Options{Threads: 2, WorkerBaseName: "main.aot.worker.ts"})
	return CheckGenerated(prog, out.MainTS, out.WorkerTS)
}

func checkCase(t *testing.T, name string) []Diagnostic {
	t.Helper()
	entry, err := filepath.Abs(filepath.Join("../../../../vibelang/cases", name, "main.vibe"))
	if err != nil {
		t.Fatal(err)
	}
	prog, err := vibelangaot.LoadAndAnalyze(entry, vibelangaot.AnalyzeOptions{})
	if err != nil {
		t.Fatalf("LoadAndAnalyze(%s): %v", name, err)
	}
	if diags := CheckSources(prog); len(diags) > 0 {
		return diags
	}
	out := bunemit.Emit(prog, bunemit.Options{Threads: 2, WorkerBaseName: "main.aot.worker.ts"})
	return CheckGenerated(prog, out.MainTS, out.WorkerTS)
}

func wantCode(t *testing.T, diags []Diagnostic, code, fragment string) {
	t.Helper()
	for _, d := range diags {
		if d.Code == code && strings.Contains(d.String(), fragment) {
			return
		}
	}
	t.Fatalf("want a %s diagnostic mentioning %q, got %v", code, fragment, diags)
}

func TestSupportedProgramHasNoDiagnostics(t *testing.T) {
	src := `error Empty { msg: string }
service Greeter { prefix(): string }
const Live = Layer.succeed(Greeter, { prefix: () => succeed("Hi") })
effect function greet(n: string): string!Empty!Greeter {
  if (n === "") throw new Empty({ msg: "empty" })
  const g = try Greeter
  return (try g.prefix()) + " " + n
}
effect function main(): void {
  const all = try.all([greet("a"), greet("b")])
  console.log(all.join(","), process.argv.length > 0)
}
effect function run(): void {
  provide Live {
    try main()
  }
}
await runPromise(run())
`
	if diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"); len(diags) != 0 {
		t.Fatalf("unexpected diagnostics: %v", diags)
	}
}

func TestUnloweredEffectModuleIsLocatedInSource(t *testing.T) {
	src := `effect function main(): void {
  try Console.log("hi")
}
runPromise(main())
`
	diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
	wantCode(t, diags, CodeUnresolved, "/app/main.vibe:2:7: error AOT003: vibelang aot cannot lower Console")
}

func TestVibeImportOfEffectIsRejected(t *testing.T) {
	src := `import { Effect } from "effect"
export const x = Effect.succeed(1)
`
	diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
	wantCode(t, diags, CodeEffectImport, `/app/main.vibe:1:1: error AOT001: vibelang aot does not lower values from "effect"`)
}

func TestCorpusGapsBecomeDiagnostics(t *testing.T) {
	for name, code := range map[string]string{
		"data-declaration":               CodeUnresolved,
		"entry-main-runner":              CodeUnresolved,
		"rewrite-catch-structural":       CodeEffectImport,
		"iterator-binding-default-close": CodeEffectImport,
		"rewrite-provide-order":          CodeEffectImport,
	} {
		t.Run(name, func(t *testing.T) {
			diags := checkCase(t, name)
			wantCode(t, diags, code, "")
		})
	}
}
