package vibelang

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// The verified subset (VIP-43, Appendix F "The verified subset"). The roots
// of a module are its theorems, its spec functions and its checked functions
// that hold a proof block. Verified code is every root and every declaration
// a root reaches: the checked, spec and trusted functions it calls, and the
// types and module-level constants it names, transitively. This file finds
// the verified code of one module's roots and drives the two rules that hold
// for all of it: rule 4312, verified code compares only primitive values
// (verified_compare.go), and rule 4313, verified code stays inside
// VibeLang's layer of the subset (verified_subset.go, verified_reached.go).
//
// A file check reports only in the file it checks, so a construct of another
// module that a root of this one reaches is reported at the reference in
// this module that reaches it, with the construct as related information.

var (
	// EK4312: a comparison of values that are not primitive. {0} says which.
	EK4312 = message(4312, errorCategory, "{0}: verified code compares only primitive values, number, bigint, string, boolean and undefined, and only with === and !==, because JavaScript compares objects and arrays by identity and the prover compares them as values. Compare primitive values, or write a spec function that compares the parts.")
	// EK4313: verified code outside VibeLang's layer of the verified subset. {0} names the construct.
	EK4313 = message(4313, errorCategory, "{0} is outside the verified subset, and a proof reaches this code. Keep reached code to plain TypeScript in the subset, write with or a spread instead of mutating, or make the callee trusted.")
)

func init() {
	registerDiagnostic(EK4312)
	registerDiagnostic(EK4313)
}

// reachStep is how verified code reaches a declaration: from is the reaching
// declaration and at the reference in it. A root has neither.
type reachStep struct {
	from *ast.Node
	at   *ast.Node
}

// verifiedCode is the verified code that the roots of one module reach.
type verifiedCode struct {
	c    *checker.Checker
	file *ast.SourceFile
	// via maps each reached declaration to the step that first reached it.
	via map[*ast.Node]reachStep
	// order holds the reached declarations, in the order they were reached.
	order []*ast.Node
	// reported holds the place and text of each report, so that two roots
	// that reach one construct report it once.
	reported map[string]bool
	// forms holds the place, file:line, of each VibeLang form reported.
	forms map[string]bool
	// found holds the reports, in the order they were made.
	found []*ast.Diagnostic
}

// VerifiedCodeDiagnostics returns rules 4312 and 4313 for the verified code
// of each module of program with a root, in path order. vibelang prove
// reports them in step 1. The ordinary compile does not run them: a function
// that holds a proof block compiled before these rules had a check, and it
// compiles still.
func VerifiedCodeDiagnostics(program *compiler.Program, c *checker.Checker, configDirectory string) []*ast.Diagnostic {
	var found []*ast.Diagnostic
	for _, file := range sortedVibeFiles(program, configDirectory) {
		found = append(found, verifiedCodeDiagnostics(c, file)...)
	}
	return found
}

// verifiedCodeDiagnostics returns rules 4312 and 4313 for the verified code
// that the roots of file reach.
func verifiedCodeDiagnostics(c *checker.Checker, file *ast.SourceFile) []*ast.Diagnostic {
	roots := proofRoots(c, file)
	if len(roots) == 0 {
		return nil
	}
	v := &verifiedCode{c: c, file: file, via: map[*ast.Node]reachStep{}, reported: map[string]bool{}, forms: map[string]bool{}}
	for _, root := range roots {
		if isWellFormedRoot(c, root) {
			v.reach(root, reachStep{})
		}
	}
	for _, declaration := range v.order {
		v.declaration(declaration)
	}
	// Every report stands in file: in source order, as the compiler's do.
	slices.SortStableFunc(v.found, func(a, b *ast.Diagnostic) int { return a.Pos() - b.Pos() })
	return v.found
}

// reach adds node and every declaration it reaches, as the lowering does
// (proofLowering.reach).
func (v *verifiedCode) reach(node *ast.Node, step reachStep) {
	if _, ok := v.via[node]; ok {
		return
	}
	v.via[node] = step
	v.order = append(v.order, node)
	if isTrustedFunction(node) {
		return
	}
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if ast.IsIdentifier(n) && (isReferenceName(n) || isNamespaceMemberName(v.c, n)) && !isReservedBy(n) && !isProofStatementName(n) {
			if target := reachedDeclaration(v.c, n); target != nil {
				v.reach(target, reachStep{from: node, at: n})
			}
		}
		return n.ForEachChild(visit)
	}
	node.ForEachChild(visit)
}

