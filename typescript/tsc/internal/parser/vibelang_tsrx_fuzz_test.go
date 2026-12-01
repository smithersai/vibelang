package parser_test

import (
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

var tsrxFuzzTags = []string{"div", "span", "main", "ul", "li", "p", "em", "b", "i", "section", "header", "footer"}

var tsrxFuzzImports = []string{
	`import { Html } from "@effect/ui/html"`,
	`import * as Ui from "@effect/ui"`,
	`import { OpenTui } from "@effect/ui-opentui"`,
	`import type { Html } from "@effect/ui/html"`,
}

// tsrxFuzzStream reads generator decisions from fuzz bytes.
type tsrxFuzzStream struct {
	data []byte
	pos  int
}

func (s *tsrxFuzzStream) next(n int) int {
	if s.pos >= len(s.data) {
		return 0
	}
	s.pos++
	return int(s.data[s.pos-1]) % n
}

// tsrxFuzzElement writes a generated TSRX element tree.
func tsrxFuzzElement(s *tsrxFuzzStream, depth int) string {
	tag := tsrxFuzzTags[s.next(len(tsrxFuzzTags))]
	attr := []string{"", ` class="a"`, ` id={name}`, ` key="k"`}[s.next(4)]
	if depth <= 0 || s.next(3) == 0 {
		return "<" + tag + attr + " />"
	}
	var b strings.Builder
	b.WriteString("<" + tag + attr + ">")
	for range 1 + s.next(3) {
		switch s.next(4) {
		case 0:
			b.WriteString("text")
		case 1:
			b.WriteString("{name}")
		case 2:
			b.WriteString("{items.map((item) => " + tsrxFuzzElement(s, depth-1) + ")}")
		default:
			b.WriteString(tsrxFuzzElement(s, depth-1))
		}
	}
	b.WriteString("</" + tag + ">")
	return b.String()
}

// tsrxFuzzStatement writes one top-level statement: a component whose first
// parameter is the builder `h`, in one of the function forms, or filler.
func tsrxFuzzStatement(s *tsrxFuzzStream, index int) string {
	body := tsrxFuzzElement(s, 2)
	switch s.next(5) {
	case 0:
		return fmt.Sprintf("function view%d(h, name, items) { return @{ %s } }", index, body)
	case 1:
		return fmt.Sprintf("const view%d = (h: any, name: string, items: string[]) => @{ %s }", index, body)
	case 2:
		return fmt.Sprintf("export const view%d = function (h: any, name: string, items: string[]) { return @{ %s } }", index, body)
	case 3:
		return fmt.Sprintf("const kept%d = (h: any, name: string, items: string[]) => h.keepAlive((s) => @{ %s })", index, body)
	default:
		return fmt.Sprintf("const filler%d = %d", index, index)
	}
}

func tsrxFuzzPrint(file *ast.SourceFile) string {
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return p.EmitSourceFile(file)
}

// tsrxFuzzWithoutImports drops import lines so two modules that differ only
// in where the import sits can be compared statement for statement.
func tsrxFuzzWithoutImports(out string) string {
	var kept []string
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(line, "import ") {
			kept = append(kept, line)
		}
	}
	return compactPrint(strings.Join(kept, "\n"))
}

func tsrxFuzzModule(statements []string, importLine string, at int) string {
	lines := append([]string{}, statements[:at]...)
	lines = append(lines, importLine)
	lines = append(lines, statements[at:]...)
	return strings.Join(lines, "\n") + "\n"
}

// P0 (review round 1): a TSRX block lowered to builder calls only when the
// @effect/ui import preceded it. Generated modules are compiled with the
// import at every position, through the compiler's parse and the formatter's
// parse, and every position must lower the statements identically.
func FuzzVibeLangTsrxImportPosition(f *testing.F) {
	f.Add([]byte{0, 0, 0, 1})
	f.Add([]byte{1, 1, 1, 2, 3, 2, 0, 1, 0, 4, 2})
	f.Add([]byte{2, 3, 3, 5, 1, 1, 2, 2, 0, 3, 7, 1, 1, 0, 0})
	f.Add([]byte{3, 2, 4, 0, 0, 2, 1, 1, 9, 3, 3, 3, 2, 2, 1, 6, 1, 2, 4, 0})
	f.Fuzz(checkTsrxImportPosition)
}

func checkTsrxImportPosition(t *testing.T, data []byte) {
	if len(data) > 64 {
		data = data[:64]
	}
	s := &tsrxFuzzStream{data: data}
	importLine := tsrxFuzzImports[s.next(len(tsrxFuzzImports))]
	statements := make([]string, 1+s.next(4))
	for i := range statements {
		statements[i] = tsrxFuzzStatement(s, i)
	}
	opts := ast.SourceFileParseOptions{FileName: "/app.vibex", PathKey: "/app.vibex"}
	var first string
	for at := 0; at <= len(statements); at++ {
		source := tsrxFuzzModule(statements, importLine, at)
		file, compiled := parseAndPrintVibex(t, source)
		if len(file.Diagnostics()) != 0 {
			t.Fatalf("unexpected diagnostics %v for:\n%s", file.Diagnostics(), source)
		}
		formatterFile, _ := parser.ParseVibeLangSyntax(opts, source)
		if formatted := tsrxFuzzPrint(formatterFile); formatted != compiled {
			t.Fatalf("the formatter's parse lowers differently from the compiler's for:\n%s\nformatter:\n%s\ncompiler:\n%s", source, formatted, compiled)
		}
		body := tsrxFuzzWithoutImports(compiled)
		if at == 0 {
			first = body
		} else if body != first {
			t.Fatalf("moving the import to position %d changed the lowering of:\n%s\nimport first:\n%s\nimport at %d:\n%s", at, source, first, at, body)
		}
	}
}

