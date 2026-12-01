package parser

import (
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// TSRX Typed JSX for @effect/ui in .vibex files (VIP-76):
//
//	view: (h, model) => @{
//	  const visible = model.items.filter(isActive)
//	  <main class="page">
//	    @if (visible.length === 0) {
//	      <p>Empty</p>
//	    } @else {
//	      <ul>
//	        @for (const item of visible; index i; key item.id) {
//	          <li>{i + 1}. {item.title}</li>
//	        }
//	      </ul>
//	    }
//	  </main>
//	}
//
// In Builder Mode (@(expr){ ... }, or @{ ... } in @effect/ui files inside a
// function whose first parameter is `h`, or `s` inside `keepAlive`), every JSX
// element and fragment lowers directly to typed @effect/ui builder calls on the
// active helper, preserving 100% of @effect/ui's type safety (Msg, R, Events,
// Node, Tag, Host vocabulary, and KeepAlive literal keys).

// reportTsrxError records a VIP-76 EK76xx parser diagnostic.
func (p *Parser) reportTsrxError(loc core.TextRange, code int32, message string) {
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, loc, "EK", diagnostics.CategoryError, code, message))
}

// noteVibeLangTsrxImport records whether the current file imports an @effect/ui package.
func (p *Parser) noteVibeLangTsrxImport(moduleSpecifier *ast.Node) {
	if !p.isVibeLangFile() || moduleSpecifier == nil || moduleSpecifier.Kind != ast.KindStringLiteral {
		return
	}
	spec := moduleSpecifier.Text()
	if spec == "@effect/ui" || strings.HasPrefix(spec, "@effect/ui/") || strings.HasPrefix(spec, "@effect/ui-") {
		p.vibelangEffectUiImport = true
	}
}

// pushVibeLangTsrxParams tracks the innermost function/arrow first parameter name
// and handles `keepAlive((s) => ...)` shadowing of the active TSRX builder.
func (p *Parser) pushVibeLangTsrxParams(parameters *ast.NodeList) func() {
	prevParam := p.vibelangTsrxParam
	prevBuilder := p.vibelangTsrxBuilder
	prevKeepAliveArg := p.vibelangKeepAliveArg
	firstName := tsrxFirstParamName(parameters)
	prevParamKeepAlive := p.vibelangTsrxParamKeepAlive
	keepAlive := p.isDirectKeepAliveCallback(parameters)
	p.vibelangTsrxParam = firstName
	p.vibelangTsrxParamKeepAlive = keepAlive
	p.vibelangKeepAliveArg = 0
	if p.vibelangTsrxBuilder != nil {
		if keepAlive && firstName == "s" {
			p.vibelangTsrxBuilder = p.mIdent("s", parameters.Loc)
		} else if firstName == "h" {
			p.vibelangTsrxBuilder = p.mIdent("h", parameters.Loc)
		}
	}
	return func() {
		if keepAlive {
			p.vibelangKeepAliveBound = p.nodePos() + 1
		}
		p.vibelangTsrxParam = prevParam
		p.vibelangTsrxParamKeepAlive = prevParamKeepAlive
		p.vibelangTsrxBuilder = prevBuilder
		p.vibelangKeepAliveArg = prevKeepAliveArg
	}
}

// isDirectKeepAliveCallback reports whether the function with parameters
// starts an argument of `*.keepAlive(...)`: only a function head (a
// parenthesis, async, effect, function, `*`, the function's name and its type
// parameters) sits between the start of the argument and the parameters. A
// function nested in another call, an array or an object inside the argument
// is not one, so its first parameter `s` stays an ordinary value (VIP-76).
// What follows the function is not known yet; parseKeepAliveArgument checks
// that once the argument is parsed.
func (p *Parser) isDirectKeepAliveCallback(parameters *ast.NodeList) bool {
	if p.vibelangKeepAliveArg == 0 || parameters == nil {
		return false
	}
	s := scanner.NewScanner()
	s.SetText(p.sourceText)
	s.ResetPos(p.vibelangKeepAliveArg - 1)
	afterFunction, angles, named := false, 0, false
	for {
		token := s.Scan()
		if s.TokenStart() >= parameters.Pos() || token == ast.KindEndOfFile {
			return angles == 0
		}
		switch {
		case angles > 0 || token == ast.KindLessThanToken && !named:
			// Type parameters, which follow the name or stand in its place.
			angles += tsrxAngleDepth(token)
			named = angles == 0
		case named && token != ast.KindOpenParenToken:
			return false
		case token == ast.KindOpenParenToken, token == ast.KindAsyncKeyword:
			afterFunction = false
		case token == ast.KindFunctionKeyword, token == ast.KindAsteriskToken:
			afterFunction = true
		case token == ast.KindIdentifier && (afterFunction || s.TokenValue() == "effect"):
			afterFunction = false
		default:
			return false
		}
	}
}

