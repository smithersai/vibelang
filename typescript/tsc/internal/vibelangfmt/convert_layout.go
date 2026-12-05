package vibelangfmt

import (
	"strings"
)

// layoutStyle selects a VIP-82 layout. A layout is a function of the atoms of
// each line and of where the lines break: the white space of its input decides
// nothing else, which is what makes the human and the machine form convert to
// each other byte for byte.
type layoutStyle struct {
	mode Mode
	// indent is the spaces of one nesting level.
	indent int
	// spacing applies the mode's spacing rules. Without it a layout only
	// re-indents.
	spacing bool
}

// layout lays source out in style. Both modes keep every line break, blank
// lines included, and the line ending of source: a file whose every line ends
// in CRLF comes back in CRLF.
func layout(fileName, source string, style layoutStyle) string {
	src := strings.ReplaceAll(source, "\r\n", "\n")
	protected := collectProtectedRanges(fileName, src)
	if protected.jsx {
		// White space is text in JSX, so its lines stay as they are.
		return source
	}
	lines := lexLines(src, protected)
	if style.spacing {
		for _, line := range lines {
			for i := 1; i < len(line); i++ {
				line[i].space = spaceBetween(style.mode, line[i-1], line[i])
			}
		}
	}
	levels := braceLevels(lines)
	if style.mode == ModeHuman {
		levels = bracketLevels(lines)
	}
	indents := lineIndents(src, protected)
	var out strings.Builder
	out.Grow(len(src) + len(src)/8)
	for i, line := range lines {
		if i != 0 {
			out.WriteByte('\n')
		}
		if len(line) != 0 {
			out.WriteString(strings.Repeat(" ", levels[i]*style.indent))
			writeLine(&out, line, levels[i]*style.indent-indents[i])
		}
	}
	if len(src) != len(source) && strings.Count(source, "\r\n") == strings.Count(source, "\n") {
		return strings.ReplaceAll(out.String(), "\n", "\r\n")
	}
	return out.String()
}

// writeLine writes the atoms of line, whose first line moved by shift
// columns, shifting the later lines of its block comments to match.
func writeLine(out *strings.Builder, line []atom, shift int) {
	for i, a := range line {
		if i != 0 && a.space {
			out.WriteByte(' ')
		}
		text := a.text
		if a.kind == atomComment {
			text, shift = shiftCommentLines(text, shift)
		} else {
			shift = lastLineShift(text, shift, 0)
		}
		out.WriteString(text)
	}
}

// braceLevels returns the nesting level of each line, counting braces only:
// the machine form's indentation.
func braceLevels(lines [][]atom) []int {
	levels := make([]int, len(lines))
	depth := 0
	for i, line := range lines {
		leading := 0
		for leading < len(line) && isPunct(line[leading], "}") {
			leading++
		}
		levels[i] = max(depth-leading, 0)
		for _, a := range line {
			switch {
			case isPunct(a, "{"):
				depth++
			case isPunct(a, "}"):
				depth--
			}
		}
		depth = max(depth, 0)
	}
	return levels
}

// bracketLevels returns the nesting level of each line, counting braces,
// parentheses and brackets: the human form's indentation. A line that opens
// several brackets indents what follows by one level, and a line that starts
// with closing brackets sits at the level of the line that opened the last of
// them.
func bracketLevels(lines [][]atom) []int {
	levels := make([]int, len(lines))
	var opened []int // the level of the line that opened each unclosed bracket
	for i, line := range lines {
		level := 0
		if len(opened) != 0 {
			level = opened[len(opened)-1] + 1
		}
		leading := 0
		for leading < len(line) && isClosingBracket(line[leading]) {
			if len(opened) != 0 {
				level = opened[len(opened)-1]
				opened = opened[:len(opened)-1]
			}
			leading++
		}
		levels[i] = level
		for _, a := range line[leading:] {
			switch {
			case isPunct(a, "{") || isPunct(a, "(") || isPunct(a, "["):
				opened = append(opened, level)
			case isClosingBracket(a) && len(opened) != 0:
				opened = opened[:len(opened)-1]
			}
		}
	}
	return levels
}

func isClosingBracket(a atom) bool {
	return isPunct(a, "}") || isPunct(a, ")") || isPunct(a, "]")
}

func isPunct(a atom, text string) bool {
	return a.kind == atomPunct && a.text == text
}
