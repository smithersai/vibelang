package vibelangfmt

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// rewriteSyntaxWords rewrites the keywords that differ between the human and
// the machine form (VIP-82 section 1) to the spelling of to. forms are the
// forms the parser recorded for file, so a word in a comment, a literal or a
// module body is never touched.
func rewriteSyntaxWords(source string, file *ast.SourceFile, forms []parser.VibeSyntax, to Mode) string {
	moduleRanges := collectModuleRanges(file, source)
	var edits []textEdit
	for _, form := range forms {
		switch form.Kind {
		case parser.VibeSyntaxEffect:
			if form.Open.End() != 0 || insideAnyRange(form.Word.Pos(), moduleRanges) {
				continue
			}
			word := source[form.Word.Pos():form.Word.End()]
			if to == ModeMachine && word == "effect" {
				// Only where ef parses (parser.MachineEffectHead).
				function, ok := parser.MachineEffectHead(file, form)
				switch {
				case !ok:
				case function.End() == 0:
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: "ef"})
				case strings.TrimSpace(source[form.Word.End():function.Pos()]) == "":
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: function.End(), text: "ef"})
				default:
					// A comment sits between effect and function: respell the
					// two keywords separately so the comment survives.
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: "ef"}, dropFunctionKeyword(source, function))
				}
			} else if to == ModeHuman && word == "ef" {
				switch form.Name {
				case "ef", "ef*":
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: "effect function"})
				case "ef-method":
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: "effect"})
				}
			}
		case parser.VibeSyntaxBlockStatement:
			if insideAnyRange(form.Head.Pos(), moduleRanges) {
				continue
			}
			word := source[form.Head.Pos():form.Head.End()]
			if to == ModeMachine {
				switch word {
				case "uninterruptible":
					edits = append(edits, textEdit{pos: form.Head.Pos(), end: form.Head.End(), text: "unint"})
				case "interruptible":
					edits = append(edits, textEdit{pos: form.Head.Pos(), end: form.Head.End(), text: "intr"})
				}
			} else {
				switch word {
				case "unint":
					edits = append(edits, textEdit{pos: form.Head.Pos(), end: form.Head.End(), text: "uninterruptible"})
				case "intr":
					edits = append(edits, textEdit{pos: form.Head.Pos(), end: form.Head.End(), text: "interruptible"})
				}
			}
		}
	}
	return applyTextEdits(source, edits)
}

// dropFunctionKeyword removes a function keyword that follows a comment. The
// comment keeps one separating space, which a following * makes unnecessary.
func dropFunctionKeyword(source string, function core.TextRange) textEdit {
	end := function.End()
	for end < len(source) && (source[end] == ' ' || source[end] == '\t') {
		end++
	}
	text := ""
	if function.Pos() > 0 && source[function.Pos()-1] == '/' && end < len(source) && source[end] != '*' {
		text = " "
	}
	return textEdit{pos: function.Pos(), end: end, text: text}
}

// collectModuleRanges returns the range of the body of each TypeScript module
// declaration of file.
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

// insideAnyRange reports whether pos lies in one of ranges.
func insideAnyRange(pos int, ranges []core.TextRange) bool {
	for _, r := range ranges {
		if pos >= r.Pos() && pos < r.End() {
			return true
		}
	}
	return false
}