// tsrxFuzzBinding is one generated function and the receiver its tag must
// lower on: "s", "h", or "" for plain JSX.
type tsrxFuzzBinding struct {
	source   string
	tag      string
	receiver string
}

// tsrxFuzzSBinding generates the shapes VIP-76 distinguishes. Only a
// `keepAlive((s) => ...)` callback binds `s` as the builder.
//
// Not generated: a nested callback that redeclares the active builder's own
// name inside its TSRX block, such as
// `h.keepAlive((s) => @{ <div>{xs.map((s) => <b>{s}</b>)}</div> })`. That
// case is recorded for the VIP-76 owner in the round-3 report.
func tsrxFuzzSBinding(s *tsrxFuzzStream, index int) tsrxFuzzBinding {
	tag := tsrxFuzzTags[index%len(tsrxFuzzTags)]
	annotation := []string{"", ": string", ": any"}[s.next(3)]
	element := []string{"<" + tag + " />", "<" + tag + ">{s}</" + tag + ">", "<" + tag + ` class="a">text</` + tag + ">"}[s.next(3)]
	switch s.next(9) {
	case 0:
		return tsrxFuzzBinding{fmt.Sprintf("function f%d(s%s) { return @{ %s } }", index, annotation, element), tag, ""}
	case 1:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (s%s) => @{ %s }", index, annotation, element), tag, ""}
	case 2:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = function (s%s, h: any) { return @{ %s } }", index, annotation, element), tag, ""}
	case 3:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (h: any) => h.keepAlive((s) => @{ %s })", index, element), tag, "s"}
	case 4:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (h: any) => h.keepAlive(function (s) { return @{ %s } })", index, element), tag, "s"}
	case 5:
		return tsrxFuzzBinding{fmt.Sprintf("function f%d(s%s) { return (h: any) => h.keepAlive((s) => @{ %s }) }", index, annotation, element), tag, "s"}
	case 6:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (h: any) => h.keepAlive((s) => (function inner(s%s) { return @{ %s } })(\"x\"))", index, annotation, element), tag, ""}
	case 7:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (h: any, items: string[]) => @{ <nav>{items.map((s) => %s)}</nav> }", index, element), tag, "h"}
	default:
		return tsrxFuzzBinding{fmt.Sprintf("const f%d = (h: any) => other((s%s) => @{ %s })", index, annotation, element), tag, ""}
	}
}

func tsrxFuzzReceiverOf(out, tag string) string {
	match := regexp.MustCompile(`\b([A-Za-z_$][\w$]*)\.` + tag + `\b`).FindStringSubmatch(out)
	if match == nil {
		return ""
	}
	return match[1]
}

// P0 (review round 2): an ordinary function whose parameter is named `s`
// lowered its TSRX to builder calls on that parameter. Generated ordinary
// functions, direct keepAlive callbacks and nested callbacks, each with an
// `s` parameter, are compiled and the receiver of every tag is checked.
func FuzzVibeLangTsrxSBinding(f *testing.F) {
	f.Add([]byte{1, 1, 1, 0, 0, 0, 3})
	f.Add([]byte{3, 0, 1, 3, 1, 1, 1, 2, 2, 5, 0, 0, 6})
	f.Add([]byte{4, 2, 0, 4, 1, 1, 7, 0, 2, 8, 2, 1, 2, 1, 0})
	f.Add([]byte{2, 1, 1, 6, 0, 1, 5})
	f.Fuzz(checkTsrxSBinding)
}

func checkTsrxSBinding(t *testing.T, data []byte) {
	if len(data) > 48 {
		data = data[:48]
	}
	s := &tsrxFuzzStream{data: data}
	importLast := s.next(2) == 1
	bindings := make([]tsrxFuzzBinding, 1+s.next(6))
	lines := make([]string, len(bindings))
	for i := range bindings {
		bindings[i] = tsrxFuzzSBinding(s, i)
		lines[i] = bindings[i].source
	}
	at := 0
	if importLast {
		at = len(lines)
	}
	source := tsrxFuzzModule(lines, tsrxFuzzImports[0], at)
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics %v for:\n%s", file.Diagnostics(), source)
	}
	compact := compactPrint(out)
	for _, binding := range bindings {
		if got := tsrxFuzzReceiverOf(compact, binding.tag); got != binding.receiver {
			t.Fatalf("%s\n<%s> lowered on %q, want %q:\n%s", binding.source, binding.tag, got, binding.receiver, out)
		}
		if binding.receiver == "" && !strings.Contains(compact, "<"+binding.tag) {
			t.Fatalf("%s\n<%s> must stay plain JSX:\n%s", binding.source, binding.tag, out)
		}
	}
}

// Both generators over a fixed deterministic sweep, so plain `go test` runs
// several hundred generated modules through each property.
func TestVibeLangTsrxGeneratedSweep(t *testing.T) {
	t.Parallel()
	state := uint32(0x7601)
	corpus := make([][]byte, 300)
	for i := range corpus {
		corpus[i] = make([]byte, 8+i%40)
		for j := range corpus[i] {
			state = state*1664525 + 1013904223
			corpus[i][j] = byte(state >> 16)
		}
	}
	for _, data := range corpus {
		checkTsrxImportPosition(t, data)
		checkTsrxSBinding(t, data)
	}
}
