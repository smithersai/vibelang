package vibelangfuzz

import (
	"fmt"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// tsrxView is one generated function holding a TSRX block, and whether VIP-76
// lowers the block to builder calls when the module imports @effect/ui.
type tsrxView struct {
	source  string
	tag     string
	builder string // the parameter the block lowers on, or "" for plain JSX
}

var (
	tsrxTags    = [...]string{"div", "span", "p", "ul", "li", "main", "section", "h1"}
	tsrxParams  = [...]string{"h", "s", "x"}
	tsrxImports = [...]string{
		"",
		`import { Html } from "@effect/ui/html"`,
		`import * as Ui from "@effect/ui"`,
		`import { mount as start } from "@effect/ui-web"`,
		`import { Effect } from "effect"`,
	}
)

// FuzzTsrxBuilderBinding generates .vibex modules around two P0 review
// findings in VIP-76 builder selection. Each module holds one to four
// functions with a TSRX block: declarations, arrows, keepAlive callbacks and
// callbacks of other calls, whose first parameter is h, s or another name.
// The @effect/ui import, when there is one, stands at a generated position.
// The lowering must not depend on where the import stands, and a block
// lowers on s only in a direct keepAlive callback.
func FuzzTsrxBuilderBinding(f *testing.F) {
	startShortBudget(f)
	p0Seeds(f.Add, len(tsrxImports), []byte{0, 3, 0, 1, 1, 0, 2, 1, 3, 2, 4, 0, 5, 1}, []byte{9, 2, 2, 1, 0, 0, 5, 1, 1, 2}, []byte{1, 0, 0, 1}, []byte{2, 3, 4, 1, 2, 2, 3, 0, 5, 2, 1, 1})
	f.Fuzz(func(t *testing.T, seed []byte) {
		b := &p0Bytes{data: seed}
		imported := tsrxImports[b.pick(len(tsrxImports))]
		position := b.pick(5)
		views := make([]tsrxView, 1+b.pick(4))
		for i := range views {
			views[i] = generateTsrxView(b, i)
		}
		ui := strings.Contains(imported, "@effect/ui")
		out := printTsrxModule(t, tsrxModule(imported, min(position, len(views)), views))
		for _, v := range views {
			lowered, plain := strings.Contains(out, "."+v.tag), strings.Contains(out, "<"+v.tag)
			switch {
			case ui && v.builder != "" && (plain || !strings.Contains(out, v.builder+"."+v.tag)):
				t.Fatalf("seed %x: <%s> must lower to builder calls on %s:\n%s\nprinted:\n%s", seed, v.tag, v.builder, v.source, out)
			case (!ui || v.builder == "") && (lowered || !plain):
				t.Fatalf("seed %x: <%s> must stay plain JSX (import %q):\n%s\nprinted:\n%s", seed, v.tag, imported, v.source, out)
			}
		}
		if first := printTsrxModule(t, tsrxModule(imported, 0, views)); tsrxWithoutImports(first) != tsrxWithoutImports(out) {
			t.Fatalf("seed %x: moving the import from the top to position %d changed the lowering:\n%s\nimport first:\n%s", seed, position, out, first)
		}
	})
}

func generateTsrxView(b *p0Bytes, i int) tsrxView {
	tag, param := tsrxTags[i%len(tsrxTags)], tsrxParams[b.pick(len(tsrxParams))]
	v := tsrxView{tag: tag}
	h := map[bool]string{true: "h", false: ""}[param == "h"]
	switch b.pick(6) {
	case 0:
		v.source, v.builder = fmt.Sprintf("function v%d(%s: any) { return @{ <%s>{%s}</%s> } }", i, param, tag, param, tag), h
	case 1:
		v.source, v.builder = fmt.Sprintf("const v%d = (%s: any, extra: number) => @{ <%s>text</%s> }", i, param, tag, tag), h
	case 2:
		v.source, v.builder = fmt.Sprintf("const v%d = (h: any) => h.keepAlive((%s) => @{ <%s key=\"k%d\">kept</%s> })", i, param, tag, i, tag), h
		if param == "s" {
			v.builder = "s"
		}
	case 3:
		v.source = fmt.Sprintf("function v%d() { return @{ <%s>none</%s> } }", i, tag, tag)
	case 4:
		v.source, v.builder = fmt.Sprintf("const v%d = (ctx: any) => ctx.ui.keepAlive((%s: any) => @{ <%s>deep</%s> })", i, param, tag, tag), h
		if param == "s" {
			v.builder = "s"
		}
	default:
		v.source, v.builder = fmt.Sprintf("const v%d = (h: any) => h.items.map((%s: any) => @{ <%s>each</%s> })", i, param, tag, tag), h
	}
	return v
}

func tsrxModule(imported string, position int, views []tsrxView) string {
	var lines []string
	for i, v := range views {
		if i == position && imported != "" {
			lines = append(lines, imported)
		}
		lines = append(lines, v.source)
	}
	if position >= len(views) && imported != "" {
		lines = append(lines, imported)
	}
	return strings.Join(lines, "\n") + "\n"
}

func printTsrxModule(t *testing.T, source string) string {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: "/app.vibex", PathKey: "/app.vibex"}, source, core.ScriptKindTSX)
	if diags := file.Diagnostics(); len(diags) != 0 {
		t.Fatalf("generated module does not parse: %s\n%s", diags[0].MessageText(), source)
	}
	return printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil).EmitSourceFile(file)
}

func tsrxWithoutImports(printed string) string {
	var kept []string
	for _, line := range strings.Split(printed, "\n") {
		if !strings.HasPrefix(line, "import ") {
			kept = append(kept, line)
		}
	}
	return strings.Join(kept, "\n")
}
