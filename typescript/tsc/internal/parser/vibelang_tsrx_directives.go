package parser

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// TSRX control-flow directives (@if, @for, @switch, @try) and JSX child
// directive scanning (VIP-76).

// parseTsrxIfExpression parses `@if (cond) { A } [@else if (c2) { B }] [@else { C }]`.
func (p *Parser) parseTsrxIfExpression(pos int) *ast.Expression {
	p.parseExpected(ast.KindIfKeyword)
	cond := p.parseTsrxParenExpr("`@if` requires a parenthesized condition.")
	whenTrue := p.parseTsrxTemplateBlock("`@if`")
	var whenFalse *ast.Expression
	if p.isTsrxDirectiveKeyword("else") {
		p.nextToken() // @
		p.nextToken() // else
		if p.token == ast.KindIfKeyword {
			whenFalse = p.parseTsrxIfExpression(p.nodePos())
		} else {
			whenFalse = p.parseTsrxTemplateBlock("`@else`")
		}
	} else {
		whenFalse = p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), core.NewTextRange(p.nodePos(), p.nodePos()))
	}
	loc := core.NewTextRange(pos, p.nodePos())
	qTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindQuestionToken), loc)
	cTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindColonToken), loc)
	return p.vibelangSpanning(p.factory.NewConditionalExpression(cond, qTok, whenTrue, cTok, whenFalse), loc)
}

// parseTsrxForExpression parses `@for (const x of xs; index i; key k) { body } [@empty { empty }]`.
func (p *Parser) parseTsrxForExpression(pos int) *ast.Expression {
	p.parseExpected(ast.KindForKeyword)
	if !p.parseOptional(ast.KindOpenParenToken) {
		p.reportTsrxError(p.tokenRange(), 7602, "`@for` requires `(`.")
	}
	if p.token == ast.KindConstKeyword || p.token == ast.KindLetKeyword || p.token == ast.KindVarKeyword {
		p.nextToken()
	}
	itemPattern := p.parseIdentifierOrPattern()
	if p.token == ast.KindOfKeyword {
		p.nextToken()
	} else {
		p.reportTsrxError(p.tokenRange(), 7602, "`@for` requires `of <iterable>`.")
	}
	iterable := p.parseExpression()
	indexIdent, keyExpr := p.parseTsrxForOptions()
	p.parseExpected(ast.KindCloseParenToken)
	body := p.parseTsrxTemplateBlock("`@for`")
	if keyExpr != nil && p.vibelangTsrxBuilder != nil {
		body = p.attachTsrxForKey(body, keyExpr)
	}
	var emptyBody *ast.Expression
	if p.isTsrxDirectiveKeyword("empty") {
		p.nextToken() // @
		p.nextToken() // empty
		emptyBody = p.parseTsrxTemplateBlock("`@empty`")
	}
	loc := core.NewTextRange(pos, p.nodePos())
	return p.lowerTsrxFor(itemPattern, indexIdent, iterable, body, emptyBody, loc)
}

// parseTsrxForOptions reads optional `; index i` and `; key expr` clauses.
func (p *Parser) parseTsrxForOptions() (*ast.Node, *ast.Expression) {
	var indexIdent *ast.Node
	var keyExpr *ast.Expression
	for p.parseOptional(ast.KindSemicolonToken) {
		if p.token == ast.KindCloseParenToken || p.token == ast.KindEndOfFile {
			break
		}
		word := p.scanner.TokenText()
		if p.isIdentifier() && word == "index" {
			p.nextToken()
			indexIdent = p.parseBindingIdentifier()
			continue
		}
		if p.isIdentifier() && word == "key" {
			p.nextToken()
			keyExpr = p.parseExpression()
			continue
		}
		p.reportTsrxError(p.tokenRange(), 7604, "Unknown `@for` option; expected `index <name>` or `key <expr>`.")
		p.nextToken()
	}
	return indexIdent, keyExpr
}