// tsrxAngleDepth is the change a token makes to the depth of a type
// parameter list.
func tsrxAngleDepth(token ast.Kind) int {
	switch token {
	case ast.KindLessThanToken:
		return 1
	case ast.KindGreaterThanToken:
		return -1
	}
	return 0
}

// parseVibeLangCallArguments parses the argument list of a call to callee,
// marking each argument of `*.keepAlive(...)` as the place a callback binds
// `s` (isDirectKeepAliveCallback).
func (p *Parser) parseVibeLangCallArguments(callee *ast.Node) *ast.NodeList {
	if !p.isVibeLangFile() || !isKeepAliveCallee(callee) {
		return p.parseArgumentList()
	}
	prev := p.vibelangKeepAliveArg
	p.parseExpected(ast.KindOpenParenToken)
	result := p.parseDelimitedList(PCArgumentExpressions, (*Parser).parseKeepAliveArgument)
	p.vibelangKeepAliveArg = prev
	p.parseExpected(ast.KindCloseParenToken)
	return result
}

// parseKeepAliveArgument parses one argument of `*.keepAlive(...)`. A
// function that starts the argument binds `s` while its body is parsed, but
// it is the callback only when it is the whole argument, parentheses aside:
// `((s) => ...)("text")` is a call whose `s` is an ordinary value. When the
// function that bound `s` turns out not to be the argument, the argument is
// parsed again with no callback position.
func (p *Parser) parseKeepAliveArgument() *ast.Expression {
	state := p.mark()
	counters := p.markVibeLangCounters()
	prevBound := p.vibelangKeepAliveBound
	p.vibelangKeepAliveBound = 0
	p.vibelangKeepAliveArg = p.nodePos() + 1
	argument := p.parseArgumentExpression()
	bound := p.vibelangKeepAliveBound
	p.vibelangKeepAliveBound = prevBound
	if bound == 0 || argument != nil && ast.SkipParentheses(argument).End() == bound-1 {
		return argument
	}
	p.rewind(state)
	p.rewindVibeLangCounters(counters)
	p.vibelangKeepAliveArg = 0
	return p.parseArgumentExpression()
}

// vibelangCounters are the per-file counters that number generated names,
// which mark and rewind leave alone because a speculative parse of a head
// never reaches them. Parsing a whole argument twice does.
type vibelangCounters struct {
	selects, matchTemps, temps, parameterTemps, styleSeq int
	tsrxUndecided                                        bool
}

func (p *Parser) markVibeLangCounters() vibelangCounters {
	return vibelangCounters{p.vibelangSelects, p.vibelangMatchTemps, len(p.vibelangTemps), p.vibelangParameterTemps, p.vibelangTsrxStyleSeq, p.vibelangTsrxUndecided}
}

func (p *Parser) rewindVibeLangCounters(c vibelangCounters) {
	p.vibelangSelects, p.vibelangMatchTemps, p.vibelangParameterTemps = c.selects, c.matchTemps, c.parameterTemps
	p.vibelangTemps = p.vibelangTemps[:c.temps]
	p.vibelangTsrxStyleSeq, p.vibelangTsrxUndecided = c.styleSeq, c.tsrxUndecided
}

func isKeepAliveCallee(callee *ast.Node) bool {
	return callee != nil && callee.Kind == ast.KindPropertyAccessExpression && callee.Name().Text() == "keepAlive"
}

func tsrxFirstParamName(parameters *ast.NodeList) string {
	if parameters == nil || len(parameters.Nodes) == 0 {
		return ""
	}
	param := parameters.Nodes[0].AsParameterDeclaration()
	if param == nil || param.Name() == nil || !ast.IsIdentifier(param.Name()) {
		return ""
	}
	return param.Name().Text()
}

