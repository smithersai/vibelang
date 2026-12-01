package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

type catchExecutionDiagnosticsKey struct{}

func catchExecutionMismatchRanges(c *checker.Checker) map[*ast.SourceFile][]core.TextRange {
	return c.ExtensionState(catchExecutionDiagnosticsKey{}, func() any { return map[*ast.SourceFile][]core.TextRange{} }).(map[*ast.SourceFile][]core.TextRange)
}

func init() {
	checker.RegisterDiagnosticsFilterHook(func(c *checker.Checker, file *ast.SourceFile, ds []*ast.Diagnostic) []*ast.Diagnostic {
		ranges := catchExecutionMismatchRanges(c)[file]
		if len(ranges) == 0 {
			return ds
		}
		return slices.DeleteFunc(slices.Clone(ds), func(d *ast.Diagnostic) bool {
			// The generated catch-operand return duplicates the owning head
			// diagnostic. Match its mapped range, retaining errors inside it.
			return d.Source() == "" && (d.Code() == 2322 || d.Code() == 2739 || d.Code() == 2740) && slices.ContainsFunc(ranges, func(r core.TextRange) bool {
				return r.Pos() == d.Pos() && r.End() == d.End()
			})
		})
	})

	checker.RegisterCallArgumentDiagnosticsFilterHook(filterIdempotentTryArgumentDiagnostics)

	tsFormRules[EK0505.Code] = &tsFormRule{
		message: EK0505,
		find:    func(*checker.Checker, *ast.SourceFile, func(*ast.Node, *formRewrite, ...any)) {},
	}
}

// filterIdempotentTryArgumentDiagnostics suppresses synthetic $try(operand)
// overload mismatches when try is accepted idempotently over catch (VIP-5,
// 2026-11-28), while keeping every diagnostic inside the operand itself.
func filterIdempotentTryArgumentDiagnostics(c *checker.Checker, call *ast.Node, ds []*ast.Diagnostic) []*ast.Diagnostic {
	if len(ds) == 0 || !isTryCall(call) || !isVibeLangFile(ast.GetSourceFileOfNode(call)) {
		return ds
	}
	if inEffectCode(call) && (isIdempotentCatchTry(call) || isIdempotentTryOverCatch(c, call)) {
		return nil
	}
	return ds
}

func isNonTryCatchExecutionHead(n *ast.Node) bool {
	if n == nil {
		return false
	}
	if tryOperationName(n) != "" || fiberHelper(n) == "$join" || isForkOwner(n) {
		return true
	}
	return ast.IsCallExpression(n) && ast.IsIdentifier(n.Expression()) && n.Expression().Text() == "fork" && n.Expression().Flags&ast.NodeFlagsVibeLangIntrinsic != 0
}

func isDirectTryNode(n *ast.Node) bool {
	if n == nil {
		return false
	}
	if isTryCall(n) {
		return true
	}
	return n.Flags&ast.NodeFlagsVibeLangTry != 0 && !isNonTryCatchExecutionHead(n)
}

// Inspect source operators only. In particular, do not descend into a call's
// arguments or skip source parentheses. A try can itself be represented by
// a flagged parenthesized operand, so recognize execution before barriers.
func isCatchExecutionHead(n *ast.Node) bool {
	if n == nil {
		return false
	}
	return n.Flags&ast.NodeFlagsVibeLangTry != 0 || isTryCall(n) || isNonTryCatchExecutionHead(n)
}

// idempotentCatchTry returns the direct unparenthesized unary `try` heading
// left (skipping only erased TypeScript expression wrappers, never source
// parentheses or unary/binary operators), or nil (VIP-5, 2026-11-28). A `try`
// wrapping another unparenthesized execution head still triggers EK0505.
func idempotentCatchTry(left *ast.Node) *ast.Node {
	for n := left; n != nil; {
		if isDirectTryNode(n) {
			if op := tryOperand(n); op != nil {
				hasNestedHead := false
				catchExecutionHeads(op, func(*ast.Node) { hasNestedHead = true })
				if hasNestedHead {
					return nil
				}
			}
			return n
		}
		switch n.Kind {
		case ast.KindAsExpression, ast.KindSatisfiesExpression, ast.KindTypeAssertionExpression,
			ast.KindNonNullExpression, ast.KindExpressionWithTypeArguments:
			n = n.Expression()
		default:
			return nil
		}
	}
	return nil
}