// lowerTsrxFor emits `Array.from(iterable, (item, i) => body)` (or the `@empty` wrapper).
func (p *Parser) lowerTsrxFor(itemPattern, indexIdent *ast.Node, iterable, body, emptyBody *ast.Expression, loc core.TextRange) *ast.Expression {
	params := []*ast.Node{p.vibelangSpanning(p.factory.NewParameterDeclaration(nil, nil, itemPattern, nil, nil, nil), itemPattern.Loc)}
	if indexIdent != nil {
		params = append(params, p.vibelangSpanning(p.factory.NewParameterDeclaration(nil, nil, indexIdent, nil, nil, nil), indexIdent.Loc))
	}
	tokPos := scanner.SkipTrivia(p.sourceText, loc.Pos())
	anchor := core.NewTextRange(tokPos, tokPos)
	arrowTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor)
	mapper := p.vibelangSpanning(p.factory.NewArrowFunction(nil, nil, p.newNodeList(anchor, params), nil, nil, arrowTok, body), loc)
	arrayFrom := p.tsrxPropertyAccess(p.mIdent("Array", loc), "from", loc)
	if emptyBody == nil {
		return p.mCall(arrayFrom, []*ast.Node{iterable, mapper}, loc)
	}
	p.vibelangMatchTemps++
	tmpName := "$tsrxItems" + strconv.Itoa(p.vibelangMatchTemps)
	tmpParam := p.vibelangSpanning(p.factory.NewParameterDeclaration(nil, nil, p.mTemp(tmpName, loc), nil, nil, nil), loc)
	lenAccess := p.tsrxPropertyAccess(p.mTemp(tmpName, loc), "length", loc)
	zero := p.vibelangSynthesized(p.factory.NewNumericLiteral("0", ast.TokenFlagsNone), loc)
	eqTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsEqualsEqualsToken), loc)
	isEmpty := p.vibelangSpanning(p.factory.NewBinaryExpression(nil, lenAccess, nil, eqTok, zero), loc)
	mapped := p.mCall(p.tsrxPropertyAccess(p.mTemp(tmpName, loc), "map", loc), []*ast.Node{mapper}, loc)
	qTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindQuestionToken), loc)
	cTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindColonToken), loc)
	cond := p.vibelangSpanning(p.factory.NewConditionalExpression(isEmpty, qTok, emptyBody, cTok, mapped), loc)
	wrapperArrow := p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor)
	wrapper := p.vibelangSpanning(p.factory.NewArrowFunction(nil, nil, p.newNodeList(anchor, []*ast.Node{tmpParam}), nil, nil, wrapperArrow, cond), loc)
	paren := p.vibelangSpanning(p.factory.NewParenthesizedExpression(wrapper), loc)
	return p.mCall(paren, []*ast.Node{p.mCall(arrayFrom, []*ast.Node{iterable}, loc)}, loc)
}

// attachTsrxForKey chains `.key(keyExpr)` onto a single builder element when not already keyed.
func (p *Parser) attachTsrxForKey(body *ast.Expression, keyExpr *ast.Expression) *ast.Expression {
	if body == nil || tsrxChainHasMethod(body, "key") {
		return body
	}
	if body.Kind == ast.KindCallExpression || body.Kind == ast.KindPropertyAccessExpression {
		return p.mCall(p.tsrxPropertyAccess(body, "key", keyExpr.Loc), []*ast.Node{keyExpr}, body.Loc)
	}
	return body
}

func tsrxChainHasMethod(node *ast.Node, name string) bool {
	cur := node
	for cur != nil {
		if cur.Kind == ast.KindCallExpression {
			callee := cur.Expression()
			if callee != nil && callee.Kind == ast.KindPropertyAccessExpression {
				if callee.Name().Text() == name {
					return true
				}
				cur = callee.Expression()
				continue
			}
			return false
		}
		if cur.Kind == ast.KindPropertyAccessExpression {
			cur = cur.Expression()
			continue
		}
		return false
	}
	return false
}

// parseTsrxSwitchExpression parses `@switch (expr) { @case v: { ... } @default: { ... } }`.
func (p *Parser) parseTsrxSwitchExpression(pos int) *ast.Expression {
	p.parseExpected(ast.KindSwitchKeyword)
	disc := p.parseTsrxParenExpr("`@switch` requires a parenthesized expression.")
	p.parseExpected(ast.KindOpenBraceToken)
	var clauses []*ast.Node
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		before := p.scanner.TokenStart()
		clause := p.parseTsrxSwitchClause()
		if clause != nil {
			clauses = append(clauses, clause)
		}
		if p.scanner.TokenStart() <= before && p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
			p.nextToken()
		}
	}
	p.parseExpected(ast.KindCloseBraceToken)
	loc := core.NewTextRange(pos, p.nodePos())
	caseBlock := p.vibelangSpanning(p.factory.NewCaseBlock(p.newNodeList(loc, clauses)), loc)
	sw := p.vibelangSpanning(p.factory.NewSwitchStatement(disc, caseBlock), loc)
	return p.tsrxIIFE([]*ast.Node{sw}, loc)
}

