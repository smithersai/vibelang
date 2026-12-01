package parser_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// fuzzParseAndPrintVibe parses input as a .vibe file and prints the tree, so a
// fuzz target fails on a panic, a hang or an unprintable AST.
func fuzzParseAndPrintVibe(t *testing.T, name string, input string) {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute(name),
		PathKey:  tspath.PathKey(name),
	}, input, core.ScriptKindTS)
	if file == nil {
		t.Fatal("ParseSourceFile returned nil")
	}
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	_ = p.EmitSourceFile(file)
}

// FuzzVibeLangApiDeclaration ensures arbitrary `api` declarations (VIP-78),
// and `api` used as an ordinary identifier, never panic, loop infinitely or
// produce unprintable ASTs.
func FuzzVibeLangApiDeclaration(f *testing.F) {
	seeds := []string{
		`export api NotesApi { base "/api"; GET "/notes" as list (query: { q?: string }) -> ReadonlyArray<Note> }`,
		`api A { GET "/notes/:id" (path: { id: NoteId }) -> Note ! NotFound @ 404 }`,
		`api A { PUT "/n/:id" as save (path: { id: string }, body: Note,) -> Note @ 200 ! A @ 422 | B }`,
		`api A { DELETE "/n/:id" -> void @ 204; HEAD "/n" -> void; OPTIONS "/n" -> void; PATCH "/n" (body: Note) -> Note }`,
		`api A { group admin { POST "/stats" (headers: { "x-token": string }) -> { readonly n: int where 0..10 } } }`,
		`declare api A { GET "/x" -> void }`,
		`api A { GET }`,
		`api A { GET "/x" -> }`,
		`api A { GET "/x" as (path: -> void @ }`,
		`api A { base }`,
		`api A { group { GET "/x" -> void`,
		`const api = client; api.get("/x"); api(1)`,
		"const x = api\nA\n{ }",
		`function f(api: number, group: number, base: number) { return api + group + base }`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, input string) {
		fuzzParseAndPrintVibe(t, "/fuzz_vip78.vibe", input)
	})
}

// FuzzVibeLangDeferStatement ensures arbitrary `defer` statements (VIP-79),
// and `defer` used as an ordinary identifier, never panic, loop infinitely or
// produce unprintable ASTs.
func FuzzVibeLangDeferStatement(f *testing.F) {
	seeds := []string{
		`effect function f() { defer try close() }`,
		`effect function f() { defer cleanup(); return 1 }`,
		`effect function f() { defer { try close() } }`,
		`effect function f() { defer (exit) { try log(exit._tag) } }`,
		`const f = effect () => { defer try a(); defer try b() }`,
		`effect function* p() { defer { done() }; yield 1 }`,
		`effect function f() { for (const x of xs) { defer { break } } }`,
		`effect function f() { defer }`,
		`effect function f() { defer (exit }`,
		`effect function f() { defer { `,
		`effect function f() { defer (a, b) { } }`,
		`function f() { defer { cleanup() } }`,
		`class C { static { defer { cleanup() } } }`,
		`const defer = 1; defer(fn); const g = { defer }; defer.x = defer`,
		"function f(defer: () => void) { defer()\n(exit)\n{ } }",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, input string) {
		fuzzParseAndPrintVibe(t, "/fuzz_vip79.vibe", input)
	})
}
