package nativeemit

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

const nativeE2ESample = `
interface User { readonly id: number; readonly name: string }
error NotFound { id: number }
service Users { find(id: number): User!NotFound }
let released = 0
const UsersLive = Layer.succeed(Users, {
  find: (id: number) => id === 999 ? fail(new NotFound({ id })) : succeed({ id, name: "ada" })
})
function fib(n: number): number { let a = 0; let b = 1; for (let i = 0; i < n; i++) { const t = (a + b) | 0; a = b; b = t; } return a; }
effect function chunk(seed: number, work: number): number { let s = 0; for (let i = 0; i < work; i++) { s = (s + fib(20 + ((seed + i) & 3))) | 0; } return s; }
effect function runPar(work: number): number { const r = try.all [chunk(0, work), chunk(1, work), chunk(2, work), chunk(3, work)]; return (r[0] + r[1] + r[2] + r[3]) | 0; }
effect function findName(id: number): string!NotFound!Users {
  const u = try Users
  const user = try u.find(id)
  return user.name
}
effect function safeName(id: number): string!!Users {
  return findName(id) catch (e) => match (e) { when NotFound: "missing"; }
}
effect function scopedOp(id: number): number {
  return try scoped(effect {
    const r = try acquireRelease(sync(() => ({ handle: id, active: true })), (x) => sync(() => { x.active = false; released = released + 1; }))
    return r.handle * 2
  })
}
export effect function main(): void!!Users {
  const a = try safeName(42)
  const b = try safeName(999)
  const s = try scopedOp(21)
  const p = try runPar(100)
  console.log(a, b, s, released, p)
}
`

func TestNativeEmitAndExecuteE2E(t *testing.T) {
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/e2e.vibe", PathKey: "/e2e.vibe"}, nativeE2ESample)
	prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	csrc, unsupported := Emit(prog, Options{Threads: 4})
	if len(unsupported) != 0 {
		t.Fatalf("unsupported: %+v", unsupported)
	}
	for _, want := range []string{"ERR_NotFound = 1", "typedef struct VibePool", "vibe_pool_run", "Users_find"} {
		if !strings.Contains(csrc, want) {
			t.Fatalf("native C missing %q", want)
		}
	}
	cc := "clang"
	if _, err := exec.LookPath(cc); err != nil {
		cc = "cc"
		if _, err := exec.LookPath(cc); err != nil {
			t.Skip("neither clang nor cc is available; skipping native binary execution")
		}
	}
	tmp := t.TempDir()
	cPath := filepath.Join(tmp, "e2e.c")
	binPath := filepath.Join(tmp, "e2e")
	if err := os.WriteFile(cPath, []byte(csrc), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(cc, "-O3", "-std=c17", "-pthread", "-Wno-parentheses-equality", "-o", binPath, cPath).CombinedOutput(); err != nil {
		t.Fatalf("%s failed: %v\n%s", cc, err, out)
	}
	out, err := exec.Command(binPath).CombinedOutput()
	if err != nil {
		t.Fatalf("native binary execution failed: %v\n%s", err, out)
	}
	got := strings.TrimSpace(string(out))
	if !strings.HasPrefix(got, "ada missing 42 1 ") {
		t.Fatalf("unexpected native binary output: %q", got)
	}
}
