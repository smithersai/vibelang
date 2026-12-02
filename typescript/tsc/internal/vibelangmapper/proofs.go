package vibelangmapper

import (
	"cmp"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/contentmapper"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/spanmap"
)

// proofErasures returns the VIP-43 proof syntax that canonical and executable
// renderings erase: each theorem, each spec function (with its modifiers), and
// each proof block. Proof syntax has no run-time meaning or declaration
// footprint (Appendix F: the emitted JavaScript and .d.ts are the output for
// the program with every theorem, spec function and proof block removed), so
// canonical renders it as whitespace while Project emits a Supplemental
// virtual TypeScript file (projectProofSupplemental) for stock tsc to
// type-check it. Line breaks stay, so every line keeps its number. The erased
// text starts with ; only where the next statement could otherwise continue
// the one before it.
func proofErasures(file *ast.SourceFile, text string) []keyword {
	var erasures []keyword
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if !isErasedProofSyntax(node) {
			return node.ForEachChild(visit)
		}
		start, end := scanner.SkipTrivia(text, node.Pos()), node.End()
		if start >= end {
			return false
		}
		if node.Kind == ast.KindBlock && node.Flags&ast.NodeFlagsVibeLangProof != 0 && !isProofStatementListHome(node.Parent) {
			erasures = append(erasures, keyword{start, erasedBlockText(text[start:end])})
			return false
		}
		erasures = append(erasures, keyword{start, erasedText(text[start:end], continuesStatement(text, end))})
		return false
	}
	file.AsNode().ForEachChild(visit)
	return erasures
}

// isProofStatementListHome reports whether node holds its statements in a list.
func isProofStatementListHome(node *ast.Node) bool {
	if node == nil {
		return false
	}
	switch node.Kind {
	case ast.KindSourceFile, ast.KindBlock, ast.KindModuleBlock, ast.KindCaseClause, ast.KindDefaultClause:
		return true
	}
	return false
}

// erasedText is source as spaces with its line breaks kept, and ; first when
// separate is set.
func erasedText(source string, separate bool) string {
	b := []byte(source)
	for i, c := range b {
		if c != '\n' && c != '\r' {
			b[i] = ' '
		}
	}
	if separate {
		b[0] = ';'
	}
	return string(b)
}

// erasedBlockText replaces a proof block standing in a single-statement slot
// (such as `if (c) proof { ... }`) with an empty block `{}` of the same byte
// length and line breaks so surrounding control flow stays syntactically valid.
func erasedBlockText(source string) string {
	b := []byte(source)
	for i, c := range b {
		if c != '\n' && c != '\r' {
			b[i] = ' '
		}
	}
	if len(b) >= 2 {
		b[0] = '{'
		b[len(b)-1] = '}'
	}
	return string(b)
}

// continuesStatement reports whether the text after end starts with a token
// that would continue a statement written before the erased text, as
// JavaScript's automatic semicolon insertion reads it.
func continuesStatement(text string, end int) bool {
	next := scanner.SkipTrivia(text, end)
	return next < len(text) && strings.ContainsRune("([`+-/", rune(text[next]))
}

// withProofErasures returns keywords and proofs in position order, the order
// withoutKeywords walks them in, so erased proof syntax maps to no original
// text.
func withProofErasures(keywords []keyword, proofs []keyword) []keyword {
	if len(proofs) == 0 {
		return keywords
	}
	all := slices.Concat(keywords, proofs)
	slices.SortFunc(all, func(a, b keyword) int { return cmp.Compare(a.at, b.at) })
	return all
}

// isErasedProofSyntax identifies the syntax removed before runtime form choices:
// theorems, spec functions, and proof blocks.
func isErasedProofSyntax(node *ast.Node) bool {
	return node.Flags&ast.NodeFlagsVibeLangSpec != 0 && ast.IsFunctionLike(node) ||
		node.Kind == ast.KindBlock && node.Flags&ast.NodeFlagsVibeLangProof != 0
}

// isTheoremNode reports whether node is a VIP-43 theorem declaration.
func isTheoremNode(node *ast.Node) bool {
	const flags = ast.NodeFlagsVibeLangSpec | ast.NodeFlagsVibeLangProof
	return node != nil && node.Kind == ast.KindFunctionDeclaration && node.Flags&flags == flags
}

