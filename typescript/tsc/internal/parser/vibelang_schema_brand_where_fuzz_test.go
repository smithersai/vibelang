package parser_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// FuzzVibeLangSchemaBrandWhere ensures arbitrary schema brand/where inputs never
// panic, loop infinitely, or produce unprintable ASTs.
func FuzzVibeLangSchemaBrandWhere(f *testing.F) {
	seeds := []string{
		`export schema NoteId = brand string`,
		`export schema Custom = brand "app/Id" string where /^[a-z]+$/`,
		`export schema Port = int where 1..65535`,
		`export schema Ratio = number where 0..<1`,
		`export schema Delta = number where -10.5..10.5`,
		`export schema Slug = string where /^[a-z0-9-]+$/ && (s) => s.length <= 64`,
		`export schema User { readonly id: brand string; readonly age: int where 0..150; readonly bio?: string where (s) => s.length <= 500 }`,
		`export schema data Shape { Circle { readonly r: number where 0..<100 } }`,
		`export schema Bad1 = brand`,
		`export schema Bad2 = int where`,
		`export schema Bad3 = int where 1..`,
		`export schema Bad4 = int where 1..<`,
		`export schema Bad5 = brand brand string where /unterminated`,
		`const brand = 1; const where = 2; const int = 3`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, input string) {
		file := parser.ParseSourceFile(ast.SourceFileParseOptions{
			FileName: tspath.RootedFilePathFromAbsolute("/fuzz_vip77.vibe"),
			PathKey:  tspath.PathKey("/fuzz_vip77.vibe"),
		}, input, core.ScriptKindTS)
		if file == nil {
			t.Fatal("ParseSourceFile returned nil")
		}
		p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
		_ = p.EmitSourceFile(file)
	})
}
