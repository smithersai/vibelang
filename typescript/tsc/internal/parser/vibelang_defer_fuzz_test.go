package parser

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

func FuzzVibeLangDeferParser(f *testing.F) {
	seeds := []string{
		"effect function f() { defer cleanup() }",
		"effect function f() { defer try orDie(x.close()) }",
		"effect function f() { defer { a(); b() } }",
		"effect function f() { defer (exit) { log(exit._tag) } }",
		"effect function* g() { defer cleanup(); yield 1 }",
		"function plain() { const defer = 1; defer(x); obj.defer }",
		"function plain() { defer { x() } defer (e) { y(e) } }",
		"async function a() { defer (exit) { await p } }",
		"class C { static { defer { x() } } }",
		"effect function f() { defer }",
		"effect function f() { defer ( }",
		"effect function f() { defer (exit) }",
		"effect function f() { defer (exit) { }",
		"effect function f() { defer\n{ x() } }",
		"effect function f() { defer++ }",
		"effect function f() { defer ++x }",
		"effect function f() { defer as any }",
		"effect function f() { defer try }",
		"import defer * as m from \"m\"",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	opts := ast.SourceFileParseOptions{
		FileName: "/fuzz.vibe",
		PathKey:  "/fuzz.vibe",
	}
	f.Fuzz(func(t *testing.T, src string) {
		file := ParseSourceFile(opts, src, core.ScriptKindTS)
		if file == nil {
			t.Fatal("ParseSourceFile returned nil")
		}
		_ = VibeLangDeferStatements(file)
	})
}
