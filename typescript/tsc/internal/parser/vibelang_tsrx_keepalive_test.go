package parser_test

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// VIP-76 binds `s` automatically only inside a `keepAlive((s) => ...)`
// callback. An ordinary function whose first parameter happens to be named
// `s` keeps plain JSX.
func TestVibeLangTsrxOrdinarySParameterIsNotABuilder(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"

function label(s: string) { return @{ <span>{s}</span> } }

const kept = (h: any) => h.keepAlive((s) => @{ <Profile key="profile" /> })
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	if strings.Contains(out, "s.span") {
		t.Errorf("ordinary `s` parameter must not become a builder:\n%s", out)
	}
	if !strings.Contains(out, "<span>{s}</span>") {
		t.Errorf("ordinary function must keep plain JSX:\n%s", out)
	}
	if !strings.Contains(out, `Profile(s, { key: "profile"`) {
		t.Errorf("keepAlive callback must lower on `s`:\n%s", out)
	}
}

// The formatter's parse (ParseVibeLangSyntax) must lower TSRX exactly as the
// compiler's parse does when the @effect/ui import follows the TSRX block.
func TestVibeLangSyntaxParseMatchesCompilerParseForLateTsrxImport(t *testing.T) {
	source := `function view(h) { return @{ <div/> } }` + "\n" + `import { Html } from "@effect/ui/html"` + "\n"
	_, compiled := parseAndPrintVibex(t, source)
	file, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{FileName: "/app.vibex", PathKey: "/app.vibex"}, source)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	if got := p.EmitSourceFile(file); got != compiled {
		t.Fatalf("formatter parse differs from compiler parse:\nformatter:\n%s\ncompiler:\n%s", got, compiled)
	}
	if !strings.Contains(compactPrint(compiled), "h.div") {
		t.Fatalf("late import must still select the builder:\n%s", compiled)
	}
}
