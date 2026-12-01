package parser

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// MachineEffectHead reports whether the machine form spells ef (VIP-82) for
// form, a VibeSyntaxEffect form of file whose word is effect: an effect
// function or producer declaration, or a class or object method. For a
// declaration it returns the range of the function keyword, which the
// machine form drops; for a method the range is empty.
//
// It reports false where ef does not parse, so the long form is the only
// spelling and no mode rejects it: an arrow, a block, a function expression,
// a default export, a declaration behind any word but export and declare or
// named as, satisfies or is, a producer with neither a body nor a return
// type or whose body starts on a later line, a member of a type, a method
// whose effect sits before a modifier, a head with a comment between effect
// and function, and a head with a line break between effect and the name.
func MachineEffectHead(file *ast.SourceFile, form VibeSyntax) (function core.TextRange, ok bool) {
	text := file.Text()
	word := form.Word
	if form.Kind != VibeSyntaxEffect || form.Open.End() != 0 || word.End() > len(text) || text[word.Pos():word.End()] != "effect" {
		return core.TextRange{}, false
	}
	node := vibeLangNodeAt(file, word.Pos())
	if node == nil || node.Name() == nil {
		return core.TextRange{}, false
	}
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(word.End())
	switch node.Kind {
	case ast.KindFunctionDeclaration:
		if !onlyExportOrDeclareBefore(text, node, word.Pos()) || isExpressionOperatorName(text, node.Name()) || s.Scan() != ast.KindFunctionKeyword {
			return core.TextRange{}, false
		}
		function = core.NewTextRange(s.TokenStart(), s.TokenEnd())
		// Only blanks may sit between effect and function: ef has no place
		// to keep a comment there, so the human form could not get it back.
		// No line break may sit before the name, on either side of function
		// or of a producer's *, because ef starts a declaration only with
		// its name on the same line.
		if strings.Trim(text[word.End():function.Pos()], " \t") != "" {
			return core.TextRange{}, false
		}
		nameStart := scanner.SkipTrivia(text, node.Name().Pos())
		if nameStart < word.End() || hasLineBreak(text[word.End():nameStart]) {
			return core.TextRange{}, false
		}
		// ef * f(x) multiplies ef by f(x) unless a return type or, on the
		// same line, a body follows (scanBalancedFunctionHeadHasBodyOrReturn).
		if s.Scan() == ast.KindAsteriskToken && node.Type() == nil {
			body := node.Body()
			if body == nil || hasLineBreak(text[body.Pos():scanner.SkipTrivia(text, body.Pos())]) {
				return core.TextRange{}, false
			}
		}
		return function, true
	case ast.KindMethodDeclaration:
		// A misplaced effect, before a modifier, has no machine spelling.
		if s.Scan() == ast.KindAsteriskToken {
			s.Scan()
		}
		return core.TextRange{}, s.TokenStart() == scanner.SkipTrivia(text, node.Name().Pos())
	}
	return core.TextRange{}, false
}

// hasLineBreak reports whether trivia holds a line terminator.
func hasLineBreak(trivia string) bool {
	return strings.ContainsAny(trivia, "\r\n\u2028\u2029")
}

// isExpressionOperatorName reports whether name is as, satisfies or is: after
// ef these continue an expression, so ef does not start a declaration of one
// (scanStartOfShorthandFunction).
func isExpressionOperatorName(text string, name *ast.Node) bool {
	switch text[scanner.SkipTrivia(text, name.Pos()):name.End()] {
	case "as", "satisfies", "is":
		return true
	}
	return false
}

// vibeLangNodeAt returns the innermost node of file that holds pos, leaving
// out the nodes the parser synthesizes.
func vibeLangNodeAt(file *ast.SourceFile, pos int) *ast.Node {
	var found *ast.Node
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Flags&ast.NodeFlagsReparsed != 0 || pos < node.Pos() || pos >= node.End() {
			return false
		}
		found = node
		node.ForEachChild(visit)
		return true
	}
	file.AsNode().ForEachChild(visit)
	return found
}

// onlyExportOrDeclareBefore reports whether every token of node before end
// is export or declare.
func onlyExportOrDeclareBefore(text string, node *ast.Node, end int) bool {
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(scanner.SkipTrivia(text, node.Pos()))
	for {
		token := s.Scan()
		if s.TokenStart() >= end || token == ast.KindEndOfFile {
			return true
		}
		if token != ast.KindExportKeyword && token != ast.KindDeclareKeyword {
			return false
		}
	}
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