// isStartOfVibeLangTsrx reports whether `@` at the current token starts a TSRX construct.
func (p *Parser) isStartOfVibeLangTsrx() bool {
	return p.isVibeLangFile() && p.token == ast.KindAtToken && p.lookAhead((*Parser).scanStartOfVibeLangTsrx)
}

// isStartOfVibeLangTsrxCodeBlock reports whether `@` starts `@{ ... }` or `@(expr){ ... }`.
func (p *Parser) isStartOfVibeLangTsrxCodeBlock() bool {
	return p.isVibeLangFile() && p.token == ast.KindAtToken && p.lookAhead((*Parser).scanStartOfVibeLangTsrxCodeBlock)
}

func (p *Parser) scanStartOfVibeLangTsrx() bool {
	p.nextToken() // @
	switch p.token {
	case ast.KindOpenBraceToken, ast.KindIfKeyword, ast.KindForKeyword, ast.KindSwitchKeyword, ast.KindTryKeyword:
		return true
	case ast.KindOpenParenToken:
		return p.scanTsrxBuilderParensFollowedByBrace()
	}
	return false
}

func (p *Parser) scanStartOfVibeLangTsrxCodeBlock() bool {
	p.nextToken() // @
	if p.token == ast.KindOpenBraceToken {
		return true
	}
	if p.token == ast.KindOpenParenToken {
		return p.scanTsrxBuilderParensFollowedByBrace()
	}
	return false
}

func (p *Parser) scanTsrxBuilderParensFollowedByBrace() bool {
	depth := 0
	for p.token != ast.KindEndOfFile {
		if p.token == ast.KindOpenParenToken {
			depth++
		} else if p.token == ast.KindCloseParenToken {
			depth--
			if depth == 0 {
				p.nextToken()
				return p.token == ast.KindOpenBraceToken
			}
		}
		p.nextToken()
	}
	return false
}

// parseVibeLangTsrxExpression parses any TSRX expression (`@{...}`, `@(h){...}`,
// `@if`, `@for`, `@switch`, `@try`).
func (p *Parser) parseVibeLangTsrxExpression() *ast.Expression {
	atRange := p.tokenRange()
	if p.vibelangTsrxDepth > 64 {
		p.nextToken()
		return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), atRange)
	}
	if p.scriptKind != core.ScriptKindTSX {
		p.reportTsrxError(atRange, 7610, "TSRX template syntax requires a `.vibex` file.")
	}
	pos := p.nodePos()
	p.nextToken() // consume @
	switch p.token {
	case ast.KindOpenBraceToken:
		return p.parseTsrxCodeBlockExpr(pos, nil, atRange)
	case ast.KindOpenParenToken:
		builderExpr := p.parseTsrxExplicitBuilder()
		return p.parseTsrxCodeBlockExpr(pos, builderExpr, atRange)
	case ast.KindIfKeyword:
		return p.parseTsrxIfExpression(pos)
	case ast.KindForKeyword:
		return p.parseTsrxForExpression(pos)
	case ast.KindSwitchKeyword:
		return p.parseTsrxSwitchExpression(pos)
	case ast.KindTryKeyword:
		return p.parseTsrxTryExpression(pos)
	default:
		p.reportTsrxError(atRange, 7602, "Expected TSRX directive (`{`, `(h){`, `if`, `for`, `switch`, or `try`) after `@`.")
		return p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), atRange)
	}
}

// parseVibeLangTsrxFunctionBody parses `function f(h) @{ ... }` or `@(h){ ... }`
// directly into a function Block `{ <setup>; return <output>; }`.
func (p *Parser) parseVibeLangTsrxFunctionBody() *ast.Node {
	atRange := p.tokenRange()
	if p.scriptKind != core.ScriptKindTSX {
		p.reportTsrxError(atRange, 7610, "TSRX template syntax requires a `.vibex` file.")
	}
	pos := p.nodePos()
	p.nextToken() // consume @
	var explicit *ast.Expression
	if p.token == ast.KindOpenParenToken {
		explicit = p.parseTsrxExplicitBuilder()
	}
	stmts, loc := p.parseTsrxCodeBlockStatements(pos, explicit, atRange)
	return p.mBlock(stmts, loc)
}

func (p *Parser) parseTsrxExplicitBuilder() *ast.Expression {
	p.parseExpected(ast.KindOpenParenToken)
	expr := p.parseExpression()
	p.parseExpected(ast.KindCloseParenToken)
	return expr
}

