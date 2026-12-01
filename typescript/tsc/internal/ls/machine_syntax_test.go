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

// The language service reads a machine-form file (VIP-82) as it reads the
// human form: no diagnostic, the same symbols, references from the name
// after ef, and a format that keeps the machine spellings.
func TestMachineSyntaxDocument(t *testing.T) {
	source := "ef findName(id:string):string!!{\n unint{\n  intr{return id}\n }\n}\n" +
		"ef* ticks(n:number){\n for(let i=0;i<n;i++){yield i}\n}\n" +
		"class Greeter{\n ef greet(id:string){return findName(id)}\n}\n" +
		"export ef main(){\n const ef=1\n return [try new Greeter().greet(\"1\"),ef]\n}\n"
	human, err := vibelangfmt.Convert("doc.vibe", source, vibelangfmt.ConvertOptions{To: vibelangfmt.ModeHuman})
	if err != nil {
		t.Fatal(err)
	}
	config := `{"compilerOptions":{"target":"esnext","module":"esnext","moduleResolution":"bundler","noEmit":true,"strict":true,"skipLibCheck":true},"files":["doc.vibe"]}`
	// This project has no effect package, so both forms report its absence;
	// the machine form must report nothing else.
	messages := func(text string) []string {
		_, p, _ := projectService(t, map[string]string{"/project/tsconfig.json": config, "/project/doc.vibe": text})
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
	if machine, long := messages(source), messages(human); !slices.Equal(machine, long) {
		t.Errorf("the machine form reports %q, the human form %q", machine, long)
	}

	service, p, converters := projectService(t, map[string]string{"/project/tsconfig.json": config, "/project/doc.vibe": source})
	file := p.GetSourceFile("/project/doc.vibe")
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
