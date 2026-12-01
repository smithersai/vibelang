package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Transparent functions and procedures (VIP-43, Appendix F "Transparent
// functions and procedures"), and rule 4314 for spec functions.

// checkSpecTransparency reports EK4314 for each spec function that is not
// transparent (Appendix F "Transparent functions and procedures"): it has a
// loop, a let, an assignment, ++ or --, or a proof block that asserts, or it
// calls a checked function that is a procedure.
func checkSpecTransparency(c *checker.Checker, t *transparency, specs []*ast.Node) {
	for _, fn := range specs {
		if fn.Body() == nil {
			continue
		}
		// The first construct in source order; the rest usually go with it.
		if uses := t.opaqueUses(fn); len(uses) > 0 {
			report(c, uses[0].at, EK4314, uses[0].reason)
			continue
		}
		for _, call := range t.calls(fn) {
			if callee := t.opaqueCallee(call); callee != nil {
				report(c, call.Expression(), EK4314, "it calls "+callee.Name().Text()+", which is a procedure")
				break
			}
		}
	}
}

// transparency classifies checked functions as transparent or procedures.
// The transparent functions are the largest set of checked functions whose
// bodies have no opaque use and that call only transparent checked functions,
// besides pure trusted functions and standard-library methods, so recursion
// is transparent. An impure trusted function is a procedure, and so is a
// checked function that calls one.
type transparency struct {
	c      *checker.Checker
	result map[*ast.Node]bool
}

func newTransparency(c *checker.Checker) *transparency {
	return &transparency{c: c, result: map[*ast.Node]bool{}}
}

type opaqueUse struct {
	at     *ast.Node
	reason string
}

// opaqueUses returns the constructs of fn's body that make it a procedure.
func (t *transparency) opaqueUses(fn *ast.Node) []opaqueUse {
	var uses []opaqueUse
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		switch {
		case ast.IsIterationStatement(n, false /*lookInLabeledStatements*/):
			uses = append(uses, opaqueUse{n, "it has a loop"})
		case n.Kind == ast.KindVariableDeclarationList && n.Flags&ast.NodeFlagsConstant == 0:
			uses = append(uses, opaqueUse{n, "it declares a variable that can change"})
		case ast.IsBinaryExpression(n) && ast.IsAssignmentOperator(n.AsBinaryExpression().OperatorToken.Kind):
			uses = append(uses, opaqueUse{n, "it assigns"})
		case (ast.IsPrefixUnaryExpression(n) || ast.IsPostfixUnaryExpression(n)) && isProofUpdateExpression(n):
			uses = append(uses, opaqueUse{n, "it assigns"})
		case isProofBlock(n) && proofBlockAsserts(n):
			uses = append(uses, opaqueUse{n, "a proof block in it asserts"})
		}
		return n.ForEachChild(visit)
	}
	fn.Body().ForEachChild(visit)
	return uses
}

// isProofUpdateExpression reports whether n, a prefix or postfix unary expression, is ++ or --.
func isProofUpdateExpression(n *ast.Node) bool {
	var operator ast.Kind
	if ast.IsPrefixUnaryExpression(n) {
		operator = n.AsPrefixUnaryExpression().Operator
	} else {
		operator = n.AsPostfixUnaryExpression().Operator
	}
	return operator == ast.KindPlusPlusToken || operator == ast.KindMinusMinusToken
}

// proofBlockAsserts reports whether block holds an assert.
func proofBlockAsserts(block *ast.Node) bool {
	found := false
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if name, ok := isProofStatement(n); ok && name == "assert" {
			found = true
			return true
		}
		return n.ForEachChild(visit)
	}
	block.ForEachChild(visit)
	return found
}

// calls returns the calls in fn's body and proof blocks.
func (t *transparency) calls(fn *ast.Node) []*ast.Node {
	var calls []*ast.Node
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsCallExpression(n) && n.Flags&ast.NodeFlagsVibeLangProof == 0 {
			calls = append(calls, n)
		}
		return n.ForEachChild(visit)
	}
	fn.Body().ForEachChild(visit)
	return calls
}

