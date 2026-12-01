package parser

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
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
// type, a member of a type, a method whose effect sits before a modifier,
// and a head with a line break between effect and function.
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
		// A comment may sit between effect and function; a line break may not,
		// because ef needs the name on its own line.
		if strings.ContainsAny(text[word.End():function.Pos()], "\r\n") {
			return core.TextRange{}, false
		}
		// ef* f(x) without a body or a return type multiplies ef by f(x)
		// (scanBalancedFunctionHeadHasBodyOrReturn).
		if s.Scan() == ast.KindAsteriskToken && node.Body() == nil && node.Type() == nil {
			return core.TextRange{}, false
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