// tryOwnerNode returns the AST node that owns the unary `try` for node, or nil.
func tryOwnerNode(node *ast.Node) *ast.Node {
	if node == nil {
		return nil
	}
	if isTryCall(node) || node.Flags&ast.NodeFlagsVibeLangTry != 0 {
		return node
	}
	if !isInvocation(node) {
		return nil
	}
	for p := node.Parent; p != nil && ast.IsParenthesizedExpression(p); p = p.Parent {
		if p.Flags&ast.NodeFlagsVibeLangTry != 0 {
			return p
		}
	}
	return nil
}

// isIdempotentCatchTry reports whether node is the direct unparenthesized
// unary `try` heading a catch expression's left operand (VIP-5, 2026-11-28).
func isIdempotentCatchTry(node *ast.Node) bool {
	owner := tryOwnerNode(node)
	if owner == nil {
		return false
	}
	cur := owner
	for cur.Parent != nil {
		switch cur.Parent.Kind {
		case ast.KindAsExpression, ast.KindSatisfiesExpression, ast.KindTypeAssertionExpression,
			ast.KindNonNullExpression, ast.KindExpressionWithTypeArguments:
			cur = cur.Parent
			continue
		}
		break
	}
	fn := cur.Parent
	if fn == nil || !isCatchLeftFunction(fn) || fn.Body() != cur {
		return false
	}
	return idempotentCatchTry(fn.Body()) == owner
}

// isTryOverCatch reports whether call is syntactically `$try(operand)` in
// effect code whose operand (skipping parentheses) is a `$catchExpression`.
func isTryOverCatch(call *ast.Node) bool {
	operand := tryOperand(call)
	return operand != nil && inEffectCode(call) && !isIdempotentCatchTry(call) && catchExpressionOf(ast.SkipParentheses(operand)) != nil
}

// isIdempotentTryOverCatch reports whether call is `try (e catch h)` in effect
// code whose resolved `catch` result type is not a concrete Effect (VIP-5,
// 2026-11-28): `try` acts as an idempotent run boundary with no extra yield*.
func isIdempotentTryOverCatch(c *checker.Checker, call *ast.Node) bool {
	if !isTryOverCatch(call) {
		return false
	}
	t := c.GetTypeAtLocation(tryOperand(call))
	if t == nil {
		return false
	}
	if t.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsNever) != 0 {
		return true
	}
	return !isEffectOperandType(c, t)
}

func catchExecutionHeads(n *ast.Node, visit func(*ast.Node)) {
	if n == nil {
		return
	}
	if isCatchExecutionHead(n) {
		visit(n)
		return
	}
	switch n.Kind {
	case ast.KindPrefixUnaryExpression:
		catchExecutionHeads(n.AsPrefixUnaryExpression().Operand, visit)
	case ast.KindPostfixUnaryExpression:
		catchExecutionHeads(n.AsPostfixUnaryExpression().Operand, visit)
	case ast.KindAsExpression, ast.KindSatisfiesExpression, ast.KindTypeAssertionExpression, ast.KindNonNullExpression, ast.KindExpressionWithTypeArguments,
		ast.KindTypeOfExpression, ast.KindVoidExpression, ast.KindDeleteExpression:
		catchExecutionHeads(n.Expression(), visit)
	case ast.KindBinaryExpression:
		catchExecutionHeads(n.AsBinaryExpression().Left, visit)
		catchExecutionHeads(n.AsBinaryExpression().Right, visit)
	}
}

func checkCatchExecutionHead(c *checker.Checker, file *ast.SourceFile, call, left, fallback *ast.Node) bool {
	if idempotentCatchTry(left) != nil {
		return false
	}
	malformed := malformedCatchHandler(call, fallback) != nil
	found := false
	catchExecutionHeads(left, func(head *ast.Node) {
		found = true
		if !malformed {
			reportAt(c, file, tsFormSpan(file, head), EK0505)
		}
	})
	if found {
		// Match diagnostic anchors: satisfies points at its keyword,
		// while the source execution head starts at its operand.
		catchExecutionMismatchRanges(c)[file] = append(catchExecutionMismatchRanges(c)[file], scanner.GetErrorRangeForNode(file, left))
	}
	return found
}
