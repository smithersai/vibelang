package vibelangfmt

import (
	"fmt"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Mode selects the surface representation for VIP-82 bidirectional conversion.
type Mode string

const (
	ModeHuman   Mode = "human"
	ModeMachine Mode = "machine"
)

// ConvertOptions configures Convert (VIP-82).
type ConvertOptions struct {
	// To selects the target representation: ModeMachine or ModeHuman.
	To Mode
	// Indent is the spaces-per-level indentation used in ModeMachine (1 by
	// default; 0 for flat layout). Negative values default to 1.
	Indent int
	// HumanFormatter optionally formats ModeHuman output through an external
	// TypeScript formatter (such as dprint). When nil, Convert uses its built-in
	// Go-native 2-space human layout pass.
	HumanFormatter TypeScriptFormatter
}

// Convert losslessly converts a .vibe or .vibex file between human and machine
// representations (VIP-82). It fails without modifying anything when source has
// syntax errors or when SameProgram cannot prove AST, module-body, and comment
// equivalence between source and the converted output.
func Convert(fileName, source string, opts ConvertOptions) (string, error) {
	if opts.To != ModeMachine && opts.To != ModeHuman {
		return "", prefix(fileName, fmt.Errorf("vibelang convert: invalid target mode %q; use human or machine", opts.To))
	}
	if rest, ok := strings.CutPrefix(source, byteOrderMark); ok {
		result, err := Convert(fileName, rest, opts)
		if err != nil {
			return "", err
		}
		return byteOrderMark + result, nil
	}

	file, forms := parser.ParseVibeLangSyntax(sourceOptions(fileName), source)
	if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
		return "", prefix(fileName, syntaxError(source, diagnostics[0]))
	}
	if err := checkModules(file, source); err != nil {
		return "", prefix(fileName, err)
	}

	// Step 1: exact AST/VibeSyntax keyword rewrite.
	rewritten := rewriteSyntaxWords(source, file, forms, opts.To)

	// Step 2: layout pass.
	var result string
	switch opts.To {
	case ModeMachine:
		indent := opts.Indent
		if indent < 0 {
			indent = 1
		}
		candidate := compactMachineLayout(fileName, rewritten, indent)
		if err := sameProgram(fileName, source, candidate); err == nil {
			return candidate, nil
		}
		// Fallback: safe indentation + keyword compaction without intra-line
		// spacing tightening, still guarded by SameProgram.
		safeCandidate := reindentPreservingProtected(fileName, rewritten, indent, true)
		if err := sameProgram(fileName, source, safeCandidate); err == nil {
			return safeCandidate, nil
		}
		if err := sameProgram(fileName, source, rewritten); err == nil {
			return rewritten, nil
		} else {
			return "", prefix(fileName, fmt.Errorf("vibelang convert: internal error: conversion changed the program: %w", err))
		}
	case ModeHuman:
		if opts.HumanFormatter != nil {
			formatted, err := Format(fileName, rewritten, opts.HumanFormatter)
			if err != nil {
				return "", err
			}
			result = formatted
		} else {
			candidate := expandHumanLayout(fileName, rewritten)
			if err := sameProgram(fileName, source, candidate); err == nil {
				return candidate, nil
			}
			safeCandidate := reindentPreservingProtected(fileName, rewritten, 2, false)
			if err := sameProgram(fileName, source, safeCandidate); err == nil {
				return safeCandidate, nil
			}
			result = rewritten
		}
	}

	if err := sameProgram(fileName, source, result); err != nil {
		return "", prefix(fileName, fmt.Errorf("vibelang convert: internal error: conversion changed the program: %w", err))
	}
	return result, nil
}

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
				if fnEnd, ok := effectFunctionHeadEnd(source, form.Word); ok {
					// Preserve any comments between `effect` and `function`.
					gap := source[form.Word.End():fnEnd]
					if !strings.Contains(gap, "//") && !strings.Contains(gap, "/*") {
						edits = append(edits, textEdit{pos: form.Word.Pos(), end: fnEnd, text: "ef"})
					}
				} else if isEffectMethodSyntax(source, form.Word) {
					edits = append(edits, textEdit{pos: form.Word.Pos(), end: form.Word.End(), text: "ef"})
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

// effectFunctionHeadEnd returns the byte offset immediately after the `function`
// keyword when word (`effect`) starts a named `effect function` or
// `effect function*` declaration.
func effectFunctionHeadEnd(source string, word core.TextRange) (int, bool) {
	s := scanner.NewScanner()
	s.SetText(source)
	s.ResetPos(word.End())
	if s.Scan() != ast.KindFunctionKeyword {
		return 0, false
	}
	fnEnd := s.TokenEnd()
	tok := s.Scan()
	if tok == ast.KindAsteriskToken {
		tok = s.Scan()
	}
	if tok == ast.KindIdentifier || tok >= ast.KindFirstKeyword {
		return fnEnd, true
	}
	return 0, false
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

// compactMachineLayout produces token-compact, ASI-safe VibeLang source:
//   - collapses short single-line { ... } blocks onto one line when safe
//   - removes optional BPE-expensive spaces around punctuation outside protected ranges
//   - drops blank lines and indents by `indent` spaces per brace nesting level
func compactMachineLayout(fileName, source string, indent int) string {
	// Normalize CRLF -> LF for consistent token density.
	src := strings.ReplaceAll(source, "\r\n", "\n")
	protected, isJSX := collectProtectedRanges(fileName, src)

	// Pass 1: tighten intra-line punctuation spacing outside protected ranges.
	if !isJSX {
		src = tightenCodeSpacing(src, protected)
		protected, _ = collectProtectedRanges(fileName, src)
		src = collapseShortBlocks(src, protected)
	}

	// Pass 2: strip blank lines and apply 1-space (or 0-space) indentation.
	return reindentPreservingProtected(fileName, src, indent, true)
}

func tightenCodeSpacing(source string, protected []core.TextRange) string {
	var b strings.Builder
	b.Grow(len(source))
	n := len(source)
	pIdx := 0
	for i := 0; i < n; {
		for pIdx < len(protected) && protected[pIdx].End() <= i {
			pIdx++
		}
		if pIdx < len(protected) && i >= protected[pIdx].Pos() {
			b.WriteString(source[i:protected[pIdx].End()])
			i = protected[pIdx].End()
			continue
		}
		limit := n
		if pIdx < len(protected) {
			limit = protected[pIdx].Pos()
		}
		chunk := source[i:limit]
		nextByte := byte(0)
		if limit < n {
			nextByte = source[limit]
		}
		nextStartsComment := limit+1 < n && source[limit] == '/' && (source[limit+1] == '/' || source[limit+1] == '*')
		b.WriteString(tightenChunk(chunk, i == 0 || source[i-1] == '\n', nextStartsComment, nextByte))
		i = limit
	}
	return b.String()
}

func tightenChunk(chunk string, atLineStart bool, nextStartsComment bool, nextByte byte) string {
	lines := strings.Split(chunk, "\n")
	for idx, line := range lines {
		isStart := idx > 0 || atLineStart
		lead := ""
		rest := line
		if isStart {
			trimmed := strings.TrimLeft(line, " \t")
			lead = line[:len(line)-len(trimmed)]
			rest = trimmed
		}
		isBeforeComment := idx == len(lines)-1 && nextStartsComment
		trailing := ""
		if isBeforeComment {
			noTrail := strings.TrimRight(rest, " \t")
			if len(noTrail) < len(rest) && len(noTrail) > 0 {
				trailing = " "
			}
			rest = noTrail
		} else if idx < len(lines)-1 {
			rest = strings.TrimRight(rest, " \t")
		} else if idx == len(lines)-1 && (nextByte == '"' || nextByte == '\'' || nextByte == '`') {
			// Drop trailing space right before a string/template literal when
			// preceded by punctuation (`=`, `=>`, `:`, `,`, `(`, `[`, `{`).
			noTrail := strings.TrimRight(rest, " \t")
			if len(noTrail) < len(rest) && len(noTrail) > 0 {
				last := noTrail[len(noTrail)-1]
				if last == '=' || last == ':' || last == ',' || last == '(' || last == '[' || last == '{' ||
					(last == '>' && len(noTrail) >= 2 && noTrail[len(noTrail)-2] == '=') {
					rest = noTrail
				}
			}
		}
		lines[idx] = lead + tightenLineCode(rest) + trailing
	}
	return strings.Join(lines, "\n")
}

// tightenLineCode removes optional spaces around punctuation in a single
// non-literal, non-comment code slice while never merging identifier/number
// tokens or altering operators like `++`, `--`, `+=`, `<=`, `===`, `|>`, `//`.
func tightenLineCode(s string) string {
	if s == "" {
		return s
	}
	out := make([]byte, 0, len(s))
	n := len(s)
	for i := 0; i < n; i++ {
		ch := s[i]
		if ch != ' ' && ch != '\t' {
			out = append(out, ch)
			continue
		}
		// Collapse runs of spaces/tabs to a single space candidate.
		for i+1 < n && (s[i+1] == ' ' || s[i+1] == '\t') {
			i++
		}
		if len(out) == 0 || i+1 >= n {
			// Keep boundary spaces at chunk edges when adjacent to literals/comments.
			out = append(out, ' ')
			continue
		}
		prev := out[len(out)-1]
		next := s[i+1]
		if canDropSpace(out, prev, next, s[i+1:]) {
			continue
		}
		out = append(out, ' ')
	}
	return string(out)
}

func canDropSpace(out []byte, prev, next byte, rest string) bool {
	// Never merge `/` with `/` or `*` (would form a comment!).
	if prev == '/' && (next == '/' || next == '*') {
		return false
	}
	// Never merge `+` with `+` or `-` with `-` (would form `++` / `--`).
	if (prev == '+' && next == '+') || (prev == '-' && next == '-') {
		return false
	}
	// Never merge `!` with `=` or `!` (could turn `! =` or `A! !B`).
	if prev == '!' && (next == '=' || next == '!') {
		return false
	}
	// Never merge `<` or `>` with `=` or each other.
	if (prev == '<' || prev == '>') && (next == '=' || next == '<' || next == '>') {
		return false
	}
	// Never merge `=` with `=` or `>` unless we are intentionally dropping space
	// around an operator whose neighbor is NOT `=`/`>`.
	if prev == '=' && (next == '=' || next == '>') {
		return false
	}
	// Never merge two identifier/number characters.
	if isIdentOrNum(prev) && isIdentOrNum(next) {
		return false
	}
	// Never drop space after `return`, `throw`, `try`, `fork`, `join`, `await`,
	// `yield`, `new`, `typeof`, `void`, `delete`, `in`, `of`, `as`, `is`, `case`,
	// `else`, `when`, `provide`, `catch`, `error`, `service`, `schema`, `data`,
	// `export`, `import`, `from`, `const`, `let`, `var`, `type`, `interface`,
	// `class`, `ef`, `effect`, `function`, `readonly`, `static`, `public`,
	// `private`, `protected`, `abstract`, `declare` before `{` or `(` EXCEPT
	// control headers `if`, `for`, `while`, `switch`, `match`, `catch` before `(`.
	if prev == ':' || prev == ',' || prev == ';' {
		return true
	}
	if prev == '{' || next == '}' {
		return true
	}
	if prev == '(' || next == ')' || prev == '[' || next == ']' {
		return true
	}
	// `=>` tight on both sides: `() => x` -> `()=>x`
	if prev == '>' && len(out) >= 2 && out[len(out)-2] == '=' {
		return true
	}
	if next == '=' && len(rest) >= 2 && rest[1] == '>' {
		return true
	}
	// `=` tight on both sides (assignment `a = b`, `===`, `!==`, `==`, `!=`, `<=`, `>=`):
	if prev == '=' && next != '=' && next != '>' {
		return true
	}
	if next == '=' && prev != '!' && prev != '=' && prev != '<' && prev != '>' && prev != '+' && prev != '-' && prev != '*' && prev != '/' && prev != '%' && prev != '&' && prev != '|' && prev != '^' && prev != '?' {
		return true
	}
	// `===`, `!==`, `&&`, `||`:
	if (prev == '&' && len(out) >= 2 && out[len(out)-2] == '&') ||
		(prev == '|' && len(out) >= 2 && out[len(out)-2] == '|') {
		return true
	}
	if (next == '&' && len(rest) >= 2 && rest[1] == '&') ||
		(next == '|' && len(rest) >= 2 && rest[1] == '|') {
		return true
	}
	if (next == '=' && len(rest) >= 2 && rest[1] == '=') ||
		(next == '!' && len(rest) >= 2 && rest[1] == '=') {
		return true
	}
	// Space before `{`: `) {`, `Name {`, `unint {`, `intr {`, `else {`, `try {`, `do {`, `effect {`
	// Skip when preceded by `return` or `throw` or `yield` or `=>`? Actually `return{` is valid JS,
	// and `NotFound{`, `run(){`, `else{`, `unint{` all save tokens cleanly!
	// Avoid dropping space before `{` after `:` (handled above) or after `=` (handled above) or after `import`/`export` (`import {` -> `import{` is valid JS too!).
	if next == '{' && (prev == ')' || isIdentOrNum(prev)) {
		// Keep space in `catch {`? `catch{` is valid in VIP-75 too! Keep space after `when` (`when { _tag: ... }` -> `when{`? Wait: `when {` keeps `when` clearly separate from object pattern!).
		if trailingWord(out) == "when" || trailingWord(out) == "is" || trailingWord(out) == "provide" {
			return false
		}
		return true
	}
	// Space before `(` after control keywords `if`, `for`, `while`, `switch`, `match`, `catch`:
	if next == '(' {
		switch trailingWord(out) {
		case "if", "for", "while", "switch", "match", "catch":
			return true
		}
	}
	return false
}

func trailingWord(b []byte) string {
	end := len(b)
	start := end
	for start > 0 && isIdentOrNum(b[start-1]) {
		start--
	}
	return string(b[start:end])
}

func isIdentOrNum(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '$'
}

// collapseShortBlocks collapses 3-line single-statement blocks:
//
//	foo{
//	  bar
//	}
//
// into `foo{bar}` when the inner line is short (<= 80 bytes), has no nested
// braces, no `//` comments, and does not overlap protected multi-line ranges.
func collapseShortBlocks(source string, protected []core.TextRange) string {
	lines := strings.Split(source, "\n")
	// Compute byte offsets for each line.
	starts := make([]int, len(lines))
	pos := 0
	for i, l := range lines {
		starts[i] = pos
		pos += len(l) + 1
	}
	var out []string
	for i := 0; i < len(lines); i++ {
		if i+2 < len(lines) {
			l0 := strings.TrimRight(lines[i], " \t")
			l1 := strings.TrimSpace(lines[i+1])
			l2 := strings.TrimSpace(lines[i+2])
			if strings.HasSuffix(l0, "{") && l2 == "}" &&
				len(l1) > 0 && len(l1) <= 80 &&
				!strings.ContainsAny(l1, "{}") &&
				!strings.Contains(l0, "//") && !strings.Contains(l1, "//") && !strings.Contains(l2, "//") &&
				!lineSpansProtected(starts[i], starts[i+2]+len(lines[i+2]), protected) {
				out = append(out, l0+l1+"}")
				i += 2
				continue
			}
		}
		out = append(out, lines[i])
	}
	return strings.Join(out, "\n")
}

func lineSpansProtected(start, end int, protected []core.TextRange) bool {
	for _, r := range protected {
		// Allow single-line string literals inside the collapsed line, but never
		// collapse across a multi-line protected range (module, template, block comment).
		if r.Pos() < end && r.End() > start {
			if r.Pos() < start || r.End() > end {
				return true
			}
		}
	}
	return false
}

// reindentPreservingProtected re-indents non-protected code lines by
// `depth * indent` spaces, optionally dropping empty lines (`dropBlank`).
func reindentPreservingProtected(fileName, source string, indent int, dropBlank bool) string {
	src := strings.ReplaceAll(source, "\r\n", "\n")
	protected, isJSX := collectProtectedRanges(fileName, src)
	if isJSX {
		// Keep JSX whitespace intact; only strip redundant blank lines if dropBlank.
		if !dropBlank {
			return src
		}
	}

	lines := strings.Split(src, "\n")
	var out []string
	depth := 0
	offset := 0
	for idx, line := range lines {
		lineStart := offset
		lineEnd := offset + len(line)
		offset = lineEnd + 1

		// If this line starts inside a multi-line protected range (template
		// literal, block comment, module body, JSX text), keep verbatim.
		if startsInsideProtected(lineStart, protected) {
			out = append(out, line)
			continue
		}

		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			if !dropBlank && idx < len(lines)-1 {
				out = append(out, "")
			}
			continue
		}

		// Count leading closing braces on this line (outside protected ranges)
		// so closing braces dedent before emitting this line.
		leadingCloses := countLeadingClosingBraces(line, lineStart, protected)
		lineDepth := depth - leadingCloses
		if lineDepth < 0 {
			lineDepth = 0
		}
		if isJSX {
			out = append(out, line)
		} else {
			out = append(out, strings.Repeat(" ", lineDepth*indent)+trimmed)
		}

		// Update depth for subsequent lines from all braces on this line
		// outside protected ranges.
		depth += netBraceDelta(line, lineStart, protected)
		if depth < 0 {
			depth = 0
		}
	}
	result := strings.Join(out, "\n")
	if strings.HasSuffix(src, "\n") && !strings.HasSuffix(result, "\n") {
		result += "\n"
	}
	return result
}

func startsInsideProtected(pos int, protected []core.TextRange) bool {
	for _, r := range protected {
		if pos > r.Pos() && pos < r.End() {
			return true
		}
	}
	return false
}

func countLeadingClosingBraces(line string, lineStart int, protected []core.TextRange) int {
	n := 0
	for i := 0; i < len(line); i++ {
		ch := line[i]
		if ch == ' ' || ch == '\t' {
			continue
		}
		if ch == '}' && !insideAnyRange(lineStart+i, protected) {
			n++
			continue
		}
		break
	}
	return n
}

func netBraceDelta(line string, lineStart int, protected []core.TextRange) int {
	delta := 0
	for i := 0; i < len(line); i++ {
		if insideAnyRange(lineStart+i, protected) {
			continue
		}
		switch line[i] {
		case '{':
			delta++
		case '}':
			delta--
		}
	}
	return delta
}

// expandHumanLayout provides a clean, zero-dependency Go-native readable
// 2-space layout when `vibe convert --to=human` runs without an external
// dprint formatter.
func expandHumanLayout(fileName, source string) string {
	src := strings.ReplaceAll(source, "\r\n", "\n")
	protected, isJSX := collectProtectedRanges(fileName, src)
	if !isJSX {
		src = expandCodeSpacing(src, protected)
	}
	return reindentPreservingProtected(fileName, src, 2, false)
}

func expandCodeSpacing(source string, protected []core.TextRange) string {
	var b strings.Builder
	b.Grow(len(source) + len(source)/8)
	n := len(source)
	pIdx := 0
	for i := 0; i < n; {
		for pIdx < len(protected) && protected[pIdx].End() <= i {
			pIdx++
		}
		if pIdx < len(protected) && i >= protected[pIdx].Pos() {
			b.WriteString(source[i:protected[pIdx].End()])
			i = protected[pIdx].End()
			continue
		}
		limit := n
		if pIdx < len(protected) {
			limit = protected[pIdx].Pos()
		}
		expanded := expandChunk(source[i:limit])
		// Restore trailing space before a protected string/template/regex literal
		// when the code chunk ends in an operator (`=`, `=>`, `:`, `,`).
		if limit < n && (source[limit] == '"' || source[limit] == '\'' || source[limit] == '`' || source[limit] == '/') && len(expanded) > 0 {
			last := expanded[len(expanded)-1]
			if last == '=' || last == ':' || last == ',' || (last == '>' && len(expanded) >= 2 && expanded[len(expanded)-2] == '=') {
				expanded += " "
			}
		}
		// Restore leading space before `}` when immediately preceded by a
		// protected literal on the same line (e.g., `return "Ada"}` -> `return "Ada" }`).
		if i > 0 && len(expanded) > 0 && expanded[0] == '}' && source[i-1] != ' ' && source[i-1] != '{' && source[i-1] != '\n' {
			expanded = " " + expanded
		}
		b.WriteString(expanded)
		i = limit
	}
	return b.String()
}

func expandChunk(chunk string) string {
	lines := strings.Split(chunk, "\n")
	for idx, line := range lines {
		lines[idx] = expandLineCode(line)
	}
	return strings.Join(lines, "\n")
}

func expandLineCode(s string) string {
	if s == "" {
		return s
	}
	var out strings.Builder
	out.Grow(len(s) + 16)
	n := len(s)
	for i := 0; i < n; i++ {
		ch := s[i]
		// `=>`
		if ch == '=' && i+1 < n && s[i+1] == '>' {
			if out.Len() > 0 && out.String()[out.Len()-1] != ' ' {
				out.WriteByte(' ')
			}
			out.WriteString("=>")
			if i+2 < n && s[i+2] != ' ' && s[i+2] != '\n' {
				out.WriteByte(' ')
			}
			i++
			continue
		}
		// `===`, `!==`
		if (ch == '=' || ch == '!') && i+2 < n && s[i+1] == '=' && s[i+2] == '=' {
			if out.Len() > 0 && out.String()[out.Len()-1] != ' ' {
				out.WriteByte(' ')
			}
			out.WriteString(s[i : i+3])
			if i+3 < n && s[i+3] != ' ' {
				out.WriteByte(' ')
			}
			i += 2
			continue
		}
		// `==`, `!=`, `<=`, `>=`, `&&`, `||`
		if i+1 < n && ((ch == '=' && s[i+1] == '=') || (ch == '!' && s[i+1] == '=') ||
			(ch == '<' && s[i+1] == '=') || (ch == '>' && s[i+1] == '=') ||
			(ch == '&' && s[i+1] == '&') || (ch == '|' && s[i+1] == '|')) {
			if out.Len() > 0 && out.String()[out.Len()-1] != ' ' {
				out.WriteByte(' ')
			}
			out.WriteString(s[i : i+2])
			if i+2 < n && s[i+2] != ' ' {
				out.WriteByte(' ')
			}
			i++
			continue
		}
		// Plain assignment `=` (not `+=`, `-=`, etc.)
		if ch == '=' && (i == 0 || !strings.ContainsRune("+-*/%&|^?!<>=", rune(s[i-1]))) && (i+1 >= n || (s[i+1] != '=' && s[i+1] != '>')) {
			if out.Len() > 0 && out.String()[out.Len()-1] != ' ' {
				out.WriteByte(' ')
			}
			out.WriteByte('=')
			if i+1 < n && s[i+1] != ' ' {
				out.WriteByte(' ')
			}
			continue
		}
		// `,` and `;` followed by non-space on same line
		if (ch == ',' || ch == ';') && i+1 < n && s[i+1] != ' ' && s[i+1] != '\n' && s[i+1] != ')' && s[i+1] != ']' && s[i+1] != '}' {
			out.WriteByte(ch)
			out.WriteByte(' ')
			continue
		}
		// `:` followed by non-space (excluding `::`)
		if ch == ':' && (i == 0 || s[i-1] != ':') && i+1 < n && s[i+1] != ':' && s[i+1] != ' ' && s[i+1] != '\n' {
			out.WriteByte(':')
			out.WriteByte(' ')
			continue
		}
		// `{` after `)` or identifier/keyword
		if ch == '{' && out.Len() > 0 {
			prev := out.String()[out.Len()-1]
			if prev == ')' || isIdentOrNum(prev) {
				out.WriteByte(' ')
			}
			out.WriteByte('{')
			if i+1 < n && s[i+1] != ' ' && s[i+1] != '}' && s[i+1] != '\n' {
				out.WriteByte(' ')
			}
			continue
		}
		// `}` preceded by non-space non-`{` on same line
		if ch == '}' && out.Len() > 0 {
			prev := out.String()[out.Len()-1]
			if prev != ' ' && prev != '{' && prev != '\t' {
				out.WriteByte(' ')
			}
			out.WriteByte('}')
			continue
		}
		// `(` after control keywords `if`, `for`, `while`, `switch`, `match`, `catch`
		if ch == '(' && out.Len() > 0 {
			switch trailingWord([]byte(out.String())) {
			case "if", "for", "while", "switch", "match", "catch":
				out.WriteByte(' ')
			}
			out.WriteByte('(')
			continue
		}
		out.WriteByte(ch)
	}
	return out.String()
}