func (p *Parser) parseTsrxSwitchClause() *ast.Node {
	clausePos := p.nodePos()
	if !p.parseOptional(ast.KindAtToken) {
		p.reportTsrxError(p.tokenRange(), 7603, "Expected `@case` or `@default` inside `@switch`.")
		return nil
	}
	if p.parseOptional(ast.KindCaseKeyword) {
		expr := p.parseExpression()
		p.parseExpected(ast.KindColonToken)
		var stmts []*ast.Node
		if p.token == ast.KindOpenBraceToken {
			body := p.parseTsrxTemplateBlock("`@case`")
			stmts = []*ast.Node{p.vibelangSpanning(p.factory.NewReturnStatement(body), body.Loc)}
		}
		loc := core.NewTextRange(clausePos, p.nodePos())
		return p.vibelangSpanning(p.factory.NewCaseOrDefaultClause(ast.KindCaseClause, expr, p.newNodeList(loc, stmts)), loc)
	}
	if p.parseOptional(ast.KindDefaultKeyword) {
		p.parseExpected(ast.KindColonToken)
		body := p.parseTsrxTemplateBlock("`@default`")
		stmts := []*ast.Node{p.vibelangSpanning(p.factory.NewReturnStatement(body), body.Loc)}
		loc := core.NewTextRange(clausePos, p.nodePos())
		return p.vibelangSpanning(p.factory.NewCaseOrDefaultClause(ast.KindDefaultClause, nil, p.newNodeList(loc, stmts)), loc)
	}
	p.reportTsrxError(p.tokenRange(), 7603, "Expected `case` or `default` after `@` inside `@switch`.")
	return nil
}

// parseTsrxTryExpression parses `@try { ... } [@pending { ... }] [@catch (e) { ... }]`.
func (p *Parser) parseTsrxTryExpression(pos int) *ast.Expression {
	tryRange := p.tokenRange()
	p.parseExpected(ast.KindTryKeyword)
	body := p.parseTsrxTemplateBlock("`@try`")
	var pendingBody *ast.Expression
	if p.isTsrxDirectiveKeyword("pending") {
		p.nextToken() // @
		p.nextToken() // pending
		pendingBody = p.parseTsrxTemplateBlock("`@pending`")
	}
	var catchIdent *ast.Node
	var catchBody *ast.Expression
	if p.isTsrxDirectiveKeyword("catch") {
		p.nextToken() // @
		p.nextToken() // catch
		if p.parseOptional(ast.KindOpenParenToken) {
			if p.token != ast.KindCloseParenToken {
				catchIdent = p.parseBindingIdentifier()
			}
			p.parseExpected(ast.KindCloseParenToken)
		}
		catchBody = p.parseTsrxTemplateBlock("`@catch`")
	}
	if pendingBody == nil && catchBody == nil {
		p.reportTsrxError(tryRange, 7605, "`@try` requires at least a `@catch` or `@pending` block.")
		return body
	}
	fallback := catchBody
	if fallback == nil {
		fallback = pendingBody
	}
	loc := core.NewTextRange(pos, p.nodePos())
	tryBlock := p.mBlock([]*ast.Node{p.vibelangSpanning(p.factory.NewReturnStatement(body), body.Loc)}, body.Loc)
	var varDecl *ast.Node
	if catchIdent != nil {
		varDecl = p.vibelangSpanning(p.factory.NewVariableDeclaration(catchIdent, nil, nil, nil), catchIdent.Loc)
	}
	catchBlock := p.mBlock([]*ast.Node{p.vibelangSpanning(p.factory.NewReturnStatement(fallback), fallback.Loc)}, fallback.Loc)
	catchClause := p.vibelangSpanning(p.factory.NewCatchClause(varDecl, catchBlock), fallback.Loc)
	tryStmt := p.vibelangSpanning(p.factory.NewTryStatement(tryBlock, catchClause, nil), loc)
	return p.tsrxIIFE([]*ast.Node{tryStmt}, loc)
}

// parseTsrxTemplateBlock parses `{ setup...; outputs... }` for control-flow bodies.
func (p *Parser) parseTsrxTemplateBlock(owner string) *ast.Expression {
	pos := p.nodePos()
	if !p.parseOptional(ast.KindOpenBraceToken) {
		p.reportTsrxError(p.tokenRange(), 7603, owner+" requires a `{ ... }` template block.")
		return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), p.tokenRange())
	}
	pop := p.enterTsrxRegion(nil)
	defer pop()
	var setup []*ast.Node
	var outputs []*ast.Node
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		before := p.scanner.TokenStart()
		if p.token == ast.KindOpenBraceToken {
			expr := p.parseJsxExpression(true)
			if expr != nil && expr.Expression() != nil {
				outputs = append(outputs, expr.Expression())
			}
		} else if p.token == ast.KindLessThanToken {
			outputs = append(outputs, p.parseJsxElementOrSelfClosingElementOrFragment(true, -1, nil, true))
		} else if p.isStartOfVibeLangTsrx() {
			outputs = append(outputs, p.parseVibeLangTsrxExpression())
		} else {
			stmt := p.parseStatement()
			if stmt != nil {
				if stmt.Kind == ast.KindExpressionStatement {
					outputs = append(outputs, stmt.Expression())
				} else {
					setup = append(setup, stmt)
				}
			}
		}
		if p.scanner.TokenStart() == before && p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
			p.nextToken()
		}
	}
	p.parseExpected(ast.KindCloseBraceToken)
	loc := core.NewTextRange(pos, p.nodePos())
	return p.finalizeTsrxTemplateBlock(setup, outputs, loc)
}

