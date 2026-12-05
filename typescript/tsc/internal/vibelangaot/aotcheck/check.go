// Package aotcheck rejects programs that vibelang aot cannot lower. It checks
// the analyzed sources and type-checks the generated TypeScript, so a form the
// Bun backend leaves unlowered becomes a structured diagnostic instead of an
// executable that fails at run time.
package aotcheck

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// Diagnostic codes reported by vibelang aot.
const (
	// CodeEffectImport marks a .vibe import of an Effect platform package or
	// the VibeLang runtime, whose runners and services AOT cannot lower.
	CodeEffectImport = "AOT001"
	// CodeSyntax marks generated TypeScript that does not parse: AOT copied a
	// VibeLang form it has no lowering for.
	CodeSyntax = "AOT002"
	// CodeUnresolved marks a name or module the generated program reads but
	// never defines, such as an Effect module like Console.
	CodeUnresolved = "AOT003"
)

// Diagnostic is one reason vibelang aot refuses to compile a program.
type Diagnostic struct {
	// Code is one of the AOT codes declared in this package.
	Code string
	// File is the source or generated file the diagnostic points into.
	File string
	// Line and Column are 1-based.
	Line, Column int
	// Message explains what AOT could not lower.
	Message string
	// Snippet is the trimmed line of File at Line.
	Snippet string
}

// String renders d as "file:line:col: error AOTnnn: message" plus its snippet.
func (d Diagnostic) String() string {
	s := fmt.Sprintf("%s:%d:%d: error %s: %s", d.File, d.Line, d.Column, d.Code, d.Message)
	if d.Snippet != "" {
		s += "\n    " + d.Snippet
	}
	return s
}

// unsupportedModule reports whether spec names a module whose values the Bun
// backend cannot lower when a .vibe file imports it. The core effect package
// is supported: `try` runs its Effect values through the EffectBridge.
func unsupportedModule(spec string) bool {
	return strings.HasPrefix(spec, "@effect/") || spec == "vibelang-runtime" || strings.HasPrefix(spec, "vibelang-runtime/")
}

// CheckSources reports imports in the program's .vibe files that AOT cannot
// lower, and declarations that shadow a lowered intrinsic. Imports in .ts
// files stay: AOT bridges their Effect values.
func CheckSources(prog *vibelangaot.Program) []Diagnostic {
	out := CheckShadowedIntrinsics(prog)
	for _, file := range prog.SourceFiles {
		name := string(file.FileName())
		if !strings.HasSuffix(name, ".vibe") {
			continue
		}
		for _, stmt := range file.Statements.Nodes {
			spec := vibelangaot.ModuleSpecifierOf(stmt)
			if spec == "" || !unsupportedModule(spec) {
				continue
			}
			line, col := lineColumn(file.Text(), skipTrivia(file.Text(), stmt.Pos()))
			out = append(out, Diagnostic{
				Code: CodeEffectImport, File: name, Line: line, Column: col,
				Message: fmt.Sprintf("vibelang aot does not lower values from %q; compile this program with vibelang instead", spec),
				Snippet: lineText(file.Text(), line),
			})
		}
	}
	return out
}

// lineColumn converts a byte offset in text to a 1-based line and column.
func lineColumn(text string, pos int) (int, int) {
	pos = max(0, min(pos, len(text)))
	before := text[:pos]
	line := strings.Count(before, "\n") + 1
	return line, pos - strings.LastIndexByte(before, '\n')
}

// lineText returns the trimmed text of 1-based line in text.
func lineText(text string, line int) string {
	lines := strings.Split(text, "\n")
	if line < 1 || line > len(lines) {
		return ""
	}
	return strings.TrimSpace(lines[line-1])
}

// skipTrivia moves pos past whitespace and comments, to the token a node's
// full-start position precedes.
func skipTrivia(text string, pos int) int {
	for pos < len(text) {
		switch {
		case strings.ContainsRune(" \t\r\n", rune(text[pos])):
			pos++
		case strings.HasPrefix(text[pos:], "//"):
			end := strings.IndexByte(text[pos:], '\n')
			if end < 0 {
				return len(text)
			}
			pos += end
		case strings.HasPrefix(text[pos:], "/*"):
			end := strings.Index(text[pos+2:], "*/")
			if end < 0 {
				return len(text)
			}
			pos += end + 4
		default:
			return pos
		}
	}
	return pos
}

// sourceFiles returns the .vibe files of prog, for mapping generated names
// back to source. A nil prog has none.
func sourceFiles(prog *vibelangaot.Program) []*ast.SourceFile {
	var out []*ast.SourceFile
	if prog == nil {
		return nil
	}
	for _, f := range prog.SourceFiles {
		if strings.HasSuffix(string(f.FileName()), ".vibe") {
			out = append(out, f)
		}
	}
	return out
}