// declaration checks one reached declaration.
func (v *verifiedCode) declaration(declaration *ast.Node) {
	if vibeDeclarationWord(declaration) != "" {
		return // excludedReference reports each use of its type
	}
	switch {
	case isTrustedFunction(declaration):
		v.trustedSignature(declaration)
	case declaration.Kind == ast.KindFunctionDeclaration:
		fn := declaration.AsFunctionDeclaration()
		if fn.TypeParameters != nil {
			for _, parameter := range fn.TypeParameters.Nodes {
				v.code(declaration, parameter, false /*proof*/)
			}
		}
		for _, parameter := range declaration.Parameters() {
			v.code(declaration, parameter, false /*proof*/)
		}
		if declaration.Type() != nil {
			v.reachedType(declaration, declaration.Type())
		}
		if body := declaration.Body(); body != nil {
			// A theorem body is a proof context: rules 4305 and 4311 own its forms.
			body.ForEachChild(func(n *ast.Node) bool { return v.code(declaration, n, isTheorem(declaration)) })
		}
	case declaration.Kind == ast.KindTypeAliasDeclaration || declaration.Kind == ast.KindInterfaceDeclaration:
		declaration.ForEachChild(func(n *ast.Node) bool {
			if ast.IsTypeNode(n) || ast.IsTypeElement(n) || n.Kind == ast.KindTypeParameter || n.Kind == ast.KindHeritageClause {
				v.reachedType(declaration, n)
			}
			return false
		})
	case declaration.Kind == ast.KindVariableStatement:
		v.reachedConstant(declaration)
	}
}

// report reports m at node, a construct of the reached declaration, with
// what, the construct's name, as {0}. A construct of another module is
// reported at the reference in this module that reaches it.
func (v *verifiedCode) report(declaration *ast.Node, node *ast.Node, m *Message, what string) {
	at, text := node, what
	var related []*ast.Diagnostic
	if ast.GetSourceFileOfNode(node) != v.file {
		reference := v.referenceInFile(declaration)
		if reference == nil {
			return
		}
		at = reference
		text = uncapitalized(what) + " at " + nodePlace(node)
		if m == EK4313 {
			text = reference.Text() + " reaches " + text + ", which"
		} else {
			text = reference.Text() + " reaches code where " + text
		}
		related = append(related, relatedNote(node, "The construct that "+reference.Text()+" reaches."))
	} else if chain := v.chain(declaration); chain != "" {
		related = append(related, relatedNote(declarationNameNode(declaration), chain))
	}
	key := strconv.Itoa(at.Pos()) + ":" + m.String() + ":" + text
	if v.reported[key] {
		return
	}
	v.reported[key] = true
	atFile := ast.GetSourceFileOfNode(at)
	if d := newPortDiagnosticAt(optionsFor(v.c, atFile), portSeverity(v.c, atFile, m), atFile, scanner.GetErrorRangeForNode(atFile, at), m, text); d != nil {
		for _, r := range related {
			d.AddRelatedInfo(r)
		}
		v.found = append(v.found, d)
	}
}

// referenceInFile returns the reference in the checked module through which
// its roots reach declaration, a declaration of another module.
func (v *verifiedCode) referenceInFile(declaration *ast.Node) *ast.Node {
	for range len(v.via) + 1 {
		step, ok := v.via[declaration]
		if !ok || step.at == nil {
			return nil
		}
		if ast.GetSourceFileOfNode(step.at) == v.file {
			return step.at
		}
		declaration = step.from
	}
	return nil
}

// chain says which root reaches declaration and through which declarations,
// or "" for a root.
func (v *verifiedCode) chain(declaration *ast.Node) string {
	var names []string
	for range len(v.via) + 1 {
		step, ok := v.via[declaration]
		if !ok || step.from == nil {
			break
		}
		declaration = step.from
		if declaration.Name() != nil {
			names = append(names, declaration.Name().Text())
		}
	}
	if len(names) == 0 {
		return ""
	}
	root := names[len(names)-1]
	if len(names) == 1 {
		return "The root " + root + " reaches this declaration."
	}
	through := names[:len(names)-1]
	for i, j := 0, len(through)-1; i < j; i, j = i+1, j-1 {
		through[i], through[j] = through[j], through[i]
	}
	return "The root " + root + " reaches this declaration through " + strings.Join(through, ", then ") + "."
}

// relatedNote is related information at node.
func relatedNote(node *ast.Node, text string) *ast.Diagnostic {
	file := ast.GetSourceFileOfNode(node)
	return ast.NewExternalDiagnostic(file, scanner.GetErrorRangeForNode(file, node), diagnosticSource, diagnostics.CategoryMessage, 0, text)
}

// nodePlace is node's place as file:line, with the file's base name.
func nodePlace(node *ast.Node) string {
	file := ast.GetSourceFileOfNode(node)
	return tspath.GetBaseFileName(file.FileName().AsString()) + ":" + strconv.Itoa(declarationLine(file, node))
}

// uncapitalized returns text with its first letter in lower case, for a
// construct's name inside a sentence.
func uncapitalized(text string) string {
	if text == "" {
		return text
	}
	return strings.ToLower(text[:1]) + text[1:]
}

