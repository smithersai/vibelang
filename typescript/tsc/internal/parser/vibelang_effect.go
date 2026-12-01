package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// EffectArrowHeadDiagnosticCode and Text identify VIP-1/detail247's
// already-rejected typed/generic bare heads. The registry and parser share
// their identity; parser diagnostics remain errors with --noCheck.
const EffectArrowHeadDiagnosticCode int32 = 109
const EffectArrowHeadDiagnosticText = "An effect arrow with a typed bare parameter or type parameters needs parentheses around its parameters."

// effect marks an Effect function (VIP-1) exactly where TypeScript allows
// async (VIP-39); before a block it builds an Effect from the block (VIP-2).
// Each form parses as the function TypeScript parses without effect, flagged
// NodeFlagsVibeLangEffect, its range widened to start at effect:
//
//	effect function load(id) { … }    function load(id) { … }, flagged
//	effect (id) => try find(id)       (id) => find(id), flagged
//	effect find(id) { … }             a method, in a class or an object literal
//	effect { … }                      () => { … }, flagged, its => on effect
//
// A declaration without function, effect load(id) { … } or async get(url)
// { … }, is not TypeScript, so it is not VibeLang either (VIP-39): it parses
// as the declaration it was meant to be, recorded VibeSyntaxShorthand, and
// the checker reports EK0101 there with the quick fix that writes function.
// Outside these positions effect is an identifier, so Layer.effect(…) and
// const effect = … keep their meaning. Every form needs its next token on
// the same line as effect, as async does.

// isVibeLangEffectWord reports whether the current token is the identifier
// effect in a .vibe file.
func (p *Parser) isVibeLangEffectWord() bool {
	return p.token == ast.KindIdentifier && p.isVibeLangFile() && p.scanner.TokenValue() == "effect"
}

// isVibeLangMachineEffectWord reports whether the current token is the
// contextual machine-mode identifier ef in a .vibe file (VIP-82).
func (p *Parser) isVibeLangMachineEffectWord() bool {
	return p.token == ast.KindIdentifier && p.isVibeLangFile() && p.scanner.TokenValue() == "ef"
}

// scanStartOfMachineEffectDeclaration reports whether the current token, ef,
// starts a VIP-82 machine-form effect function or producer declaration:
// ef name(...), ef name<...>(...), ef* name(...), or ef* name<...>(...).
// For ef*, look past the balanced head so multiplication `ef * fn(x);` stays an
// expression statement unless followed by `{` or `:`.
func (p *Parser) scanStartOfMachineEffectDeclaration() bool {
	if !p.isVibeLangMachineEffectWord() {
		return false
	}
	p.nextToken()
	if p.hasPrecedingLineBreak() {
		return false
	}
	producer := false
	if p.token == ast.KindAsteriskToken {
		producer = true
		p.nextToken()
		if p.hasPrecedingLineBreak() {
			return false
		}
	}
	if !p.scanStartOfShorthandFunction() {
		return false
	}
	if !producer {
		return true
	}
	return p.scanBalancedFunctionHeadHasBodyOrReturn()
}

// scanBalancedFunctionHeadHasBodyOrReturn assumes p.token is '(' or '<' after
// the declaration name and checks whether balanced type/value parameters are
// followed by ':' or by '{' on the same line (distinguishing `ef* fn(x) { ... }`
// from `ef * fn(x);` and from `ef * fn(x)` with a block on the next line).
func (p *Parser) scanBalancedFunctionHeadHasBodyOrReturn() bool {
	if p.token == ast.KindLessThanToken {
		depth := 0
		for p.token != ast.KindEndOfFile {
			if p.token == ast.KindLessThanToken {
				depth++
			} else if p.token == ast.KindGreaterThanToken {
				depth--
				if depth == 0 {
					p.nextToken()
					break
				}
			}
			p.nextToken()
		}
	}
	if p.token != ast.KindOpenParenToken {
		return false
	}
	depth := 0
	for p.token != ast.KindEndOfFile {
		if p.token == ast.KindOpenParenToken {
			depth++
		} else if p.token == ast.KindCloseParenToken {
			depth--
			if depth == 0 {
				p.nextToken()
				break
			}
		}
		p.nextToken()
	}
	// A brace on a later line is a block statement after the multiplication
	// `ef * fn(x)`, which is what the same text was before VIP-82.
	return p.token == ast.KindColonToken || p.token == ast.KindOpenBraceToken && !p.hasPrecedingLineBreak()
}