// isSpecFunctionNode reports whether node is a VIP-43 spec function (not a theorem).
func isSpecFunctionNode(node *ast.Node) bool {
	return node != nil && node.Kind == ast.KindFunctionDeclaration && node.Flags&ast.NodeFlagsVibeLangSpec != 0 && node.Flags&ast.NodeFlagsVibeLangProof == 0
}

// proofRegion is the original byte span [start, end) of one outermost VIP-43
// proof construct (theorem, spec function, or proof block).
type proofRegion struct {
	start int
	end   int
}

// collectProofRegions returns the disjoint, sorted original byte spans of every
// outermost theorem, spec function, and proof block in file.
func collectProofRegions(file *ast.SourceFile, text string) []proofRegion {
	var regions []proofRegion
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if !isErasedProofSyntax(node) {
			return node.ForEachChild(visit)
		}
		start, end := scanner.SkipTrivia(text, node.Pos()), node.End()
		if start < end {
			regions = append(regions, proofRegion{start: start, end: end})
		}
		return false
	}
	file.AsNode().ForEachChild(visit)
	slices.SortFunc(regions, func(a, b proofRegion) int { return cmp.Compare(a.start, b.start) })
	return regions
}

// proofState holds hygienic helper names used while lowering the supplemental
// virtual TypeScript file for VIP-43 proof type-checking.
type proofState struct {
	helpers map[string]string
}

func (s *proofState) initHelpers(n *names) {
	s.helpers = map[string]string{
		"assume":    n.fresh("$assume"),
		"assert":    n.fresh("$assert"),
		"ensures":   n.fresh("$ensures"),
		"invariant": n.fresh("$invariant"),
		"decreases": n.fresh("$decreases"),
	}
}

// header declares the five VIP-43 proof helpers as ambient functions with the
// exact Appendix F signatures and references them with void so --noUnusedLocals
// never reports an unused helper.
func (s *proofState) header() string {
	assume := s.helpers["assume"]
	assertFn := s.helpers["assert"]
	ensures := s.helpers["ensures"]
	invariant := s.helpers["invariant"]
	decreases := s.helpers["decreases"]
	return "declare function " + assume + "(condition: boolean): void;\n" +
		"declare function " + assertFn + "(condition: boolean): void;\n" +
		"declare function " + ensures + "<R>(postcondition: (r: R) => boolean): void;\n" +
		"declare function " + invariant + "(condition: boolean): void;\n" +
		"declare function " + decreases + "(measure: number | bigint): void;\n" +
		"void [" + assume + ", " + assertFn + ", " + ensures + ", " + invariant + ", " + decreases + "];\n"
}

// projectProofSupplemental builds the TypeScript 7.1 Content Mapper
// Supplemental virtual TypeScript file that lets stock tsc type-check VIP-43
// theorems, spec functions, and proof blocks with zero runtime or .d.ts
// footprint and zero Go compiler fork diff:
//
//   - Top-level exports are stripped and `export {};` is appended so the
//     supplemental file is an isolated external module with zero exports.
//   - `theorem T(params) { ... }` becomes `function T(params): void { ... }; void T;`.
//   - `spec function f(...) { ... }` becomes `function f(...) { ... }`.
//   - `proof { ... }` becomes `{ ... }` in place, keeping enclosing function
//     parameters, return type, and loop locals in scope.
//   - Proof statement calls (`assume`, `assert`, `ensures`, `invariant`,
//     `decreases`) bind to hygienic ambient helpers declared in the header,
//     with `ensures` parameterized by the enclosing function's return type.
//   - SpanMap segments cover only proof regions (disjoint from canonical), and
//     non-proof ranges carry Ignore diagnostic directives so host-code errors
//     are never duplicated or reported as synthesized diagnostics.
func projectProofSupplemental(originalText string, rawFile *ast.SourceFile, ctx FileContext) []SupplementalProjection {
	if rawFile == nil {
		return nil
	}
	regions := collectProofRegions(rawFile, originalText)
	if len(regions) == 0 {
		return nil
	}
	suppBlanks := proofSupplementalBlanks(rawFile, originalText)
	p := lowerWithProofs(originalText, ctx, suppBlanks, &proofState{}, brandRewrite{})
	suppPrefix := func() string {
		head := ""
		if len(p.names.imports) > 0 {
			head = p.names.importLine(ctx.PreludeModule)
		}
		return head + p.proofs.header()
	}
	out, rawSegments, _, ok := p.plan.render(checking{names: p.names}, p.text, suppPrefix)
	if !ok {
		return nil
	}
	out += "\nexport {};\n"
	segments := withoutKeywords(rawSegments, p.keywords)
	proofSegments, proofVirtualRanges := filterProofSegments(segments, regions)
	ignoreDirectives := nonProofIgnoreDirectives(proofVirtualRanges, len(out))
	return []SupplementalProjection{{
		Extension:            virtualExtension(ctx),
		Text:                 out,
		Segments:             proofSegments,
		DiagnosticDirectives: ignoreDirectives,
	}}
}

