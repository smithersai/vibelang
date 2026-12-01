package parser_test

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

func parseAndPrintVibex(t *testing.T, source string) (*ast.SourceFile, string) {
	t.Helper()
	file := parser.ParseSourceFile(ast.SourceFileParseOptions{
		FileName: "/app.vibex",
		PathKey:  "/app.vibex",
	}, source, core.ScriptKindTSX)
	p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
	return file, p.EmitSourceFile(file)
}

func compactPrint(s string) string {
	fields := strings.Fields(s)
	joined := strings.Join(fields, " ")
	joined = strings.ReplaceAll(joined, ". ", ".")
	joined = strings.ReplaceAll(joined, " .", ".")
	return joined
}

func TestVibeLangTsrxBuilderLowering(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"

const view = (h: Html.H<string>, items: ReadonlyArray<{ id: string; name: string }>) => @{
  const count = items.length
  <main class="page">
    <h1>Uploads ({count})</h1>
    <button on:click="go" on:keydown:prevent={(e) => e.key} aria-label="Go">Start</button>
    <input value="abc" />
    @if (count === 0) {
      <p class="empty">Nothing at user@example.com for @effect/ui</p>
    } @else {
      <ul>
        @for (const item of items; index i; key item.id) {
          <li>{i}: {item.name}</li>
        } @empty {
          <li>None</li>
        }
      </ul>
    }
  </main>
}
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	compact := compactPrint(out)
	for _, want := range []string{
		`h.main.class("page").children(`,
		`h.h1.children("Uploads (", count, ")"),`,
		`h.button.on("click", "go").on("keydown", (e) => e.key, { preventDefault: true }).attr("aria-label", "Go").children("Start")`,
		`h.input.value("abc")`,
		`Nothing at user@example.com for @effect/ui`,
		`Array.from(items)`,
		`.key(item.id)`,
	} {
		if !strings.Contains(compact, want) {
			t.Errorf("lowered output missing %q\ncompact:\n%s", want, compact)
		}
	}
	if strings.Contains(out, `h.input.value("abc").children`) {
		t.Errorf("self-closing void element must not emit .children():\n%s", out)
	}
}

func TestVibeLangTsrxSwitchTryComponentsAndKeepAlive(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"

const view = (h: any, status: "a" | "b") => @{
  <section>
    <NoteEditor key="n1" props={{ id: "1" }} fallback={() => <p>down</p>} />
    <NoteActivity.render key="act" props={{ id: "1" }} />
    <dialog.trigger><button class="btn">Open</button></dialog.trigger>
    {h.keepAlive((s) => @{
      <Profile key="profile" />
    })}
    @switch (status) {
      @case "a": { <span>A</span> }
      @default: { <span>B</span> }
    }
    @try {
      <span>ok</span>
    } @catch (err) {
      <span>err</span>
    }
  </section>
}
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	for _, want := range []string{
		`NoteEditor(h, { key: "n1", props: { id: "1" }, fallback: () => h.p.children("down")`,
		`NoteActivity.render(h, { key: "act", props: { id: "1" }`,
		`dialog.trigger(h.button.class("btn").children("Open"))`,
		`Profile(s, { key: "profile"`,
		`switch (status)`,
		`try {`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("lowered output missing %q\nfull output:\n%s", want, out)
		}
	}
}

func TestVibeLangTsrxScopedStyleAndTheme(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"

const view = (h: any) => @{
  const theme = <style>.card { padding: 8px; }</style>
  <div>
    <style>.row { display: flex; }</style>
    <style apply={theme} />
    <p class={theme.card}>Styled</p>
  </div>
}
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	for _, want := range []string{
		`$class: "tsrx-`,
		`card: "card tsrx-`,
		`as const`,
		`.class(theme.$class)`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("lowered style output missing %q\nfull output:\n%s", want, out)
		}
	}
}

