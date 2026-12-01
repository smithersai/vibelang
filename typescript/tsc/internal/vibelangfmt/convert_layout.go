package vibelangfmt

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// layoutStyle selects a VIP-82 layout. A layout is a function of the atoms of
// each line and of where the lines break: the white space of its input decides
// nothing else, which is what makes the human and the machine form convert to
// each other byte for byte.
type layoutStyle struct {
	mode Mode
	// indent is the spaces of one nesting level.
	indent int
	// spacing applies the mode's spacing rules and, in machine mode, joins
	// short blocks. Without it a layout only re-indents.
	spacing bool
}

// layout lays source out in style. Both modes keep every line break, except
// that machine mode drops blank lines and joins a short block onto one line.
func layout(fileName, source string, style layoutStyle) string {
	src := strings.ReplaceAll(source, "\r\n", "\n")
	protected := collectProtectedRanges(fileName, src)
	if protected.jsx {
		// White space is text in JSX, so its lines stay as they are.
		if style.mode == ModeMachine {
			return dropBlankLines(src, protected)
		}
		return src
	}
	lines := lexLines(src, protected)
	if style.mode == ModeMachine {
		lines = withoutBlankLines(lines)
	}
	if style.spacing {
		for _, line := range lines {
			for i := 1; i < len(line); i++ {
				line[i].space = spaceBetween(style.mode, line[i-1], line[i])
			}
		}
		if style.mode == ModeMachine {
			lines = joinShortBlocks(lines)
		}
	}
	levels := braceLevels(lines)
	if style.mode == ModeHuman {
		levels = bracketLevels(lines)
	}
	var out strings.Builder
	out.Grow(len(src) + len(src)/8)
	for i, line := range lines {
		if i != 0 {
			out.WriteByte('\n')
		}
		if len(line) != 0 {
			out.WriteString(strings.Repeat(" ", levels[i]*style.indent))
			writeLine(&out, line)
		}
	}
	return out.String()
}

func writeLine(out *strings.Builder, line []atom) {
	for i, a := range line {
		if i != 0 && a.space {
			out.WriteByte(' ')
		}
		out.WriteString(a.text)
	}
}

// withoutBlankLines drops the blank lines of lines, keeping the one after the
// last line break so the text still ends as it did.
func withoutBlankLines(lines [][]atom) [][]atom {
	kept := lines[:0:0]
	for i, line := range lines {
		if len(line) != 0 || i == len(lines)-1 {
			kept = append(kept, line)
		}
	}
	return kept
}

// dropBlankLines drops the blank lines of source that do not start inside a
// protected range.
func dropBlankLines(source string, protected protectedText) string {
	lines := strings.Split(source, "\n")
	kept := lines[:0:0]
	offset := 0
	for i, line := range lines {
		start := offset
		offset += len(line) + 1
		if strings.TrimSpace(line) == "" && i != len(lines)-1 && !startsInsideProtected(start, protected.ranges) {
			continue
		}
		kept = append(kept, line)
	}
	return strings.Join(kept, "\n")
}

func startsInsideProtected(pos int, protected []core.TextRange) bool {
	for _, r := range protected {
		if pos > r.Pos() && pos < r.End() {
			return true
		}
	}
	return false
}

// shortBlockLimit is the longest statement, in bytes of machine form, that
// machine mode joins onto the line of its block's braces.
const shortBlockLimit = 80

// joinShortBlocks joins each three-line block
//
//	head{
//	statement
//	}
//
// into head{statement} when the statement is short, holds no brace and no
// comment that runs to the end of its line, and no atom spans lines. A joined
// line holds a brace and does not end with {, so one pass reaches a fixed
// point.
func joinShortBlocks(lines [][]atom) [][]atom {
	joined := lines[:0:0]
	for i := 0; i < len(lines); i++ {
		if i+2 < len(lines) && isShortBlock(lines[i], lines[i+1], lines[i+2]) {
			line := append(append(append([]atom{}, lines[i]...), lines[i+1]...), lines[i+2]...)
			head := len(lines[i])
			line[head].space = spaceBetween(ModeMachine, line[head-1], line[head])
			line[len(line)-1].space = spaceBetween(ModeMachine, line[len(line)-2], line[len(line)-1])
			joined = append(joined, line)
			i += 2
			continue
		}
		joined = append(joined, lines[i])
	}
	return joined
}

func isShortBlock(head, statement, tail []atom) bool {
	if len(head) == 0 || len(statement) == 0 || len(tail) != 1 || !isPunct(tail[0], "}") || !isPunct(head[len(head)-1], "{") {
		return false
	}
	var text strings.Builder
	writeLine(&text, statement)
	if text.Len() > shortBlockLimit || strings.ContainsAny(text.String(), "{}\n") {
		return false
	}
	for _, a := range statement {
		if a.kind == atomRaw || a.kind == atomComment && strings.HasPrefix(a.text, "//") {
			return false
		}
	}
	for _, a := range head {
		if a.kind == atomRaw || strings.Contains(a.text, "\n") {
			return false
		}
	}
	return true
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