// parseMachineEffectDeclaration parses VIP-82 `ef name(...)` and `ef* name(...)`
// into the exact FunctionDeclaration AST node produced by `effect function` /
// `effect function*`, without recording VibeSyntaxShorthand (EK0101).
func (p *Parser) parseMachineEffectDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList) *ast.Node {
	word := p.consumeVibeLangEffectWord()
	modifiers = p.reportEffectAsyncModifiers(modifiers, word)
	asteriskToken := p.parseOptionalToken(ast.KindAsteriskToken)
	var name *ast.Node
	if modifiers == nil || modifiers.ModifierFlags&ast.ModifierFlagsDefault == 0 || p.isBindingIdentifier() {
		name = p.parseBindingIdentifier()
	}
	signatureFlags := core.IfElse(asteriskToken != nil, ParseFlagsYield, ParseFlagsNone) | core.IfElse(modifiers != nil && modifiers.ModifierFlags&ast.ModifierFlagsAsync != 0, ParseFlagsAwait, ParseFlagsNone)
	typeParameters := p.parseTypeParameters()
	defer p.setVibeLangFiberContext(true)()
	saveContextFlags := p.contextFlags
	if modifiers != nil && modifiers.ModifierFlags&ast.ModifierFlagsExport != 0 {
		p.setContextFlags(ast.NodeFlagsAwaitContext, true)
	}
	parameters := p.parseParameters(signatureFlags)
	returnType := p.parseReturnType(ast.KindColonToken, false /*isType*/)
	popTsrxParams := p.pushVibeLangTsrxParams(parameters)
	body := p.parseFunctionBlockOrSemicolon(signatureFlags, diagnostics.X_or_expected)
	popTsrxParams()
	p.contextFlags = saveContextFlags
	fn := p.finishNode(p.factory.NewFunctionDeclaration(modifiers, asteriskToken, name, typeParameters, parameters, returnType, nil /*fullSignature*/, body), pos)
	p.withJSDoc(fn, jsdoc)
	p.checkJSSyntax(fn)
	fn.Flags |= ast.NodeFlagsVibeLangEffect
	kindName := "ef"
	if asteriskToken != nil {
		kindName = "ef*"
	}
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxEffect, Name: kindName, Word: word, Range: core.NewTextRange(word.Pos(), fn.End())})
	return fn
}

// consumeVibeLangEffectWord consumes effect as a keyword, retaining the
// Unicode-escape restriction of TypeScript's contextual async keyword.
// Ordinary identifiers named effect do not use this path.
func (p *Parser) consumeVibeLangEffectWord() core.TextRange {
	word := p.tokenRange()
	if p.scanner.HasUnicodeEscape() || p.scanner.HasExtendedUnicodeEscape() {
		p.parseErrorAtCurrentToken(diagnostics.Keywords_cannot_contain_escape_characters)
	}
	p.nextToken()
	return word
}

// scanStartOfShorthandFunction reports whether the current token is a name
// followed by ( or <, the rest of a shorthand declaration, effect load(id) or
// async get(url). It moves the scanner; call it through lookAhead.
func (p *Parser) scanStartOfShorthandFunction() bool {
	// These operators continue an expression after the contextual name.
	if !p.isBindingIdentifier() || p.hasPrecedingLineBreak() || p.token == ast.KindAsKeyword || p.token == ast.KindSatisfiesKeyword || p.token == ast.KindIsKeyword {
		return false
	}
	p.nextToken()
	return p.token == ast.KindOpenParenToken || p.token == ast.KindLessThanToken
}

