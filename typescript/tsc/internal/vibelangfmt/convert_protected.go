package vibelangfmt

import (
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// protectedText is what the layout passes never edit inside: comments,
// string, template and regex literals, JSX text, a #! line, and the bodies of
// TypeScript module declarations.
type protectedText struct {
	// ranges holds the protected byte ranges, sorted and not overlapping.
	ranges []core.TextRange
	// raw holds the start of each range that abuts its neighbours exactly (a
	// module body between its braces, a #! line), so no space is ever put
	// beside it.
	raw map[int]bool
	// jsx is true for a file that parses as JSX, whose whitespace can be text.
	jsx bool
}

// collectProtectedRanges returns the protected text of source.
func collectProtectedRanges(fileName, source string) protectedText {
	options := sourceOptions(fileName)
	kind := core.GetScriptKindFromFileName(options.FileName)
	file := parser.ParseSourceFile(options, source, kind)
	result := protectedText{raw: map[int]bool{}, jsx: file.LanguageVariant == core.LanguageVariantJSX}

	var ranges []core.TextRange
	// Preserve leading shebang line verbatim.
	if strings.HasPrefix(source, "#!") {
		end := strings.IndexByte(source, '\n')
		if end < 0 {
			end = len(source)
		}
		ranges = append(ranges, core.NewTextRange(0, end))
		result.raw[0] = true
	}
	// Preserve module bodies verbatim.
	for _, body := range collectModuleRanges(file, source) {
		ranges = append(ranges, body)
		result.raw[body.Pos()] = true
	}

	// Walk the tree for string, template and regex literals and JSX text.
	// Under a node the parser synthesizes (NodeFlagsReparsed) a literal is
	// protected only when its range holds that literal in source, as the
	// regex of a VIP-77 where clause does; an error's tag literal, anchored
	// on the error's name, does not.
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		synthesized := node.Flags&ast.NodeFlagsReparsed != 0
		switch node.Kind {
		case ast.KindStringLiteral,
			ast.KindNoSubstitutionTemplateLiteral,
			ast.KindTemplateHead,
			ast.KindTemplateMiddle,
			ast.KindTemplateTail,
			ast.KindRegularExpressionLiteral,
			ast.KindJsxText,
			ast.KindJsxTextAllWhiteSpaces:
			if node.Pos() < 0 || node.End() > len(source) {
				break
			}
			start := scanner.SkipTrivia(source, node.Pos())
			end := node.End()
			if end > start && (!synthesized || isSourceLiteral(node, source[start:end])) {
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
	result.ranges = mergeRanges(append(ranges, commentRanges...))
	return result
}

// isSourceLiteral reports whether text, the source at the range of the
// synthesized literal node, is that literal written out.
func isSourceLiteral(node *ast.Node, text string) bool {
	switch node.Kind {
	case ast.KindRegularExpressionLiteral:
		return len(text) >= 2 && text[0] == '/' && text == node.Text()
	case ast.KindStringLiteral:
		return len(text) >= 2 && (text[0] == '"' || text[0] == '\'') && text[len(text)-1] == text[0]
	}
	return false
}

// scanCommentsOutside returns the range of each comment of source that lies
// outside protected, which is sorted.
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

// mergeRanges sorts ranges and joins the ones that overlap. Ranges that only
// touch stay apart, so a comment right after a literal keeps its own range.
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
		if len(merged) == 0 || r.Pos() >= merged[len(merged)-1].End() {
			merged = append(merged, r)
		} else if r.End() > merged[len(merged)-1].End() {
			merged[len(merged)-1] = core.NewTextRange(merged[len(merged)-1].Pos(), r.End())
		}
	}
	return merged
}
