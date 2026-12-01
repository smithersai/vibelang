package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// DeferInfo records a parsed VIP-79 defer statement attached to its Block node.
type DeferInfo struct {
	Keyword     core.TextRange // span of the contextual `defer` token
	ExitBinding *ast.Node      // optional VariableDeclaration for `defer (exit) { ... }`
	ExprForm    bool           // true for `defer expr`, false for block forms
}

var deferStatementsKey = ast.NewSourceFileDataKey[map[*ast.Node]*DeferInfo]()

// VibeLangDeferStatements returns the defer metadata table for file, or nil.
func VibeLangDeferStatements(file *ast.SourceFile) map[*ast.Node]*DeferInfo {
	if file == nil {
		return nil
	}
	return file.GetOrComputeData(deferStatementsKey, func(*ast.SourceFile) map[*ast.Node]*DeferInfo { return nil })
}

func (p *Parser) recordVibeLangDefer(block *ast.Node, info *DeferInfo) {
	if p.vibelangDefers == nil {
		p.vibelangDefers = map[*ast.Node]*DeferInfo{}
	}
	p.vibelangDefers[block] = info
}

func (p *Parser) attachVibeLangDefers(file *ast.SourceFile) {
	if len(p.vibelangDefers) != 0 {
		defers := p.vibelangDefers
		file.GetOrComputeData(deferStatementsKey, func(*ast.SourceFile) map[*ast.Node]*DeferInfo { return defers })
	}
}

// isStartOfVibeLangDefer reports whether the current token starts a VIP-79
// defer statement: `defer (exit) { ... }`, `defer { ... }`, or (under [+Effect]
// or unambiguously with `try`) `defer expr`.
func (p *Parser) isStartOfVibeLangDefer() bool {
	if p.token != ast.KindDeferKeyword || !p.isVibeLangFile() || p.scanner.TokenText() != "defer" {
		return false
	}
	return p.lookAhead((*Parser).scanStartOfVibeLangDefer)
}

func (p *Parser) scanStartOfVibeLangDefer() bool {
	p.nextToken()
	if p.hasPrecedingLineBreak() {
		return false
	}
	if p.token == ast.KindOpenBraceToken {
		return true
	}
	if p.token == ast.KindOpenParenToken && p.lookAhead((*Parser).scanDeferExitBlock) {
		return true
	}
	if p.token == ast.KindTryKeyword && p.lookAhead((*Parser).nextTokenStartsTryOperand) {
		return true
	}
	if !p.vibelangFiberContext {
		return false
	}
	return p.scanDeferExpressionStart()
}

// scanDeferExpressionStart reports whether the token after `defer` begins a
// deferred expression. A token that can also continue an expression starting
// with an identifier named `defer` (a call, an element access, a tagged
// template, a binary operator, a non-null assertion) keeps that meaning, so
// existing code that binds `defer` does not change.
func (p *Parser) scanDeferExpressionStart() bool {
	switch p.token {
	case ast.KindAsKeyword, ast.KindSatisfiesKeyword, ast.KindIsKeyword:
		return false
	case ast.KindOpenParenToken, ast.KindOpenBracketToken, ast.KindNoSubstitutionTemplateLiteral, ast.KindTemplateHead,
		ast.KindPlusToken, ast.KindMinusToken, ast.KindSlashToken, ast.KindSlashEqualsToken, ast.KindLessThanToken, ast.KindExclamationToken:
		return false
	case ast.KindPlusPlusToken, ast.KindMinusMinusToken:
		p.nextToken()
		return !p.hasPrecedingLineBreak() && p.isStartOfExpression()
	default:
		return p.isStartOfExpression()
	}
}

func (p *Parser) scanDeferExitBlock() bool {
	p.nextToken() // (
	if !p.isBindingIdentifier() {
		return false
	}
	p.nextToken() // binding identifier
	if p.token != ast.KindCloseParenToken {
		return false
	}
	p.nextToken() // )
	return p.token == ast.KindOpenBraceToken && !p.hasPrecedingLineBreak()
}