// scanStartOfEffectDeclaration reports whether the current token, effect,
// starts a function declaration: effect function name or effect name(. It
// moves the scanner.
func (p *Parser) scanStartOfEffectDeclaration() bool {
	if _, _, ok := p.scanEffectPrefix(true); !ok {
		return false
	}
	if p.token == ast.KindFunctionKeyword {
		return true
	}
	return p.scanStartOfShorthandFunction()
}

// isStartOfAsyncShorthand reports whether the current token, after an async
// modifier, starts the shorthand declaration async get(url).
func (p *Parser) isStartOfAsyncShorthand(modifiers *ast.ModifierList) bool {
	return modifierListHasAsync(modifiers) && p.isVibeLangFile() && p.lookAhead(func(p *Parser) bool {
		// These operators continue an expression after the contextual name.
		if !p.isBindingIdentifier() || p.token == ast.KindAsKeyword || p.token == ast.KindSatisfiesKeyword || p.token == ast.KindIsKeyword {
			return false
		}
		p.nextToken()
		return !p.hasPrecedingLineBreak() && (p.token == ast.KindOpenParenToken || p.token == ast.KindLessThanToken)
	})
}

// parseEffectDeclaration parses effect function name(…) { … } or effect
// name(…) { … } at the current token, effect.
func (p *Parser) parseEffectDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList) *ast.Node {
	word := p.parseEffectPrefix(true)
	modifiers = p.reportEffectAsyncModifiers(modifiers, word)
	var fn *ast.Node
	if p.token == ast.KindFunctionKeyword {
		fn = p.parseFunctionDeclaration(pos, jsdoc, modifiers, true /*effect*/)
	} else {
		fn = p.parseShorthandFunctionDeclaration(pos, jsdoc, modifiers, true /*effect*/)
	}
	return p.markEffect(fn, word)
}

// parseShorthandFunctionDeclaration parses name(…) { … }, a function
// declaration without its function keyword, after effect or async.
func (p *Parser) parseShorthandFunctionDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, effect bool) *ast.Node {
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxShorthand, Word: p.tokenRange()})
	name := p.parseBindingIdentifier() // a declaration's name takes the enclosing context (Appendix A)
	defer p.setVibeLangFiberContext(effect)()
	signatureFlags := core.IfElse(modifierListHasAsync(modifiers), ParseFlagsAwait, ParseFlagsNone)
	typeParameters := p.parseTypeParameters()
	saveContextFlags := p.contextFlags
	if modifiers != nil && modifiers.ModifierFlags&ast.ModifierFlagsExport != 0 {
		p.setContextFlags(ast.NodeFlagsAwaitContext, true)
	}
	parameters := p.parseParameters(signatureFlags)
	returnType := p.parseReturnType(ast.KindColonToken, false /*isType*/)
	body := p.parseFunctionBlockOrSemicolon(signatureFlags, diagnostics.X_or_expected)
	p.contextFlags = saveContextFlags
	result := p.finishNode(p.factory.NewFunctionDeclaration(modifiers, nil /*asteriskToken*/, name, typeParameters, parameters, returnType, nil /*fullSignature*/, body), pos)
	p.withJSDoc(result, jsdoc)
	p.checkJSSyntax(result)
	return result
}

// markEffect flags fn, whose effect keyword is word, as an Effect function,
// and records the keyword.
func (p *Parser) markEffect(fn *ast.Node, word core.TextRange) *ast.Node {
	fn.Flags |= ast.NodeFlagsVibeLangEffect
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxEffect, Word: word, Range: core.NewTextRange(word.Pos(), fn.End())})
	return fn
}

