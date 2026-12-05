package nativeemit

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// Unsupported is a form the native preview has no faithful lowering for.
// The CLI reports each one as a diagnostic and writes no C.
type Unsupported struct {
	// File holds Node.
	File *ast.SourceFile
	// Node is the statement or expression that cannot be lowered.
	Node *ast.Node
	// Message says what the native preview cannot lower.
	Message string
}

// refuse records node as unsupported and returns a C placeholder, so the
// emitter can keep walking and report every unsupported form at once.
func (e *nativeEmitter) refuse(file *ast.SourceFile, node *ast.Node, message string) string {
	e.unsupported = append(e.unsupported, Unsupported{File: file, Node: node, Message: message})
	return "0"
}

// pureExpr emits expr where C evaluates it conditionally or repeatedly, such
// as a conditional branch, the right side of && or a loop condition. Lines
// written for it would run once, unconditionally, ahead of that place, so an
// expression that needs any is refused.
func (e *nativeEmitter) pureExpr(file *ast.SourceFile, expr *ast.Node, where string) string {
	before := e.buf.Len()
	out := e.emitExpr(file, expr)
	if e.buf.Len() != before {
		return e.refuse(file, expr, "the native preview cannot lower an expression that needs setup code (a try, catch or template) in "+where)
	}
	return out
}
