package vibelangfmt

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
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
	// Go-native 2-space human layout pass.
	HumanFormatter TypeScriptFormatter
}

// Convert losslessly converts a .vibe or .vibex file between human and machine
// representations (VIP-82). It fails without modifying anything when source has
// syntax errors, when SameProgram cannot prove AST, module-body, and comment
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

	// Step 2: layout pass, each candidate guarded by SameProgram.
	var result string
	var err error
	if opts.To == ModeMachine {
		result, err = layoutMachine(fileName, source, rewritten, opts.Indent)
	} else {
		result, err = layoutHuman(fileName, source, rewritten, opts.HumanFormatter)
	}
	if err != nil {
		return "", err
	}
	if err := checkTargetSpelling(fileName, result, opts.To); err != nil {
		return "", prefix(fileName, err)
	}
	return result, nil
}

// layoutMachine returns the most compact machine layout of rewritten that
// SameProgram proves equal to source.
func layoutMachine(fileName, source, rewritten string, indent int) (string, error) {
	if indent < 0 {
		indent = 1
	}
	return firstSameProgram(fileName, source,
		func() string { return compactMachineLayout(fileName, rewritten, indent) },
		// Fallback: safe indentation + keyword compaction without intra-line
		// spacing tightening.
		func() string { return reindentPreservingProtected(fileName, rewritten, indent, true) },
		func() string { return rewritten },
	)
}

// layoutHuman returns the readable layout of rewritten that SameProgram proves
// equal to source, through formatter when one is given.
func layoutHuman(fileName, source, rewritten string, formatter TypeScriptFormatter) (string, error) {
	if formatter != nil {
		formatted, err := Format(fileName, rewritten, formatter)
		if err != nil {
			return "", err
		}
		return firstSameProgram(fileName, source, func() string { return formatted })
	}
	return firstSameProgram(fileName, source,
		func() string { return expandHumanLayout(fileName, rewritten) },
		func() string { return reindentPreservingProtected(fileName, rewritten, 2, false) },
		func() string { return rewritten },
	)
}

// firstSameProgram returns the first candidate that SameProgram proves equal
// to source, building each one only when the ones before it failed.
func firstSameProgram(fileName, source string, candidates ...func() string) (string, error) {
	var err error
	for _, build := range candidates {
		candidate := build()
		if err = sameProgram(fileName, source, candidate); err == nil {
			return candidate, nil
		}
	}
	return "", prefix(fileName, fmt.Errorf("vibelang convert: internal error: conversion changed the program: %w", err))
}

// checkTargetSpelling reports the first spelling in source that the target
// mode rejects with EK3014: `effect function`, `effect` methods,
// `uninterruptible` and `interruptible` under machine; `ef`, `unint` and
// `intr` under human. Module bodies are plain TypeScript and are skipped, as
// in the rewrite.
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
			word := source[form.Word.Pos():form.Word.End()]
			if to == ModeHuman {
				bad = word == "ef"
			} else if word == "effect" {
				_, _, isFunction := effectFunctionHead(source, form.Word)
				bad = isFunction || isEffectMethodSyntax(source, form.Word)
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
			line, column := scanner.GetECMALineAndUTF16CharacterOfPosition(file, at.Pos())
			return fmt.Errorf("vibelang convert: internal error: %d:%d: `%s` is not %s syntax and could not be converted", line+1, int(column)+1, source[at.Pos():at.End()], to)
		}
	}
	return nil
}
