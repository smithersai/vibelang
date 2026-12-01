package vibelangfmt

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

type textEdit struct {
	pos  int
	end  int
	text string
}

func applyTextEdits(source string, edits []textEdit) string {
	if len(edits) == 0 {
		return source
	}
	slices.SortFunc(edits, func(a, b textEdit) int {
		if a.pos != b.pos {
			return b.pos - a.pos
		}
		return b.end - a.end
	})
	out := source
	lastPos := len(source) + 1
	for _, e := range edits {
		if e.end > lastPos || e.pos < 0 || e.end > len(out) || e.pos > e.end {
			continue
		}
		out = out[:e.pos] + e.text + out[e.end:]
		lastPos = e.pos
	}
	return out
}

// rewriteSyntaxWords swaps every keyword that differs between the two modes.
func rewriteSyntaxWords(source string, file *ast.SourceFile, forms []parser.VibeSyntax, to Mode) string {
	moduleRanges := collectModuleRanges(file, source)
	var edits []textEdit
	for _, form := range forms {
		switch form.Kind {
		case parser.VibeSyntaxEffect:
			if form.Open.End() != 0 || insideAnyRange(form.Word.Pos(), moduleRanges) {
				continue
			}
			edits = append(edits, effectWordEdits(source, form, to)...)
		case parser.VibeSyntaxBlockStatement:
			if insideAnyRange(form.Head.Pos(), moduleRanges) {
				continue
			}
			if text, ok := maskWord(source[form.Head.Pos():form.Head.End()], to); ok {
				edits = append(edits, textEdit{pos: form.Head.Pos(), end: form.Head.End(), text: text})
			}
		}
	}
	return applyTextEdits(source, edits)
}

// maskWord returns the spelling of an interruption mask keyword in mode to,
// and whether it differs from word.
func maskWord(word string, to Mode) (string, bool) {
	pairs := map[string]string{"uninterruptible": "unint", "interruptible": "intr"}
	if to == ModeHuman {
		pairs = map[string]string{"unint": "uninterruptible", "intr": "interruptible"}
	}
	text, ok := pairs[word]
	return text, ok
}

// effectWordEdits returns the edits that respell one `effect`/`ef` head.
func effectWordEdits(source string, form parser.VibeSyntax, to Mode) []textEdit {
	word := source[form.Word.Pos():form.Word.End()]
	wordEdit := func(text string) textEdit {
		return textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: text}
	}
	if to == ModeMachine && word == "effect" {
		if fnPos, fnEnd, ok := effectFunctionHead(source, form.Word); ok {
			if strings.TrimSpace(source[form.Word.End():fnPos]) == "" {
				return []textEdit{{pos: form.Word.Pos(), end: fnEnd, text: "ef"}}
			}
			// A comment sits between `effect` and `function`: replace the two
			// keyword tokens separately so the comment survives.
			return []textEdit{wordEdit("ef"), dropFunctionKeyword(source, fnPos, fnEnd)}
		}
		if isEffectMethodSyntax(source, form.Word) {
			return []textEdit{wordEdit("ef")}
		}
	} else if to == ModeHuman && word == "ef" {
		switch form.Name {
		case "ef", "ef*":
			return []textEdit{wordEdit("effect function")}
		case "ef-method":
			return []textEdit{wordEdit("effect")}
		}
	}
	return nil
}

// dropFunctionKeyword removes a `function` token that follows a comment. The
// comment keeps one separating space, which a line comment's newline or a
// following `*` makes unnecessary.
func dropFunctionKeyword(source string, fnPos, fnEnd int) textEdit {
	end := fnEnd
	for end < len(source) && (source[end] == ' ' || source[end] == '\t') {
		end++
	}
	text := ""
	if fnPos > 0 && source[fnPos-1] == '/' && end < len(source) && source[end] != '*' {
		text = " "
	}
	return textEdit{pos: fnPos, end: end, text: text}
}

// effectFunctionHead returns the byte range of the `function` keyword when
// word (`effect`) starts a named `effect function` or `effect function*`
// declaration.
func effectFunctionHead(source string, word core.TextRange) (fnPos int, fnEnd int, ok bool) {
	s := scanner.NewScanner()
	s.SetText(source)
	s.ResetPos(word.End())
	if s.Scan() != ast.KindFunctionKeyword {
		return 0, 0, false
	}
	fnPos, fnEnd = s.TokenStart(), s.TokenEnd()
	tok := s.Scan()
	if tok == ast.KindAsteriskToken {
		tok = s.Scan()
	}
	if tok == ast.KindIdentifier || tok >= ast.KindFirstKeyword {
		return fnPos, fnEnd, true
	}
	return 0, 0, false
}

// isEffectMethodSyntax reports whether word (`effect`) starts an effect method
// declaration (`effect m(...)` or `effect* m(...)`), excluding arrows and
// function expressions.
func isEffectMethodSyntax(source string, word core.TextRange) bool {
	s := scanner.NewScanner()
	s.SetText(source)
	s.ResetPos(word.End())
	tok := s.Scan()
	if tok == ast.KindOpenParenToken || tok == ast.KindLessThanToken || tok == ast.KindFunctionKeyword || tok == ast.KindOpenBraceToken {
		return false
	}
	if tok == ast.KindAsteriskToken {
		return true
	}
	if tok == ast.KindOpenBracketToken {
		return true
	}
	next := s.Scan()
	if next == ast.KindQuestionToken {
		next = s.Scan()
	}
	return next == ast.KindOpenParenToken || next == ast.KindLessThanToken
}

func collectModuleRanges(file *ast.SourceFile, source string) []core.TextRange {
	var ranges []core.TextRange
	for _, stmt := range file.Statements.Nodes {
		if parser.IsVibeLangModuleDeclaration(stmt) {
			r := parser.ModuleDeclarationBody(file, stmt)
			if r.End() > r.Pos() {
				ranges = append(ranges, r)
			}
		}
	}
	return ranges
}

func insideAnyRange(pos int, ranges []core.TextRange) bool {
	for _, r := range ranges {
		if pos >= r.Pos() && pos < r.End() {
			return true
		}
	}
	return false
}