// tryParseVibeLangEffectArrow parses effect (…) => … or effect x => …, or
// returns nil, the scanner where it was, when the current token starts
// neither: effect(x) without => is a call of a function named effect.
func (p *Parser) tryParseVibeLangEffectArrow(allowReturnTypeInArrowFunction bool) *ast.Node {
	if !p.isVibeLangFile() || p.token != ast.KindAsyncKeyword && !p.isVibeLangEffectWord() {
		return nil
	}
	state := p.mark()
	enclosingFiberContext := p.vibelangFiberContext
	defer p.setVibeLangFiberContext(true)()
	pos := p.nodePos()
	word, conflict, ok := p.scanEffectPrefix(false)
	if !ok {
		p.rewind(state)
		return nil
	}
	arrow := p.tryParseVibeLangBareEffectArrow(allowReturnTypeInArrowFunction)
	if arrow == nil {
		switch {
		case p.token == ast.KindOpenParenToken || p.token == ast.KindLessThanToken:
			// Type parameters inherit the source context before the shared
			// arrow parser enters Effect context for value parameters.
			restoreHeadContext := p.setVibeLangFiberContext(enclosingFiberContext)
			switch p.isParenthesizedArrowFunctionExpression() {
			case core.TSTrue:
				arrow = p.parseParenthesizedArrowFunctionExpression(true /*allowAmbiguity*/, allowReturnTypeInArrowFunction, true /*effect*/)
			case core.TSUnknown:
				arrow = p.parseParenthesizedArrowFunctionExpression(false /*allowAmbiguity*/, allowReturnTypeInArrowFunction, true /*effect*/)
			}
			restoreHeadContext()
		case p.isIdentifier() && p.lookAhead(func(p *Parser) bool {
			p.nextToken()
			return p.token == ast.KindEqualsGreaterThanToken && !p.hasPrecedingLineBreak()
		}):
			jsdoc := p.jsdocScannerInfo()
			parameter := p.parseIdentifier()
			arrow = p.parseSimpleArrowFunctionExpression(parameter.Pos(), parameter, allowReturnTypeInArrowFunction, jsdoc, nil /*asyncModifier*/, true /*effect*/)
		}
	}
	if arrow == nil || !ast.IsArrowFunction(arrow) || conflict.End() != 0 && ast.NodeIsMissing(arrow.AsArrowFunction().EqualsGreaterThanToken) {
		p.rewind(state)
		return nil
	}
	arrow.Loc = core.NewTextRange(pos, arrow.End())
	p.reportEffectAsyncConflict(conflict)
	return p.markEffect(arrow, word)
}

// tryParseVibeLangBareEffectArrow recovers only a complete bare parameter
// with a type or type parameters. VIP-1/detail247 still rejects these heads;
// the checker owns EK0109 and its insertion-only parenthesizing repair.
// Without a complete same-line =>, restore every speculative parser record,
// so calls, comparisons and native arrow errors keep their ordinary reading.
func (p *Parser) tryParseVibeLangBareEffectArrow(allowReturnTypeInArrowFunction bool) *ast.Node {
	if p.token != ast.KindLessThanToken && !p.isIdentifier() {
		return nil
	}
	state := p.mark()
	pos := p.nodePos()
	jsdoc := p.jsdocScannerInfo()
	typeParameters := p.parseTypeParameters()
	if !p.isIdentifier() || p.hasPrecedingLineBreak() {
		p.rewind(state)
		return nil
	}
	name := p.parseIdentifier()
	question := p.parseOptionalToken(ast.KindQuestionToken)
	typeNode := p.parseTypeAnnotation()
	if typeParameters == nil && typeNode == nil ||
		p.token != ast.KindEqualsGreaterThanToken || p.hasPrecedingLineBreak() ||
		len(p.diagnostics) != state.diagnosticsLen {
		p.rewind(state)
		return nil
	}
	parameter := p.finishNode(p.factory.NewParameterDeclaration(nil, nil, name, question, typeNode, nil), name.Pos())
	parameters := p.newNodeList(parameter.Loc, p.nodeSliceArena.NewSlice1(parameter))
	equalsGreaterThan := p.parseExpectedToken(ast.KindEqualsGreaterThanToken)
	body := p.parseArrowFunctionExpressionBody(false /*isAsync*/, allowReturnTypeInArrowFunction, true /*effect*/)
	result := p.finishNode(p.factory.NewArrowFunction(nil, typeParameters, parameters, nil, nil, equalsGreaterThan, body), pos)
	p.withJSDoc(result, jsdoc)
	// The recovered tree is complete. Retain its parameter/body type checks
	// while rejecting the original head independently of semantic checking.
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, p.sourceRange(parameter), "EK", diagnostics.CategoryError, EffectArrowHeadDiagnosticCode, EffectArrowHeadDiagnosticText))
	return result
}

