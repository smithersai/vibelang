package aotcheck

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// CodeNativeUnsupported marks a form the native preview has no faithful C
// lowering for. The Bun target may still compile the program.
const CodeNativeUnsupported = "AOT005"

// NodeDiagnostic reports message with code at node's first token in file.
func NodeDiagnostic(code string, file *ast.SourceFile, node *ast.Node, message string) Diagnostic {
	text := file.Text()
	line, col := lineColumn(text, skipTrivia(text, node.Pos()))
	return Diagnostic{Code: code, File: string(file.FileName()), Line: line, Column: col, Message: message, Snippet: lineText(text, line)}
}
