package nativeemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// emitCallC lowers the host calls the native preview implements and calls
// to plain functions. Anything else is refused.
func (e *nativeEmitter) emitCallC(file *ast.SourceFile, call *ast.Node) string {
	q := vibelangaot.QualifiedCallee(call.Expression())
	args := call.Arguments()
	switch {
	case q == "performance.now" && len(args) == 0:
		return "vibe_now_ms()"
	case q == "Number" && len(args) == 1:
		return e.emitNumberC(file, call, args[0])
	case q == "console.log":
		return e.emitConsoleLog(file, args)
	case ast.IsPropertyAccessExpression(call.Expression()):
		return e.emitStringMethodC(file, call)
	}
	name := vibelangaot.CalleeBaseName(call.Expression())
	if e.prog.EffectFnByName[name] != nil {
		return e.refuse(file, call, "the native preview runs an effect function only under try or catch")
	}
	if !e.isPlainFn(name) {
		return e.refuse(file, call, "the native preview calls only plain functions declared in the program")
	}
	return fmt.Sprintf("%s(%s)", name, strings.Join(e.emitOrdered(file, args, false), ", "))
}

func (e *nativeEmitter) isPlainFn(name string) bool {
	for _, pf := range e.prog.PlainFns {
		if pf.Name == name {
			return true
		}
	}
	return false
}

// emitNumberC lowers Number(x): a string is parsed as JavaScript does, or
// the program stops with a refusal; a number or boolean converts directly.
func (e *nativeEmitter) emitNumberC(file *ast.SourceFile, call, arg *ast.Node) string {
	switch e.inferExprTSType(file, arg) {
	case "string":
		return fmt.Sprintf("vibe_number(%s)", e.emitExpr(file, arg))
	case "number", "double":
		return fmt.Sprintf("(%s)", e.emitExpr(file, arg))
	case "boolean":
		return fmt.Sprintf("((int64_t)(%s))", e.emitExpr(file, arg))
	}
	return e.refuse(file, call, "the native preview converts only strings, numbers and booleans with Number")
}

// emitStringMethodC lowers startsWith and slice on strings, with slice's
// indexes counted in UTF-16 code units and normalized as JavaScript does.
func (e *nativeEmitter) emitStringMethodC(file *ast.SourceFile, call *ast.Node) string {
	callee := call.Expression()
	recv, method, args := callee.Expression(), callee.Name().Text(), call.Arguments()
	if e.inferExprTSType(file, recv) != "string" {
		return e.refuse(file, call, "the native preview calls methods only on strings")
	}
	for _, a := range args {
		if e.inferExprTSType(file, a) != map[string]string{"startsWith": "string", "slice": "number"}[method] {
			return e.refuse(file, call, "the native preview has no lowering for this string method call")
		}
	}
	ops := e.emitOrdered(file, append([]*ast.Node{recv}, args...), false)
	switch {
	case method == "startsWith" && len(args) == 1:
		return fmt.Sprintf("vibe_starts_with(%s, %s)", ops[0], ops[1])
	case method == "slice" && len(args) == 1:
		return fmt.Sprintf("vibe_slice(%s, %s, false, 0)", ops[0], ops[1])
	case method == "slice" && len(args) == 2:
		return fmt.Sprintf("vibe_slice(%s, %s, true, %s)", ops[0], ops[1], ops[2])
	}
	return e.refuse(file, call, "the native preview has no lowering for this string method call")
}

// emitConsoleLog prints args separated by spaces, each in its JavaScript
// string form, then a newline.
func (e *nativeEmitter) emitConsoleLog(file *ast.SourceFile, args []*ast.Node) string {
	if len(args) == 0 {
		return "putchar('\\n')"
	}
	vals := e.emitOrdered(file, args, true)
	fmts := strings.TrimSuffix(strings.Repeat("%s ", len(vals)), " ") + "\n"
	return fmt.Sprintf("printf(%q, %s)", fmts, strings.Join(vals, ", "))
}
