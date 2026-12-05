package parser

import (
	"fmt"
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// `try e` runs the Effect e where it stands and gives its success value
// (VIP-5). Before a call, `try f()` parses as the call f() itself, flagged
// NodeFlagsVibeLangTry, its range widened to start where try's leading
// trivia does, so the call keeps its leading comments and try is its first
// token; the checker, the analyzer, and the lowering see the call they see
// without try, and vibelang/try.go accepts the try where the call runs.
// Parentheses that hold only such a call before a member access, a call, a
// template, or !, as in (try f()).x, parse as f().x (triedChainOperand).
// Before any other operand, `try p` parses as $try(p), a call of the
// runtime's identity on Effects, which the lowering writes as yield* p.
//
//	const user = try fetchUser(id)    const user = fetchUser(id), flagged
//	const n = try program             const n = $try(program)
//	const c = try (try f())           const c = $try(f(), flagged)
//
// Its operand binds as await's does: try f().name runs f().name, so a
// member of the result is (try f()).name. A try statement starts with a
// block, so try followed by an expression operand is the operator; a line
// break before that operand is allowed, as it is after await.

// isStartOfVibeLangTry reports whether the current token, try, starts a try
// expression: in a .vibe file, try followed by an expression operand,
// including across a line break; a following { starts a try statement.
func (p *Parser) isStartOfVibeLangTry() bool {
	return p.token == ast.KindTryKeyword && p.isVibeLangFile() && (p.isVibeLangTryOperation() || p.lookAhead((*Parser).nextTokenStartsTryOperand))
}

func (p *Parser) nextTokenStartsTryOperand() bool {
	p.nextToken()
	return p.token != ast.KindOpenBraceToken && p.isStartOfExpression()
}

// parseVibeLangTry parses `try operand`.
func (p *Parser) parseVibeLangTry() *ast.Node {
	if p.isVibeLangTryOperation() {
		return p.parseVibeLangTryOperation()
	}
	pos := p.nodePos()
	anchor := p.tokenRange()
	p.nextToken() // try
	operand := p.parseSimpleUnaryExpression()
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxPrefix, Word: anchor, Range: core.NewTextRange(anchor.Pos(), operand.End())})
	// A call that holds a try already is that try's: the outer try runs its value.
	// So does a call the parser writes for a form, whose value it is.
	if inner := ast.SkipParentheses(operand); (ast.IsCallExpression(inner) || ast.IsTaggedTemplateExpression(inner)) && !holdsVibeLangTry(operand) && !isVibeLangFormCall(inner) {
		operand.Flags |= ast.NodeFlagsVibeLangTry
		operand.Loc = core.NewTextRange(pos, operand.End())
		return operand
	}
	callee := p.vibelangIntrinsic("$try", anchor)
	return p.finishNode(p.factory.NewCallExpression(callee, nil, nil, p.newNodeList(operand.Loc, []*ast.Node{operand}), ast.NodeFlagsNone), pos)
}

// isVibeLangTry reports whether node is itself a try expression, which
// try (try p) runs in turn: a call has one flag, so it stays $try's operand.
func isVibeLangTry(node *ast.Node) bool {
	if node.Flags&ast.NodeFlagsVibeLangTry != 0 {
		return true
	}
	if !ast.IsCallExpression(node) {
		return false
	}
	callee := node.Expression()
	return callee.Kind == ast.KindIdentifier && callee.Flags&ast.NodeFlagsReparsed != 0 && callee.Text() == "$try"
}

// isVibeLangFormCall reports whether node is a call the parser writes for a
// form that is not a call in the source: a do or match expression, which is
// the call of its function, a catch expression, or try.all, try.race, try.any
// or try.allSettled. The form runs where it stands and gives a value; try
// (VIP-5) runs that value (or acts idempotently over a non-Effect catch), so
// try do { e }, try (e catch h) and try try.race [a, b] are $try(…), as try p is.
func isVibeLangFormCall(node *ast.Node) bool {
	if IsVibeLangSynthesizedCall(node) {
		return true
	}
	if !ast.IsCallExpression(node) {
		return false
	}
	name := isIntrinsicCall(node)
	return isTryOperation(name) || name == "$catchExpression"
}

// holdsVibeLangTry reports whether operand, or parentheses it holds, is a
// try expression. try (f()) flags the parentheses (f()), not the call, so
// try (try (f())) finds the inner try there and runs its value in turn.
func holdsVibeLangTry(operand *ast.Node) bool {
	for n := operand; ; n = n.Expression() {
		if isVibeLangTry(n) {
			return true
		}
		if !ast.IsParenthesizedExpression(n) {
			return false
		}
	}
}

// triedChainOperand returns expression, or, when it is parentheses that hold
// only a call with try, as (try f()) does in (try f()).x, that call: the
// parentheses only end try's operand, so the chain parses as f().x does. An
// optional chain keeps its parentheses, which end it.
func triedChainOperand(expression *ast.Expression) *ast.Expression {
	if !ast.IsParenthesizedExpression(expression) {
		return expression
	}
	inner := expression.Expression()
	if inner.Flags&ast.NodeFlagsVibeLangTry == 0 || inner.Flags&ast.NodeFlagsOptionalChain != 0 || ast.IsParenthesizedExpression(inner) {
		return expression
	}
	return inner
}

// VIP-18 uses try precedence and accepts any array expression of Effects.
var tryOperations = map[string]string{
	"all": "$tryAll", "race": "$tryRace", "any": "$tryAny", "allSettled": "$tryAllSettled",
}

// isVibeLangTryOperation reports whether try is followed by a dot and a name:
// one of the four operations, or another name, which
// parseVibeLangTryOperation reports as EK1803 (VIP-18). As in new . target,
// whitespace, comments and line breaks may separate the three tokens.
func (p *Parser) isVibeLangTryOperation() bool {
	return p.token == ast.KindTryKeyword && p.isVibeLangFile() && p.lookAhead(func(p *Parser) bool {
		p.nextToken()
		if p.token != ast.KindDotToken {
			return false
		}
		p.nextToken()
		return tokenIsIdentifierOrKeyword(p.token)
	})
}

// TryOperationNameMessage is EK1803's text: a name after try. other than the
// four operations. %s is the name.
const TryOperationNameMessage = "try.%s is not a VibeLang operation: try takes all, race, any or allSettled over an array of Effects. Run the Effect with try and apply the function to its result, as in f(try x)."

func (p *Parser) parseVibeLangTryOperation() *ast.Node {
	pos := p.nodePos()
	anchor := p.tokenRange()
	p.nextToken() // try
	p.nextToken() // .
	name := p.scanner.TokenValue()
	helper, ok := tryOperations[name]
	if !ok {
		// try.map x: EK1803, read as try x for recovery.
		p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, p.tokenRange(), "EK", diagnostics.CategoryError, 1803, fmt.Sprintf(TryOperationNameMessage, name)))
		p.hasParseError = true
		helper = "$try"
	}
	p.nextTokenWithoutCheck()
	word := core.NewTextRange(anchor.Pos(), p.nodePos())
	operand := p.parseSimpleUnaryExpression()
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxPrefix, Word: word, Range: core.NewTextRange(anchor.Pos(), operand.End())})
	callee := p.vibelangIntrinsic(helper, anchor)
	return p.finishNode(p.factory.NewCallExpression(callee, nil, nil, p.newNodeList(operand.Loc, []*ast.Node{operand}), ast.NodeFlagsNone), pos)
}
