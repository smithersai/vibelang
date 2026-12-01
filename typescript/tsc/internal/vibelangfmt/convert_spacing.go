package vibelangfmt

import (
	"slices"
	"strings"
)

// spaceBetween reports whether mode puts a space between a and b, two atoms
// in a row on one line.
//
// A pair is either ruled or free. A ruled pair gets the same answer whatever
// the input had: no space in machine mode, and the human form's choice in
// human mode. A free pair keeps the space it had in both modes. No mode rules
// a pair the other leaves free, so neither conversion loses what the other
// needs, and converting there and back returns the same bytes.
func spaceBetween(mode Mode, a, b atom) bool {
	switch {
	case a.kind == atomRaw || b.kind == atomRaw:
		return false
	case a.kind == atomComment || b.kind == atomComment:
		return b.space
	case !isRuledPair(a, b):
		return b.space
	case !canAbut(a, b):
		// The two are separate atoms only because a space parts them.
		return true
	case mode == ModeMachine:
		return false
	}
	return humanSpace(a, b)
}

// assignments and comparisons take no space after them in machine form.
var tightAfter = []string{"<=", ">=", "+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??="}

// tightAround take no space on either side in machine form.
var tightAround = []string{"=>", "=", "==", "===", "!=", "!==", "&&", "||"}

// wordsBeforeParen are the control keywords whose ( follows directly in
// machine form.
var wordsBeforeParen = []string{"if", "for", "while", "switch", "match", "catch"}

// wordsBeforeBrace are the words that keep their own spacing before a {,
// which starts a pattern or a type after them.
var wordsBeforeBrace = []string{"when", "is", "provide"}

// isRuledPair reports whether the layout rules decide the space between a and
// b (VIP-82 section 1, "BPE-tight punctuation").
func isRuledPair(a, b atom) bool {
	if a.kind == atomPunct {
		switch a.text {
		case "{", "(", "[", ":", ",", ";":
			return true
		}
		if slices.Contains(tightAround, a.text) || slices.Contains(tightAfter, a.text) {
			return true
		}
	}
	if b.kind != atomPunct {
		return false
	}
	switch b.text {
	case "}", ")", "]":
		return true
	case "{":
		return isPunct(a, ")") || a.kind == atomWord && !slices.Contains(wordsBeforeBrace, a.text)
	case "(":
		return a.kind == atomWord && slices.Contains(wordsBeforeParen, a.text)
	}
	return slices.Contains(tightAround, b.text)
}

// humanSpace reports whether the human form puts a space between a and b, a
// ruled pair.
func humanSpace(a, b atom) bool {
	switch {
	case isPunct(a, "{") && isPunct(b, "}"):
		return false
	case isPunct(a, "{") || isPunct(b, "}"):
		return !strings.HasPrefix(b.text, "\n")
	case isPunct(a, "(") || isPunct(a, "[") || isPunct(b, ")") || isPunct(b, "]"):
		return false
	}
	return true
}