// parseTsrxCodeBlockExpr lowers `@{ ... }` or `@(h){ ... }` as an expression.
func (p *Parser) parseTsrxCodeBlockExpr(pos int, explicit *ast.Expression, atRange core.TextRange) *ast.Expression {
	stmts, loc := p.parseTsrxCodeBlockStatements(pos, explicit, atRange)
	if len(stmts) == 1 && stmts[0].Kind == ast.KindReturnStatement {
		if ret := stmts[0].AsReturnStatement().Expression; ret != nil {
			return ret
		}
	}
	return p.tsrxIIFE(stmts, loc)
}

// parseTsrxCodeBlockStatements parses `{ setup...; output }` and returns block statements
// ending with `return <output>`.
func (p *Parser) parseTsrxCodeBlockStatements(pos int, explicit *ast.Expression, atRange core.TextRange) ([]*ast.Node, core.TextRange) {
	builder, prelude := p.resolveTsrxBuilder(explicit, atRange)
	pop := p.enterTsrxRegion(builder)
	defer pop()
	p.parseExpected(ast.KindOpenBraceToken)
	var stmts []*ast.Node
	if prelude != nil {
		stmts = append(stmts, prelude)
	}
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		before := p.scanner.TokenStart()
		var stmt *ast.Node
		if p.isStartOfVibeLangTsrx() {
			expr := p.parseVibeLangTsrxExpression()
			p.parseOptional(ast.KindSemicolonToken)
			stmt = p.vibelangSpanning(p.factory.NewExpressionStatement(expr), expr.Loc)
		} else {
			stmt = p.parseStatement()
		}
		if stmt != nil {
			stmts = append(stmts, stmt)
		}
		if p.scanner.TokenStart() == before && p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
			p.nextToken()
		}
	}
	p.parseExpected(ast.KindCloseBraceToken)
	loc := core.NewTextRange(pos, p.nodePos())
	return p.finalizeTsrxCodeBlock(stmts, loc, atRange), loc
}

// finalizeTsrxCodeBlock turns the trailing expression statement(s) into a return.
func (p *Parser) finalizeTsrxCodeBlock(stmts []*ast.Node, loc core.TextRange, atRange core.TextRange) []*ast.Node {
	if len(stmts) == 0 {
		p.reportTsrxError(atRange, 7601, "TSRX `@{ ... }` block requires a template output expression.")
		nullExpr := p.vibelangSynthesized(p.factory.NewKeywordExpression(ast.KindNullKeyword), loc)
		return []*ast.Node{p.vibelangSpanning(p.factory.NewReturnStatement(nullExpr), loc)}
	}
	last := stmts[len(stmts)-1]
	if last.Kind == ast.KindExpressionStatement {
		ret := p.vibelangSpanning(p.factory.NewReturnStatement(last.Expression()), last.Loc)
		stmts[len(stmts)-1] = ret
	}
	return stmts
}

// resolveTsrxBuilder picks the active builder identifier for a TSRX code block.
func (p *Parser) resolveTsrxBuilder(explicit *ast.Expression, atRange core.TextRange) (*ast.Node, *ast.Statement) {
	if explicit != nil {
		if ast.IsIdentifier(explicit) {
			return explicit, nil
		}
		return p.hoistTsrxBuilderExpr(explicit, atRange)
	}
	if p.vibelangTsrxBuilder != nil {
		return p.vibelangTsrxBuilder, nil
	}
	if p.vibelangTsrxParam == "h" || (p.vibelangTsrxParam == "s" && p.vibelangTsrxParamKeepAlive) {
		if p.vibelangEffectUiImport {
			return p.mIdent(p.vibelangTsrxParam, atRange), nil
		}
		p.vibelangTsrxUndecided = true
	}
	return nil, nil
}

// reparseForTsrxImport parses the file again with the @effect/ui import known
// from the start. Builder eligibility is a property of the whole module, so a
// TSRX block that precedes the import must lower exactly as one that follows it.
//
// syntax, when not nil, receives the forms of the second parse, as
// ParseVibeLangSyntax records them.
func (p *Parser) reparseForTsrxImport(opts ast.SourceFileParseOptions, sourceText string, scriptKind core.ScriptKind, syntax *[]VibeSyntax) *ast.SourceFile {
	*p = Parser{scanner: p.scanner, setParentFromContext: p.setParentFromContext}
	p.initializeState(opts, sourceText, scriptKind)
	p.vibelangSyntax = syntax
	p.vibelangEffectUiImport = true
	p.nextToken()
	return p.parseSourceFileWorker()
}

