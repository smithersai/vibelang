package vibelangfmt

import (
	"fmt"
	"slices"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/parser"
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
	// Go-native 2-space human layout pass (convert_layout.go).
	HumanFormatter TypeScriptFormatter
}

// Convert losslessly converts a .vibe or .vibex file between human and machine
// representations (VIP-82). It fails without modifying anything when source has
// syntax errors or when SameProgram cannot prove AST, module-body, and comment
// equivalence between source and the converted output, or when the output
// would still hold a spelling the target mode rejects (EK3014).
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

	// Step 2: layout. An external formatter owns the human layout when given.
	var result string
	if opts.To == ModeHuman && opts.HumanFormatter != nil {
		formatted, err := Format(fileName, rewritten, opts.HumanFormatter)
		if err != nil {
			return "", err
		}
		if err := sameProgram(fileName, source, formatted); err != nil {
			return "", prefix(fileName, fmt.Errorf("vibelang convert: internal error: conversion changed the program: %w", err))
		}
		result = formatted
	} else {
		laidOut, _, err := convertLayout(fileName, source, rewritten, opts)
		if err != nil {
			return "", err
		}
		result = laidOut
	}
	if err := checkTargetSpelling(fileName, result, opts.To); err != nil {
		return "", prefix(fileName, err)
	}
	return result, nil
}

// checkTargetSpelling reports the first spelling in source that the target
// mode rejects with EK3014: ef, unint and intr under human; uninterruptible,
// interruptible, and effect where the machine form spells ef
// (parser.MachineEffectHead) under machine. Module bodies are plain
// TypeScript and are skipped, as in the rewrite.
func checkTargetSpelling(fileName, source string, to Mode) error {
	file, forms := parser.ParseVibeLangSyntax(sourceOptions(fileName), source)
	moduleRanges := collectModuleRanges(file, source)
	for _, form := range forms {
		at, bad := form.Word, false
		switch form.Kind {
		case parser.VibeSyntaxEffect:
			if form.Open.End() != 0 {
				continue
			}
			if to == ModeHuman {
				bad = source[form.Word.Pos():form.Word.End()] == "ef"
			} else {
				_, bad = parser.MachineEffectHead(file, form)
			}
		case parser.VibeSyntaxBlockStatement:
			at = form.Head
			word := source[form.Head.Pos():form.Head.End()]
			if to == ModeHuman {
				bad = word == "unint" || word == "intr"
			} else {
				bad = word == "uninterruptible" || word == "interruptible"
			}
		default:
			continue
		}
		if bad && !insideAnyRange(at.Pos(), moduleRanges) {
			line, column := lineColumn(source, at.Pos())
			return fmt.Errorf("vibelang convert: internal error: %d:%d: `%s` is not %s syntax and could not be converted", line, column, source[at.Pos():at.End()], to)
		}
	}
	return nil
}

// convertLayout lays rewritten out for opts.To and returns the first of its
// layouts that SameProgram proves equal to source, with that layout's rank:
// 0 is the full layout, 1 keeps the spacing inside each line, and 2 is
// rewritten itself.
func convertLayout(fileName, source, rewritten string, opts ConvertOptions) (string, int, error) {
	full := layoutStyle{mode: opts.To, indent: 2, spacing: true}
	if opts.To == ModeMachine {
		full.indent = opts.Indent
		if full.indent < 0 {
			full.indent = 1
		}
	}
	safe := full
	safe.spacing = false
	var failure error
	for rank, style := range []layoutStyle{full, safe} {
		candidate := layout(fileName, rewritten, style)
		if failure = sameProgram(fileName, source, candidate); failure == nil {
			return candidate, rank, nil
		}
	}
	if failure = sameProgram(fileName, source, rewritten); failure == nil {
		return rewritten, 2, nil
	}
	return "", 0, prefix(fileName, fmt.Errorf("vibelang convert: internal error: conversion changed the program: %w", failure))
}

// textEdit replaces source[pos:end] with text.
type textEdit struct {
	pos  int
	end  int
	text string
}

// applyTextEdits applies edits, which do not overlap, to source.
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
