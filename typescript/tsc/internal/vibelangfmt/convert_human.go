package vibelangfmt

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/core"
)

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

// expandLineCode adds the readable spaces around operators and punctuation in
// one code slice.
func expandLineCode(s string) string {
	if s == "" {
		return s
	}
	var out strings.Builder
	out.Grow(len(s) + 16)
	for i := 0; i < len(s); i++ {
		if skip, ok := expandOperator(s, i, &out); ok {
			i += skip
			continue
		}
		if expandPunctuation(s, i, &out) {
			continue
		}
		out.WriteByte(s[i])
	}
	return out.String()
}

// lastByte returns the last byte written to out, or 0 when it is empty.
func lastByte(out *strings.Builder) byte {
	if out.Len() == 0 {
		return 0
	}
	return out.String()[out.Len()-1]
}

// writeSpaced writes op with a space before it, unless out is empty or already
// ends in one.
func writeSpaced(out *strings.Builder, op string) {
	if out.Len() > 0 && lastByte(out) != ' ' {
		out.WriteByte(' ')
	}
	out.WriteString(op)
}

// expandOperator writes the operator at s[i] with spaces around it. skip is
// the number of extra bytes it consumed.
func expandOperator(s string, i int, out *strings.Builder) (skip int, ok bool) {
	n := len(s)
	ch := s[i]
	width := 0
	switch {
	case ch == '=' && i+1 < n && s[i+1] == '>':
		// `=>`
		writeSpaced(out, "=>")
		if i+2 < n && s[i+2] != ' ' && s[i+2] != '\n' {
			out.WriteByte(' ')
		}
		return 1, true
	case (ch == '=' || ch == '!') && i+2 < n && s[i+1] == '=' && s[i+2] == '=':
		// `===`, `!==`
		width = 3
	case i+1 < n && ((ch == '=' && s[i+1] == '=') || (ch == '!' && s[i+1] == '=') ||
		(ch == '<' && s[i+1] == '=') || (ch == '>' && s[i+1] == '=') ||
		(ch == '&' && s[i+1] == '&') || (ch == '|' && s[i+1] == '|')):
		// `==`, `!=`, `<=`, `>=`, `&&`, `||`
		width = 2
	case ch == '=' && (i == 0 || !strings.ContainsRune("+-*/%&|^?!<>=", rune(s[i-1]))) && (i+1 >= n || (s[i+1] != '=' && s[i+1] != '>')):
		// Plain assignment `=` (not `+=`, `-=`, etc.)
		width = 1
	default:
		return 0, false
	}
	writeSpaced(out, s[i:i+width])
	if i+width < n && s[i+width] != ' ' {
		out.WriteByte(' ')
	}
	return width - 1, true
}

// expandPunctuation writes the punctuation at s[i] with its readable spacing
// and reports whether it handled the byte.
func expandPunctuation(s string, i int, out *strings.Builder) bool {
	n := len(s)
	ch := s[i]
	switch {
	case (ch == ',' || ch == ';') && i+1 < n && !strings.ContainsRune(" \n)]}", rune(s[i+1])):
		// `,` and `;` followed by non-space on same line
		out.WriteByte(ch)
		out.WriteByte(' ')
	case ch == ':' && (i == 0 || s[i-1] != ':') && i+1 < n && s[i+1] != ':' && s[i+1] != ' ' && s[i+1] != '\n':
		// `:` followed by non-space (excluding `::`)
		out.WriteString(": ")
	case ch == '{' && out.Len() > 0:
		// `{` after `)` or identifier/keyword
		if prev := lastByte(out); prev == ')' || isIdentOrNum(prev) {
			out.WriteByte(' ')
		}
		out.WriteByte('{')
		if i+1 < n && s[i+1] != ' ' && s[i+1] != '}' && s[i+1] != '\n' {
			out.WriteByte(' ')
		}
	case ch == '}' && out.Len() > 0:
		// `}` preceded by non-space non-`{` on same line
		if prev := lastByte(out); prev != ' ' && prev != '{' && prev != '\t' {
			out.WriteByte(' ')
		}
		out.WriteByte('}')
	case ch == '(' && out.Len() > 0:
		// `(` after control keywords `if`, `for`, `while`, `switch`, `match`, `catch`
		switch trailingWord([]byte(out.String())) {
		case "if", "for", "while", "switch", "match", "catch":
			out.WriteByte(' ')
		}
		out.WriteByte('(')
	default:
		return false
	}
	return true
}
