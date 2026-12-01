package vibelangaot

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// IsMarkedEffect reports whether node is an `effect` function or `effect { }` block.
func IsMarkedEffect(node *ast.Node) bool {
	return node != nil && node.Flags&ast.NodeFlagsVibeLangEffect != 0
}

// IsEffectBlock reports whether node is a parser-synthesized `effect { ... }` arrow.
func IsEffectBlock(node *ast.Node) bool {
	if !IsMarkedEffect(node) || node.Kind != ast.KindArrowFunction {
		return false
	}
	arrow := node.AsArrowFunction()
	return arrow.EqualsGreaterThanToken != nil &&
		arrow.EqualsGreaterThanToken.Flags&ast.NodeFlagsReparsed != 0
}

// IsIntrinsicCall reports whether node is a synthesized VibeLang call with callee name.
func IsIntrinsicCall(node *ast.Node, name string) bool {
	if node == nil || !ast.IsCallExpression(node) {
		return false
	}
	callee := node.Expression()
	return callee.Kind == ast.KindIdentifier &&
		callee.Flags&ast.NodeFlagsReparsed != 0 &&
		callee.Text() == name
}

// IsTryExpr reports whether node is `try e` (either flagged call or `$try(e)`).
func IsTryExpr(node *ast.Node) bool {
	if node == nil {
		return false
	}
	if node.Flags&ast.NodeFlagsVibeLangTry != 0 {
		return true
	}
	return IsIntrinsicCall(node, "$try")
}

// TryOperandOf extracts the inner expression of a `try` node.
func TryOperandOf(node *ast.Node) *ast.Node {
	if node == nil {
		return nil
	}
	if IsIntrinsicCall(node, "$try") && len(node.Arguments()) == 1 {
		return node.Arguments()[0]
	}
	if node.Flags&ast.NodeFlagsVibeLangTry != 0 {
		return ast.SkipParentheses(node)
	}
	return nil
}

// TryOpKind returns "all", "race", "any", or "allSettled" for try.* calls, or "".
func TryOpKind(node *ast.Node) string {
	switch {
	case IsIntrinsicCall(node, "$tryAll"):
		return "all"
	case IsIntrinsicCall(node, "$tryRace"):
		return "race"
	case IsIntrinsicCall(node, "$tryAny"):
		return "any"
	case IsIntrinsicCall(node, "$tryAllSettled"):
		return "allSettled"
	default:
		return ""
	}
}

// CatchExprParts extracts (leftExpr, handlerNode) from `$catchExpression(() => e, h)`.
func CatchExprParts(node *ast.Node) (*ast.Node, *ast.Node) {
	if !IsIntrinsicCall(node, "$catchExpression") || len(node.Arguments()) != 2 {
		return nil, nil
	}
	leftArg := node.Arguments()[0]
	left := leftArg
	if leftArg.Kind == ast.KindArrowFunction && leftArg.Body() != nil {
		left = leftArg.Body()
	}
	return left, node.Arguments()[1]
}

// IsProvideBlock reports whether node is a VibeLang `provide ... { ... }` block.
func IsProvideBlock(node *ast.Node) bool {
	return node != nil && node.Kind == ast.KindBlock && node.Flags&ast.NodeFlagsVibeLang != 0
}

// IsErrorDecl reports whether a ClassDeclaration came from VibeLang `error Name { ... }`.
func IsErrorDecl(node *ast.Node) bool {
	if node == nil || !ast.IsClassDeclaration(node) || node.Name() == nil {
		return false
	}
	ext := ast.GetClassExtendsHeritageElement(node)
	if ext == nil {
		return false
	}
	expr := ext.Expression()
	return isTaggedErrorBase(expr)
}

func isTaggedErrorBase(expr *ast.Node) bool {
	if expr == nil || !ast.IsCallExpression(expr) {
		return false
	}
	callee := expr.Expression()
	if callee.Kind == ast.KindIdentifier {
		name := callee.Text()
		return name == "TaggedError" || name == "$errorSubclass"
	}
	if ast.IsCallExpression(callee) {
		return isTaggedErrorBase(callee)
	}
	if ast.IsPropertyAccessExpression(callee) {
		return callee.Name().Text() == "TaggedError"
	}
	return false
}

// IsServiceDecl reports whether a ClassDeclaration came from VibeLang `service Name { ... }`.
func IsServiceDecl(node *ast.Node) bool {
	if node == nil || !ast.IsClassDeclaration(node) || node.Name() == nil {
		return false
	}
	if !ast.HasSyntacticModifier(node, ast.ModifierFlagsAbstract) {
		return false
	}
	for _, mod := range node.Modifiers().Nodes {
		if mod.Kind == ast.KindAbstractKeyword && mod.Flags&ast.NodeFlagsReparsed != 0 {
			return true
		}
	}
	return false
}