// parseVibeLangDeferStatement parses VIP-79 defer statements into a Block node
// recorded in VibeLangDeferStatements.
func (p *Parser) parseVibeLangDeferStatement() *ast.Node {
	pos := p.nodePos()
	anchor := p.tokenRange()
	p.nextToken() // defer
	if p.token == ast.KindOpenBraceToken {
		return p.parseVibeLangDeferBlock(pos, anchor)
	}
	if p.token == ast.KindOpenParenToken && p.lookAhead((*Parser).scanDeferExitBlock) {
		return p.parseVibeLangDeferExitBlock(pos, anchor)
	}
	return p.parseVibeLangDeferExpression(pos, anchor)
}

func (p *Parser) parseVibeLangDeferBlock(pos int, anchor core.TextRange) *ast.Node {
	block := p.parseBlock(false /*ignoreMissingOpenBrace*/, nil)
	open, closing := p.blockBraces(block)
	block.Loc = core.NewTextRange(pos, block.End())
	p.recordVibeSyntax(VibeSyntax{
		Kind:  VibeSyntaxBlockStatement,
		Word:  anchor,
		Head:  anchor,
		Open:  open,
		Close: closing,
		Range: core.NewTextRange(anchor.Pos(), block.End()),
	})
	p.recordVibeLangDefer(block, &DeferInfo{Keyword: anchor})
	return block
}

func (p *Parser) parseVibeLangDeferExitBlock(pos int, anchor core.TextRange) *ast.Node {
	bindingStart := p.scanner.TokenStart()
	p.parseExpected(ast.KindOpenParenToken)
	name := p.parseIdentifier()
	p.parseExpected(ast.KindCloseParenToken)
	bindingEnd := p.nodePos()
	bodyBlock := p.parseBlock(false /*ignoreMissingOpenBrace*/, nil)
	open, closing := p.blockBraces(bodyBlock)
	marker := p.vibelangIntrinsic("$exit", name.Loc)
	call := p.vibelangSynthesized(p.factory.NewCallExpression(marker, nil, nil, p.newNodeList(name.Loc, nil), ast.NodeFlagsNone), name.Loc)
	declaration := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, nil, call), name.Loc)
	list := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(name.Loc, []*ast.Node{declaration}), ast.NodeFlagsConst), name.Loc)
	bindingStmt := p.vibelangSpanning(p.factory.NewVariableStatement(nil, list), name.Loc)
	statements := append([]*ast.Node{bindingStmt}, bodyBlock.AsBlock().Statements.Nodes...)
	span := core.NewTextRange(anchor.Pos(), bodyBlock.End())
	block := p.finishNode(p.factory.NewBlock(p.newNodeList(span, statements), true /*multiLine*/), pos)
	p.recordVibeSyntax(VibeSyntax{
		Kind:  VibeSyntaxBlockStatement,
		Word:  anchor,
		Right: core.NewTextRange(bindingStart, bindingEnd),
		Head:  core.NewTextRange(anchor.Pos(), bindingEnd),
		Open:  open,
		Close: closing,
		Range: core.NewTextRange(anchor.Pos(), block.End()),
	})
	p.recordVibeLangDefer(block, &DeferInfo{Keyword: anchor, ExitBinding: declaration})
	return block
}

func (p *Parser) parseVibeLangDeferExpression(pos int, anchor core.TextRange) *ast.Node {
	expr := p.parseExpression()
	p.parseSemicolon()
	exprStmt := p.vibelangSpanning(p.factory.NewExpressionStatement(expr), expr.Loc)
	span := core.NewTextRange(anchor.Pos(), p.nodePos())
	block := p.finishNode(p.factory.NewBlock(p.newNodeList(span, []*ast.Node{exprStmt}), false /*multiLine*/), pos)
	p.recordVibeSyntax(VibeSyntax{
		Kind:  VibeSyntaxStatement,
		Word:  anchor,
		Range: core.NewTextRange(anchor.Pos(), block.End()),
	})
	p.recordVibeLangDefer(block, &DeferInfo{Keyword: anchor, ExprForm: true})
	return block
}