// proofSupplementalBlanks returns same-length whitespace replacements applied
// before lowering the supplemental proof file:
//   - top-level export / default modifiers and re-export statements, so the
//     supplemental module exports nothing;
//   - `spec` keywords on spec functions, so they parse and lower as ordinary
//     functions (including `spec async` and `spec effect` forms).
func proofSupplementalBlanks(file *ast.SourceFile, text string) []keyword {
	var blanks []keyword
	for _, stmt := range file.Statements.Nodes {
		switch stmt.Kind {
		case ast.KindExportDeclaration:
			start, end := scanner.SkipTrivia(text, stmt.Pos()), stmt.End()
			if start < end {
				blanks = append(blanks, keyword{start, erasedText(text[start:end], continuesStatement(text, end))})
			}
		case ast.KindExportAssignment:
			// ExportAssignment (`export default expr`) binds no module name.
			// Erase only when it holds no proof syntax; otherwise visitProofNode wraps it.
			if !containsProofSyntax(stmt) {
				start, end := scanner.SkipTrivia(text, stmt.Pos()), stmt.End()
				if start < end {
					blanks = append(blanks, keyword{start, erasedText(text[start:end], continuesStatement(text, end))})
				}
			}
		default:
			modifiers := stmt.Modifiers()
			if modifiers == nil {
				continue
			}
			var exportMod, defaultMod *ast.Node
			for _, m := range modifiers.Nodes {
				if m.Flags&ast.NodeFlagsReparsed != 0 {
					continue
				}
				switch m.Kind {
				case ast.KindExportKeyword:
					exportMod = m
				case ast.KindDefaultKeyword:
					defaultMod = m
				}
			}
			if exportMod == nil {
				continue
			}
			if defaultMod != nil && stmt.Name() == nil {
				// Anonymous `export default function() {}` / `export default class {}`
				// binds no name; blank it unless it holds a proof block.
				if !containsProofSyntax(stmt) {
					start, end := scanner.SkipTrivia(text, stmt.Pos()), stmt.End()
					if start < end {
						blanks = append(blanks, keyword{start, erasedText(text[start:end], continuesStatement(text, end))})
					}
				}
				continue
			}
			for _, m := range []*ast.Node{exportMod, defaultMod} {
				if m == nil {
					continue
				}
				start, end := scanner.SkipTrivia(text, m.Pos()), m.End()
				if start < end {
					blanks = append(blanks, keyword{start, erasedText(text[start:end], false)})
				}
			}
		}
	}
	var visitSpec func(node *ast.Node) bool
	visitSpec = func(node *ast.Node) bool {
		if isSpecFunctionNode(node) {
			limit := node.End()
			if name := node.Name(); name != nil {
				limit = name.Pos()
			}
			if kwStart, kwEnd, ok := findLeadingKeyword(text, node.Pos(), limit, "spec"); ok {
				blanks = append(blanks, keyword{kwStart, erasedText(text[kwStart:kwEnd], false)})
			}
		}
		return node.ForEachChild(visitSpec)
	}
	file.AsNode().ForEachChild(visitSpec)
	slices.SortFunc(blanks, func(a, b keyword) int { return cmp.Compare(a.at, b.at) })
	return blanks
}

// containsProofSyntax reports whether node or any descendant is erased proof syntax.
func containsProofSyntax(node *ast.Node) bool {
	found := false
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if isErasedProofSyntax(n) {
			found = true
			return true
		}
		return n.ForEachChild(visit)
	}
	visit(node)
	return found
}

