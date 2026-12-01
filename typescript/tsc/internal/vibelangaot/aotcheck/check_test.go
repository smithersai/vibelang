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

func TestVibeImportOfEffectPlatformIsRejected(t *testing.T) {
	src := `// entry
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
effect function main(): void { console.log("hi") }
NodeRuntime.runMain(main())
`
	diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
	wantCode(t, diags, CodeEffectImport, `/app/main.vibe:2:1: error AOT001: vibelang aot does not lower values from "@effect/platform-node/NodeRuntime"`)
}

func TestBridgedEffectImportIsSupported(t *testing.T) {
	src := `import { Effect } from "effect"
effect function main(): number {
  return try Effect.succeed(41)
}
console.log(await runPromise(main()))
`
	if diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"); len(diags) != 0 {
		t.Fatalf("unexpected diagnostics: %v", diags)
	}
}

func TestCorpusGapsBecomeDiagnostics(t *testing.T) {
	for _, c := range []struct{ name, code, fragment string }{
		{"data-declaration", CodeUnresolved, "data-declaration/main.vibe:14:23: error AOT003: vibelang aot cannot lower A here"},
		{"entry-main-runner", CodeUnresolved, "entry-main-runner/main.vibe:4:7: error AOT003: vibelang aot cannot lower Console here"},
		{"rewrite-catch-structural", CodeEffectImport, `rewrite-catch-structural/main.vibe:1:1: error AOT001: vibelang aot does not lower values from "@effect/platform-node/NodeRuntime"`},
		{"rewrite-provide-order", CodeEffectImport, `rewrite-provide-order/main.vibe:1:1: error AOT001: vibelang aot does not lower values from "@effect/platform-node/NodeRuntime"`},
	} {
		t.Run(c.name, func(t *testing.T) {
			wantCode(t, checkCase(t, c.name), c.code, c.fragment)
		})
	}
}

func TestUnloweredSyntaxIsReported(t *testing.T) {
	src := `const handlers = {
  emit: effect (input: number) => { return input + 1 }
}
effect function main(): number {
  return try handlers.emit(1)
}
console.log(await runPromise(main()))
`
	diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
	wantCode(t, diags, CodeSyntax, "error AOT002: vibelang aot cannot lower this program")
}

// TestShadowedIntrinsicIsReported checks that a user function named like a
// lowered intrinsic is refused: the Bun backend would compile a call to it
// as the intrinsic, so `succeed(4)` returned 4 instead of the user's 5.
func TestShadowedIntrinsicIsReported(t *testing.T) {
	for name, src := range map[string]string{
		"function": "function succeed(n: number): number { return n + 1 }\neffect function main(): number {\n  return succeed(4)\n}\nconsole.log(runSync(main()))\n",
		"const":    "const fail = (n: number): number => n\neffect function main(): number {\n  return fail(4)\n}\nconsole.log(runSync(main()))\n",
		"param":    "effect function main(sync: (n: number) => number): number {\n  return sync(4)\n}\nconsole.log(runSync(main((n) => n + 1)))\n",
	} {
		t.Run(name, func(t *testing.T) {
			diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
			wantCode(t, diags, CodeShadowedIntrinsic, "/app/main.vibe:")
		})
	}
}

// TestEffectImportDoesNotShadow checks that importing Effect from the
// effect package binds the intrinsic and is not reported.
func TestEffectImportDoesNotShadow(t *testing.T) {
	src := "import { Effect } from \"effect\"\neffect function main(): number {\n  return try Effect.succeed(4)\n}\nconsole.log(runSync(main()))\n"
	for _, d := range check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe") {
		if d.Code == CodeShadowedIntrinsic {
			t.Fatalf("unexpected %v", d)
		}
	}
}

// TestUnresolvedNameSkipsCommentsAndStrings checks that the diagnostic for an
// unlowered name points at its first use in code, not at a comment or string
// that mentions it.
func TestUnresolvedNameSkipsCommentsAndStrings(t *testing.T) {
	src := "// uses Console for output\nconst label = \"Console\"\neffect function main(): void {\n  try Console.log(label)\n}\nrunPromise(main())\n"
	diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe")
	wantCode(t, diags, CodeUnresolved, "/app/main.vibe:4:7:")
}

// TestBunHostGlobalsResolve checks that Bun globals outside lib.dom, such as
// setImmediate, are not reported as unlowered names.
func TestBunHostGlobalsResolve(t *testing.T) {
	src := "effect function main(): void {\n  const h = setImmediate(() => console.log(\"x\"))\n  clearImmediate(h)\n}\nrunPromise(main())\n"
	if diags := check(t, map[string]string{"/app/main.vibe": src}, "/app/main.vibe"); len(diags) != 0 {
		t.Fatalf("unexpected diagnostics: %v", diags)
	}
}
