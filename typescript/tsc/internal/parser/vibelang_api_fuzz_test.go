package parser_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// FuzzVibeLangApiParser ensures arbitrary VIP-78 `api` declarations and
// identifier collisions never panic, loop infinitely, or produce unprintable ASTs.
func FuzzVibeLangApiParser(f *testing.F) {
	seeds := []string{
		`export api NotesApi { base "/api"; GET "/notes" as list -> ReadonlyArray<Note> }`,
		`api Empty {}`,
		`export api G { group users { GET "/u/:id" (path: { id: string }) -> { id: string } @ 200 ! Err @ 404 | Err2 @ 500 } }`,
		`export api Auto { GET "/a/:x/b/:y" -> void @ 204 }`,
		`api Bad { GET "no-slash" (body: string) -> string @ 99 ! E @ 200 }`,
		`declare api Ambient { POST "/x" (body: { a?: int }) -> void }`,
		`const api = 1; api.get(); api as any; api`,
		`api Broken { GET "/:123" as (path: `,
		`api Broken2 { base 123; group { PUT "/a" -> ! @ } }`,
		`api Broken3 { DELETE "/:a/:a" -> () => void ! | }`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, input string) {
		file := parser.ParseSourceFile(ast.SourceFileParseOptions{
			FileName: tspath.RootedFilePathFromAbsolute("/fuzz_vip78.vibe"),
			PathKey:  tspath.PathKey("/fuzz_vip78.vibe"),
		}, input, core.ScriptKindTS)
		if file == nil {
			t.Fatal("ParseSourceFile returned nil")
		}
		p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
		_ = p.EmitSourceFile(file)
	})
}