// findLeadingKeyword scans tokens in text[start:end) and returns the byte range
// of the first identifier token whose value is word.
func findLeadingKeyword(text string, start, end int, word string) (int, int, bool) {
	if start < 0 {
		start = 0
	}
	if end > len(text) {
		end = len(text)
	}
	if start >= end {
		return 0, 0, false
	}
	s := scanner.NewScanner()
	s.SetText(text)
	s.ResetPos(start)
	for {
		tok := s.Scan()
		if tok == ast.KindEndOfFile || s.TokenStart() >= end {
			return 0, 0, false
		}
		if tok == ast.KindIdentifier && s.TokenValue() == word {
			return s.TokenStart(), s.TokenEnd(), true
		}
	}
}

// visitProofNode lowers VIP-43 syntax in the supplemental proof file. It
// returns true when it has handled node and its children.
func (p *projector) visitProofNode(node *ast.Node, _ env) bool {
	switch {
	case node.Kind == ast.KindExportAssignment:
		// Reached only when an ExportAssignment contains proof syntax.
		expr := node.AsExportAssignment().Expression
		start := p.tokenStart(node)
		exprStart := p.tokenStart(expr)
		if start < exprStart {
			p.plan.replace(start, exprStart, "void (")
			p.visit(expr, env{})
			p.plan.insert(expr.End(), ")")
			return true
		}
	case (node.Kind == ast.KindFunctionDeclaration || node.Kind == ast.KindClassDeclaration) && node.Name() == nil && ast.HasSyntacticModifier(node, ast.ModifierFlagsExportDefault):
		// Reached only when an anonymous `export default function/class` contains proof syntax.
		var defEnd int
		for _, m := range node.Modifiers().Nodes {
			if m.Kind == ast.KindDefaultKeyword {
				defEnd = m.End()
			}
		}
		start := p.tokenStart(node)
		if defEnd > start {
			p.plan.replace(start, defEnd, "void (")
			p.visitChildren(node, env{})
			p.plan.insert(node.End(), ")")
			return true
		}
	case isTheoremNode(node):
		fn := node.AsFunctionDeclaration()
		limit := node.End()
		if fn.Name() != nil {
			limit = fn.Name().Pos()
		}
		if kwStart, kwEnd, ok := findLeadingKeyword(p.text, node.Pos(), limit, "theorem"); ok {
			p.plan.replaceAtom(kwStart, kwEnd, "function")
		}
		if fn.Type == nil && fn.Body != nil && !ast.HasSyntacticModifier(node, ast.ModifierFlagsAsync) {
			p.plan.insert(p.tokenStart(fn.Body), ": void ")
		}
		p.visitChildren(node, env{})
		if fn.Name() != nil && fn.Body != nil {
			p.plan.insert(node.End(), "; void "+fn.Name().Text()+";")
		}
		return true
	case node.Kind == ast.KindBlock && node.Flags&ast.NodeFlagsVibeLangProof != 0:
		if kwStart, kwEnd, ok := findLeadingKeyword(p.text, node.Pos(), node.End(), "proof"); ok {
			p.plan.replace(kwStart, kwEnd, "")
		}
		p.visitList(node.Statements(), env{})
		return true
	case node.Kind == ast.KindCallExpression && node.Flags&ast.NodeFlagsVibeLangProof != 0:
		callee := node.Expression()
		if ast.IsIdentifier(callee) {
			if helper, ok := p.proofs.helpers[callee.Text()]; ok {
				replacement := helper
				if callee.Text() == "ensures" {
					replacement = helper + "<" + p.proofEnsuresReturnType(node) + ">"
				}
				p.plan.replaceAtom(p.tokenStart(callee), callee.End(), replacement)
			}
		}
		p.visitList(node.Arguments(), env{})
		return true
	}
	return false
}

// proofEnsuresReturnType returns the TypeScript type argument for `$ensures<R>`
// at call: the enclosing function's written return type when it is plain
// TypeScript, `boolean` / `void` for type predicates, or `any` otherwise.
func (p *projector) proofEnsuresReturnType(call *ast.Node) string {
	fn := ast.GetContainingFunction(call)
	if fn == nil || fn.Type() == nil {
		return "any"
	}
	returnType := fn.Type()
	if returnType.Kind == ast.KindTypePredicate {
		if returnType.AsTypePredicateNode().AssertsModifier != nil {
			return "void"
		}
		return "boolean"
	}
	if contractOf(returnType) != contractPlain || containsVibeTypeNode(returnType) {
		return "any"
	}
	start := p.tokenStart(returnType)
	if start < 0 || returnType.End() > len(p.text) || start >= returnType.End() {
		return "any"
	}
	return strings.TrimSpace(p.text[start:returnType.End()])
}

