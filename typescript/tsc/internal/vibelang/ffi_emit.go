package vibelang

import (
	"path/filepath"
	"slices"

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
//	const add = runtime.$foreign("/project/.vibe/ffi-cache/libmath-1f0c….so", "add", ["i32", "i32"], "i32", "pure")
//
// A source that does not build is an error of the emit (EK8103): there is no
// library whose exports the extracted signatures could describe. Checking
// alone builds nothing.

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
func ffiEmitDiagnostics(options *core.CompilerOptions, file *ast.SourceFile) []*ast.Diagnostic {
	if !isVibeLangFile(file) || !slices.ContainsFunc(file.Statements.Nodes, isFfiImport) {
		return nil
	}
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
		declarations = append(declarations, f.NewVariableDeclaration(f.NewIdentifier(name.local), nil, nil, tx.ffiSourceBinding(library, fn)))
	}
	if len(declarations) == 0 {
		return tx.EmitContext().NewNotEmittedStatement(node)
	}
	list := f.NewVariableDeclarationList(f.NewNodeList(declarations), ast.NodeFlagsConst)
	return f.NewVariableStatement(nil, list)
}

// ffiSourceBinding writes `runtime.$foreign(library, name, [params], returns, "pure")`.
func (tx *lowering) ffiSourceBinding(library string, fn FfiExportedFunc) *ast.Node {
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
	return tx.runtimeCall("$foreign", text(library), text(fn.Name), f.NewArrayLiteralExpression(f.NewNodeList(params), false), text(returns), text("pure"))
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
