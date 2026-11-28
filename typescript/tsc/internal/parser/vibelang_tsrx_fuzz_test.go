package parser_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// FuzzVibeLangTsrxParser ensures arbitrary TSRX/.vibex inputs never panic,
// never loop infinitely, and always produce printable ASTs.
func FuzzVibeLangTsrxParser(f *testing.F) {
	seeds := []string{
		`import { Html } from "@effect/ui/html"; const f = (h: any) => @{ <div class="a">Hi</div> }`,
		`const f = (h: any) => @(h){ @if (a) { <p>1</p> } @else if (b) { <p>2</p> } @else { <p>3</p> } }`,
		`const f = (h: any) => @(h){ @for (const x of xs; index i; key x.id) { <li>{i}{x}</li> } @empty { <li>0</li> } }`,
		`const f = (h: any) => @(h){ @switch (s) { @case "a": { <span/> } @default: { <div/> } } }`,
		`const f = (h: any) => @(h){ @try { <span/> } @pending { <p>...</p> } @catch (e) { <p>{e}</p> } }`,
		`const f = (h: any) => @(h){ <><style>.a { color: red; }</style><div class="a">user@a.com @effect/ui</div></> }`,
		`const f = (h: any) => @(h){ <button on:click:prevent={m} on:keydown:always={k} {...rest} /> }`,
		`const f = (h: any) => @(h){ <script>if (a < b) { log("@if") }</script> }`,
		`const f = (h: any) => @{}`,
		`const f = (h: any) => @(`,
		`const f = (h: any) => @(h){ @if (`,
		`const f = (h: any) => @(h){ @for (`,
		`const f = (h: any) => @(h){ @switch (x) { @`,
		`const f = (h: any) => @(h){ <style>unclosed`,
		`const f = (h: any) => @(h){ <Comp x={} /> }`,
		`const f = () => @{ <><style>.a { color: red; }</style><div /></> }`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, input string) {
		for _, tc := range []struct {
			name string
			kind core.ScriptKind
		}{
			{"/fuzz.vibex", core.ScriptKindTSX},
			{"/fuzz.vibe", core.ScriptKindTS},
		} {
			file := parser.ParseSourceFile(ast.SourceFileParseOptions{
				FileName: tspath.RootedFilePathFromAbsolute(tc.name),
				PathKey:  tspath.PathKey(tc.name),
			}, input, tc.kind)
			if file == nil {
				t.Fatalf("ParseSourceFile returned nil for %s", tc.name)
			}
			p := printer.NewPrinter(printer.PrinterOptions{}, printer.PrintHandlers{}, nil)
			_ = p.EmitSourceFile(file)
		}
	})
}
