package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Rule 4313 for what verified code reaches (VIP-43, Appendix F "The verified
// subset"): the target of each call is a checked, spec or trusted function or
// a part of TypeScript's standard library; each reached type holds no Effect
// type, class, enum, function type, any, unknown or null; each reached
// variable is a parameter, a local, or a primitive constant of a VibeLang
// module; and each collection type in a trusted function's signature is
// readonly.

// call checks the target of call, a call in the reached function
// declaration.
func (v *verifiedCode) call(declaration *ast.Node, call *ast.Node) {
	signature := v.c.GetResolvedSignature(call)
	if signature == nil || signature.Declaration() == nil {
		return // an unresolved call has TypeScript's own error
	}
	target := signature.Declaration()
	file := ast.GetSourceFileOfNode(target)
	if file == nil || v.c.Program().IsSourceFileDefaultLibrary(file.PathKey()) {
		return
	}
	if ast.FindAncestor(target, isTheorem) != nil {
		return // a function nested in a theorem is rule 4305
	}
	if what := uncallableTarget(v, target); what != "" {
		name := proofShortText(call.Expression())
		v.report(declaration, call.Expression(), EK4313, "A call of "+name+", "+what+",")
	}
}

// uncallableTarget says why target, the declaration a call resolves to, is
// not a function verified code can call, or returns "" when it is one.
func uncallableTarget(v *verifiedCode, target *ast.Node) string {
	switch target.Kind {
	case ast.KindFunctionDeclaration:
		return uncallableFunction(v, target)
	case ast.KindMethodDeclaration, ast.KindMethodSignature, ast.KindGetAccessor, ast.KindSetAccessor, ast.KindConstructor:
		return "a method"
	case ast.KindArrowFunction, ast.KindFunctionExpression:
		return "an arrow or function expression, not a function declaration"
	}
	return "a function-typed value"
}

// uncallableFunction is uncallableTarget for a function declaration.
func uncallableFunction(v *verifiedCode, target *ast.Node) string {
	symbol := v.c.GetSymbolOfDeclaration(target)
	single := symbol != nil && isSingleTrustedSignature(symbol, target)
	switch {
	case isSpecFunction(target) && target.Body() != nil, checkedFunction(v.c, target) != nil:
		return ""
	case isTheorem(target):
		return "a theorem"
	case isMarkedEffect(target):
		return "an effect function"
	case ast.HasSyntacticModifier(target, ast.ModifierFlagsAsync):
		return "an async function"
	case target.AsFunctionDeclaration().AsteriskToken != nil:
		return "a generator"
	case target.Name() == nil:
		return "a function declaration without a name"
	case isOverloaded(v.c, target):
		return "an overloaded function"
	case isTrustedFunction(target) && single:
		return ""
	}
	return "a function that is not at the top level of its module"
}

// reachedVariable checks id, an identifier in the reached function
// declaration: a variable it names is a parameter or local, or a constant of
// a VibeLang module, which reachedConstant checks.
func (v *verifiedCode) reachedVariable(declaration *ast.Node, id *ast.Node) {
	if !isReferenceName(id) || ast.IsDeclarationName(id) || isCallee(id) {
		return // a callee is the call's to report
	}
	symbol := v.c.GetSymbolAtLocation(id)
	if symbol == nil {
		return
	}
	if symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = v.c.SkipAlias(symbol)
	}
	d := symbol.ValueDeclaration()
	if d == nil || d.Kind != ast.KindVariableDeclaration && d.Kind != ast.KindBindingElement || ast.GetContainingFunction(d) != nil {
		return
	}
	file := ast.GetSourceFileOfNode(d)
	if file == nil || v.c.Program().IsSourceFileDefaultLibrary(file.PathKey()) {
		return
	}
	if isVibeLangFile(file) && moduleConstStatement(d) != nil {
		return
	}
	v.report(declaration, id, EK4313, "The variable "+id.Text()+", which is neither a parameter, a local nor a primitive const of a VibeLang module,")
}

// reachedConstant checks statement, a module-level const statement that
// verified code names: each constant has a primitive type and an initializer
// that is a verification expression over literals and other constants.
func (v *verifiedCode) reachedConstant(statement *ast.Node) {
	for _, d := range statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
		if !ast.IsIdentifier(d.Name()) {
			v.report(statement, d.Name(), EK4313, "A destructured module-level constant")
			continue
		}
		if !isProofPrimitive(v.c.GetTypeAtLocation(d.Name())) || !isConstantExpression(d.Initializer()) {
			v.report(statement, d.Name(), EK4313, "The module-level constant "+d.Name().Text()+", whose type is not primitive or whose initializer is not built from literals and other constants,")
		}
	}
}

