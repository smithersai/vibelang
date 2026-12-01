package vibelangfmt

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// collectProtectedRanges returns sorted, merged byte ranges that layout passes
// must never edit internally: comments, string/template/regex literals, JSX
// text, shebang lines, and TypeScript `module` declaration bodies.
func collectProtectedRanges(fileName, source string) ([]core.TextRange, bool) {
	options := sourceOptions(fileName)
	kind := core.GetScriptKindFromFileName(options.FileName)
	file := parser.ParseSourceFile(options, source, kind)
	isJSX := file.LanguageVariant == core.LanguageVariantJSX

	var ranges []core.TextRange
	// Preserve leading shebang line verbatim.
	if strings.HasPrefix(source, "#!") {
		end := strings.IndexByte(source, '\n')
		if end < 0 {
			end = len(source)
		}
		ranges = append(ranges, core.NewTextRange(0, end))
	}
	// Preserve module bodies verbatim.
	ranges = append(ranges, collectModuleRanges(file, source)...)

	// Walk AST for real source string/template/regex literals and JSX text,
	// ignoring compiler-synthesized nodes (NodeFlagsReparsed, such as `error`
	// tag literals anchored on the error's identifier name).
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Flags&ast.NodeFlagsReparsed != 0 {
			return false
		}
		switch node.Kind {
		case ast.KindStringLiteral,
			ast.KindNoSubstitutionTemplateLiteral,
			ast.KindTemplateHead,
			ast.KindTemplateMiddle,
			ast.KindTemplateTail,
			ast.KindRegularExpressionLiteral,
			ast.KindJsxText,
			ast.KindJsxTextAllWhiteSpaces:
			start := scanner.SkipTrivia(source, node.Pos())
			end := node.End()
			if end > start {
				ranges = append(ranges, core.NewTextRange(start, end))
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)

	// Scan comments outside already-collected literals by walking raw trivia
	// gaps between AST nodes.
	ranges = mergeRanges(ranges)
	commentRanges := scanCommentsOutside(source, ranges)
	ranges = mergeRanges(append(ranges, commentRanges...))
	return ranges, isJSX
}

func scanCommentsOutside(source string, protected []core.TextRange) []core.TextRange {
	var comments []core.TextRange
	n := len(source)
	pIdx := 0
	for i := 0; i < n; {
		for pIdx < len(protected) && protected[pIdx].End() <= i {
			pIdx++
		}
		if pIdx < len(protected) && i >= protected[pIdx].Pos() {
			i = protected[pIdx].End()
			continue
		}
		if i+1 < n && source[i] == '/' && source[i+1] == '/' {
			start := i
			i += 2
			for i < n && source[i] != '\n' && source[i] != '\r' {
				i++
			}
			comments = append(comments, core.NewTextRange(start, i))
			continue
		}
		if i+1 < n && source[i] == '/' && source[i+1] == '*' {
			start := i
			i += 2
			for i+1 < n && !(source[i] == '*' && source[i+1] == '/') {
				i++
			}
			if i+1 < n {
				i += 2
			} else {
				i = n
			}
			comments = append(comments, core.NewTextRange(start, i))
			continue
		}
		i++
	}
	return comments
}

func mergeRanges(ranges []core.TextRange) []core.TextRange {
	if len(ranges) <= 1 {
		return ranges
	}
	slices.SortFunc(ranges, func(a, b core.TextRange) int {
		if a.Pos() != b.Pos() {
			return a.Pos() - b.Pos()
		}
		return a.End() - b.End()
	})
	merged := ranges[:0]
	for _, r := range ranges {
		if r.End() <= r.Pos() {
			continue
		}
		if len(merged) == 0 || r.Pos() > merged[len(merged)-1].End() {
			merged = append(merged, r)
		} else if r.End() > merged[len(merged)-1].End() {
			merged[len(merged)-1] = core.NewTextRange(merged[len(merged)-1].Pos(), r.End())
		}
	}
	return merged
}
