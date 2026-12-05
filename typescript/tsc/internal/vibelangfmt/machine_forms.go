package vibelangfmt

import "github.com/microsoft/TypeScript/tsc/internal/parser"

// VIP-82 machine declarations in the formatter's TypeScript encoding.

// effectHead encodes `effect`/`ef` before a function or method as async,
// which TypeScript allows in each of effect's positions, matched by order. A
// machine `ef`/`ef*` declaration also gets a virtual `function` keyword that
// dropVirtualFunction removes after formatting.
func (e *encoder) effectHead(form parser.VibeSyntax) {
	word := e.text(form.Word)
	if form.Name == "ef" || form.Name == "ef*" {
		e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "async ", token: "async", stands: word})
		e.add(edit{pos: form.Word.End(), end: form.Word.End(), text: "function", token: "function", stands: form.Name})
		return
	}
	e.add(edit{pos: form.Word.Pos(), end: form.Word.End(), text: "async", token: "async", stands: word})
}

// dropVirtualFunction removes a `function` keyword the encoder inserted at
// pos. The TypeScript formatter needs function, but the source shorthand must
// retain its EK0101 diagnostic (only --fix inserts function permanently), and
// machine `ef`/`ef*` declarations never spell it.
func (d *decoder) dropVirtualFunction(kind string, pos int) {
	end := pos + len("function")
	switch kind {
	case "shorthand", "ef":
		if end < len(d.text) && d.text[end] == ' ' {
			end++
		}
		d.replace(pos, end, "")
	case "ef*":
		start := pos
		if start > 0 && d.text[start-1] == ' ' {
			start--
		}
		d.replace(start, end, "")
	}
}
