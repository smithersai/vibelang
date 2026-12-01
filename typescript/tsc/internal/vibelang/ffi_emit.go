package vibelang

import (
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// VIP-81: what `import { add } from "./math.c" with { type: "ffi" }` emits.
// Writing the file's JavaScript builds the native source into a shared
// library under `.vibe/ffi-cache`, and the import becomes one binding per
// imported name, over the signature extracted from the source:
//
//	const add = runtime.$foreign(new URL("../.vibe/ffi-cache/libmath-1f0c….so", import.meta.url), "add", ["i32", "i32"], "i32", "pure")
//
// The library is named relative to the emitted module, so the output and
// the cache move together and the JavaScript holds no path of the machine
// that built it.
//
// A source that does not build is an error of the emit (EK8103): there is no
// library whose exports the extracted signatures could describe. Checking
// alone builds nothing.

// ffiEmittedPaths holds where the JavaScript of each file with FFI imports is
// being written, from the emit hook to the file's lowering.
var ffiEmittedPaths sync.Map // *ast.SourceFile -> string

var ffiSourceNotBuilt = EK8103.With("Native source {0} could not be built into a shared library: {1}.")

func init() {
	compiler.RegisterScriptEmitDiagnosticsHook(ffiEmitDiagnostics)
}

// ffiCacheDir is `.vibe/ffi-cache` in the project's directory, or beside
// file when the program has no configuration file.
func ffiCacheDir(options *core.CompilerOptions, file *ast.SourceFile) string {
	base := tspath.GetDirectoryPath(string(file.FileName()))
	if options != nil && options.ConfigFilePath != "" {
		base = options.ConfigFilePath.Directory().AsString()
	}
	return filepath.Join(base, ".vibe", "ffi-cache")
}

// ffiImportSource is the native source file an FFI import names.
func ffiImportSource(file *ast.SourceFile, stmt *ast.Node) (string, bool) {
	spec := stmt.AsImportDeclaration().ModuleSpecifier
	if spec == nil || !ast.IsStringLiteralLike(spec) {
		return "", false
	}
	return filepath.Clean(filepath.Join(tspath.GetDirectoryPath(string(file.FileName())), spec.Text())), true
}

// ffiEmitDiagnostics builds the native source of every FFI import of file
// and reports the ones that do not build.
func ffiEmitDiagnostics(options *core.CompilerOptions, file *ast.SourceFile, jsFilePath string) []*ast.Diagnostic {
	if !isVibeLangFile(file) || !slices.ContainsFunc(file.Statements.Nodes, isFfiImport) {
		return nil
	}
	ffiEmittedPaths.Store(file, jsFilePath)
	var diags []*ast.Diagnostic
	for _, stmt := range file.Statements.Nodes {
		if !isFfiImport(stmt) {
			continue
		}
		source, ok := ffiImportSource(file, stmt)
		if !ok {
			continue
		}
		if _, err := ExtractFfiExportsForFile(source); err != nil {
			continue // the checker reported it (collectFfiImports)
		}
		if _, err := CompileFfiSource(source, ffiCacheDir(options, file)); err != nil {
			spec := stmt.AsImportDeclaration().ModuleSpecifier
			if d := newDiagnosticAt(options, file, scanner.GetErrorRangeForNode(file, spec), ffiSourceNotBuilt, spec.Text(), err.Error()); d != nil {
				diags = append(diags, d)
			}
		}
	}
	return diags
}

// visitFfiImport replaces an FFI import with the bindings of its names. A
// name the source does not export, and a source that did not build, were
// reported; they leave no binding.
func (tx *lowering) visitFfiImport(node *ast.Node) *ast.Node {
	file := ast.GetSourceFileOfNode(node)
	source, ok := ffiImportSource(file, node)
	if !ok {
		return tx.EmitContext().NewNotEmittedStatement(node)
	}
	exports, err := ExtractFfiExportsForFile(source)
	if err != nil {
		return tx.EmitContext().NewNotEmittedStatement(node)
	}
	library, err := CompileFfiSource(source, tx.ffiCache)
	if err != nil {
		return tx.EmitContext().NewNotEmittedStatement(node)
	}
	f := tx.Factory()
	var declarations []*ast.Node
	for _, name := range ffiImportedNames(node) {
		fn, ok := exports[name.exported]
		if !ok {
			continue
		}
		declarations = append(declarations, f.NewVariableDeclaration(f.NewIdentifier(name.local), nil, nil, tx.ffiSourceBinding(tx.ffiLibraryReference(file, library), fn)))
	}
	if len(declarations) == 0 {
		return tx.EmitContext().NewNotEmittedStatement(node)
	}
	list := f.NewVariableDeclarationList(f.NewNodeList(declarations), ast.NodeFlagsConst)
	return f.NewVariableStatement(nil, list)
}

// ffiLibraryReference writes how the emitted module names the built library:
// `new URL("<relative path>", import.meta.url)`, with CommonJS's own module
// URL in a CommonJS module, or the library's path when the emit did not say
// where the module is written.
func (tx *lowering) ffiLibraryReference(file *ast.SourceFile, library string) *ast.Node {
	f := tx.Factory()
	emitted, _ := ffiEmittedPaths.Load(file)
	jsFilePath, _ := emitted.(string)
	relative, err := filepath.Rel(filepath.Dir(jsFilePath), library)
	if jsFilePath == "" || err != nil {
		return f.NewStringLiteral(library, ast.TokenFlagsNone)
	}
	relative = filepath.ToSlash(relative)
	if !strings.HasPrefix(relative, ".") {
		relative = "./" + relative
	}
	var base *ast.Node
	if tx.commonJS {
		url := f.NewCallExpression(f.NewIdentifier("require"), nil, nil, f.NewNodeList([]*ast.Node{f.NewStringLiteral("node:url", ast.TokenFlagsNone)}), ast.NodeFlagsNone)
		base = f.NewCallExpression(f.NewPropertyAccessExpression(url, nil, f.NewIdentifier("pathToFileURL"), ast.NodeFlagsNone), nil, nil, f.NewNodeList([]*ast.Node{f.NewIdentifier("__filename")}), ast.NodeFlagsNone)
	} else {
		meta := f.NewMetaProperty(ast.KindImportKeyword, f.NewIdentifier("meta"))
		base = f.NewPropertyAccessExpression(meta, nil, f.NewIdentifier("url"), ast.NodeFlagsNone)
	}
	return f.NewNewExpression(f.NewIdentifier("URL"), nil, f.NewNodeList([]*ast.Node{f.NewStringLiteral(relative, ast.TokenFlagsNone), base}))
}

// ffiSourceBinding writes `runtime.$foreign(library, name, [params], returns, "pure")`.
func (tx *lowering) ffiSourceBinding(library *ast.Node, fn FfiExportedFunc) *ast.Node {
	f := tx.Factory()
	text := func(value string) *ast.Node { return f.NewStringLiteral(value, ast.TokenFlagsNone) }
	params := make([]*ast.Node, 0, len(fn.Params))
	for _, param := range fn.Params {
		params = append(params, text(param.Type))
	}
	returns := fn.Return
	if returns == "" {
		returns = "void"
	}
	return tx.runtimeCall("$foreign", library, text(fn.Name), f.NewArrayLiteralExpression(f.NewNodeList(params), false), text(returns), text("pure"))
}

type ffiImportedName struct{ local, exported string }

// ffiImportedNames lists the names of `import { a, b as c } from ...`.
func ffiImportedNames(stmt *ast.Node) []ffiImportedName {
	clause := stmt.AsImportDeclaration().ImportClause
	if clause == nil || clause.AsImportClause().NamedBindings == nil {
		return nil
	}
	named := clause.AsImportClause().NamedBindings
	if !ast.IsNamedImports(named) || named.AsNamedImports().Elements == nil {
		return nil
	}
	var names []ffiImportedName
	for _, elem := range named.AsNamedImports().Elements.Nodes {
		spec := elem.AsImportSpecifier()
		name := ffiImportedName{local: spec.Name().Text(), exported: spec.Name().Text()}
		if spec.PropertyName != nil {
			name.exported = spec.PropertyName.Text()
		}
		names = append(names, name)
	}
	return names
}