func (p *Parser) finalizeTsrxTemplateBlock(setup, outputs []*ast.Node, loc core.TextRange) *ast.Expression {
	var out *ast.Expression
	switch len(outputs) {
	case 0:
		out = p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), loc)
	case 1:
		out = outputs[0]
	default:
		out = p.vibelangSpanning(p.factory.NewArrayLiteralExpression(p.newNodeList(loc, outputs), false), loc)
	}
	if len(setup) == 0 {
		return out
	}
	setup = append(setup, p.vibelangSpanning(p.factory.NewReturnStatement(out), out.Loc))
	return p.tsrxIIFE(setup, loc)
}

func (p *Parser) parseTsrxParenExpr(msg string) *ast.Expression {
	if !p.parseOptional(ast.KindOpenParenToken) {
		p.reportTsrxError(p.tokenRange(), 7602, msg)
	}
	expr := p.parseExpression()
	p.parseExpected(ast.KindCloseParenToken)
	return expr
}

func (p *Parser) isTsrxDirectiveKeyword(word string) bool {
	return p.token == ast.KindAtToken && p.lookAhead(func(p *Parser) bool {
		p.nextToken() // @
		return p.scanner.TokenText() == word
	})
}

// parseVibeLangTsrxJsxChild splits JSX text around TSRX child directives (`@if`,
// `@for`, `@switch`, `@try`, `@{`, `@(`) while preserving `@` in plain text such
// as `user@example.com` and `@effect/ui`.
func (p *Parser) parseVibeLangTsrxJsxChild(token ast.Kind) (*ast.Expression, bool) {
	if !p.isVibeLangFile() || p.vibelangTsrxDepth == 0 {
		return nil, false
	}
	if token != ast.KindJsxText && token != ast.KindJsxTextAllWhiteSpaces {
		return nil, false
	}
	tokenStart := p.scanner.TokenStart()
	tokenEnd := p.scanner.TokenEnd()
	relIdx := findTsrxDirectiveInText(p.sourceText, tokenStart, tokenEnd)
	if relIdx < 0 {
		return nil, false
	}
	if relIdx > 0 {
		prefix := p.sourceText[tokenStart : tokenStart+relIdx]
		textNode := p.vibelangSpanning(p.factory.NewJsxText(prefix, false), core.NewTextRange(tokenStart, tokenStart+relIdx))
		p.scanner.ResetPos(tokenStart + relIdx)
		p.scanJsxText()
		return textNode, true
	}
	p.scanner.ResetPos(tokenStart)
	p.nextToken() // scans '@'
	expr := p.parseVibeLangTsrxExpression()
	afterEnd := expr.End()
	if afterEnd <= tokenStart {
		afterEnd = p.scanner.TokenStart()
	}
	if afterEnd <= tokenStart {
		afterEnd = min(tokenStart+1, len(p.sourceText))
	}
	p.scanner.ResetPos(afterEnd)
	p.scanJsxText()
	return p.vibelangSpanning(p.factory.NewJsxExpression(nil, expr), expr.Loc), true
}

// findTsrxDirectiveInText returns the offset relative to start of the first TSRX
// directive inside source[start:end], or -1 if none.
func findTsrxDirectiveInText(source string, start, end int) int {
	for i := start; i < end; i++ {
		if source[i] != '@' {
			continue
		}
		if i > 0 && isTsrxIdentPart(source[i-1]) {
			continue
		}
		if isTsrxDirectiveAt(source, i+1) {
			return i - start
		}
	}
	return -1
}

func isTsrxDirectiveAt(source string, pos int) bool {
	if pos >= len(source) {
		return false
	}
	if source[pos] == '{' || source[pos] == '(' {
		return true
	}
	rest := source[pos:]
	for _, kw := range []string{"if", "for", "switch", "try"} {
		if len(rest) >= len(kw) && rest[:len(kw)] == kw {
			after := pos + len(kw)
			if after >= len(source) {
				return false
			}
			ch := source[after]
			if kw == "try" && (ch == '{' || isTsrxSpace(ch)) {
				return true
			}
			if kw != "try" && (ch == '(' || isTsrxSpace(ch)) {
				return true
			}
		}
	}
	return false
}
