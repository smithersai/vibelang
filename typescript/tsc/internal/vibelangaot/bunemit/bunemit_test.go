package bunemit

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

const bunSample = `
interface User { readonly id: number; readonly name: string }
error NotFound { id: number }
service Users { find(id: number): User!NotFound }
const UsersLive = Layer.succeed(Users, {
  find: (id: number) => id === 999 ? fail(new NotFound({ id })) : succeed({ id, name: "ada" })
})
function fib(n: number): number { let a = 0; let b = 1; for (let i = 0; i < n; i++) { const t = (a + b) | 0; a = b; b = t; } return a; }
effect function chunk(seed: number, work: number): number { let s = 0; for (let i = 0; i < work; i++) { s = (s + fib(20 + ((seed + i) & 3))) | 0; } return s; }
effect function runPar(work: number): number { const r = try.all [chunk(0, work), chunk(1, work)]; return (r[0] + r[1]) | 0; }
effect function lookup(id: number): string!!Users {
  return (effect {
    const u = try Users
    const user = try u.find(id)
    return user.name
  }) catch (e) => match (e) { when NotFound: "missing"; }
}
effect function scopedOp(id: number): number {
  return try scoped(effect {
    const r = try acquireRelease(sync(() => ({ handle: id })), (x) => sync(() => { x.handle = 0 }))
    return r.handle * 2
  })
}
`

func TestEmitBunZeroEffectRuntimeAndWorkerPool(t *testing.T) {
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/s.vibe", PathKey: "/s.vibe"}, bunSample)
	prog, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze: %v", err)
	}
	out := Emit(prog, Options{Threads: 4, WorkerBaseName: "s.worker.ts"})
	if strings.Contains(out.MainTS, `from "effect"`) || strings.Contains(out.MainTS, "Effect.gen") {
		t.Fatalf("emitted TS must not import effect or emit Effect.gen")
	}
	for _, want := range []string{
		"const $ERR_NotFound = 1 as const;",
		"err_NotFound_id: number = 0;",
		"class $SvcImpl_Users",
		"class $AppEnv",
		"class $ThreadPool",
		"} finally {",
	} {
		if !strings.Contains(out.MainTS, want) {
			t.Errorf("MainTS missing %q", want)
		}
	}
	if !strings.Contains(out.WorkerTS, "Atomics.wait") || !strings.Contains(out.WorkerTS, "function chunk") {
		t.Errorf("WorkerTS missing multi-core kernel:\n%s", out.WorkerTS)
	}
}
