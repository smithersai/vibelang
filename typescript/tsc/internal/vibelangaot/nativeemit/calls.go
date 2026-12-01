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
	host := !e.isUserBinding(call.Expression())
	switch {
	case !host && ast.IsIdentifier(ast.SkipParentheses(call.Expression())):
		return e.emitUserCallC(file, call)
	case host && q == "performance.now" && len(args) == 0:
		return "vibe_now_ms()"
	case host && q == "Number" && len(args) == 1:
		return e.emitNumberC(file, call, args[0])
	case host && q == "console.log":
		return e.emitConsoleLog(file, args)
	case ast.IsPropertyAccessExpression(call.Expression()):
		return e.emitStringMethodC(file, call)
	}
	return e.emitUserCallC(file, call)
}

// isUserBinding reports whether the callee, or the receiver it is read
// from, names a function or variable of the program, which a host call of
// the same spelling (Number, console.log, performance.now) must not replace.
func (e *nativeEmitter) isUserBinding(callee *ast.Node) bool {
	callee = ast.SkipParentheses(callee)
	for ast.IsPropertyAccessExpression(callee) {
		callee = ast.SkipParentheses(callee.Expression())
	}
	if callee.Kind != ast.KindIdentifier {
		return false
	}
	name := callee.Text()
	_, local := e.localTypes[name]
	_, svc := e.serviceVars[name]
	return local || svc || e.isPlainFn(name) || e.prog.EffectFnByName[name] != nil
}

// emitUserCallC calls a plain function of the program, each argument
// converted to its parameter's native kind.
func (e *nativeEmitter) emitUserCallC(file *ast.SourceFile, call *ast.Node) string {
	name := vibelangaot.CalleeBaseName(call.Expression())
	if e.prog.EffectFnByName[name] != nil {
		return e.refuse(file, call, "the native preview runs an effect function only under try or catch")
	}
	pf := e.prog.PlainFnByName[name]
	if pf == nil || !ast.IsIdentifier(ast.SkipParentheses(call.Expression())) {
		return e.refuse(file, call, "the native preview calls only plain functions declared in the program")
	}
	return fmt.Sprintf("%s(%s)", name, strings.Join(e.coercedArgs(file, call, pf.Params), ", "))
}

// coercedArgs emits the arguments of call in source order, each converted
// to its parameter's native kind. A count that differs from the parameters
// (an omitted default or a rest) is refused.
func (e *nativeEmitter) coercedArgs(file *ast.SourceFile, call *ast.Node, params []vibelangaot.ParamDecl) []string {
	args := call.Arguments()
	vals := e.emitOrdered(file, args, false)
	if len(args) != len(params) {
		e.refuse(file, call, "the native preview calls a function only with one argument per parameter")
		return vals
	}
	for i, a := range args {
		if params[i].Rest || params[i].Default != nil {
			e.refuse(file, a, "the native preview has no lowering for a default or rest parameter")
			continue
		}
		vals[i] = e.coerceValue(file, a, vals[i], e.inferExprTSType(file, a), orNumber(params[i].TypeText))
	}
	return vals
}

func (e *nativeEmitter) isPlainFn(name string) bool {
	return e.prog.PlainFnByName[name] != nil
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
	vals := e.emitOrdered(file, args, false)
	for i, a := range args {
		vals[i] = e.stringOf(file, a, e.inferExprTSType(file, a), vals[i], true)
	}
	fmts := strings.TrimSuffix(strings.Repeat("%s ", len(vals)), " ") + "\n"
	return fmt.Sprintf("printf(%q, %s)", fmts, strings.Join(vals, ", "))
}
