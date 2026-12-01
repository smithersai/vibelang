package vibelangaot

import (
	"fmt"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/binder"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// AnalyzeOptions configures multi-module loading.
type AnalyzeOptions struct {
	// ReadFile returns the text of an absolute slash-separated path. Nil reads
	// from disk.
	ReadFile func(path string) (string, error)
}

// moduleLoader resolves a local import graph and records files in
// dependency-first (topological) order.
type moduleLoader struct {
	read  func(string) (string, error)
	state map[string]int // 1 = visiting, 2 = done
	stack []string
	order []*ast.SourceFile
}

// LoadAndAnalyze loads entryPath and every module it imports through local
// relative specifiers, then analyzes them as one program.
func LoadAndAnalyze(entryPath string, opts AnalyzeOptions) (*Program, error) {
	abs, err := filepath.Abs(entryPath)
	if err != nil {
		return nil, err
	}
	return analyzeGraph(filepath.ToSlash(abs), opts)
}

// AnalyzeFiles analyzes an in-memory module graph keyed by absolute
// slash-separated paths, starting at entryPath.
func AnalyzeFiles(files map[string]string, entryPath string, opts AnalyzeOptions) (*Program, error) {
	opts.ReadFile = func(p string) (string, error) {
		if text, ok := files[p]; ok {
			return text, nil
		}
		return "", os.ErrNotExist
	}
	return analyzeGraph(path.Clean(entryPath), opts)
}

func analyzeGraph(entry string, opts AnalyzeOptions) (*Program, error) {
	read := opts.ReadFile
	if read == nil {
		read = func(p string) (string, error) {
			b, err := os.ReadFile(filepath.FromSlash(p))
			return string(b), err
		}
	}
	l := &moduleLoader{read: read, state: map[string]int{}}
	if err := l.visit(entry); err != nil {
		return nil, err
	}
	if err := checkCollisions(l.order); err != nil {
		return nil, err
	}
	for i, file := range l.order {
		rewritten, err := rewriteLocalAliases(file)
		if err != nil {
			return nil, err
		}
		l.order[i] = rewritten
	}
	deduplicateExternalImports(l.order)
	entryFile := l.order[len(l.order)-1]
	p, err := Analyze(entryFile, l.order)
	if err != nil {
		return nil, err
	}
	p.TopLevelStmts = slices.DeleteFunc(p.TopLevelStmts, func(stmt *ast.Node) bool {
		return isLocalSpecifier(moduleSpecifierOf(stmt))
	})
	return p, nil
}

func (l *moduleLoader) visit(file string) error {
	switch l.state[file] {
	case 1:
		return fmt.Errorf("import cycle: %s -> %s", strings.Join(l.stack, " -> "), file)
	case 2:
		return nil
	}
	text, err := l.read(file)
	if err != nil {
		return fmt.Errorf("cannot read module %s: %w", file, err)
	}
	l.state[file] = 1
	l.stack = append(l.stack, file)
	sf := parseModule(file, text)
	for _, spec := range ModuleSpecifiers(sf) {
		if !isLocalSpecifier(spec) {
			continue
		}
		dep, err := l.resolve(path.Dir(file), spec)
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		if err := l.visit(dep); err != nil {
			return err
		}
	}
	l.stack = l.stack[:len(l.stack)-1]
	l.state[file] = 2
	l.order = append(l.order, sf)
	return nil
}

// resolve maps a relative specifier to the first existing candidate module.
func (l *moduleLoader) resolve(dir, spec string) (string, error) {
	base := path.Join(dir, spec)
	stem := strings.TrimSuffix(base, path.Ext(base))
	candidates := []string{base, base + ".vibe", base + ".ts", base + "/index.vibe", base + "/index.ts"}
	if path.Ext(base) == ".js" {
		candidates = append(candidates, stem+".ts", stem+".vibe")
	}
	for _, c := range candidates {
		if !isModuleFile(c) {
			continue
		}
		if _, ok := l.state[c]; ok {
			return c, nil
		}
		if _, err := l.read(c); err == nil {
			return c, nil
		}
	}
	return "", fmt.Errorf("cannot resolve import %q", spec)
}

func isModuleFile(p string) bool {
	switch path.Ext(p) {
	case ".vibe", ".vibex", ".ts", ".tsx":
		return true
	}
	return false
}

func parseModule(file, text string) *ast.SourceFile {
	opts := ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePath(file),
		PathKey:  tspath.PathKey(file),
	}
	switch path.Ext(file) {
	case ".vibe", ".vibex":
		sf, _ := parser.ParseVibeLangSyntax(opts, text)
		return sf
	case ".tsx":
		return parser.ParseSourceFile(opts, text, core.ScriptKindTSX)
	default:
		return parser.ParseSourceFile(opts, text, core.ScriptKindTS)
	}
}

