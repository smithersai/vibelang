package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// Theorems (VIP-43, Appendix F "Theorems"). The parser reads
//
//	theorem clampInRange(x: number, lo: number, hi: number) {
//	  assume(lo <= hi)
//	  const result = clamp(x, lo, hi)
//	  assert(lo <= result && result <= hi)
//	}
//
// as a function declaration flagged ast.NodeFlagsVibeLangSpec and
// ast.NodeFlagsVibeLangProof (parser/vibelang_proofs.go). The checker types
// it as a plain function that returns void, with each proof statement typed
// against its own signature. This file checks the rules the compiler owns:
// the header (4302, 4303), the body (4304 to 4307), references (4310), and,
// for every proof context, procedure calls (4308) and the verification
// expression forms (4311). proofs.go erases a theorem with the spec
// functions, and prove.go lowers it for LemmaScript.

var (
	// EK4303: a theorem header outside its form. {0} says what is wrong.
	EK4303 = message(4303, errorCategory, "A theorem's parameters are plain names with type annotations, and a theorem has no return type, but {0}. Give each parameter a plain name and a type, and remove the return type.")
	// EK4308: a procedure call in a verification expression. {0} is the procedure.
	EK4308 = message(4308, errorCategory, "{0} is a procedure, so proofs see only its ensures contract, and a verification expression can't call it here. Move the call into a const at the theorem body's top level.")
	// EK4311: an expression outside the verification expression forms. {0} names the form.
	EK4311 = message(4311, errorCategory, "{0} is outside the verification expression forms. Rewrite it with names, literals, calls, member and element accesses, !, -, *, +, comparisons, ===, !==, &&, ||, ?:, Math.floor(a / b), every and some, or move the computation into a spec function.")
)

var (
	theoremModifier = EK4302.With("A theorem can't be {0}: theorems are local to their module and erase from the emitted code. Remove it.")
	// proofDeclarationPlace is rule 4301. Appendix B keeps the number 4301
	// for an interim rule until a coordinated renumber frees it, so the
	// compiler reports the rule under 4302, the other placement rule of
	// theorem and spec function declarations, until then.
	proofDeclarationPlace = EK4302.With("{0} goes at the top level of a .vibe or .vibex module, not in a block, a function body or a namespace: it is local to its module and erases from the emitted code. Move it to the module's top level.")
	theoremReference      = EK4310.With("{0} is a theorem: it states a fact and erases from the emitted code, so nothing can reference it. Remove the reference, or call a plain function.")
	theoremStatement      = EK4305.With("A theorem body holds assume statements first, then assert statements, const declarations, if statements and blocks, and runs none of them. Use const, if and proof statements.")
	theoremLateAssume     = EK4305.With("assume is a hypothesis of the whole theorem, so it comes before every other statement, as a direct statement of the theorem body. Move it to the top of the theorem, or write the condition as an if around the assert.")
	theoremNoAssert       = EK4305.With("{0} has no assert, so it states no fact. State at least one assertion.")
)

func init() {
	for _, m := range []*Message{EK4303, EK4308, EK4311} {
		registerDiagnostic(m)
	}
}

// isTheorem reports whether node is a theorem declaration.
func isTheorem(node *ast.Node) bool {
	const flags = ast.NodeFlagsVibeLangSpec | ast.NodeFlagsVibeLangProof
	return node != nil && node.Kind == ast.KindFunctionDeclaration && node.Flags&flags == flags
}

// checkProofDeclarationPlace reports a theorem or spec function that is not
// a statement of its module's top level (rule 4301).
func checkProofDeclarationPlace(c *checker.Checker, fn *ast.Node) {
	if fn.Parent != nil && fn.Parent.Kind == ast.KindSourceFile {
		return
	}
	form := "A spec function"
	if isTheorem(fn) {
		form = "A theorem"
	}
	at := fn.Name()
	if at == nil {
		at = fn
	}
	report(c, at, proofDeclarationPlace, form)
}

// markTheoremsReferenced records a use of each module-level theorem, as the
// TypeScript projection's void T; does, so that noUnusedLocals never reports
// one (Appendix F "Names and placement").
func markTheoremsReferenced(c *checker.Checker, file *ast.SourceFile, theorems []*ast.Node) {
	for _, fn := range theorems {
		if fn.Name() != nil && fn.Parent != nil && fn.Parent.Kind == ast.KindSourceFile {
			c.ResolveName(fn.Name().Text(), file.AsNode(), ast.SymbolFlagsValue, true /*excludeGlobals*/)
		}
	}
}

