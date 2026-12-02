package contentmapper

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

var directiveAllowedExtensions = []string{
	tspath.ExtensionTs,
	tspath.ExtensionTsx,
	tspath.ExtensionMts,
	tspath.ExtensionCts,
	tspath.ExtensionJs,
	tspath.ExtensionJsx,
	tspath.ExtensionMjs,
	tspath.ExtensionCjs,
}

// IsDirectiveAllowedExtension reports whether extension is a native TS/JS implementation
// extension that may be registered by a directive-gated content mapper.
func IsDirectiveAllowedExtension(extension string) bool {
	for _, allowed := range directiveAllowedExtensions {
		if strings.EqualFold(extension, allowed) {
			return true
		}
	}
	return false
}

// HasDirective performs a fast header-only scan of content to determine whether a leading
// comment or directive-prologue string literal matches directive.
//
// It skips an optional UTF-8 BOM, optional shebang (#!...), leading whitespace, leading
// line/block comments, and leading string-literal prologue statements (e.g. "use strict";),
// stopping immediately at the first non-directive code token.
//
// A match occurs if:
//   - a leading directive prologue string literal equals directive, or
//   - a leading line or block comment's trimmed text equals directive or starts with
//     directive followed by whitespace.
func HasDirective(content, directive string) bool {
	if strings.TrimSpace(directive) == "" || len(content) == 0 {
		return false
	}

	i := 0
	// Skip optional UTF-8 BOM.
	if strings.HasPrefix(content, "\xef\xbb\xbf") {
		i = 3
	}
	// Skip optional shebang line at the start of the file.
	if i+1 < len(content) && content[i] == '#' && content[i+1] == '!' {
		i += 2
		for i < len(content) {
			if isLineBreakAt(content, i) {
				i = skipLineBreak(content, i)
				break
			}
			i++
		}
	}

	for i < len(content) {
		i = skipWhitespace(content, i)
		if i >= len(content) {
			return false
		}

		c := content[i]

		// Line comment: //...
		if c == '/' && i+1 < len(content) && content[i+1] == '/' {
			start := i + 2
			end := start
			for end < len(content) && !isLineBreakAt(content, end) {
				end++
			}
			if matchDirectiveComment(content[start:end], directive) {
				return true
			}
			i = skipLineBreak(content, end)
			continue
		}

		// Block comment: /* ... */
		if c == '/' && i+1 < len(content) && content[i+1] == '*' {
			start := i + 2
			end := strings.Index(content[start:], "*/")
			var body string
			if end < 0 {
				body = content[start:]
				i = len(content)
			} else {
				body = content[start : start+end]
				i = start + end + 2
			}
			if matchDirectiveComment(body, directive) {
				return true
			}
			continue
		}

		// String-literal directive prologue statement: "..." or '...'
		if c == '"' || c == '\'' {
			lit, nextIdx, ok := scanPrologueStringLiteral(content, i)
			if !ok {
				return false
			}
			// Verify the string literal is a standalone directive prologue statement
			// (terminated by ';', line break, EOF, or line/multiline comment), not part
			// of a larger expression such as `"@dir" + x` or `"@dir".length`.
			afterStmt, isPrologue := consumePrologueTerminator(content, nextIdx)
			if !isPrologue {
				return false
			}
			if lit == directive {
				return true
			}
			i = afterStmt
			continue
		}

		// Any other token starts the file body; stop scanning.
		return false
	}
	return false
}

func matchDirectiveComment(body, directive string) bool {
	trimmed := strings.TrimSpace(body)
	if !strings.HasPrefix(trimmed, directive) {
		return false
	}
	if len(trimmed) == len(directive) {
		return true
	}
	r, _ := utf8.DecodeRuneInString(trimmed[len(directive):])
	return unicode.IsSpace(r)
}

func scanPrologueStringLiteral(content string, start int) (string, int, bool) {
	quote := content[start]
	i := start + 1
	hasEscape := false
	for i < len(content) {
		c := content[i]
		if c == quote {
			if hasEscape {
				// Directive prologues with escape sequences are skipped without matching,
				// matching ECMAScript directive prologue rules, while continuing scan.
				return "", i + 1, true
			}
			return content[start+1 : i], i + 1, true
		}
		if c == '\\' {
			hasEscape = true
			i++
			if i >= len(content) {
				return "", 0, false
			}
			if content[i] == '\r' && i+1 < len(content) && content[i+1] == '\n' {
				i += 2
			} else {
				_, size := utf8.DecodeRuneInString(content[i:])
				i += size
			}
			continue
		}
		if c == '\n' || c == '\r' {
			return "", 0, false
		}
		i++
	}
	return "", 0, false
}

func consumePrologueTerminator(content string, i int) (int, bool) {
	sawLineBreak := false
	for i < len(content) {
		c := content[i]
		if c == ';' {
			return i + 1, true
		}
		if c == ' ' || c == '\t' || c == '\v' || c == '\f' {
			i++
			continue
		}
		if isLineBreakAt(content, i) {
			return skipLineBreak(content, i), true
		}
		if c == '/' && i+1 < len(content) && content[i+1] == '/' {
			// Line comment ends the line, so ASI terminates the directive statement.
			// Leave the comment unconsumed so the outer loop can also inspect it.
			return i, true
		}
		if c == '/' && i+1 < len(content) && content[i+1] == '*' {
			end := strings.Index(content[i+2:], "*/")
			if end < 0 {
				return len(content), true
			}
			body := content[i+2 : i+2+end]
			if containsLineBreak(body) {
				sawLineBreak = true
			}
			i = i + 2 + end + 2
			if sawLineBreak {
				return i, true
			}
			continue
		}
		if c >= 0x80 {
			r, size := utf8.DecodeRuneInString(content[i:])
			if r == '\u2028' || r == '\u2029' {
				return i + size, true
			}
			if unicode.IsSpace(r) || r == '\ufeff' {
				i += size
				continue
			}
		}
		return i, sawLineBreak
	}
	return i, true
}

func skipWhitespace(content string, i int) int {
	for i < len(content) {
		c := content[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f' {
			i++
			continue
		}
		if c >= 0x80 {
			r, size := utf8.DecodeRuneInString(content[i:])
			if unicode.IsSpace(r) || r == '\ufeff' {
				i += size
				continue
			}
		}
		break
	}
	return i
}

func isLineBreakAt(content string, i int) bool {
	c := content[i]
	if c == '\n' || c == '\r' {
		return true
	}
	if c >= 0x80 {
		r, _ := utf8.DecodeRuneInString(content[i:])
		return r == '\u2028' || r == '\u2029'
	}
	return false
}

func skipLineBreak(content string, i int) int {
	if i >= len(content) {
		return i
	}
	if content[i] == '\r' {
		if i+1 < len(content) && content[i+1] == '\n' {
			return i + 2
		}
		return i + 1
	}
	if content[i] == '\n' {
		return i + 1
	}
	if content[i] >= 0x80 {
		r, size := utf8.DecodeRuneInString(content[i:])
		if r == '\u2028' || r == '\u2029' {
			return i + size
		}
	}
	return i
}

func containsLineBreak(s string) bool {
	for i := 0; i < len(s); i++ {
		if isLineBreakAt(s, i) {
			return true
		}
	}
	return false
}
