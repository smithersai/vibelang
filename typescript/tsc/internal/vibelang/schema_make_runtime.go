package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// VIP-77 §3: `.make(x)` on a refined `schema` keeps Effect's runtime check
// when the compiler cannot discharge every constraint from a literal. That
// check throws, so in effect code the call is EK0403 like any other call that
// may throw.

// checkSchemaMakeRuntime reports EK0403 for a `.make(...)` call in effect code
// on a VIP-77 schema whose constraints the argument does not statically
// discharge. literal says the argument is a constant the range, regex and
// `int` checks already accepted.
func checkSchemaMakeRuntime(c *checker.Checker, call *ast.Node, initExpr *ast.Node, literal bool) {
	if !inEffectCode(call) || !schemaMakeMayThrow(initExpr, literal) {
		return
	}
	report(c, call, foreignThrowingCall, calleeText(call), "Error")
}

// schemaMakeMayThrow reports whether a VIP-77 schema initializer validates at
// run time: a predicate filter always does, and a range, regex or `int` base
// does unless a literal argument already passed it.
func schemaMakeMayThrow(initExpr *ast.Node, literal bool) bool {
	base := initExpr
	refined := parser.IsSchemaRefinedPipe(initExpr)
	if refined {
		base = initExpr.Expression().Expression()
	}
	if !literal && isSchemaIntExpr(base) && base.Flags&ast.NodeFlagsReparsed != 0 {
		return true
	}
	if !refined {
		return false
	}
	for _, pipeArg := range initExpr.Arguments() {
		if pipeArg.Expression().Name().Text() != "check" {
			continue
		}
		for _, chk := range pipeArg.Arguments() {
			static := chk.Kind == ast.KindCallExpression && chk.Expression().Kind == ast.KindPropertyAccessExpression && chk.Expression().Name().Text() != "makeFilter"
			if !literal || !static {
				return true
			}
		}
	}
	return false
}