// IsNamedCall reports whether node is a call to bare identifier `name` or `Effect.<name>`.
func IsNamedCall(node *ast.Node, name string) bool {
	if node == nil || !ast.IsCallExpression(node) {
		return false
	}
	callee := ast.SkipParentheses(node.Expression())
	return CalleeBaseName(callee) == name || ast.IsPropertyAccessExpression(callee) &&
		CalleeBaseName(callee.Expression()) == "Effect" && callee.Name().Text() == name
}

// CalleeBaseName returns the name of an unqualified call target.
func CalleeBaseName(expr *ast.Node) string {
	if expr == nil {
		return ""
	}
	expr = ast.SkipParentheses(expr)
	if expr.Kind == ast.KindIdentifier {
		return expr.Text()
	}
	return ""
}

// lexicalBinding looks up the nearest value binding in the binder's scope tables.
func lexicalBinding(id *ast.Node) *ast.Node { return bindingNamed(id.Parent, id.Text()) }

func bindingNamed(scope *ast.Node, name string) *ast.Node {
	for ; scope != nil; scope = scope.Parent {
		if sym := scope.Locals()[name]; sym != nil {
			if sym.ExportSymbol() != nil {
				sym = sym.ExportSymbol()
			}
			if decl := sym.ValueDeclaration(); decl != nil {
				return decl
			}
			if sym.Flags()&ast.SymbolFlagsAlias != 0 {
				return sym.Declarations()[0]
			}
		}
	}
	return nil
}

// DeclaresName reports whether the program declares the value the identifier
// id names: a function, variable, parameter or class in scope. A call of such
// a name calls that declaration, never the intrinsic that shares its
// spelling. An imported name is not a declaration here.
func DeclaresName(id *ast.Node) bool {
	if id == nil {
		return false
	}
	id = ast.SkipParentheses(id)
	if id.Kind != ast.KindIdentifier || id.Flags&ast.NodeFlagsReparsed != 0 {
		return false
	}
	decl := lexicalBinding(id)
	if decl == nil {
		return false
	}
	switch decl.Kind {
	case ast.KindImportSpecifier, ast.KindImportClause, ast.KindNamespaceImport, ast.KindImportEqualsDeclaration:
		return false
	}
	return true
}

// QualifiedCallee returns "Obj.method" for a property access call or "fn" for an identifier.
func QualifiedCallee(expr *ast.Node) string {
	if expr == nil {
		return ""
	}
	expr = ast.SkipParentheses(expr)
	if expr.Kind == ast.KindIdentifier {
		return expr.Text()
	}
	if ast.IsPropertyAccessExpression(expr) {
		lhs := QualifiedCallee(expr.Expression())
		if lhs != "" {
			return lhs + "." + expr.Name().Text()
		}
		return expr.Name().Text()
	}
	return ""
}

// MaskBlockKind returns "uninterruptible", "restore", or "interruptible" if block
// starts with a VibeLang interruption mask marker statement.
func MaskBlockKind(block *ast.Node) string {
	if block == nil || block.Kind != ast.KindBlock {
		return ""
	}
	stmts := block.AsBlock().Statements.Nodes
	if len(stmts) == 0 || stmts[0].Kind != ast.KindExpressionStatement {
		return ""
	}
	call := stmts[0].Expression()
	if !ast.IsCallExpression(call) || !ast.IsIdentifier(call.Expression()) {
		return ""
	}
	switch call.Expression().Text() {
	case "$uninterruptibleBlock":
		return "uninterruptible"
	case "$restoreBlock":
		return "restore"
	case "$interruptibleBlock":
		return "interruptible"
	default:
		return ""
	}
}

// IsThrowExprIIFE reports whether node is `(() => { throw expr })()`, the parser
// representation of a VibeLang throw expression.
func IsThrowExprIIFE(node *ast.Node) *ast.Node {
	if node == nil || !ast.IsCallExpression(node) || len(node.Arguments()) != 0 {
		return nil
	}
	fn := ast.SkipParentheses(node.Expression())
	if fn == nil || fn.Kind != ast.KindArrowFunction || fn.Body() == nil || fn.Body().Kind != ast.KindBlock {
		return nil
	}
	stmts := fn.Body().AsBlock().Statements.Nodes
	if len(stmts) == 1 && stmts[0].Kind == ast.KindThrowStatement {
		return stmts[0].Expression()
	}
	return nil
}

// IsExported reports whether node has an `export` modifier.
func IsExported(node *ast.Node) bool {
	return node != nil && ast.HasSyntacticModifier(node, ast.ModifierFlagsExport)
}

