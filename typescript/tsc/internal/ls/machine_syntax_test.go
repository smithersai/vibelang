package ls_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/ls/lsconv"
	"github.com/microsoft/TypeScript/tsc/internal/lsp/lsproto"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangfmt"
)

const machineDocumentConfig = `{"compilerOptions":{"target":"esnext","module":"esnext","moduleResolution":"bundler","noEmit":true,"strict":true,"skipLibCheck":true},"files":["doc.vibe"]}`

const machineDocumentSource = "ef findName(id:string):string!!{\n unint{\n  intr{return id}\n }\n}\n" +
	"ef* ticks(n:number){\n for(let i=0;i<n;i++){yield i}\n}\n" +
	"class Greeter{\n ef greet(id:string){return findName(id)}\n}\n" +
	"export ef main(){\n const ef=1\n return [try new Greeter().greet(\"1\"),ef]\n}\n"

// machineDocumentMessages returns the semantic diagnostics of text as
// doc.vibe, and fails on a syntax error.
func machineDocumentMessages(t *testing.T, text string) []string {
	t.Helper()
	_, p, _ := projectService(t, map[string]string{"/project/tsconfig.json": machineDocumentConfig, "/project/doc.vibe": text})
	file := p.GetSourceFile("/project/doc.vibe")
	if syntax := p.GetSyntacticDiagnostics(t.Context(), file); len(syntax) != 0 {
		t.Fatalf("syntax error: %s\n%s", syntax[0].String(), text)
	}
	var found []string
	for _, diagnostic := range p.GetSemanticDiagnostics(t.Context(), file) {
		found = append(found, diagnostic.String())
	}
	return found
}

// The language service reads a machine-form file (VIP-82) as it reads the
// human form: no diagnostic of its own and the same symbols.
func TestMachineSyntaxDocument(t *testing.T) {
	source := machineDocumentSource
	human, err := vibelangfmt.Convert("doc.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeHuman})
	if err != nil {
		t.Fatal(err)
	}
	// This project has no effect package, so both forms report its absence;
	// the machine form must report nothing else.
	if machine, long := machineDocumentMessages(t, source), machineDocumentMessages(t, human); !slices.Equal(machine, long) {
		t.Errorf("the machine form reports %q, the human form %q", machine, long)
	}

	service, _, _ := projectService(t, map[string]string{"/project/tsconfig.json": machineDocumentConfig, "/project/doc.vibe": source})
	uri := lsconv.FileNameToDocumentURI(tspath.RootedFilePath("/project/doc.vibe"))
	capabilities := &lsproto.ResolvedClientCapabilities{}
	capabilities.TextDocument.DocumentSymbol.HierarchicalDocumentSymbolSupport = true
	symbols, err := service.ProvideDocumentSymbols(lsproto.WithClientCapabilities(t.Context(), capabilities), uri)
	if err != nil || symbols.DocumentSymbols == nil {
		t.Fatalf("document symbols: %v", err)
	}
	var names []string
	for _, symbol := range *symbols.DocumentSymbols {
		names = append(names, symbol.Name)
		if symbol.Name == "Greeter" && symbol.Children != nil {
			for _, child := range *symbol.Children {
				names = append(names, "Greeter."+child.Name)
			}
		}
	}
	for _, want := range []string{"findName", "ticks", "Greeter", "Greeter.greet", "main"} {
		if !slices.Contains(names, want) {
			t.Errorf("document symbols %v lack %s", names, want)
		}
	}
}

// References resolve from the name after ef, and formatting a machine-form
// file keeps its machine spellings.
func TestMachineSyntaxReferencesAndFormat(t *testing.T) {
	source := machineDocumentSource
	service, p, converters := projectService(t, map[string]string{"/project/tsconfig.json": machineDocumentConfig, "/project/doc.vibe": source})
	file := p.GetSourceFile("/project/doc.vibe")
	uri := lsconv.FileNameToDocumentURI(tspath.RootedFilePath("/project/doc.vibe"))
	declaration, _ := converters.ToLSPPosition(file, core.TextPos(strings.Index(source, "findName")))
	references, err := service.ProvideReferences(t.Context(), &lsproto.ReferenceParams{
		TextDocument: lsproto.TextDocumentIdentifier{Uri: uri}, Position: declaration,
		Context: &lsproto.ReferenceContext{IncludeDeclaration: true},
	}, nil)
	if err != nil || references.Locations == nil {
		t.Fatalf("references: %v", err)
	}
	if got := len(*references.Locations); got != 2 {
		t.Errorf("references to findName = %d, want its declaration after ef and its call", got)
	}

	formatted, err := service.ProvideFormatDocument(t.Context(), uri, &lsproto.FormattingOptions{TabSize: 2, InsertSpaces: true})
	if err != nil || formatted.TextEdits == nil {
		t.Fatalf("format: %v", err)
	}
	text := applyModuleEdits(source, *formatted.TextEdits)
	for _, want := range []string{"ef findName(", "ef* ticks(", "ef greet(", "export ef main(", "unint {", "intr {", "const ef"} {
		if !strings.Contains(text, want) {
			t.Errorf("formatted text lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "effect function") || strings.Contains(text, "uninterruptible") {
		t.Errorf("format rewrote a machine spelling:\n%s", text)
	}
}