// checkTheorem checks fn's header (4302, 4303) and body (4305 to 4308, 4311).
func checkTheorem(c *checker.Checker, t *transparency, fn *ast.Node) {
	checkTheoremHead(c, fn)
	body := fn.Body()
	if body == nil {
		return
	}
	state := &theoremBody{c: c}
	state.statements(body.Statements(), true /*direct*/)
	if state.asserts == 0 {
		at := fn.Name()
		if at == nil {
			at = fn
		}
		report(c, at, theoremNoAssert, at.Text())
	}
	checkProofBy(c, body)
	checkVerificationExpressions(c, t, body.Statements(), true /*theorem*/)
}

// checkTheoremHead reports EK4302 for each modifier or overload of fn, and
// EK4303 for each parameter outside x: T and for a return type.
func checkTheoremHead(c *checker.Checker, fn *ast.Node) {
	if modifiers := fn.Modifiers(); modifiers != nil {
		for _, m := range modifiers.Nodes {
			switch m.Kind {
			case ast.KindExportKeyword:
				report(c, m, theoremModifier, "exported")
			case ast.KindDeclareKeyword:
				report(c, m, theoremModifier, "declared")
			case ast.KindAsyncKeyword:
				report(c, m, theoremModifier, "async")
			}
		}
	}
	at := fn.Name()
	if at == nil {
		at = fn
	}
	if fn.Body() == nil || isOverloaded(c, fn) {
		report(c, at, theoremModifier, "overloaded")
	}
	for _, parameter := range fn.Parameters() {
		p := parameter.AsParameterDeclaration()
		name := p.Name()
		switch {
		case name != nil && ast.IsIdentifier(name) && name.Text() == "this" || name != nil && name.Kind == ast.KindThisKeyword:
			report(c, parameter, EK4303, "it has a this parameter")
		case p.DotDotDotToken != nil:
			report(c, parameter, EK4303, "this parameter is a rest parameter")
		case name == nil || !ast.IsIdentifier(name):
			report(c, parameter, EK4303, "this parameter is destructured")
		case p.QuestionToken != nil:
			report(c, parameter, EK4303, name.Text()+" is optional")
		case p.Initializer != nil:
			report(c, parameter, EK4303, name.Text()+" has a default value")
		case p.Type == nil:
			report(c, parameter, EK4303, name.Text()+" has no type annotation")
		}
	}
	if fn.Type() != nil {
		report(c, fn.Type(), EK4303, "this theorem has a return type")
	}
}

// theoremBody checks the statements of one theorem body (Appendix F "Body").
type theoremBody struct {
	c *checker.Checker
	// other is set once a statement other than a leading assume is seen.
	other bool
	// asserts counts the assert statements.
	asserts int
}

// statements checks list, the theorem body's own statements when direct is
// set, and otherwise the statements of an if or block inside it.
func (b *theoremBody) statements(list []*ast.Node, direct bool) {
	for i, statement := range list {
		b.statement(statement, direct)
		if declaration := proofConst(statement); declaration != nil && !referencedLater(b.c, declaration, list[i+1:]) {
			report(b.c, declaration.Name(), proofUnusedConst, declaration.Name().Text())
		}
	}
}

func (b *theoremBody) statement(statement *ast.Node, direct bool) {
	if name, ok := isProofStatement(statement); ok {
		call := statement.Expression()
		switch name {
		case "assume":
			if !direct || b.other {
				report(b.c, call.Expression(), theoremLateAssume)
			}
			return
		case "assert":
			b.asserts++
			if args := call.Arguments(); len(args) > 1 {
				report(b.c, args[1], EK4307)
			}
		case "ensures":
			report(b.c, call.Expression(), EK4306, name, "a function's leading proof block")
		case "decreases":
			report(b.c, call.Expression(), EK4306, name, "a function's or loop's leading proof block")
		case "invariant":
			report(b.c, call.Expression(), EK4306, name, "a while, for or for … of loop's leading proof block")
		}
		b.other = true
		return
	}
	b.other = true
	switch statement.Kind {
	case ast.KindVariableStatement:
		if proofConst(statement) == nil {
			report(b.c, statement, theoremStatement)
		}
	case ast.KindIfStatement:
		ifStatement := statement.AsIfStatement()
		b.statements([]*ast.Node{ifStatement.ThenStatement}, false /*direct*/)
		if ifStatement.ElseStatement != nil {
			b.statements([]*ast.Node{ifStatement.ElseStatement}, false /*direct*/)
		}
	case ast.KindBlock:
		// A proof block here is rule 4304, which checkProofBlock reports.
		if !isProofBlock(statement) {
			b.statements(statement.Statements(), false /*direct*/)
		}
	default:
		report(b.c, statement, theoremStatement)
	}
}