// SourceSlice returns the trimmed source text of node within file.
func SourceSlice(file *ast.SourceFile, node *ast.Node) string {
	if file == nil || node == nil {
		return ""
	}
	text := file.Text()
	pos := node.Pos()
	end := node.End()
	if pos < 0 || end > len(text) || pos > end {
		return ""
	}
	return strings.TrimSpace(text[pos:end])
}

// MatchErrorTarget inspects an if-condition from a lowered VibeLang `match`
// arm and returns the matched Error class name if it tests `$is(ErrName, ...)`.
func MatchErrorTarget(expr *ast.Node) string {
	var found string
	var walk func(*ast.Node) bool
	walk = func(n *ast.Node) bool {
		if IsIntrinsicCall(n, "$is") && len(n.Arguments()) == 2 {
			found = CalleeBaseName(n.Arguments()[0])
		}
		return found != "" || n.ForEachChild(walk)
	}
	if expr != nil {
		walk(expr)
	}
	return found
}

// isEffectBuiltinName reports whether name is an Effect prelude builtin handled
// natively by the AOT runtime.
func isEffectBuiltinName(name string) bool {
	switch name {
	case "succeed", "fail", "sync", "sleep", "promise", "tryPromise",
		"scoped", "acquireRelease", "ensuring", "onExit",
		"all", "race", "any", "retry", "timeout", "exit", "log",
		"runSync", "runPromise", "runSyncExit", "runPromiseExit", "fork", "join":
		return true
	default:
		return false
	}
}

// FindMethodSig looks up a method signature by name on a service declaration.
func FindMethodSig(svc *ServiceDecl, name string) *MethodSig {
	if svc == nil {
		return nil
	}
	for i := range svc.Methods {
		if svc.Methods[i].Name == name {
			return &svc.Methods[i]
		}
	}
	return nil
}

// staticPropertyName resolves literal keys without evaluating computed expressions.
func staticPropertyName(n *ast.Node) (string, bool) {
	if n == nil {
		return "", false
	}
	switch n.Kind {
	case ast.KindIdentifier, ast.KindPrivateIdentifier, ast.KindStringLiteral, ast.KindNumericLiteral,
		ast.KindBigIntLiteral, ast.KindNoSubstitutionTemplateLiteral:
		return n.Text(), true
	case ast.KindComputedPropertyName:
		if expr := n.Expression(); expr != nil {
			if ast.IsSignedNumericLiteral(expr) {
				return ast.GetPropertyNameForPropertyNameNode(n), true
			}
			if expr = ast.SkipParentheses(expr); ast.IsStringOrNumericLiteralLike(expr) {
				return expr.Text(), true
			}
		}
	}
	return "", false
}

// ExtractObjPropKV returns the static name and value of an object literal property
// or shorthand assignment. A runtime-computed name is returned as empty.
func ExtractObjPropKV(file *ast.SourceFile, prop *ast.Node) (string, *ast.Node) {
	name, _ := staticPropertyName(prop.Name())
	switch prop.Kind {
	case ast.KindPropertyAssignment:
		return name, prop.Initializer()
	case ast.KindShorthandPropertyAssignment:
		return name, prop.Name()
	}
	return "", nil
}

// InferReturnType inspects return statements in fn to infer a fallback
// TypeScript return type when the source omits a return annotation.
func InferReturnType(file *ast.SourceFile, fn *ast.Node) string {
	kind := "void"
	hasReturn := false
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsFunctionLike(n) && !IsEffectBlock(n) {
			return false
		}
		if n.Kind == ast.KindReturnStatement && n.Expression() != nil {
			hasReturn = true
			switch ast.SkipParentheses(n.Expression()).Kind {
			case ast.KindStringLiteral, ast.KindTemplateExpression, ast.KindNoSubstitutionTemplateLiteral:
				kind = "string"
			case ast.KindTrueKeyword, ast.KindFalseKeyword:
				if kind == "void" {
					kind = "boolean"
				}
			case ast.KindNumericLiteral:
				if kind == "void" {
					kind = "number"
				}
			case ast.KindBinaryExpression:
				expr := ast.SkipParentheses(n.Expression()).AsBinaryExpression()
				switch expr.OperatorToken.Kind {
				case ast.KindAsteriskToken, ast.KindMinusToken, ast.KindSlashToken, ast.KindBarToken:
					if kind == "void" {
						kind = "number"
					}
				}
			}
		}
		n.ForEachChild(visit)
		return false
	}
	if fn.Body() != nil {
		visit(fn.Body())
	}
	if hasReturn && kind == "void" {
		return "number"
	}
	return kind
}
