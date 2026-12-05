package vibelangfuzz

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/namescan"
)

// aotShadowKinds bind a name to a function that returns its argument plus
// one, so every generated program's reference result is 5.
var aotShadowKinds = [...]struct{ decl, call string }{
	{decl: "function %s(n: number): number { return n + 1 }\n", call: "%s(4)"},
	{decl: "effect function %s(n: number): number { return n + 1 }\n", call: "try %s(4)"},
	{decl: "const %s = (n: number): number => n + 1\n", call: "%s(4)"},
	{decl: "import { increment as %s } from \"effect/Number\"\n", call: "%s(4)"},
	{decl: "effect function apply(%s: (n: number) => number): number { return %[1]s(4) }\n", call: "try apply((n: number) => n + 1)"},
}

// FuzzAOTShadowedIntrinsic binds every name the AOT backends match by
// spelling as a local function, effect function, const, aliased import or
// parameter, and calls it. vibelang aot must either report AOT004 or emit a
// program that prints the reference result 5.
func FuzzAOTShadowedIntrinsic(f *testing.F) {
	startShortBudget(f)
	oracle := aotOracleForTest(f)
	// The names come from the emitters' own matching code, not from the
	// shadow check's list, so a name an emitter matches and the list omits
	// is generated too. fork and join are reserved in effect code, where
	// `join(4)` is the join operator and not a call to the binding, and
	// main is the entry point itself, so 5 is not their reference.
	matched, err := namescan.MatchedNames("../vibelangaot", "../vibelangaot/bunemit", "../vibelangaot/nativeemit")
	if err != nil {
		f.Fatal(err)
	}
	var names []string
	for name := range matched {
		if name != "fork" && name != "join" && name != "main" {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	for i := range names {
		for kind := range len(aotShadowKinds) {
			f.Add(byte(i), byte(kind))
		}
	}
	f.Fuzz(func(t *testing.T, nameByte, kindByte byte) {
		name := names[int(nameByte)%len(names)]
		kind := aotShadowKinds[int(kindByte)%len(aotShadowKinds)]
		src := strings.ReplaceAll(kind.decl, "%[1]s", name)
		src = strings.Replace(src, "%s", name, 1) + "export effect function main(): number {\n  return " +
			strings.Replace(kind.call, "%s", name, 1) + "\n}\nconsole.log(await runPromise(main()))\n"
		dir := t.TempDir()
		if err := os.Symlink(oracle.nodeModules, filepath.Join(dir, "node_modules")); err != nil {
			t.Fatal(err)
		}
		entry, out := filepath.Join(dir, "main.vibe"), filepath.Join(dir, "main.aot.ts")
		if err := os.WriteFile(entry, []byte(src), 0o600); err != nil {
			t.Fatal(err)
		}
		sys := &aotEmitSystem{}
		if cli.Command(context.Background(), sys, []string{entry, "--emit-only", "--threads", "1", "-o", out}) != 0 {
			if !strings.Contains(sys.output.String(), "error AOT004") {
				t.Fatalf("vibelang aot refused without AOT004:\n%s\n%s", sys.output.String(), src)
			}
			return
		}
		cmd := exec.Command(oracle.bun, "--no-install", "run", out)
		cmd.Dir = dir
		got, err := cmd.CombinedOutput()
		if err != nil || string(got) != "5\n" {
			t.Fatalf("emitted program printed %q (%v), reference prints \"5\\n\"\n%s", got, err, src)
		}
	})
}