// hoistTsrxBuilderExpr binds a complex `@(ctx.h){ ... }` builder expression once.
func (p *Parser) hoistTsrxBuilderExpr(expr *ast.Expression, loc core.TextRange) (*ast.Node, *ast.Statement) {
	p.vibelangMatchTemps++
	tempName := "$tsrxH" + strconv.Itoa(p.vibelangMatchTemps)
	declName := p.mTemp(tempName, loc)
	decl := p.vibelangSpanning(p.factory.NewVariableDeclaration(declName, nil, nil, expr), loc)
	declList := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(loc, []*ast.Node{decl}), ast.NodeFlagsConst), loc)
	stmt := p.vibelangSpanning(p.factory.NewVariableStatement(nil, declList), loc)
	return p.mTemp(tempName, loc), stmt
}

// enterTsrxRegion pushes builder, depth, and style-scope state for a TSRX block.
func (p *Parser) enterTsrxRegion(builder *ast.Node) func() {
	prevBuilder := p.vibelangTsrxBuilder
	p.vibelangTsrxDepth++
	if builder != nil {
		p.vibelangTsrxBuilder = builder
	}
	p.vibelangTsrxScopes = append(p.vibelangTsrxScopes, &tsrxStyleScope{})
	return func() {
		p.vibelangTsrxDepth--
		p.vibelangTsrxBuilder = prevBuilder
		if len(p.vibelangTsrxScopes) > 0 {
			p.vibelangTsrxScopes = p.vibelangTsrxScopes[:len(p.vibelangTsrxScopes)-1]
		}
	}
}

// cloneTsrxBuilder creates a fresh identifier node for the active builder.
func (p *Parser) cloneTsrxBuilder(loc core.TextRange) *ast.Expression {
	if p.vibelangTsrxBuilder != nil && ast.IsIdentifier(p.vibelangTsrxBuilder) {
		return p.mIdent(p.vibelangTsrxBuilder.Text(), loc)
	}
	return p.mIdent("h", loc)
}

// vibelangTsrxEventModifierName encodes `on:keydown:prevent` into the namespaced
// attribute's local name `"keydown:prevent"` for Builder Mode lowering.
func (p *Parser) vibelangTsrxEventModifierName(name *ast.Node, mod *ast.Node) *ast.Node {
	loc := core.NewTextRange(name.Pos(), mod.End())
	return p.mIdent(name.Text()+":"+mod.Text(), loc)
}

// tsrxIIFE wraps block statements into `(() => { ... })()`.
func (p *Parser) tsrxIIFE(stmts []*ast.Node, loc core.TextRange) *ast.Expression {
	body := p.mBlock(stmts, loc)
	tokPos := scanner.SkipTrivia(p.sourceText, loc.Pos())
	anchor := core.NewTextRange(tokPos, tokPos)
	arrowTok := p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor)
	params := p.newNodeList(anchor, nil)
	fn := p.vibelangSpanning(p.factory.NewArrowFunction(nil, nil, params, nil, nil, arrowTok, body), loc)
	paren := p.vibelangSpanning(p.factory.NewParenthesizedExpression(fn), loc)
	return p.mCall(paren, nil, loc)
}

// atVibeLangTsrxJsxStart reports whether `<` after a line break inside a TSRX
// block starts a JSX element or fragment rather than a relational `<` operator.
func (p *Parser) atVibeLangTsrxJsxStart() bool {
	if p.vibelangTsrxDepth == 0 || !p.hasPrecedingLineBreak() || p.scriptKind != core.ScriptKindTSX {
		return false
	}
	return p.lookAhead(func(p *Parser) bool {
		p.nextToken() // <
		if p.token == ast.KindGreaterThanToken {
			return true
		}
		if !p.isIdentifier() {
			return false
		}
		for {
			p.nextToken()
			if p.token == ast.KindDotToken {
				p.nextToken()
				if !p.isIdentifier() {
					return false
				}
				continue
			}
			break
		}
		return p.token == ast.KindGreaterThanToken || p.token == ast.KindSlashToken || p.token == ast.KindOpenBraceToken || p.token == ast.KindIdentifier || ast.IsKeywordKind(p.token)
	})
}
