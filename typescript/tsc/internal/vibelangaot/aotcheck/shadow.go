package aotcheck

import (
	"fmt"
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// CodeShadowedIntrinsic marks a user declaration whose name the AOT backends
// lower as an Effect prelude intrinsic. The backends match intrinsics by
// name, so a call to the user's function would compile to the intrinsic.
const CodeShadowedIntrinsic = "AOT004"

// loweredIntrinsics are the prelude names the AOT backends lower by name,
// bare or, for Effect, as the namespace of Effect.<name>.
var loweredIntrinsics = map[string]bool{
	"Effect": true, "succeed": true, "fail": true, "sync": true, "sleep": true,
	"promise": true, "tryPromise": true, "scoped": true, "acquireRelease": true,
	"ensuring": true, "onExit": true, "all": true, "timeout": true, "fork": true,
	"join": true, "provide": true, "interruptible": true, "uninterruptible": true,
	"runSync": true, "runPromise": true, "restore": true, "race": true, "any": true,
	"retry": true, "exit": true, "log": true, "runSyncExit": true, "runPromiseExit": true,
	"TaggedError": true,
}

// LoweredIntrinsicNames returns, sorted, every name a declaration may not
// take when the program calls it.
func LoweredIntrinsicNames() []string {
	names := make([]string, 0, len(loweredIntrinsics))
	for name := range loweredIntrinsics {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// CheckShadowedIntrinsics reports every declaration in prog's sources that
// binds a name the backends lower as an intrinsic, when the program calls
// that name. A binding that is never called cannot be mistaken for one.
func CheckShadowedIntrinsics(prog *vibelangaot.Program) []Diagnostic {
	var out []Diagnostic
	called := calledIntrinsicNames(prog)
	for _, file := range prog.SourceFiles {
		var walk func(n *ast.Node) bool
		walk = func(n *ast.Node) bool {
			if n.Flags&ast.NodeFlagsReparsed != 0 {
				return false
			}
			if name := declaredName(n); name != nil && called[name.Text()] && !importsIntrinsic(n, name.Text()) {
				out = append(out, shadowDiagnostic(file, name))
			}
			return n.ForEachChild(walk)
		}
		file.AsNode().ForEachChild(walk)
	}
	return out
}

// calledIntrinsicNames returns the lowered intrinsic names that prog calls,
// bare as name(..) or, for Effect, as Effect.<member>(..).
func calledIntrinsicNames(prog *vibelangaot.Program) map[string]bool {
	called := map[string]bool{}
	var walk func(n *ast.Node) bool
	walk = func(n *ast.Node) bool {
		if ast.IsCallExpression(n) {
			callee := ast.SkipParentheses(n.Expression())
			if ast.IsPropertyAccessExpression(callee) {
				callee = ast.SkipParentheses(callee.Expression())
				if callee.Kind != ast.KindIdentifier || callee.Text() != "Effect" {
					return n.ForEachChild(walk)
				}
			}
			if callee.Kind == ast.KindIdentifier && callee.Flags&ast.NodeFlagsReparsed == 0 && loweredIntrinsics[callee.Text()] {
				called[callee.Text()] = true
			}
		}
		return n.ForEachChild(walk)
	}
	for _, file := range prog.SourceFiles {
		file.AsNode().ForEachChild(walk)
	}
	return called
}

// declaredName returns the identifier n binds, or nil when n declares none.
func declaredName(n *ast.Node) *ast.Node {
	switch n.Kind {
	case ast.KindFunctionDeclaration, ast.KindVariableDeclaration, ast.KindParameter,
		ast.KindClassDeclaration, ast.KindBindingElement, ast.KindImportSpecifier,
		ast.KindImportClause, ast.KindNamespaceImport, ast.KindImportEqualsDeclaration,
		ast.KindEnumDeclaration, ast.KindModuleDeclaration, ast.KindFunctionExpression:
		if name := n.Name(); name != nil && name.Kind == ast.KindIdentifier {
			return name
		}
	}
	return nil
}

// shadowDiagnostic reports the declaration name in file.
func shadowDiagnostic(file *ast.SourceFile, name *ast.Node) Diagnostic {
	text := file.Text()
	line, col := lineColumn(text, skipTrivia(text, name.Pos()))
	return Diagnostic{
		Code: CodeShadowedIntrinsic, File: string(file.FileName()), Line: line, Column: col,
		Message: fmt.Sprintf("vibelang aot lowers %s as the Effect prelude intrinsic and cannot compile a declaration that shadows it; rename it or compile this program with vibelang", name.Text()),
		Snippet: lineText(text, line),
	}
}

// importsIntrinsic reports whether n imports the intrinsic local itself,
// under its own name, rather than shadowing it: the Effect namespace from
// effect, the effect/Effect module as Effect, or a member of effect/Effect.
// An alias such as `increment as succeed` binds a different function.
func importsIntrinsic(n *ast.Node, local string) bool {
	var decl *ast.Node
	for p := n; p != nil && decl == nil; p = p.Parent {
		if p.Kind == ast.KindImportDeclaration {
			decl = p
		}
	}
	if decl == nil {
		return false
	}
	spec := vibelangaot.ModuleSpecifierOf(decl)
	switch n.Kind {
	case ast.KindImportSpecifier:
		imported := local
		if prop := n.PropertyName(); prop != nil {
			imported = prop.Text()
		}
		if imported != local {
			return false
		}
		return local == "Effect" && spec == "effect" || local != "Effect" && spec == "effect/Effect"
	case ast.KindNamespaceImport:
		return local == "Effect" && spec == "effect/Effect"
	}
	return false
}