// isStartOfVibeLangEffectExpression reports whether the current token, effect,
// starts an effect function expression: effect followed by function on
// the same line. Blocks have their own entry point below.
func (p *Parser) isStartOfVibeLangEffectExpression() bool {
	return (p.isVibeLangEffectWord() || p.isVibeLangFile() && p.token == ast.KindAsyncKeyword) && p.lookAhead(func(p *Parser) bool {
		_, _, ok := p.scanEffectPrefix(false)
		return ok && p.token == ast.KindFunctionKeyword
	})
}

// parseVibeLangEffectExpression parses effect function expressions (VIP-1).
func (p *Parser) parseVibeLangEffectExpression() *ast.Node {
	pos := p.nodePos()
	word := p.parseEffectPrefix(false)
	fn := p.parseFunctionExpression(true /*effect*/)
	fn.Loc = core.NewTextRange(pos, fn.End())
	return p.markEffect(fn, word)
}

// isStartOfVibeLangEffectBlock is separate from VIP-1's function entry point.
func (p *Parser) isStartOfVibeLangEffectBlock() bool {
	return (p.isVibeLangEffectWord() || p.isVibeLangFile() && p.token == ast.KindAsyncKeyword) && p.lookAhead(func(p *Parser) bool {
		_, _, ok := p.scanEffectPrefix(false)
		return ok && p.token == ast.KindOpenBraceToken
	})
}

// parseVibeLangEffectBlock builds an Effect inheriting the lexical scope.
func (p *Parser) parseVibeLangEffectBlock() *ast.Node {
	pos := p.nodePos()
	word := p.parseEffectPrefix(false)
	defer p.setVibeLangFiberContext(true)()
	saveContextFlags := p.contextFlags
	p.setContextFlags(ast.NodeFlagsAwaitContext|ast.NodeFlagsYieldContext, false)
	open := p.tokenRange()
	body := p.parseFunctionBlock(ParseFlagsNone, nil /*diagnosticMessage*/)
	p.contextFlags = saveContextFlags
	arrow := p.vibelangProgramArrow(nil, body, word)
	arrow.Loc = core.NewTextRange(pos, body.End())
	arrow.Flags |= ast.NodeFlagsVibeLangEffect
	closing := core.NewTextRange(body.End()-1, body.End())
	p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxEffect, Word: word, Range: core.NewTextRange(word.Pos(), body.End()), Open: open, Close: closing})
	return arrow
}

// isStartOfVibeLangEffectMember reports whether the current token, effect or ef,
// starts an effect method of a class or an object literal: effect/ef followed
// on the same line by * or by a member name and ( or <.
func (p *Parser) isStartOfVibeLangEffectMember() bool {
	return (p.isVibeLangEffectWord() || p.isVibeLangMachineEffectWord() || p.isVibeLangFile() && p.token == ast.KindAsyncKeyword) && p.lookAhead(func(p *Parser) bool {
		if p.isVibeLangMachineEffectWord() {
			p.nextToken()
			if p.hasPrecedingLineBreak() {
				return false
			}
		} else if _, _, ok := p.scanEffectPrefix(true); !ok {
			return false
		}
		if p.token == ast.KindAsteriskToken {
			return true
		}
		if p.token == ast.KindOpenBracketToken {
			p.parseComputedPropertyName()
		} else {
			if !tokenIsIdentifierOrKeyword(p.token) && p.token != ast.KindStringLiteral && p.token != ast.KindNumericLiteral && p.token != ast.KindBigIntLiteral && p.token != ast.KindPrivateIdentifier {
				return false
			}
			p.nextToken()
		}
		p.parseOptionalToken(ast.KindQuestionToken)
		return p.token == ast.KindOpenParenToken || p.token == ast.KindLessThanToken
	})
}

