package vibelangfmt

import (
	"strings"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/stringutil"
)

// The printer writes each later line of a block comment at the writer's
// indentation plus that line's indentation less the indentation of the line
// the comment starts on. A layout that re-indents the line a block comment
// starts on shifts the comment's later lines by as much, so the comment
// keeps its shape and both forms emit the same JavaScript (VIP-82 guarantee
// 3). A later line can move left only as far as its white space goes.

// indentWidth is the width the printer gives the white space that starts
// text: one column for each space, and a tab to the next multiple of four.
func indentWidth(text string) (width, size int) {
	for size < len(text) {
		ch, n := utf8.DecodeRuneInString(text[size:])
		if !stringutil.IsWhiteSpaceSingleLine(ch) {
			break
		}
		if ch == '\t' {
			width += 4 - width%4
		} else {
			width++
		}
		size += n
	}
	return width, size
}

// lineIndents returns the width of the white space that starts each line of
// source as lexLines splits it, a line ending only at a line feed outside
// every protected range.
func lineIndents(source string, protected protectedText) []int {
	width, _ := indentWidth(source)
	indents := []int{width}
	next := 0
	for i := 0; i < len(source); i++ {
		for next < len(protected.ranges) && protected.ranges[next].End() <= i {
			next++
		}
		if next < len(protected.ranges) && i >= protected.ranges[next].Pos() {
			i = protected.ranges[next].End() - 1
			continue
		}
		if source[i] == '\n' {
			width, _ := indentWidth(source[i+1:])
			indents = append(indents, width)
		}
	}
	return indents
}

// shiftCommentLines returns the block comment text with each of its later
// lines moved by shift columns, and how far its last line moved. Text that
// is no block comment spanning lines comes back as it is.
func shiftCommentLines(text string, shift int) (string, int) {
	if !strings.HasPrefix(text, "/*") || shift == 0 {
		return text, lastLineShift(text, shift, 0)
	}
	var out strings.Builder
	out.Grow(len(text) + 8)
	moved := shift
	start := 0
	for i := 0; i < len(text); {
		ch, n := utf8.DecodeRuneInString(text[i:])
		i += n
		if !stringutil.IsLineBreak(ch) {
			continue
		}
		if ch == '\r' && i < len(text) && text[i] == '\n' {
			i++
		}
		out.WriteString(text[start:i])
		width, size := indentWidth(text[i:])
		to := max(width+shift, 0)
		moved = to - width
		out.WriteString(strings.Repeat(" ", to))
		i += size
		start = i
	}
	if start == 0 {
		return text, shift
	}
	out.WriteString(text[start:])
	return out.String(), moved
}

// lastLineShift is how far the line an atom ends on moved: shift when the
// atom holds no line break, and moved, the shift of its own later lines,
// otherwise.
func lastLineShift(text string, shift, moved int) int {
	for _, ch := range text {
		if stringutil.IsLineBreak(ch) {
			return moved
		}
	}
	return shift
}
