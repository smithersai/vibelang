package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// VIP-81: what `import { add } from "./math.c" with { type: "ffi" }` binds.
// Each imported name is a function whose type carries the signature
// extracted from the native source. The signature belongs to that type, not
// to the name: `const plus = add`, `{ call: add }` and `apply(add)` hold the
// same function, and a call through any of them is checked (EK8103). A
// parameter or local that happens to be named `add` has its own type.

var ffiImportNotNamed = EK8103.With("A native source import binds the functions it names: write `import { name } from {0} with { type: \"ffi\" }`. A default or namespace import has no native value to bind.")

type ffiStateKey struct{}

// ffiCheckState is what one checker knows about native source imports.
type ffiCheckState struct {
	// bindings holds, per file, the function type of each import specifier's
	// binding. A file without FFI imports has an empty entry.
	bindings map[*ast.SourceFile]map[*ast.Symbol]*checker.Type
	// functions maps each such type to the native function it stands for.
	functions map[*checker.Type]FfiExportedFunc
}

func ffiStateOf(c *checker.Checker) *ffiCheckState {
	return c.ExtensionState(ffiStateKey{}, func() any {
		return &ffiCheckState{
			bindings:  make(map[*ast.SourceFile]map[*ast.Symbol]*checker.Type),
			functions: make(map[*checker.Type]FfiExportedFunc),
		}
	}).(*ffiCheckState)
}

// ffiImportSpecifier is one name of `import { a, b as c } from ...`.
type ffiImportSpecifier struct {
	node            *ast.Node
	local, exported string
}

// ffiImportSpecifiers lists the named specifiers of an import declaration.
func ffiImportSpecifiers(stmt *ast.Node) []ffiImportSpecifier {
	clause := stmt.AsImportDeclaration().ImportClause
	if clause == nil || clause.AsImportClause().NamedBindings == nil {
		return nil
	}
	named := clause.AsImportClause().NamedBindings
	if !ast.IsNamedImports(named) || named.AsNamedImports().Elements == nil {
		return nil
	}
	var out []ffiImportSpecifier
	for _, elem := range named.AsNamedImports().Elements.Nodes {
		spec := elem.AsImportSpecifier()
		name := ffiImportSpecifier{node: elem, local: spec.Name().Text(), exported: spec.Name().Text()}
		if spec.PropertyName != nil {
			name.exported = spec.PropertyName.Text()
		}
		out = append(out, name)
	}
	return out
}

// ffiBindingTypes gives the function type of each FFI import binding of
// file, building them on first use. It reports nothing (reportFfiImports).
func ffiBindingTypes(c *checker.Checker, file *ast.SourceFile) map[*ast.Symbol]*checker.Type {
	state := ffiStateOf(c)
	if types, ok := state.bindings[file]; ok {
		return types
	}
	types := map[*ast.Symbol]*checker.Type{}
	state.bindings[file] = types
	for _, stmt := range file.Statements.Nodes {
		if !isFfiImport(stmt) {
			continue
		}
		source, ok := ffiImportSource(file, stmt)
		if !ok {
			continue
		}
		exports, err := ExtractFfiExportsForFile(source)
		if err != nil {
			continue
		}
		for _, spec := range ffiImportSpecifiers(stmt) {
			fn, ok := exports[spec.exported]
			binding := c.GetSymbolAtLocation(spec.node.AsImportSpecifier().Name())
			if !ok || binding == nil {
				continue
			}
			// The extracted parameter types are checked by
			// checkNativeImportCallArgs, with EK8103 and EK8105.
			signature := c.NewRestCallSignature(c.GetAnyType(), c.GetAnyType())
			t := c.NewFunctionType(nil, []*checker.Signature{signature})
			types[binding] = t
			state.functions[t] = fn
		}
	}
	return types
}

// ffiImportExpressionType gives a reference to an FFI import binding its
// function type. TypeScript types such a reference `any`: the module it
// names is a native source, which no declaration describes.
func ffiImportExpressionType(c *checker.Checker, node *ast.Node, t *checker.Type) *checker.Type {
	if node == nil || node.Kind != ast.KindIdentifier || t == nil || t.Flags()&checker.TypeFlagsAny == 0 {
		return t
	}
	file := ast.GetSourceFileOfNode(node)
	if !isVibeLangFile(file) {
		return t
	}
	types := ffiBindingTypes(c, file)
	if len(types) == 0 {
		return t
	}
	if native := types[c.GetSymbolAtLocation(node)]; native != nil {
		return native
	}
	return t
}

// ffiNativeFunction is the native function callee's type stands for.
func ffiNativeFunction(c *checker.Checker, callee *ast.Node) (FfiExportedFunc, bool) {
	state := ffiStateOf(c)
	if callee == nil || len(state.functions) == 0 {
		return FfiExportedFunc{}, false
	}
	fn, ok := state.functions[c.GetTypeAtLocation(callee)]
	return fn, ok
}

// reportFfiImports reports the FFI imports of file that bind nothing
// callable (EK8103): a source whose exports cannot be read, a name it does
// not export, and a default or namespace import.
func reportFfiImports(c *checker.Checker, file *ast.SourceFile) {
	ffiBindingTypes(c, file)
	for _, stmt := range file.Statements.Nodes {
		if !isFfiImport(stmt) {
			continue
		}
		source, ok := ffiImportSource(file, stmt)
		if !ok {
			continue
		}
		spec := stmt.AsImportDeclaration().ModuleSpecifier
		reportFfiImportClause(c, stmt, spec.Text())
		exports, err := ExtractFfiExportsForFile(source)
		if err != nil {
			report(c, spec, EK8103, spec.Text(), err.Error())
			continue
		}
		for _, name := range ffiImportSpecifiers(stmt) {
			if _, ok := exports[name.exported]; !ok {
				report(c, name.node, EK8103, name.exported, "symbol is not exported by native source")
			}
		}
	}
}

func reportFfiImportClause(c *checker.Checker, stmt *ast.Node, source string) {
	clause := stmt.AsImportDeclaration().ImportClause
	if clause == nil {
		return
	}
	if name := clause.AsImportClause().Name(); name != nil {
		report(c, name, ffiImportNotNamed, "\""+source+"\"")
	}
	if named := clause.AsImportClause().NamedBindings; named != nil && ast.IsNamespaceImport(named) {
		report(c, named, ffiImportNotNamed, "\""+source+"\"")
	}
}