// callee returns the checked function or spec function that call calls, or nil.
func (t *transparency) callee(call *ast.Node) *ast.Node {
	signature := t.c.GetResolvedSignature(call)
	if signature == nil || signature.Declaration() == nil {
		return nil
	}
	declaration := signature.Declaration()
	if isSpecFunction(declaration) && declaration.Body() != nil {
		return declaration
	}
	return checkedFunction(t.c, declaration)
}

// impureTrusted returns the declaration call calls when it is an impure
// trusted function (Appendix F "Trusted functions"): a named function
// declaration of a TypeScript or JavaScript file outside the default library.
func (t *transparency) impureTrusted(call *ast.Node) *ast.Node {
	signature := t.c.GetResolvedSignature(call)
	if signature == nil || signature.Declaration() == nil {
		return nil
	}
	declaration := signature.Declaration()
	if declaration.Kind != ast.KindFunctionDeclaration || declaration.Name() == nil {
		return nil
	}
	file := ast.GetSourceFileOfNode(declaration)
	if file == nil || isVibeLangFile(file) || t.c.Program().IsSourceFileDefaultLibrary(file.PathKey()) {
		return nil
	}
	return declaration
}

// opaqueCallee returns the declaration call calls when a proof never sees
// its body: a checked function or spec function that is not transparent, or
// an impure trusted function. It returns nil for every other callee.
func (t *transparency) opaqueCallee(call *ast.Node) *ast.Node {
	if callee := t.callee(call); callee != nil {
		if t.transparent(callee) {
			return nil
		}
		return callee
	}
	return t.impureTrusted(call)
}

// procedure returns the declaration call calls when it is a procedure: a
// checked function that is not transparent, or an impure trusted function.
// A spec function is never one: a spec function that is not transparent is
// rule 4314's error, reported once at the function and not at each call.
func (t *transparency) procedure(call *ast.Node) *ast.Node {
	if callee := t.opaqueCallee(call); callee != nil && !isSpecFunction(callee) {
		return callee
	}
	return nil
}

// callsImpureTrusted reports whether fn's body calls an impure trusted
// function.
func (t *transparency) callsImpureTrusted(fn *ast.Node) bool {
	for _, call := range t.calls(fn) {
		if t.impureTrusted(call) != nil {
			return true
		}
	}
	return false
}

// transparent reports whether fn, a checked function, is transparent.
func (t *transparency) transparent(fn *ast.Node) bool {
	if result, ok := t.result[fn]; ok {
		return result
	}
	// Collect the checked functions fn reaches, then remove each that has an
	// opaque use or calls a removed one until none changes: what remains is
	// the largest transparent set.
	reached := []*ast.Node{fn}
	edges := map[*ast.Node][]*ast.Node{}
	seen := map[*ast.Node]bool{fn: true}
	for i := 0; i < len(reached); i++ {
		for _, call := range t.calls(reached[i]) {
			if callee := t.callee(call); callee != nil {
				edges[reached[i]] = append(edges[reached[i]], callee)
				if _, known := t.result[callee]; !known && !seen[callee] {
					seen[callee] = true
					reached = append(reached, callee)
				}
			}
		}
	}
	candidate := map[*ast.Node]bool{}
	for _, g := range reached {
		candidate[g] = len(t.opaqueUses(g)) == 0 && !t.callsImpureTrusted(g)
	}
	for changed := true; changed; {
		changed = false
		for _, g := range reached {
			if !candidate[g] {
				continue
			}
			for _, callee := range edges[g] {
				known, ok := t.result[callee]
				if ok && !known || !ok && !candidate[callee] {
					candidate[g] = false
					changed = true
					break
				}
			}
		}
	}
	for _, g := range reached {
		t.result[g] = candidate[g]
	}
	return t.result[fn]
}
