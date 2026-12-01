package vibelangfmt

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/core"
)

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

// canDropSpace reports whether the space between prev and next is optional.
func canDropSpace(out []byte, prev, next byte, rest string) bool {
	if mustKeepSpace(prev, next) {
		return false
	}
	if prev == ':' || prev == ',' || prev == ';' {
		return true
	}
	if prev == '{' || next == '}' {
		return true
	}
	if prev == '(' || next == ')' || prev == '[' || next == ']' {
		return true
	}
	return canDropAroundOperator(out, prev, next, rest) || canDropBeforeOpener(out, prev, next)
}

// mustKeepSpace reports whether dropping the space would merge two tokens
// into a different one.
func mustKeepSpace(prev, next byte) bool {
	// Never merge `/` with `/` or `*` (would form a comment!).
	if prev == '/' && (next == '/' || next == '*') {
		return true
	}
	// Never merge `+` with `+` or `-` with `-` (would form `++` / `--`).
	if (prev == '+' && next == '+') || (prev == '-' && next == '-') {
		return true
	}
	// Never merge `!` with `=` or `!` (could turn `! =` or `A! !B`).
	if prev == '!' && (next == '=' || next == '!') {
		return true
	}
	// Never merge `<` or `>` with `=` or each other.
	if (prev == '<' || prev == '>') && (next == '=' || next == '<' || next == '>') {
		return true
	}
	// Never merge `=` with `=` or `>`.
	if prev == '=' && (next == '=' || next == '>') {
		return true
	}
	// Never merge two identifier/number characters.
	return isIdentOrNum(prev) && isIdentOrNum(next)
}

// canDropAroundOperator reports whether the space sits beside `=>`, `=`,
// `&&`, `||`, `==` or `!=`, which stay tight on both sides.
func canDropAroundOperator(out []byte, prev, next byte, rest string) bool {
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
	if next == '=' && !strings.ContainsRune("!=<>+-*/%&|^?", rune(prev)) {
		return true
	}
	// `&&`, `||`:
	if (prev == '&' && len(out) >= 2 && out[len(out)-2] == '&') ||
		(prev == '|' && len(out) >= 2 && out[len(out)-2] == '|') {
		return true
	}
	if (next == '&' && len(rest) >= 2 && rest[1] == '&') ||
		(next == '|' && len(rest) >= 2 && rest[1] == '|') {
		return true
	}
	return (next == '=' && len(rest) >= 2 && rest[1] == '=') ||
		(next == '!' && len(rest) >= 2 && rest[1] == '=')
}

// canDropBeforeOpener reports whether the space before `{` or `(` is optional.
func canDropBeforeOpener(out []byte, prev, next byte) bool {
	// Space before `{`: `) {`, `Name {`, `unint {`, `intr {`, `else {`, `try {`, `do {`, `effect {`.
	// `when {`, `is {` and `provide {` keep it so the keyword stays apart from an object pattern.
	if next == '{' && (prev == ')' || isIdentOrNum(prev)) {
		word := trailingWord(out)
		return word != "when" && word != "is" && word != "provide"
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
