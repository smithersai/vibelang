package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Rule 4312 (VIP-43, Appendix F "Verification expressions"): verified code
// compares only primitive values. The primitive types are number, bigint,
// string, boolean and undefined, their literal types and unions of them; a
// type parameter is not primitive. JavaScript compares objects and arrays by
// identity and the prover compares them as values, so without the rule
// [[]].includes([]) would prove true.

// primitiveFlags are the flags of the types rule 4312 calls primitive.
const primitiveFlags = checker.TypeFlagsStringLike | checker.TypeFlagsNumberLike | checker.TypeFlagsBigIntLike | checker.TypeFlagsBooleanLike | checker.TypeFlagsUndefined | checker.TypeFlagsNever | checker.TypeFlagsNull

// isProofPrimitive reports whether t is a primitive type of rule 4312. The
// error type, any and null are left to the rules that report them: null is
// rule 4311 in a verification expression and rule 4313 in code and types.
func isProofPrimitive(t *checker.Type) bool {
	switch {
	case t == nil || t.Flags()&checker.TypeFlagsAny != 0:
		return true
	case t.Flags()&checker.TypeFlagsUnion != 0:
		for _, member := range t.Types() {
			if !isProofPrimitive(member) {
				return false
			}
		}
		return true
	}
	return t.Flags()&primitiveFlags != 0
}

// comparison checks n, a binary expression of declaration: == and != are
// rule 4312 in code (in a proof context they are rule 4311's), and the
// operands of === and !== are primitive.
func (v *verifiedCode) comparison(declaration *ast.Node, n *ast.Node, proof bool) {
	binary := n.AsBinaryExpression()
	switch binary.OperatorToken.Kind {
	case ast.KindEqualsEqualsToken, ast.KindExclamationEqualsToken:
		if !proof {
			operator := "=="
			if binary.OperatorToken.Kind == ast.KindExclamationEqualsToken {
				operator = "!="
			}
			v.report(declaration, binary.OperatorToken, EK4312, "The operator "+operator+" is a loose comparison")
		}
	case ast.KindEqualsEqualsEqualsToken, ast.KindExclamationEqualsEqualsToken:
		operator := "==="
		if binary.OperatorToken.Kind == ast.KindExclamationEqualsEqualsToken {
			operator = "!=="
		}
		for _, operand := range []*ast.Node{binary.Left, binary.Right} {
			if ast.SkipParentheses(operand).Kind == ast.KindNullKeyword {
				continue // null is rule 4311 or 4313
			}
			if t := v.c.GetTypeAtLocation(operand); !isProofPrimitive(t) && !isTheoremType(t) {
				v.report(declaration, operand, EK4312, "This operand of "+operator+" has the type "+v.c.TypeToString(t)+", which is not primitive")
			}
		}
	}
}

// searchComparison checks call, a call of declaration: includes, indexOf and
// lastIndexOf are called only on arrays whose element type is primitive.
func (v *verifiedCode) searchComparison(declaration *ast.Node, call *ast.Node) {
	receiverNode, methods, at := calledMethods(v.c, call)
	method := ""
	for _, name := range methods {
		if name == "includes" || name == "indexOf" || name == "lastIndexOf" {
			method = name
			break
		}
	}
	if method == "" {
		return
	}
	receiver := v.c.GetTypeAtLocation(receiverNode)
	if receiver == nil || !v.c.IsArrayLikeType(receiver) {
		return
	}
	element := v.c.GetIndexTypeOfType(receiver, v.c.GetNumberType())
	if element != nil && !isProofPrimitive(element) {
		v.report(declaration, at, EK4312, "This call of "+method+" searches an array whose element type, "+v.c.TypeToString(element)+", is not primitive")
	}
}

// collectionKey checks reference, a type reference of declaration: a Set
// element type and a Map key type that verified code names are primitive.
func (v *verifiedCode) collectionKey(declaration *ast.Node, reference *ast.Node) {
	name := reference.AsTypeReferenceNode().TypeName
	arguments := reference.TypeArguments()
	symbol := v.c.GetSymbolAtLocation(typeNameLeaf(name))
	if symbol != nil && symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = v.c.SkipAlias(symbol)
	}
	if len(arguments) == 0 || !isStandardLibrarySymbol(v.c, symbol) {
		return // a user type named Map or Set compares no key
	}
	var part string
	switch symbol.Name() {
	case "Set", "ReadonlySet":
		part = "element"
	case "Map", "ReadonlyMap":
		part = "key"
	default:
		return
	}
	if t := v.c.GetTypeFromTypeNode(arguments[0]); !isProofPrimitive(t) {
		v.report(declaration, arguments[0], EK4312, "This "+symbol.Name()+" has the "+part+" type "+v.c.TypeToString(t)+", which is not primitive")
	}
}

// typeNameLeaf returns the name that a type reference's name resolves by:
// the name itself, or ReadonlyMap in globalThis.ReadonlyMap.
func typeNameLeaf(name *ast.Node) *ast.Node {
	if name.Kind == ast.KindQualifiedName {
		return name.AsQualifiedName().Right
	}
	return name
}

// isTheoremType reports whether t is the type of a theorem's name, every
// reference to which is rule 4310.
func isTheoremType(t *checker.Type) bool {
	if t.Symbol() == nil {
		return false
	}
	for _, d := range t.Symbol().Declarations() {
		if isTheorem(d) {
			return true
		}
	}
	return false
}