// parseVibeLangEffectMember consumes effect or ef before a method and returns
// its range; vibelangEffectMember marks the method parsed after it.
func (p *Parser) parseVibeLangEffectMember() core.TextRange {
	if p.isVibeLangMachineEffectWord() {
		return p.consumeVibeLangEffectWord()
	}
	return p.parseEffectPrefix(true)
}

func (p *Parser) vibelangEffectMember(member *ast.Node, word core.TextRange) *ast.Node {
	if member.Kind != ast.KindMethodDeclaration {
		p.parseErrorAtRange(word, diagnostics.X_0_expected, "(")
		return member
	}
	if word.End() <= len(p.sourceText) && p.sourceText[word.Pos():word.End()] == "ef" {
		member.Flags |= ast.NodeFlagsVibeLangEffect
		p.recordVibeSyntax(VibeSyntax{Kind: VibeSyntaxEffect, Name: "ef-method", Word: word, Range: core.NewTextRange(word.Pos(), member.End())})
		return member
	}
	return p.markEffect(member, word)
}

// EffectRestrictedMemberDiagnosticCode and Text are VIP-1's diagnostic for
// a recognized but forbidden accessor/constructor prefix. Keep its registry
// identity shared with syntactic diagnostics, including --noCheck.
const EffectRestrictedMemberDiagnosticCode int32 = 104
const EffectRestrictedMemberDiagnosticText = "Effect on a getter, setter or constructor. Use the matching effect or async function form; move legacy JavaScript to a .ts file."

const EffectAsyncMemberDiagnosticCode int32 = EffectAsyncConflictDiagnosticCode
const EffectAsyncMemberDiagnosticText = EffectAsyncConflictDiagnosticText

// Recover the native member as one node, rather than treating effect as a
// field or a constructor as an ordinary Effect method. Native contextual
// modifier lookahead preserves methods named get/set and line boundaries.
func (p *Parser) tryParseVibeLangRestrictedEffectMember(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, class bool) *ast.Node {
	if !p.isVibeLangEffectWord() || !p.lookAhead(func(p *Parser) bool {
		p.nextToken()
		return !p.hasPrecedingLineBreak() && p.scanStartOfRestrictedMember(class)
	}) {
		return nil
	}
	word := p.parseVibeLangEffectMember()
	var member *ast.Node
	if p.parseContextualModifier(ast.KindGetKeyword) {
		member = p.parseAccessorDeclaration(pos, jsdoc, modifiers, ast.KindGetAccessor, ParseFlagsNone, false)
	} else if p.parseContextualModifier(ast.KindSetKeyword) {
		member = p.parseAccessorDeclaration(pos, jsdoc, modifiers, ast.KindSetAccessor, ParseFlagsNone, false)
	} else {
		member = p.tryParseConstructorDeclaration(pos, jsdoc, modifiers)
	}
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, word, "EK", diagnostics.CategoryError, EffectRestrictedMemberDiagnosticCode, EffectRestrictedMemberDiagnosticText))
	if modifierListHasAsync(modifiers) {
		p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, word, "EK", diagnostics.CategoryError, EffectAsyncMemberDiagnosticCode, EffectAsyncMemberDiagnosticText))
	}
	return member
}