// ModuleSpecifiers lists the string specifiers of every import and re-export
// declaration in file, in source order.
func ModuleSpecifiers(file *ast.SourceFile) []string {
	var out []string
	for _, stmt := range file.Statements.Nodes {
		if spec := moduleSpecifierOf(stmt); spec != "" {
			out = append(out, spec)
		}
	}
	return out
}

// ModuleSpecifierOf returns the string specifier of an import or re-export
// declaration, or "" for any other statement.
func ModuleSpecifierOf(stmt *ast.Node) string {
	return moduleSpecifierOf(stmt)
}

func moduleSpecifierOf(stmt *ast.Node) string {
	var spec *ast.Node
	switch stmt.Kind {
	case ast.KindImportDeclaration:
		spec = stmt.AsImportDeclaration().ModuleSpecifier
	case ast.KindExportDeclaration:
		spec = stmt.AsExportDeclaration().ModuleSpecifier
	}
	if spec == nil || spec.Kind != ast.KindStringLiteral {
		return ""
	}
	return spec.Text()
}

func isLocalSpecifier(spec string) bool {
	return strings.HasPrefix(spec, "./") || strings.HasPrefix(spec, "../")
}

// IsEffectSpecifier reports whether spec names the Effect 4 package family.
func IsEffectSpecifier(spec string) bool {
	return spec == "effect" || strings.HasPrefix(spec, "effect/") || strings.HasPrefix(spec, "@effect/")
}

// Rewrite named aliases before dropping the relative imports that declare them.
func rewriteLocalAliases(file *ast.SourceFile) (*ast.SourceFile, error) {
	binder.BindSourceFile(file)
	type edit struct {
		end  int
		text string
	}
	edits := map[int]edit{}
	var conflict string
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsIdentifier(n) && isReferencePosition(n) {
			decl := lexicalBinding(n)
			if decl == nil || decl.Kind != ast.KindImportSpecifier || ast.IsTypeOnlyImportDeclaration(decl) {
				return false
			}
			original := decl.AsImportSpecifier().PropertyName
			if original == nil || !ast.IsIdentifier(original) || !isLocalSpecifier(moduleSpecifierOf(decl.Parent.Parent.Parent)) {
				return false
			}
			to := original.Text()
			if other := bindingNamed(n.Parent, to); other != nil && other.Parent != decl.Parent {
				conflict = to
				return true
			}
			start := n.End() - len(n.Text())
			if start >= 0 && n.End() <= len(file.Text()) && file.Text()[start:n.End()] == n.Text() {
				if n.Parent.Kind == ast.KindShorthandPropertyAssignment {
					to = n.Text() + ": " + to
				}
				edits[start] = edit{n.End(), to}
			}
		}
		return n.ForEachChild(visit)
	}
	if file.AsNode().ForEachChild(visit) {
		return nil, fmt.Errorf("%s: local import alias would be shadowed by binding %q", file.FileName(), conflict)
	}
	if len(edits) == 0 {
		return file, nil
	}
	var text strings.Builder
	offset := 0
	for _, start := range slices.Sorted(maps.Keys(edits)) {
		e := edits[start]
		text.WriteString(file.Text()[offset:start])
		text.WriteString(e.text)
		offset = e.end
	}
	text.WriteString(file.Text()[offset:])
	return parseModule(string(file.FileName()), text.String()), nil
}

func deduplicateExternalImports(files []*ast.SourceFile) {
	seen := map[string]bool{}
	print := printer.NewPrinter(printer.PrinterOptions{RemoveComments: true}, printer.PrintHandlers{}, printer.NewEmitContext())
	for _, f := range files {
		f.Statements.Nodes = slices.DeleteFunc(f.Statements.Nodes, func(s *ast.Node) bool {
			if s.Kind != ast.KindImportDeclaration || isLocalSpecifier(moduleSpecifierOf(s)) {
				return false
			}
			key := print.Emit(s, f)
			duplicate := seen[key]
			seen[key] = true
			return duplicate
		})
	}
}

// checkCollisions rejects two modules declaring the same top-level value name,
// because merged modules share one AOT namespace.
func checkCollisions(files []*ast.SourceFile) error {
	owner := map[string]string{}
	for _, f := range files {
		for _, name := range topLevelValueNames(f) {
			file := string(f.FileName())
			if prev, ok := owner[name]; ok && prev != file {
				return fmt.Errorf("duplicate top-level declaration %q in %s and %s", name, prev, file)
			}
			owner[name] = file
		}
	}
	return nil
}

func topLevelValueNames(f *ast.SourceFile) []string {
	var names []string
	for _, stmt := range f.Statements.Nodes {
		switch stmt.Kind {
		case ast.KindFunctionDeclaration, ast.KindClassDeclaration:
			if stmt.Name() != nil {
				names = append(names, stmt.Name().Text())
			}
		case ast.KindVariableStatement:
			list := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
			for _, d := range list.Declarations.Nodes {
				if n := d.Name(); n != nil && n.Kind == ast.KindIdentifier {
					names = append(names, n.Text())
				}
			}
		}
	}
	return names
}