// proofShortText is node's source text, cut to one short line.
func proofShortText(node *ast.Node) string {
	text := sourceTextOf(node)
	if line, _, cut := strings.Cut(text, "\n"); cut {
		text = line + " …"
	}
	if runes := []rune(text); len(runes) > 40 {
		text = string(runes[:40]) + "…"
	}
	return text
}

// reachedDeclaration returns the declaration that id names when the lowering
// copies it: a checked, spec or trusted function, a type alias or interface
// of a VibeLang module, or a module-level const statement of one.
func reachedDeclaration(c *checker.Checker, id *ast.Node) *ast.Node {
	symbol := c.GetSymbolAtLocation(id)
	if symbol == nil {
		return nil
	}
	symbol = c.SkipAlias(symbol)
	for _, d := range symbol.Declarations() {
		file := ast.GetSourceFileOfNode(d)
		if file == nil || c.Program().IsSourceFileDefaultLibrary(file.PathKey()) {
			continue
		}
		switch d.Kind {
		case ast.KindFunctionDeclaration:
			if isTrustedFunction(d) {
				if isSingleTrustedSignature(symbol, d) {
					return d
				}
				continue
			}
			if isSpecFunction(d) || checkedFunction(c, d) != nil {
				return d
			}
		case ast.KindTypeAliasDeclaration, ast.KindInterfaceDeclaration:
			if isVibeLangFile(file) && d.Parent != nil && d.Parent.Kind == ast.KindSourceFile {
				return d
			}
		case ast.KindVariableDeclaration:
			if statement := moduleConstStatement(d); statement != nil && isVibeLangFile(file) {
				return statement
			}
		}
	}
	return nil
}

// isSingleTrustedSignature reports whether d, the trusted function symbol
// declares, has one signature and is not async or a generator.
func isSingleTrustedSignature(symbol *ast.Symbol, d *ast.Node) bool {
	return len(symbol.Declarations()) == 1 && d.Name() != nil && d.AsFunctionDeclaration().AsteriskToken == nil && !ast.HasSyntacticModifier(d, ast.ModifierFlagsAsync)
}

// moduleConstStatement returns the variable statement of d when d is a const
// declaration at the top level of a module, and nil otherwise.
func moduleConstStatement(d *ast.Node) *ast.Node {
	if d.Parent == nil || d.Parent.Flags&ast.NodeFlagsConst == 0 || d.Parent.Parent == nil || d.Parent.Parent.Parent == nil || d.Parent.Parent.Parent.Kind != ast.KindSourceFile {
		return nil
	}
	return d.Parent.Parent
}

// isWellFormedRoot reports whether root is a theorem or function that rule
// 4302 accepts. One that is async, effect, a generator or overloaded is no
// plain function, so its body is not verified code.
func isWellFormedRoot(c *checker.Checker, root *ast.Node) bool {
	return !isMarkedEffect(root) && !ast.HasSyntacticModifier(root, ast.ModifierFlagsAsync) && root.AsFunctionDeclaration().AsteriskToken == nil && !isOverloaded(c, root)
}

// isReservedBy reports whether id is the name by in a proof context, where
// it is reserved (rule 4307) and names nothing.
func isReservedBy(id *ast.Node) bool {
	if id.Text() != "by" {
		return false
	}
	for n := id.Parent; n != nil; n = n.Parent {
		if isProofBlock(n) || isTheorem(n) {
			return true
		}
	}
	return false
}

// vibeDeclarationWord returns the keyword of the VibeLang declaration that
// node, a declaration the parser wrote, stands for: schema, data, error or
// service, the word before its name. It returns "" for TypeScript's own
// declarations.
func vibeDeclarationWord(node *ast.Node) string {
	name := declarationNameNode(node)
	file := ast.GetSourceFileOfNode(name)
	if file == nil || name == node {
		return ""
	}
	before := strings.TrimRight(file.Text()[:scanner.SkipTrivia(file.Text(), name.Pos())], " \t")
	for _, word := range []string{"schema", "data", "error", "service"} {
		if rest, ok := strings.CutSuffix(before, word); ok && (rest == "" || strings.ContainsAny(rest[len(rest)-1:], " \t\n;}")) {
			return word
		}
	}
	return ""
}

// declarationNameNode returns the name of declaration, or of the first
// variable of a variable statement, or the declaration itself.
func declarationNameNode(declaration *ast.Node) *ast.Node {
	if declaration.Kind == ast.KindVariableStatement {
		if list := declaration.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes; len(list) > 0 && ast.IsIdentifier(list[0].Name()) {
			return list[0].Name()
		}
		return declaration
	}
	if declaration.Name() != nil {
		return declaration.Name()
	}
	return declaration
}

// isProofStatementName reports whether id is the name of a proof statement,
// such as assert in assert(Q): syntax, whatever binding of that name is in
// scope.
func isProofStatementName(id *ast.Node) bool {
	return id.Parent != nil && ast.IsCallExpression(id.Parent) && id.Parent.Flags&ast.NodeFlagsVibeLangProof != 0 && id.Parent.Expression() == id
}