func TestVibeLangTsrxFunctionBodyAndExplicitBuilder(t *testing.T) {
	source := `
export function Row(ui: any, label: string) @(ui){
  const text = label.trim()
  <li class="row">{text}</li>
}
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected parse diagnostics: %v\noutput:\n%s", file.Diagnostics(), out)
	}
	if !strings.Contains(compactPrint(out), `return ui.li.class("row").children(text);`) {
		t.Fatalf("expected direct return of ui.li builder call, got:\n%s", out)
	}
}

// tsrxDiagnosticCases pair a source with the EK76xx code the parser reports.
var tsrxDiagnosticCases = []struct {
	name     string
	fileName string
	kind     core.ScriptKind
	source   string
	wantCode int32
}{
	{
		name:     "empty-code-block",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const x = @{}`,
		wantCode: 7601,
	},
	{
		name:     "invalid-for-option",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const x = @for (const a of xs; bogus 1) { <div /> }`,
		wantCode: 7604,
	},
	{
		name:     "try-without-handler",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const x = @try { <div /> }`,
		wantCode: 7605,
	},
	{
		name:     "invalid-event-modifier",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const f = (h: any) => @(h){ <button on:click:bogus="x">Go</button> }`,
		wantCode: 7606,
	},
	{
		name:     "style-import-rejected",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const f = (h: any) => @(h){ <div><style>@import "./a.css";</style><p>x</p></div> }`,
		wantCode: 7607,
	},
	{
		name:     "style-dollar-class-rejected",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const f = (h: any) => @(h){ const t = <style>.$class { color: red; }</style>; <div /> }`,
		wantCode: 7608,
	},
	{
		name:     "tsrx-in-non-vibex",
		fileName: "/a.vibe",
		kind:     core.ScriptKindTS,
		source:   `const x = @if (true) { 1 }`,
		wantCode: 7610,
	},
	{
		name:     "member-part-attribute",
		fileName: "/a.vibex",
		kind:     core.ScriptKindTSX,
		source:   `const f = (h: any, dialog: any) => @(h){ <dialog.trigger key={nextKey()}><button /></dialog.trigger> }`,
		wantCode: 7611,
	},
}

func TestVibeLangTsrxDiagnostics(t *testing.T) {
	for _, tc := range tsrxDiagnosticCases {
		t.Run(tc.name, func(t *testing.T) {
			file := parser.ParseSourceFile(ast.SourceFileParseOptions{
				FileName: tspath.RootedFilePathFromAbsolute(tc.fileName),
				PathKey:  tspath.PathKey(tc.fileName),
			}, tc.source, tc.kind)
			found := false
			for _, d := range file.Diagnostics() {
				if d.Source() == "EK" && d.Code() == tc.wantCode {
					found = true
					break
				}
			}
			if !found {
				t.Fatalf("expected EK%d, got %v", tc.wantCode, file.Diagnostics())
			}
		})
	}
}

func TestVibeLangTsrxKeepAliveDoesNotShadowMapS(t *testing.T) {
	source := `
import { Html } from "@effect/ui/html"
const view = (h: any, items: string[]) => @{
  <div>{items.map((s) => <span>{s}</span>)}</div>
}
`
	file, out := parseAndPrintVibex(t, source)
	if len(file.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v", file.Diagnostics())
	}
	if !strings.Contains(out, `h.span.children(s)`) {
		t.Fatalf("ordinary .map((s) => ...) must keep outer builder h, got:\n%s", out)
	}
}

func TestVibeLangTsrxImportOrderDoesNotChangeLowering(t *testing.T) {
	imp := `import { Html } from "@effect/ui/html"` + "\n"
	fn := `function view(h) { return @{ <div/> } }` + "\n"
	fileBefore, before := parseAndPrintVibex(t, imp+fn)
	fileAfter, after := parseAndPrintVibex(t, fn+imp)
	if len(fileBefore.Diagnostics()) != 0 || len(fileAfter.Diagnostics()) != 0 {
		t.Fatalf("unexpected diagnostics: %v / %v", fileBefore.Diagnostics(), fileAfter.Diagnostics())
	}
	if !strings.Contains(compactPrint(before), `h.div`) {
		t.Fatalf("import-first module must use the builder:\n%s", before)
	}
	bodyOf := func(out string) string {
		var kept []string
		for _, line := range strings.Split(out, "\n") {
			if !strings.HasPrefix(line, "import ") {
				kept = append(kept, line)
			}
		}
		return compactPrint(strings.Join(kept, "\n"))
	}
	if bodyOf(before) != bodyOf(after) {
		t.Fatalf("import order changed TSRX lowering:\nimport first:\n%s\nimport last:\n%s", before, after)
	}
}