// scanStartOfRestrictedMember reports whether the current token starts a
// getter, a setter or, in a class, a constructor. It moves the scanner.
func (p *Parser) scanStartOfRestrictedMember(class bool) bool {
	if p.parseContextualModifier(ast.KindGetKeyword) || p.parseContextualModifier(ast.KindSetKeyword) {
		return true
	}
	return class && (p.token == ast.KindConstructorKeyword || p.token == ast.KindStringLiteral && p.scanner.TokenValue() == "constructor") &&
		p.lookAhead(func(p *Parser) bool {
			unquoted := p.token == ast.KindConstructorKeyword
			p.nextToken()
			return p.token == ast.KindOpenParenToken || unquoted && p.token == ast.KindLessThanToken
		})
}

// Recover a recognized forbidden modifier as one type member, so EK0108
// owns the rejection instead of a cascade of missing-separator errors.
func (p *Parser) isStartOfVibeLangEffectTypeMember() bool {
	return p.isVibeLangEffectWord() && p.lookAhead(func(p *Parser) bool {
		p.nextToken()
		if p.hasPrecedingLineBreak() {
			return false
		}
		if p.isIndexSignature() {
			return true
		}
		if p.token == ast.KindOpenBracketToken {
			p.parseComputedPropertyName()
		} else {
			if !tokenIsIdentifierOrKeyword(p.token) && p.token != ast.KindStringLiteral && p.token != ast.KindNumericLiteral && p.token != ast.KindBigIntLiteral {
				return false
			}
			p.nextToken()
		}
		p.parseOptionalToken(ast.KindQuestionToken)
		return p.token == ast.KindOpenParenToken || p.token == ast.KindLessThanToken || p.token == ast.KindColonToken
	})
}

// VIP-1/VIP-2 admit both mixed prefix orders for diagnostic recovery only.
// Keep async as a parameter or method name when it is followed by => or ().
const EffectAsyncConflictDiagnosticCode int32 = 105
const EffectAsyncConflictDiagnosticText = "Effect and async on one function or block. Remove one modifier."

func (p *Parser) scanEffectPrefix(allowAsyncName bool) (word, conflict core.TextRange, ok bool) {
	if !p.isVibeLangFile() {
		return
	}
	start := p.tokenRange().Pos()
	mixed := false
	if p.token == ast.KindAsyncKeyword {
		p.nextToken()
		if p.hasPrecedingLineBreak() {
			return
		}
		mixed = true
	}
	if !p.isVibeLangEffectWord() {
		return
	}
	word = p.consumeVibeLangEffectWord()
	if p.hasPrecedingLineBreak() {
		return
	}
	if !mixed && p.token == ast.KindAsyncKeyword && p.lookAhead(func(p *Parser) bool {
		p.nextToken()
		if p.hasPrecedingLineBreak() || p.token == ast.KindEqualsGreaterThanToken {
			return false
		}
		return !allowAsyncName || p.token != ast.KindOpenParenToken && p.token != ast.KindLessThanToken
	}) {
		mixed = true
		end := p.tokenRange().End()
		p.nextToken()
		conflict = core.NewTextRange(start, end)
	}
	if mixed && conflict.End() == 0 {
		conflict = core.NewTextRange(start, word.End())
	}
	ok = true
	return
}

func (p *Parser) reportEffectAsyncConflict(span core.TextRange) {
	if span.End() != 0 {
		p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, span, "EK", diagnostics.CategoryError, EffectAsyncConflictDiagnosticCode, EffectAsyncConflictDiagnosticText))
	}
}

func (p *Parser) parseEffectPrefix(member bool) core.TextRange {
	word, conflict, _ := p.scanEffectPrefix(member)
	p.reportEffectAsyncConflict(conflict)
	return word
}

// Report an async modifier consumed by native declaration/member parsing.
// Retain it in recovery: these accepted forms previously emitted Promises.
func (p *Parser) reportEffectAsyncModifiers(modifiers *ast.ModifierList, word core.TextRange) *ast.ModifierList {
	if modifierListHasAsync(modifiers) {
		for _, m := range modifiers.Nodes {
			if m.Kind == ast.KindAsyncKeyword {
				p.reportEffectAsyncConflict(core.NewTextRange(scanner.SkipTrivia(p.sourceText, m.Pos()), word.End()))
			}
		}
	}
	return modifiers
}

