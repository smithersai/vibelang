package vibelangfuzz

import (
	"regexp"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func parseVibex(source string) (*ast.SourceFile, string) {
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute("/fuzz.vibex"),
		PathKey:  tspath.PathKey("/fuzz.vibex"),
	}, source, core.ScriptKindTSX)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return file, strings.Join(strings.Fields(p.EmitSourceFile(file)), " ")
}

var (
	tsrxBindParams = []string{"s", "h", "x"}
	tsrxBindTypes  = []string{"", ": any", ": string"}
	tsrxBindTags   = []string{"span", "div", "p"}
	// tsrxBindHeads are what precedes the parameters: nothing for an arrow.
	tsrxBindHeads = []string{"", "function ", "function render", "function render<T>", "function <T, U extends Array<T>>", "async function* gen<T = Array<Array<string>>>"}
	// tsrxBindWrappers place the callback %s; direct says whether it is itself
	// an argument of keepAlive, the only place VIP-76 binds `s`.
	tsrxBindWrappers = []struct {
		source string
		direct bool
	}{
		{"const view = %s", false},
		{"const view = (ui: any) => ui.keepAlive(%s)", true},
		{"const view = (ui: any) => ui.keepAlive((%s))", true},
		{"const view = (ui: any) => ui.keepAlive(\"key\", %s)", true},
		{"const view = (ui: any) => ui.keepAlive(makeCallback(%s))", false},
		{"const view = (ui: any) => ui.keepAlive(new Wrapper(%s))", false},
		{"const view = (ui: any) => ui.keepAlive([%s])", false},
		{"const view = (ui: any) => ui.keepAlive({ render: %s })", false},
		{"const view = (ui: any) => ui.keepAlive(cond ? %s : null)", false},
		{"const view = (ui: any) => ui.keepAlive((s) => [1].map(%s))", false},
		{"const view = (ui: any) => other(ui.keepAlive, %s)", false},
		{"const view = (ui: any) => ui.keepAlive((%s)(\"text\"))", false},
		{"const view = (ui: any) => ui.keepAlive(((%s))(\"text\"))", false},
		{"const view = (ui: any) => ui.keepAlive((%s).bind(null))", false},
		{"const view = (ui: any) => ui.keepAlive(\"key\", ((%s)))", true},
		{"const view = (ui: any) => ui.keepAlive(\"key\", (%s)(\"text\"))", false},
	}
)

// FuzzTsrxKeepAliveReceiver generates a function whose first parameter is
// `s`, `h` or another name, places it as an ordinary function, as a direct
// `keepAlive` argument, or nested in a call, array, object or callback inside
// one, and asserts the receiver its `@{ <tag/> }` lowers on (VIP-76): `h`
// anywhere, `s` only as the direct keepAlive callback, and otherwise none, so
// the element stays plain JSX. The callback is an arrow, a function, a named
// function or a generic one; an immediately invoked callback is a call, not a
// callback, so its `s` is an ordinary value.
func FuzzTsrxKeepAliveReceiver(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(192) {
		f.Add(i, i/16, i/3, i/2, i/5)
		f.Add(i, uint8(0), i/3, i/2, i/16)
	}
	f.Fuzz(func(t *testing.T, wrapper, param, typ, tag, shape uint8) {
		w := tsrxBindWrappers[int(wrapper)%len(tsrxBindWrappers)]
		name := tsrxBindParams[int(param)%len(tsrxBindParams)]
		tagName := tsrxBindTags[int(tag)%len(tsrxBindTags)]
		params := "(" + name + tsrxBindTypes[int(typ)%len(tsrxBindTypes)] + ")"
		callback := params + " => @{ <" + tagName + ">{" + name + "}</" + tagName + "> }"
		if head := tsrxBindHeads[int(shape)%len(tsrxBindHeads)]; head != "" {
			callback = head + params + " { return @{ <" + tagName + ">{" + name + "}</" + tagName + "> } }"
		}
		source := "import { Html } from \"@effect/ui/html\"\n" + strings.ReplaceAll(w.source, "%s", callback) + "\n"
		file, out := parseVibex(source)
		if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
			t.Fatalf("unexpected syntax error %v in:\n%s", diagnostics[0], source)
		}
		want := ""
		if name == "h" || name == "s" && w.direct {
			want = name
		}
		for _, receiver := range tsrxBindParams {
			lowered := regexp.MustCompile(`\b` + receiver + `\.` + tagName + `\b`).MatchString(out)
			if lowered != (receiver == want) {
				t.Fatalf("receiver %q: lowered=%v, want receiver %q\nsource:\n%s\noutput:\n%s", receiver, lowered, want, source, out)
			}
		}
		if plain := strings.Contains(out, "<"+tagName+">"); plain != (want == "") {
			t.Fatalf("plain JSX=%v, want receiver %q\nsource:\n%s\noutput:\n%s", plain, want, source, out)
		}
	})
}