// isConstantExpression reports whether node is a verification expression
// over literals and names.
func isConstantExpression(node *ast.Node) bool {
	if node == nil {
		return false
	}
	switch node.Kind {
	case ast.KindIdentifier, ast.KindBigIntLiteral, ast.KindStringLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword:
		return true
	case ast.KindNumericLiteral:
		return isProofInteger(node)
	case ast.KindParenthesizedExpression:
		return isConstantExpression(node.Expression())
	case ast.KindPrefixUnaryExpression:
		unary := node.AsPrefixUnaryExpression()
		return (unary.Operator == ast.KindExclamationToken || unary.Operator == ast.KindMinusToken) && isConstantExpression(unary.Operand)
	case ast.KindBinaryExpression:
		binary := node.AsBinaryExpression()
		return verificationOperators[binary.OperatorToken.Kind] && isConstantExpression(binary.Left) && isConstantExpression(binary.Right)
	case ast.KindCallExpression:
		// Math.floor(A / B), the only place / appears.
		if len(node.Arguments()) != 1 {
			return false
		}
		if division := ast.SkipParentheses(node.Arguments()[0]); ast.IsBinaryExpression(division) && isFloorArgument(division) {
			binary := division.AsBinaryExpression()
			return binary.OperatorToken.Kind == ast.KindSlashToken && isConstantExpression(binary.Left) && isConstantExpression(binary.Right)
		}
	case ast.KindConditionalExpression:
		conditional := node.AsConditionalExpression()
		return isConstantExpression(conditional.Condition) && isConstantExpression(conditional.WhenTrue) && isConstantExpression(conditional.WhenFalse)
	}
	return false
}

// reachedType checks n, a type that the reached declaration names, and the
// types under it.
func (v *verifiedCode) reachedType(declaration *ast.Node, n *ast.Node) {
	if what := excludedType(v, n); what != "" {
		v.report(declaration, n, EK4313, what)
		return
	}
	if n.Kind == ast.KindTypeReference {
		v.collectionKey(declaration, n)
	}
	n.ForEachChild(func(child *ast.Node) bool {
		v.reachedType(declaration, child)
		return false
	})
}

// excludedType names n when it is a type no reached type holds, and returns
// "" otherwise.
func excludedType(v *verifiedCode, n *ast.Node) string {
	switch n.Kind {
	case ast.KindFunctionType, ast.KindConstructorType, ast.KindMethodSignature, ast.KindCallSignature, ast.KindConstructSignature:
		return "A function type"
	case ast.KindAnyKeyword:
		return "The type any"
	case ast.KindUnknownKeyword:
		return "The type unknown"
	case ast.KindLiteralType:
		if n.AsLiteralTypeNode().Literal.Kind == ast.KindNullKeyword {
			return "The type null, for which verified code writes undefined,"
		}
	case ast.KindTypeReference:
		return excludedReference(v, n)
	}
	return ""
}

// excludedReference names reference when it names an Effect type, a class or
// an enum, which the prover has no model of.
func excludedReference(v *verifiedCode, reference *ast.Node) string {
	if t := v.c.GetTypeFromTypeNode(reference); t != nil && isEffectSubtype(v.c, t) {
		return "The Effect type " + proofShortText(reference)
	}
	name := reference.AsTypeReferenceNode().TypeName
	symbol := v.c.GetSymbolAtLocation(name)
	if symbol == nil {
		return ""
	}
	if symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = v.c.SkipAlias(symbol)
	}
	// VIP-77 section 4: the lowering models a refined schema over number, int
	// or string as its base type plus requires lines (prove_schema_where.go).
	if pipe, _ := refinedSchemaOfSymbol(symbol); pipe != nil {
		return ""
	}
	for _, d := range symbol.Declarations() {
		file := ast.GetSourceFileOfNode(d)
		if file == nil || v.c.Program().IsSourceFileDefaultLibrary(file.PathKey()) {
			continue
		}
		if word := vibeDeclarationWord(d); word != "" {
			return "The " + word + " type " + proofShortText(name) + ", which Effect builds and the prover has no model of,"
		}
		switch d.Kind {
		case ast.KindClassDeclaration, ast.KindClassExpression:
			return "The class type " + proofShortText(name)
		case ast.KindEnumDeclaration:
			return "The enum type " + proofShortText(name)
		}
	}
	return ""
}

// mutableCollections are the standard library's collection types that a
// trusted function could change through its argument.
var mutableCollections = map[string]bool{"Array": true, "Map": true, "Set": true}

// trustedSignature checks fn, a trusted function a root reaches: every
// array, Map and Set type in its signature, at any depth, is readonly, so
// that TypeScript rejects an implementation that mutates its arguments.
func (v *verifiedCode) trustedSignature(fn *ast.Node) {
	var visit func(n *ast.Node, readonly bool) bool
	visit = func(n *ast.Node, readonly bool) bool {
		mutable := false
		switch n.Kind {
		case ast.KindArrayType, ast.KindTupleType:
			mutable = !readonly
		case ast.KindTypeReference:
			name := n.AsTypeReferenceNode().TypeName
			mutable = ast.IsIdentifier(name) && mutableCollections[name.Text()]
		}
		if mutable {
			v.report(fn, n, EK4313, "The mutable collection type "+proofShortText(n)+" in the signature of the trusted function "+fn.Name().Text()+", where a proof assumes no argument changes,")
		}
		under := n.Kind == ast.KindTypeOperator && n.AsTypeOperatorNode().Operator == ast.KindReadonlyKeyword
		n.ForEachChild(func(child *ast.Node) bool { return visit(child, under) })
		return false
	}
	for _, parameter := range fn.Parameters() {
		if t := parameter.Type(); t != nil {
			visit(t, false)
		}
	}
	if fn.Type() != nil {
		visit(fn.Type(), false)
	}
}

// isCallee reports whether id is the whole callee of a call.
func isCallee(id *ast.Node) bool {
	parent := id.Parent
	for parent != nil && parent.Kind == ast.KindParenthesizedExpression {
		id, parent = parent, parent.Parent
	}
	return parent != nil && ast.IsCallExpression(parent) && parent.Expression() == id
}