// Recover forbidden Effect accessors as native accessor nodes. Their bodies
// are ordinary source contexts and must not be lowered as Effect methods.
func (p *Parser) parseEffectAccessor(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, word core.TextRange) *ast.Node {
	kind := ast.KindUnknown
	if p.parseContextualModifier(ast.KindGetKeyword) {
		kind = ast.KindGetAccessor
	} else if p.parseContextualModifier(ast.KindSetKeyword) {
		kind = ast.KindSetAccessor
	}
	if kind == ast.KindUnknown {
		return nil
	}
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, word, "EK", diagnostics.CategoryError, 104, "Effect on a getter, setter or constructor. Use the matching effect or async function form; move legacy JavaScript to a .ts file."))
	// Async accessors are invalid too; EK0105 already reports the mixed head.
	if modifierListHasAsync(modifiers) {
		var nodes []*ast.Node
		for _, m := range modifiers.Nodes {
			if m.Kind != ast.KindAsyncKeyword {
				nodes = append(nodes, m)
			}
		}
		if len(nodes) == 0 {
			modifiers = nil
		} else {
			modifiers = p.newModifierList(modifiers.Loc, nodes)
		}
	}
	return p.parseAccessorDeclaration(pos, jsdoc, modifiers, kind, ParseFlagsNone, false)
}

// Mixed arrows must reach expression parsing before statement-level shorthand
// recovery. Only a complete mixed head is redirected; ordinary identifiers and
// invalid shorthand declarations keep their previous reading.
func (p *Parser) isStartOfMixedEffectArrow() bool {
	if !p.isVibeLangFile() || p.token != ast.KindAsyncKeyword && !p.isVibeLangEffectWord() {
		return false
	}
	return p.lookAhead(func(p *Parser) bool {
		state := p.mark()
		_, conflict, ok := p.scanEffectPrefix(false)
		p.rewind(state)
		return ok && conflict.End() != 0 && p.tryParseVibeLangEffectArrow(true) != nil
	})
}

// Only mixed prefixes participate in this accessor recovery. Pure Effect
// accessor admission belongs to its existing independent diagnostic rule.
func (p *Parser) isStartOfMixedEffectAccessor(modifiers *ast.ModifierList) bool {
	if !p.isVibeLangFile() || p.token != ast.KindAsyncKeyword && !p.isVibeLangEffectWord() {
		return false
	}
	return p.lookAhead(func(p *Parser) bool {
		_, conflict, ok := p.scanEffectPrefix(true)
		if !ok || conflict.End() == 0 && !modifierListHasAsync(modifiers) {
			return false
		}
		return p.parseContextualModifier(ast.KindGetKeyword) || p.parseContextualModifier(ast.KindSetKeyword)
	})
}

// parseVibeLangDeclaredEffectMember retains the ambient context that native
// class-member parsing establishes for a written declare modifier. Inherited
// ambient contexts already live in contextFlags. Without this, a bodyless
// Effect method is mistaken for an overload missing its implementation.
func (p *Parser) parseVibeLangDeclaredEffectMember(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList, word core.TextRange) *ast.Node {
	if modifiers != nil && core.Some(modifiers.Nodes, isDeclareModifier) {
		for _, modifier := range modifiers.Nodes {
			modifier.Flags |= ast.NodeFlagsAmbient
		}
		saveContextFlags := p.contextFlags
		p.setContextFlags(ast.NodeFlagsAmbient, true)
		defer func() { p.contextFlags = saveContextFlags }()
	}
	return p.vibelangEffectMember(p.parsePropertyOrMethodDeclaration(pos, jsdoc, modifiers, true /*effect*/), word)
}