var (
	tsrxPartTags  = []string{"dialog.trigger", "menu.item", "tabs.list.tab"}
	tsrxPartAttrs = []string{"", "key={nextKey()}", "class=\"a\"", "{...rest()}", "on:click={go()}", "disabled", "aria-label={label()} key=\"k\""}
)

// FuzzTsrxMemberPartAttributes generates a lowercase member part in a builder
// region with and without attributes. A part lowers to a call that takes its
// children only, so an attribute, and whatever its expression would run, has
// nowhere to go: the parser must report EK7611 rather than drop it, and
// without attributes must lower to the part call.
func FuzzTsrxMemberPartAttributes(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(42) {
		f.Add(i, i/7, i%2 == 0)
	}
	f.Fuzz(func(t *testing.T, attr, tag uint8, selfClosing bool) {
		tagName := tsrxPartTags[int(tag)%len(tsrxPartTags)]
		attrs := tsrxPartAttrs[int(attr)%len(tsrxPartAttrs)]
		element := "<" + tagName + " " + attrs + "><button/></" + tagName + ">"
		if selfClosing {
			element = "<" + tagName + " " + attrs + " />"
		}
		source := "const view = (h: any, dialog: any, menu: any, tabs: any) => @(h){ " + element + " }\n"
		file, out := parseVibex(source)
		reported := false
		for _, d := range file.Diagnostics() {
			if d.Source() != "EK" || d.Code() != 7611 {
				t.Fatalf("unexpected diagnostic %v in:\n%s", d, source)
			}
			reported = true
		}
		if reported != (attrs != "") {
			t.Fatalf("EK7611 reported=%v for attributes %q\nsource:\n%s\noutput:\n%s", reported, attrs, source, out)
		}
		if attrs == "" && !strings.Contains(out, tagName+"(") {
			t.Fatalf("want the part call %s(...):\n%s", tagName, out)
		}
	})
}

var (
	tsrxImportSpecs = []string{"@effect/ui/html", "@effect/ui", "@effect/ui-opentui"}
	tsrxImportViews = []string{
		"function view(h) { return @{ <%s/> } }",
		"const view = (h: any) => @{ <%s class=\"a\">text</%s> }",
		"export function view(h: any, n: number) { const m = n + 1; return @{ <%s>{m}</%s> } }",
		"const view = (h: any) => @{ @if (cond) { <%s/> } @else { <%s>no</%s> } }",
		"const page = { view: (h: any, model: number) => @{ <%s>{model}</%s> } }",
	}
)

// FuzzTsrxImportPosition generates a view, filler declarations and the
// position of the @effect/ui import among them. Builder eligibility is a
// property of the whole module, so the emitted view must be the same as with
// the import first, and both must call the builder.
func FuzzTsrxImportPosition(f *testing.F) {
	startShortBudget(f)
	for i := range uint8(60) {
		f.Add(i, i/5, i/3, i/2, i)
	}
	f.Fuzz(func(t *testing.T, view, position, spec, tag, fillers uint8) {
		tagName := tsrxBindTags[int(tag)%len(tsrxBindTags)]
		viewSource := strings.ReplaceAll(tsrxImportViews[int(view)%len(tsrxImportViews)], "%s", tagName)
		count := int(fillers)%4 + 1
		viewAt := int(fillers>>4) % (count + 1)
		lines := []string{}
		for i := range count + 1 {
			if i == viewAt {
				lines = append(lines, viewSource)
			}
			if i < count {
				lines = append(lines, "const filler"+string(rune('a'+i))+" = "+string(rune('0'+i)))
			}
		}
		imp := "import { Html } from \"" + tsrxImportSpecs[int(spec)%len(tsrxImportSpecs)] + "\""
		at := int(position) % (len(lines) + 1)
		moved := append(append(append([]string{}, lines[:at]...), imp), lines[at:]...)
		first := append([]string{imp}, lines...)
		fileFirst, outFirst := parseVibex(strings.Join(first, "\n") + "\n")
		fileMoved, outMoved := parseVibex(strings.Join(moved, "\n") + "\n")
		if len(fileFirst.Diagnostics()) != 0 || len(fileMoved.Diagnostics()) != 0 {
			t.Fatalf("unexpected syntax errors %v / %v in:\n%s", fileFirst.Diagnostics(), fileMoved.Diagnostics(), strings.Join(moved, "\n"))
		}
		printedImport := strings.Join(strings.Fields(imp), " ") + ";"
		bodyFirst := strings.Replace(outFirst, printedImport, "", 1)
		bodyMoved := strings.Replace(outMoved, printedImport, "", 1)
		if !strings.Contains(bodyFirst, "h."+tagName) || !strings.Contains(bodyMoved, "h."+tagName) {
			t.Fatalf("want the builder call h.%s in both:\nimport first:\n%s\nimport at %d:\n%s", tagName, outFirst, at, outMoved)
		}
		if strings.Join(strings.Fields(bodyFirst), " ") != strings.Join(strings.Fields(bodyMoved), " ") {
			t.Fatalf("the import position changed the lowering:\nimport first:\n%s\nimport at %d:\n%s", outFirst, at, outMoved)
		}
	})
}
