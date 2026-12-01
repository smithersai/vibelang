package vibelangfmt

import (
	"strings"
)

// atomKind classifies an atom, the unit the VIP-82 layout passes space.
type atomKind uint8

const (
	// atomWord is an identifier, keyword or numeric literal.
	atomWord atomKind = iota
	// atomPunct is a punctuator.
	atomPunct
	// atomLiteral is a string, template part, regex literal or JSX text.
	atomLiteral
	// atomComment is a line or block comment.
	atomComment
	// atomRaw is a module body or #! line, which never takes a space beside it.
	atomRaw
)

// atom is one unit of a line: a word, a punctuator or a protected range. The
// layout passes decide the space between two atoms and never look inside one.
type atom struct {
	kind atomKind
	text string
	// space is true when white space separates the atom from the one before
	// it on its line.
	space bool
}

// punctuators lists every multi-character punctuator that holds a character
// the layout rules space, longest first, so a rule never splits one.
var punctuators = []string{
	">>>=",
	"...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
	"=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "|>",
}

// lexLines splits source into lines of atoms. A protected range is one atom
// of the line it starts on, however many lines it spans.
func lexLines(source string, protected protectedText) [][]atom {
	lines := [][]atom{nil}
	space := false
	add := func(kind atomKind, text string) {
		last := len(lines) - 1
		lines[last] = append(lines[last], atom{kind: kind, text: text, space: space && len(lines[last]) != 0})
		space = false
	}
	next := 0
	for i := 0; i < len(source); {
		for next < len(protected.ranges) && protected.ranges[next].End() <= i {
			next++
		}
		if next < len(protected.ranges) && i >= protected.ranges[next].Pos() {
			text := source[i:protected.ranges[next].End()]
			add(protectedKind(text, protected.raw[i]), text)
			i += len(text)
			continue
		}
		switch ch := source[i]; {
		case ch == '\n':
			lines = append(lines, nil)
			space = false
			i++
		case ch == ' ' || ch == '\t' || ch == '\r' || ch == '\f' || ch == '\v':
			space = true
			i++
		default:
			limit := len(source)
			if next < len(protected.ranges) {
				limit = protected.ranges[next].Pos()
			}
			kind, size := lexCode(source[i:limit])
			add(kind, source[i:i+size])
			i += size
		}
	}
	return lines
}

func protectedKind(text string, raw bool) atomKind {
	switch {
	case raw:
		return atomRaw
	case strings.HasPrefix(text, "//") || strings.HasPrefix(text, "/*"):
		return atomComment
	}
	return atomLiteral
}

// lexCode returns the kind and length of the atom that starts code, which
// starts with neither white space nor a protected range.
func lexCode(code string) (atomKind, int) {
	ch := code[0]
	switch {
	case isDigit(ch) || ch == '.' && len(code) > 1 && isDigit(code[1]):
		return atomWord, numberLength(code)
	case isWordByte(ch) || ch == '\\':
		return atomWord, wordLength(code)
	case ch == '"' || ch == '\'':
		// A string that is no literal of the syntax tree, such as the path of
		// an api route (VIP-78).
		return atomLiteral, stringLength(code)
	case ch == '`':
		// A template that is no literal of the syntax tree, such as one in a
		// match pattern.
		return atomLiteral, templateLength(code)
	case ch == '>':
		// The > that closes type arguments before an arrow: Set<string>=>x.
		closes := len(code) - len(strings.TrimLeft(code, ">"))
		if strings.HasPrefix(code[closes:], "=>") {
			return atomPunct, closes
		}
	case strings.HasPrefix(code, "!!"):
		// The empty error slot of an Effect type, A!!R, may touch an operator:
		// number!!=== x. Only the parser can part them, so they stay one atom.
		return atomPunct, len(code) - len(strings.TrimLeft(code, "!="))
	}
	for _, punctuator := range punctuators {
		if strings.HasPrefix(code, punctuator) {
			return atomPunct, len(punctuator)
		}
	}
	return atomPunct, 1
}

// wordLength returns the length of the identifier or keyword that starts
// code, taking each Unicode escape, \u0041 or \u{41}, as part of it.
func wordLength(code string) int {
	size := 0
	for size < len(code) {
		switch {
		case isWordByte(code[size]):
			size++
		case strings.HasPrefix(code[size:], "\\u{"):
			end := strings.IndexByte(code[size:], '}')
			if end < 0 {
				return max(size, 1)
			}
			size += end + 1
		case strings.HasPrefix(code[size:], "\\u") && size+6 <= len(code):
			size += 6
		default:
			return max(size, 1)
		}
	}
	return size
}

// stringLength returns the length of the quoted string that starts code,
// which ends at its closing quote or at the end of its line.
func stringLength(code string) int {
	for i := 1; i < len(code); i++ {
		switch code[i] {
		case '\\':
			i++
		case code[0]:
			return i + 1
		case '\n':
			return i
		}
	}
	return len(code)
}

// templateLength returns the length of the template literal that starts
// code, with the expressions it holds.
func templateLength(code string) int {
	for i := 1; i < len(code); {
		switch {
		case code[i] == '\\':
			i += 2
		case code[i] == '`':
			return i + 1
		case strings.HasPrefix(code[i:], "${"):
			i += 2
			for depth := 1; i < len(code) && depth != 0; {
				switch code[i] {
				case '{':
					depth++
					i++
				case '}':
					depth--
					i++
				case '`':
					i += templateLength(code[i:])
				case '"', '\'':
					i += stringLength(code[i:])
				default:
					i++
				}
			}
		default:
			i++
		}
	}
	return len(code)
}

// numberLength returns the length of the numeric literal that starts code. It
// takes a sign as part of the literal only after a decimal exponent.
func numberLength(code string) int {
	hex := len(code) > 1 && code[0] == '0' && (code[1]|0x20 == 'x')
	size := 1
	for size < len(code) {
		ch := code[size]
		if isWordByte(ch) || ch == '.' {
			size++
			continue
		}
		exponent := !hex && code[size-1]|0x20 == 'e'
		if exponent && (ch == '+' || ch == '-') && size+1 < len(code) && isDigit(code[size+1]) {
			size++
			continue
		}
		break
	}
	return size
}

func isDigit(ch byte) bool {
	return ch >= '0' && ch <= '9'
}

// isWordByte reports whether ch can continue an identifier. Every byte of a
// multi-byte character counts, and so does the # of a private name.
func isWordByte(ch byte) bool {
	return ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || isDigit(ch) || ch == '_' || ch == '$' || ch == '#' || ch >= 0x80
}

// canAbut reports whether a directly followed by b still reads as a then b:
// the two do not join into one word, one punctuator or the start of a comment.
func canAbut(a, b atom) bool {
	if a.kind == atomLiteral || b.kind == atomLiteral {
		return true
	}
	if strings.HasSuffix(a.text, "/") && (strings.HasPrefix(b.text, "/") || strings.HasPrefix(b.text, "*")) {
		return false
	}
	joined := a.text + b.text
	_, size := lexCode(joined)
	if size != len(a.text) {
		return false
	}
	_, size = lexCode(joined[len(a.text):])
	return size == len(b.text)
}
