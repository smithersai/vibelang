package vibelang

import (
	"net/url"
	"path/filepath"
	"slices"
	"strings"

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
// The bindings stand with the module's imports, ahead of every statement of
// the source, because an import is bound before the module's first statement
// runs wherever the source writes it.
//
// The library is named relative to the emitted module, so the output and
// the cache move together and the JavaScript holds no path of the machine
// that built it.
//
// A source that does not build is an error of the emit (EK8103): there is no
// library whose exports the extracted signatures could describe. So is an
// imported name the built library does not export: the source declares the
// function and never defines it. Checking alone builds nothing.

// ffiEmit is what one emit of one file knows about its FFI imports: where
// the file's JavaScript is written, and the library built from each native
// source. The emit hook makes it and the file's lowering reads it
// (transformers.TransformOptions.EmitStates); nothing outlives the emit.
type ffiEmit struct {
	jsFilePath string
	libraries  map[string]string // native source path -> built library path
}

var (
	ffiSourceNotBuilt   = EK8103.With("Native source {0} could not be built into a shared library: {1}.")
	ffiSymbolNotDefined = EK8103.With("Native source {1} declares `{0}` and the library built from it does not export it: the function has no definition, or is not visible outside the library.")
)

func init() {
	compiler.RegisterScriptEmitDiagnosticsHook(ffiEmitDiagnostics)
	compiler.RegisterScriptEmitInputsHook(hasFfiImport)
}

// hasFfiImport reports whether file imports a native source. Its JavaScript
// names the library built from that source, the headers it includes and the
// toolchain, none of which an incremental program watches, so every emit
// writes it again.
func hasFfiImport(file *ast.SourceFile) bool {
	return isVibeLangFile(file) && slices.ContainsFunc(file.Statements.Nodes, isFfiImport)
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

// ffiEmitDiagnostics builds the native source of every FFI import of file,
// once per source, and reports the ones that do not build and the imported
// names the built library does not export.
func ffiEmitDiagnostics(options *core.CompilerOptions, file *ast.SourceFile, jsFilePath string) (any, []*ast.Diagnostic) {
	if !hasFfiImport(file) {
		return nil, nil
	}
	emit := &ffiEmit{jsFilePath: jsFilePath, libraries: map[string]string{}}
	failed := map[string]bool{}
	var diags []*ast.Diagnostic
	add := func(node *ast.Node, m *Message, args ...any) {
		if d := newDiagnosticAt(options, file, scanner.GetErrorRangeForNode(file, node), m, args...); d != nil {
			diags = append(diags, d)
		}
	}
	for _, stmt := range file.Statements.Nodes {
		if !isFfiImport(stmt) {
			continue
		}
		source, ok := ffiImportSource(file, stmt)
		if !ok || failed[source] {
			continue
		}
		exports, err := ExtractFfiExportsForFile(source)
		if err != nil {
			continue // the checker reported it (reportFfiImports)
		}
		if emit.libraries[source] == "" {
			library, err := CompileFfiSource(source, ffiCacheDir(options, file))
			if err != nil {
				failed[source] = true
				spec := stmt.AsImportDeclaration().ModuleSpecifier
				add(spec, ffiSourceNotBuilt, spec.Text(), err.Error())
				continue
			}
			emit.libraries[source] = library
		}
		defined, ok := ffiLibraryExports(emit.libraries[source])
		for _, name := range ffiImportSpecifiers(stmt) {
			if _, extracted := exports[name.exported]; ok && extracted && !defined[name.exported] {
				add(name.node, ffiSymbolNotDefined, name.exported, stmt.AsImportDeclaration().ModuleSpecifier.Text())
			}
		}
	}
	return emit, diags
}

// ffiEmitState finds the emit's FFI state among the states of the emit hooks.
func ffiEmitState(states []any) *ffiEmit {
	for _, state := range states {
		if emit, ok := state.(*ffiEmit); ok {
			return emit
		}
	}
	return nil
}

// ffiLibrary is the library built from source for this emit. A lowering that
// runs without the emit hook builds the source itself.
func (tx *lowering) ffiLibrary(source string) (string, bool) {
	if tx.ffi != nil {
		library := tx.ffi.libraries[source]
		return library, library != ""
	}
	library, err := CompileFfiSource(source, tx.ffiCache)
	return library, err == nil
}

// visitFfiImport removes an FFI import and queues the bindings of its names
// for the head of the module (visitSourceFile). A name the source does not
// export, and a source that did not build, were reported; they leave no
// binding.
func (tx *lowering) visitFfiImport(node *ast.Node) *ast.Node {
	removed := tx.EmitContext().NewNotEmittedStatement(node)
	file := ast.GetSourceFileOfNode(node)
	source, ok := ffiImportSource(file, node)
	if !ok {
		return removed
	}
	exports, err := ExtractFfiExportsForFile(source)
	if err != nil {
		return removed
	}
	library, ok := tx.ffiLibrary(source)
	if !ok {
		return removed
	}
	f := tx.Factory()
	var declarations []*ast.Node
	for _, name := range ffiImportSpecifiers(node) {
		fn, ok := exports[name.exported]
		if !ok {
			continue
		}
		declarations = append(declarations, f.NewVariableDeclaration(f.NewIdentifier(name.local), nil, nil, tx.ffiSourceBinding(tx.ffiLibraryReference(library), fn)))
	}
	if len(declarations) != 0 {
		list := f.NewVariableDeclarationList(f.NewNodeList(declarations), ast.NodeFlagsConst)
		tx.ffiBindings = append(tx.ffiBindings, f.NewVariableStatement(nil, list))
	}
	return removed
}

// ffiURLPath writes a relative filesystem path as the path of a relative
// URL: each segment percent-encoded, so a `#`, `?` or `%` in a directory or
// file name stays part of the name, and the separators kept.
func ffiURLPath(relative string) string {
	segments := strings.Split(filepath.ToSlash(relative), "/")
	for i, segment := range segments {
		segments[i] = url.PathEscape(segment)
	}
	joined := strings.Join(segments, "/")
	if !strings.HasPrefix(joined, ".") {
		joined = "./" + joined
	}
	return joined
}

// ffiLibraryReference writes how the emitted module names the built library:
// `new URL("<relative path>", import.meta.url)`, with CommonJS's own module
// URL in a CommonJS module, or the library's path when the emit did not say
// where the module is written.
func (tx *lowering) ffiLibraryReference(library string) *ast.Node {
	f := tx.Factory()
	jsFilePath := ""
	if tx.ffi != nil {
		jsFilePath = tx.ffi.jsFilePath
	}
	relative, err := filepath.Rel(filepath.Dir(jsFilePath), library)
	if jsFilePath == "" || err != nil {
		return f.NewStringLiteral(library, ast.TokenFlagsNone)
	}
	relative = ffiURLPath(relative)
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
