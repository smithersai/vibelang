package parser_test

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

func printVibe(t *testing.T, source string) string {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: "/app.vibe", PathKey: "/app.vibe"}, source, core.ScriptKindTS)
	if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
		t.Fatalf("unexpected syntax error %v in:\n%s", diagnostics[0], source)
	}
	return printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil).EmitSourceFile(file)
}

// The lines of a synthesized Schema.<name> call do not depend on the
// indentation or the spacing of the schema body (VIP-82 guarantee 3): a
// field at the start of its line, as machine --indent=0 writes it, prints as
// an indented one does.
func TestVibeLangSchemaCalleeDoesNotDependOnIndentation(t *testing.T) {
	want := printVibe(t, "export schema Point {\n  x: number\n  tags: string[]\n}\n")
	for _, source := range []string{
		"export schema Point {\nx: number\ntags: string[]\n}\n",
		"export schema Point{\nx:number\ntags:string[]\n}\n",
		"export schema Point{\n x:number\n tags:string[]\n}\n",
		"export schema Point {\n// about x\nx: number\ntags: string[]\n}\n",
	} {
		got := printVibe(t, source)
		if strings.Contains(got, "Schema.\n") {
			t.Errorf("Schema.<name> is split across lines:\n%s\nsource:\n%s", got, source)
		}
		if !strings.Contains(source, "//") && got != want {
			t.Errorf("the body's layout changed the output:\nwant:\n%s\ngot:\n%s\nsource:\n%s", want, got, source)
		}
	}
}
