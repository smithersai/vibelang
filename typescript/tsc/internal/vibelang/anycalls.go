package vibelang

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

func init() { fileChecks = append(fileChecks, checkAnyCallResults) }

// checkAnyCallResults reports EK4409 where an Effect function or a program
// returns the result of calling a value of type any (directly or through an
// intermediate local binding). D24 runs a call's result only when the call's
// type is Effect itself, so an untried call through any succeeds with whatever
// it returns and never runs a returned program.
func checkAnyCallResults(c *checker.Checker, file *ast.SourceFile) {
	a := analyzerFor(c)
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if isLowerable(node) && !isProducer(node) {
			if a.isEffect(node) {
				factoryReturns(node, func(value *ast.Node) {
					checkReturnedAnyCalls(c, a, node, value, false)
				})
			} else if a.hasContract(node) && requiresPrimitiveSuccess(c, node) {
				// D10 can compile a named contracted function to plain code.
				// Warn when local bindings, assignments, or containers prove
				// that the returned call produces a program.
				factoryReturns(node, func(value *ast.Node) {
					checkReturnedAnyCalls(c, a, node, value, true)
				})
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

func checkReturnedAnyCalls(c *checker.Checker, a *analyzer, fn *ast.Node, value *ast.Node, requireKnown bool) {
	for _, call := range returnedAnyCalls(c, fn, value, 0, map[*ast.Symbol]bool{}) {
		if !requireKnown || knownErasedProgramCall(c, a, fn, call) {
			if checkAnyCallResult(c, fn, call) {
				return
			}
		}
	}
}

// checkAnyCallResult reports EK4409 when value, what fn returns, is an untried
// call of a value of type any. Returns true if a diagnostic was emitted.
func checkAnyCallResult(c *checker.Checker, fn *ast.Node, value *ast.Node) bool {
	if value == nil {
		return false
	}
	value = ast.SkipParentheses(value)
	if !ast.IsCallExpression(value) || triedFlag(value) {
		return false // VIP-5 explicitly delegates this call; its result is run.
	}
	callee := value.Expression()
	if missingCallPipe(c, callee) != nil {
		return false // EK4502 explains the missing member, rather than an untyped call.
	}
	if t := c.GetTypeAtLocation(callee); t == nil || t == c.GetErrorType() || t.Flags()&checker.TypeFlagsAny == 0 {
		return false
	}
	d := report(c, value, EK4409, messageText(value, "This call"), functionDisplayName(fn))
	named := stripAnyCallWrappers(callee)
	note(d, "Give {0} a type: a function type that returns A!E!R runs the program the call returns, and one that returns a value type keeps the value.", messageText(named, "the callee"))
	return true
}

func stripAnyCallWrappers(node *ast.Node) *ast.Node {
	for node != nil && (ast.IsParenthesizedExpression(node) || ast.IsAsExpression(node) || ast.IsTypeAssertion(node) || ast.IsSatisfiesExpression(node)) {
		node = node.Expression()
	}
	return node
}

// returnedAnyCalls resolves value to candidate call expressions, following
// intermediate local bindings and local assignments inside fn.
func returnedAnyCalls(c *checker.Checker, fn *ast.Node, value *ast.Node, depth int, seen map[*ast.Symbol]bool) []*ast.Node {
	if value == nil || depth > 8 {
		return nil
	}
	value = stripAnyCallWrappers(value)
	if ast.IsCallExpression(value) {
		return []*ast.Node{value}
	}
	if !ast.IsIdentifier(value) {
		return nil
	}
	sym := c.GetSymbolAtLocation(value)
	if sym == nil || seen[sym] {
		return nil
	}
	decl := sym.ValueDeclaration()
	if decl == nil || !ast.IsVariableDeclaration(decl) || !nodeWithin(decl, fn) {
		return nil
	}
	seen[sym] = true
	var calls []*ast.Node
	for _, expr := range localBindingExprs(c, fn, sym, decl) {
		calls = append(calls, returnedAnyCalls(c, fn, expr, depth+1, seen)...)
	}
	return calls
}

// knownErasedProgramCall follows local const/let bindings, mutable assignments,
// chained aliases, and local object/array containers to detect when an erased
// any callee is known to return an Effect.
func knownErasedProgramCall(c *checker.Checker, a *analyzer, fn *ast.Node, value *ast.Node) bool {
	if value == nil {
		return false
	}
	value = ast.SkipParentheses(value)
	if !ast.IsCallExpression(value) {
		return false
	}
	return isKnownEffectfulExpr(c, a, fn, value.Expression(), 0, map[*ast.Symbol]bool{})
}

func isKnownEffectfulExpr(c *checker.Checker, a *analyzer, fn *ast.Node, expr *ast.Node, depth int, seen map[*ast.Symbol]bool) bool {
	if expr == nil || depth > 8 {
		return false
	}
	expr = stripAnyCallWrappers(expr)
	if isDirectEffectfulValue(c, a, expr) {
		return true
	}
	switch {
	case ast.IsIdentifier(expr):
		return isKnownEffectfulBinding(c, a, fn, expr, depth, seen)
	case ast.IsPropertyAccessExpression(expr), ast.IsElementAccessExpression(expr):
		return isKnownEffectfulMember(c, a, fn, expr, depth, seen)
	}
	return false
}

func isDirectEffectfulValue(c *checker.Checker, a *analyzer, expr *ast.Node) bool {
	if isLowerable(expr) && (hasEscapingThrow(expr) || a.isEffect(expr) || a.hasContract(expr)) {
		return true
	}
	t := c.GetTypeAtLocation(expr)
	if t == nil || t.Flags()&checker.TypeFlagsAny != 0 {
		return false
	}
	for _, signature := range c.GetSignaturesOfType(t, checker.SignatureKindCall) {
		if isEffectType(c, c.GetReturnTypeOfSignature(signature)) {
			return true
		}
	}
	return false
}

func isKnownEffectfulBinding(c *checker.Checker, a *analyzer, fn *ast.Node, ident *ast.Node, depth int, seen map[*ast.Symbol]bool) bool {
	sym := c.GetSymbolAtLocation(ident)
	if sym == nil || seen[sym] {
		return false
	}
	decl := sym.ValueDeclaration()
	if decl == nil || !ast.IsVariableDeclaration(decl) {
		return false
	}
	seen[sym] = true
	scope := bindingScopeRoot(decl, fn)
	for _, rhs := range localBindingExprs(c, scope, sym, decl) {
		if isKnownEffectfulExpr(c, a, fn, rhs, depth+1, seen) {
			return true
		}
	}
	return false
}

func isKnownEffectfulMember(c *checker.Checker, a *analyzer, fn *ast.Node, access *ast.Node, depth int, seen map[*ast.Symbol]bool) bool {
	key, hasKey := staticMemberKey(access)
	obj := stripAnyCallWrappers(access.Expression())
	for _, container := range resolveContainerExprs(c, fn, obj, 0, map[*ast.Symbol]bool{}) {
		if containerMatchesEffectful(c, a, fn, container, key, hasKey, depth+1, seen) {
			return true
		}
	}
	if ast.IsIdentifier(obj) {
		if sym := c.GetSymbolAtLocation(obj); sym != nil && sym.ValueDeclaration() != nil {
			scope := bindingScopeRoot(sym.ValueDeclaration(), fn)
			for _, rhs := range localMemberAssignExprs(c, scope, sym, key, hasKey) {
				if isKnownEffectfulExpr(c, a, fn, rhs, depth+1, seen) {
					return true
				}
			}
		}
	}
	return false
}

func resolveContainerExprs(c *checker.Checker, fn *ast.Node, expr *ast.Node, depth int, seen map[*ast.Symbol]bool) []*ast.Node {
	if expr == nil || depth > 8 {
		return nil
	}
	expr = stripAnyCallWrappers(expr)
	if ast.IsObjectLiteralExpression(expr) || ast.IsArrayLiteralExpression(expr) {
		return []*ast.Node{expr}
	}
	if !ast.IsIdentifier(expr) {
		return nil
	}
	sym := c.GetSymbolAtLocation(expr)
	if sym == nil || seen[sym] {
		return nil
	}
	decl := sym.ValueDeclaration()
	if decl == nil || !ast.IsVariableDeclaration(decl) {
		return nil
	}
	seen[sym] = true
	scope := bindingScopeRoot(decl, fn)
	var out []*ast.Node
	for _, rhs := range localBindingExprs(c, scope, sym, decl) {
		out = append(out, resolveContainerExprs(c, fn, rhs, depth+1, seen)...)
	}
	return out
}

func containerMatchesEffectful(c *checker.Checker, a *analyzer, fn *ast.Node, container *ast.Node, key string, hasKey bool, depth int, seen map[*ast.Symbol]bool) bool {
	if ast.IsObjectLiteralExpression(container) {
		for _, prop := range container.Properties() {
			if hasKey && propertyMatchName(prop) != key {
				continue
			}
			switch prop.Kind {
			case ast.KindPropertyAssignment:
				if isKnownEffectfulExpr(c, a, fn, prop.Initializer(), depth, seen) {
					return true
				}
			case ast.KindShorthandPropertyAssignment:
				if isKnownEffectfulExpr(c, a, fn, prop.Name(), depth, seen) {
					return true
				}
			case ast.KindMethodDeclaration:
				if isDirectEffectfulValue(c, a, prop) {
					return true
				}
			}
		}
	}
	if ast.IsArrayLiteralExpression(container) {
		elems := container.AsArrayLiteralExpression().Elements.Nodes
		if hasKey {
			if idx, err := strconv.Atoi(key); err == nil && idx >= 0 && idx < len(elems) {
				return isKnownEffectfulExpr(c, a, fn, elems[idx], depth, seen)
			}
			return false
		}
		for _, el := range elems {
			if isKnownEffectfulExpr(c, a, fn, el, depth, seen) {
				return true
			}
		}
	}
	return false
}

func staticMemberKey(access *ast.Node) (string, bool) {
	if ast.IsPropertyAccessExpression(access) && ast.IsIdentifier(access.Name()) {
		return access.Name().Text(), true
	}
	if ast.IsElementAccessExpression(access) {
		arg := stripAnyCallWrappers(access.AsElementAccessExpression().ArgumentExpression)
		if arg != nil && (ast.IsStringLiteralLike(arg) || arg.Kind == ast.KindNumericLiteral) {
			return arg.Text(), true
		}
	}
	return "", false
}

func propertyMatchName(prop *ast.Node) string {
	name := prop.Name()
	if name == nil {
		return ""
	}
	if ast.IsIdentifier(name) || ast.IsStringLiteralLike(name) || name.Kind == ast.KindNumericLiteral {
		return name.Text()
	}
	if ast.IsComputedPropertyName(name) {
		expr := stripAnyCallWrappers(name.Expression())
		if expr != nil && (ast.IsStringLiteralLike(expr) || expr.Kind == ast.KindNumericLiteral) {
			return expr.Text()
		}
	}
	return ""
}

func localBindingExprs(c *checker.Checker, scope *ast.Node, sym *ast.Symbol, decl *ast.Node) []*ast.Node {
	var out []*ast.Node
	if decl.Initializer() != nil {
		out = append(out, decl.Initializer())
	}
	if decl.Parent != nil && decl.Parent.Flags&ast.NodeFlagsConst != 0 {
		return out
	}
	visitInScope(scope, func(node *ast.Node) {
		if !ast.IsBinaryExpression(node) || node.AsBinaryExpression().OperatorToken.Kind != ast.KindEqualsToken {
			return
		}
		left := ast.SkipParentheses(node.AsBinaryExpression().Left)
		if ast.IsIdentifier(left) && c.GetSymbolAtLocation(left) == sym {
			out = append(out, node.AsBinaryExpression().Right)
		}
	})
	return out
}

func localMemberAssignExprs(c *checker.Checker, scope *ast.Node, sym *ast.Symbol, key string, hasKey bool) []*ast.Node {
	var out []*ast.Node
	visitInScope(scope, func(node *ast.Node) {
		if !ast.IsBinaryExpression(node) || node.AsBinaryExpression().OperatorToken.Kind != ast.KindEqualsToken {
			return
		}
		left := ast.SkipParentheses(node.AsBinaryExpression().Left)
		if !ast.IsPropertyAccessExpression(left) && !ast.IsElementAccessExpression(left) {
			return
		}
		base := stripAnyCallWrappers(left.Expression())
		if !ast.IsIdentifier(base) || c.GetSymbolAtLocation(base) != sym {
			return
		}
		assignKey, assignHasKey := staticMemberKey(left)
		if hasKey && assignHasKey && assignKey != key {
			return
		}
		out = append(out, node.AsBinaryExpression().Right)
	})
	return out
}

func visitInScope(root *ast.Node, fn func(*ast.Node)) {
	if root == nil {
		return
	}
	var walk func(*ast.Node) bool
	walk = func(node *ast.Node) bool {
		fn(node)
		if node != root && ast.IsFunctionLike(node) {
			return false
		}
		return node.ForEachChild(walk)
	}
	root.ForEachChild(walk)
}

func bindingScopeRoot(decl *ast.Node, fn *ast.Node) *ast.Node {
	if nodeWithin(decl, fn) {
		return fn
	}
	if sf := ast.GetSourceFileOfNode(decl); sf != nil {
		return sf.AsNode()
	}
	return fn
}

func nodeWithin(node *ast.Node, ancestor *ast.Node) bool {
	for cur := node; cur != nil; cur = cur.Parent {
		if cur == ancestor {
			return true
		}
	}
	return false
}

// A permissive success type can intentionally keep a cold program as a value.
// Limit the pure-body check to contracts that definitely require a primitive,
// so ordinary any use with unknown, object, or Effect success values does not
// gain a warning.
func requiresPrimitiveSuccess(c *checker.Checker, fn *ast.Node) bool {
	success := successType(c, c.GetTypeFromTypeNode(fn.Type()))
	if success == nil {
		return false
	}
	const primitive = checker.TypeFlagsNumberLike | checker.TypeFlagsStringLike |
		checker.TypeFlagsBooleanLike | checker.TypeFlagsBigIntLike | checker.TypeFlagsESSymbolLike |
		checker.TypeFlagsNull | checker.TypeFlagsUndefined
	for _, part := range members(success) {
		if part.Flags()&primitive == 0 {
			return false
		}
	}
	return true
}
