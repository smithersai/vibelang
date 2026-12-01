package vibelang

import (
	"path/filepath"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// VIP-81: Static diagnostics for native FFI imports (`with { type: "ffi" }`),
// signature parity (`EK8103`), and mutable slice/pointer safety (`EK8105`).

var (
	EK8101 = message(8101, errorCategory, "Non-ABI-safe type {0} in FFI signature or @repr(\"C\") schema.")
	EK8102 = message(8102, errorCategory, "@repr(\"C\") schema {0} cannot contain recursive or dynamically-sized field without ptr<T> or slice<T>.")
	EK8103 = message(8103, errorCategory, "FFI signature mismatch for {0}: {1}.")
	EK8104 = message(8104, errorCategory, "pure fn foreign call {0} cannot declare typed Effect error (! E); use effect fn instead.")
	EK8105 = message(8105, errorCategory, "Cannot pass immutable buffer ({0}) to mutable FFI parameter `{1}`.")
)

func init() {
	registerDiagnostic(EK8101)
	registerDiagnostic(EK8102)
	registerDiagnostic(EK8103)
	registerDiagnostic(EK8104)
	registerDiagnostic(EK8105)
	fileChecks = append(fileChecks, checkFfiFile)
	checker.RegisterDiagnosticsFilterHook(filterFfiImportDiagnostics)
}

func isFfiImport(node *ast.Node) bool {
	if node == nil || !ast.IsImportDeclaration(node) {
		return false
	}
	attrs := node.AsImportDeclaration().Attributes
	if attrs == nil || attrs.AsImportAttributes().Token != ast.KindWithKeyword || attrs.AsImportAttributes().Attributes == nil {
		return false
	}
	for _, attribute := range attrs.AsImportAttributes().Attributes.Nodes {
		a := attribute.AsImportAttribute()
		if name := a.Name(); name != nil && (ast.IsIdentifier(name) || ast.IsStringLiteral(name)) && name.Text() == "type" &&
			a.Value != nil && ast.IsStringLiteralLike(a.Value) && a.Value.Text() == "ffi" {
			return true
		}
	}
	return false
}

func filterFfiImportDiagnostics(c *checker.Checker, file *ast.SourceFile, ds []*ast.Diagnostic) []*ast.Diagnostic {
	if !isVibeLangFile(file) {
		return ds
	}
	hasFfi := slices.ContainsFunc(file.Statements.Nodes, isFfiImport)
	if !hasFfi {
		return ds
	}
	isSuppressed := func(d *ast.Diagnostic) bool {
		if d.Source() != "" || (d.Code() != 2307 && d.Code() != 2882) {
			return false
		}
		return slices.ContainsFunc(file.Statements.Nodes, func(stmt *ast.Node) bool {
			return isFfiImport(stmt) && stmt.Pos() <= d.Pos() && d.End() <= stmt.End()
		})
	}
	if !slices.ContainsFunc(ds, isSuppressed) {
		return ds
	}
	return slices.DeleteFunc(slices.Clone(ds), isSuppressed)
}

func checkFfiFile(c *checker.Checker, file *ast.SourceFile) {
	imported := collectFfiImports(c, file)
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsCallExpression(node) {
			checkFfiCallExpression(c, node, imported)
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

// collectFfiImports maps the binding each FFI import specifier declares to
// the native function it names. The key is the binding's symbol: a parameter
// or local of the same name is another symbol, with its own type.
func collectFfiImports(c *checker.Checker, file *ast.SourceFile) map[*ast.Symbol]FfiExportedFunc {
	result := make(map[*ast.Symbol]FfiExportedFunc)
	baseDir := tspath.GetDirectoryPath(string(file.FileName()))
	for _, stmt := range file.Statements.Nodes {
		if !isFfiImport(stmt) {
			continue
		}
		specNode := stmt.AsImportDeclaration().ModuleSpecifier
		if specNode == nil || !ast.IsStringLiteralLike(specNode) {
			continue
		}
		targetPath := filepath.Clean(filepath.Join(baseDir, specNode.Text()))
		exports, err := ExtractFfiExportsForFile(targetPath)
		if err != nil {
			report(c, specNode, EK8103, specNode.Text(), err.Error())
			continue
		}
		bindFfiImportSpecifiers(c, stmt, exports, result)
	}
	return result
}

func bindFfiImportSpecifiers(c *checker.Checker, stmt *ast.Node, exports map[string]FfiExportedFunc, result map[*ast.Symbol]FfiExportedFunc) {
	clause := stmt.AsImportDeclaration().ImportClause
	if clause == nil || clause.AsImportClause().NamedBindings == nil {
		return
	}
	named := clause.AsImportClause().NamedBindings
	if !ast.IsNamedImports(named) || named.AsNamedImports().Elements == nil {
		return
	}
	for _, elem := range named.AsNamedImports().Elements.Nodes {
		spec := elem.AsImportSpecifier()
		exportName := spec.Name().Text()
		if spec.PropertyName != nil {
			exportName = spec.PropertyName.Text()
		}
		fn, ok := exports[exportName]
		if !ok {
			report(c, elem, EK8103, exportName, "symbol is not exported by native source")
			continue
		}
		if binding := c.GetSymbolAtLocation(spec.Name()); binding != nil {
			result[binding] = fn
		}
	}
}

func checkFfiCallExpression(c *checker.Checker, call *ast.Node, imported map[*ast.Symbol]FfiExportedFunc) {
	callee := call.Expression()
	if callee != nil && ast.IsIdentifier(callee) && len(imported) != 0 {
		if binding := c.GetSymbolAtLocation(callee); binding != nil {
			if fn, ok := imported[binding]; ok {
				checkNativeImportCallArgs(c, call, fn)
			}
		}
	}
	checkForeignMutParams(c, call)
}

func checkNativeImportCallArgs(c *checker.Checker, call *ast.Node, fn FfiExportedFunc) {
	args := call.Arguments()
	if len(args) != len(fn.Params) {
		report(c, call, EK8103, fn.Name, "wrong argument count for extracted native signature")
		return
	}
	for i, arg := range args {
		param := fn.Params[i]
		argType := c.GetTypeAtLocation(arg)
		if param.Mutable && isImmutableFfiBuffer(c, argType) {
			report(c, arg, EK8105, c.TypeToString(argType), param.Type)
			cover(c, arg)
			continue
		}
		if !ffiArgMatchesNativeParam(c, argType, param.Type) {
			report(c, arg, EK8103, fn.Name, "argument type "+c.TypeToString(argType)+" does not match native parameter "+param.Type)
			cover(c, arg)
		}
	}
}

func ffiArgMatchesNativeParam(c *checker.Checker, argType *checker.Type, nativeType string) bool {
	if argType == nil {
		return true
	}
	flags := argType.Flags()
	if flags&(checker.TypeFlagsAny|checker.TypeFlagsUnknown|checker.TypeFlagsNever) != 0 {
		return true
	}
	switch nativeType {
	case "bool":
		return flags&checker.TypeFlagsBooleanLike != 0
	case "i8", "u8", "i16", "u16", "i32", "u32", "f32", "f64":
		return flags&checker.TypeFlagsNumberLike != 0
	case "i64", "u64", "isize", "usize":
		return flags&(checker.TypeFlagsNumberLike|checker.TypeFlagsBigIntLike) != 0
	case "cstring":
		return flags&(checker.TypeFlagsStringLike|checker.TypeFlagsNumberLike) != 0 || strings.Contains(c.TypeToString(argType), "Uint8Array")
	default:
		if strings.HasPrefix(nativeType, "ptr") || strings.HasPrefix(nativeType, "mut ptr") {
			return flags&(checker.TypeFlagsNumberLike|checker.TypeFlagsNull) != 0 || strings.Contains(c.TypeToString(argType), "Uint8Array")
		}
		if strings.HasPrefix(nativeType, "slice") || strings.HasPrefix(nativeType, "mut slice") {
			return strings.Contains(c.TypeToString(argType), "Uint8Array")
		}
		return true
	}
}

func checkForeignMutParams(c *checker.Checker, call *ast.Node) {
	sig := c.GetResolvedSignature(call)
	if sig == nil {
		return
	}
	params := sig.Parameters()
	args := call.Arguments()
	for i := 0; i < len(params) && i < len(args); i++ {
		paramType := c.GetTypeOfSymbol(params[i])
		mutKind := foreignMutParamKind(c, paramType)
		if mutKind == "" {
			continue
		}
		argType := c.GetTypeAtLocation(args[i])
		if isImmutableFfiBuffer(c, argType) {
			report(c, args[i], EK8105, c.TypeToString(argType), mutKind)
			cover(c, args[i])
		}
	}
}

func foreignMutParamKind(c *checker.Checker, paramType *checker.Type) string {
	if paramType == nil {
		return ""
	}
	if hasPropertyInType(c, paramType, "__vibeFfiMutSlice") {
		return "mut slice"
	}
	if hasPropertyInType(c, paramType, "__vibeFfiMutPtr") {
		return "mut ptr"
	}
	return ""
}

func hasPropertyInType(c *checker.Checker, t *checker.Type, prop string) bool {
	if t == nil {
		return false
	}
	if c.GetPropertyOfType(t, prop) != nil {
		return true
	}
	if t.IsUnion() {
		for _, member := range t.Types() {
			if c.GetPropertyOfType(member, prop) != nil {
				return true
			}
		}
	}
	return false
}

func isImmutableFfiBuffer(c *checker.Checker, t *checker.Type) bool {
	if t == nil {
		return false
	}
	text := c.TypeToString(t)
	if strings.HasPrefix(text, "Readonly<") || strings.HasPrefix(text, "readonly ") {
		return true
	}
	for _, info := range c.GetIndexInfosOfType(t) {
		if info.IsReadonly() {
			return true
		}
	}
	return false
}