// containsVibeTypeNode reports whether node contains VibeLang-only type syntax
// (such as A!E!R effect contracts or reparsed VibeLang type nodes) that cannot
// be pasted verbatim into a TypeScript type argument.
func containsVibeTypeNode(node *ast.Node) bool {
	found := false
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if isEffectType(n) || isInferReturnContract(n) || n.Flags&ast.NodeFlagsReparsed != 0 {
			found = true
			return true
		}
		return n.ForEachChild(visit)
	}
	visit(node)
	return found
}

type virtualRange struct {
	start int
	end   int
}

// filterProofSegments restricts segments to those overlapping regions, clipping
// verbatim segments to region boundaries, and returns the virtual span covered
// by each proof region in ascending virtual order.
func filterProofSegments(segments []spanmap.Segment, regions []proofRegion) ([]spanmap.Segment, []virtualRange) {
	if len(regions) == 0 || len(segments) == 0 {
		return nil, nil
	}
	hasBounds := make([]bool, len(regions))
	bounds := make([]virtualRange, len(regions))
	var out []spanmap.Segment

	recordBound := func(ri int, vStart, vEnd int) {
		if !hasBounds[ri] {
			hasBounds[ri] = true
			bounds[ri] = virtualRange{start: vStart, end: vEnd}
			return
		}
		if vStart < bounds[ri].start {
			bounds[ri].start = vStart
		}
		if vEnd > bounds[ri].end {
			bounds[ri].end = vEnd
		}
	}

	for _, seg := range segments {
		for ri, r := range regions {
			rStart := core.TextPos(r.start)
			rEnd := core.TextPos(r.end)
			if seg.OriginalEnd <= rStart {
				break // regions are sorted by start
			}
			if seg.OriginalStart >= rEnd {
				continue
			}
			if seg.Kind == spanmap.KindVerbatim {
				origStart := max(seg.OriginalStart, rStart)
				origEnd := min(seg.OriginalEnd, rEnd)
				if origStart >= origEnd {
					continue
				}
				clipped := seg
				clipped.VirtualStart = seg.VirtualStart + (origStart - seg.OriginalStart)
				clipped.VirtualEnd = seg.VirtualStart + (origEnd - seg.OriginalStart)
				clipped.OriginalStart = origStart
				clipped.OriginalEnd = origEnd
				out = append(out, clipped)
				recordBound(ri, int(clipped.VirtualStart), int(clipped.VirtualEnd))
			} else if seg.OriginalStart >= rStart && seg.OriginalEnd <= rEnd {
				out = append(out, seg)
				recordBound(ri, int(seg.VirtualStart), int(seg.VirtualEnd))
			}
		}
	}

	var ranges []virtualRange
	for ri, ok := range hasBounds {
		if ok && bounds[ri].start < bounds[ri].end {
			ranges = append(ranges, bounds[ri])
		}
	}
	slices.SortFunc(ranges, func(a, b virtualRange) int { return cmp.Compare(a.start, b.start) })
	// Merge any touching or overlapping virtual ranges.
	var merged []virtualRange
	for _, r := range ranges {
		if len(merged) > 0 && r.start <= merged[len(merged)-1].end {
			merged[len(merged)-1].end = max(merged[len(merged)-1].end, r.end)
			continue
		}
		merged = append(merged, r)
	}
	return out, merged
}

// nonProofIgnoreDirectives returns sorted, non-overlapping Ignore diagnostic
// directives covering every virtual byte outside proofRanges in [0, totalLen).
func nonProofIgnoreDirectives(proofRanges []virtualRange, totalLen int) []contentmapper.MappedDiagnosticDirective {
	if totalLen <= 0 {
		return nil
	}
	var directives []contentmapper.MappedDiagnosticDirective
	cursor := 0
	for _, r := range proofRanges {
		if r.start > cursor {
			directives = append(directives, contentmapper.MappedDiagnosticDirective{
				VirtualStart: cursor,
				VirtualEnd:   r.start,
				Policy:       contentmapper.DiagnosticDirectivePolicyIgnore,
			})
		}
		if r.end > cursor {
			cursor = r.end
		}
	}
	if cursor < totalLen {
		directives = append(directives, contentmapper.MappedDiagnosticDirective{
			VirtualStart: cursor,
			VirtualEnd:   totalLen,
			Policy:       contentmapper.DiagnosticDirectivePolicyIgnore,
		})
	}
	return directives
}
