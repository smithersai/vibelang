package vibelangaot

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
)

// detectColdEscapes records every effect value that leaves `try` position
// (Effect coldness preservation) and every foreign Effect 4 call site.
func (p *Program) detectColdEscapes() {
	foreign := p.foreignEffectNames()
	for _, f := range p.SourceFiles {
		var walk func(n *ast.Node)
		walk = func(n *ast.Node) {
			p.classifyEffectValue(n, foreign)
			n.ForEachChild(func(ch *ast.Node) bool { walk(ch); return false })
		}
		for _, stmt := range f.Statements.Nodes {
			walk(stmt)
		}
	}
}

func (p *Program) classifyEffectValue(n *ast.Node, foreign map[string]bool) {
	switch {
	case IsEffectBlock(n):
		if reason := escapeReason(n); reason != "" {
			p.ColdEscapes = append(p.ColdEscapes, ColdEscapeSite{FnName: "effect", Node: n, Reason: reason})
		}
	case ast.IsCallExpression(n):
		callee := ast.SkipParentheses(n.Expression())
		q := QualifiedCallee(callee)
		root, _, _ := strings.Cut(q, ".")
		if strings.HasPrefix(q, "Effect.") || foreign[root] {
			p.UsesEffectBridge = true
			p.ColdEscapes = append(p.ColdEscapes, ColdEscapeSite{FnName: q, Node: n, Reason: "foreign Effect 4 call `" + q + "` runs through EffectBridge"})
			return
		}
		ef := p.EffectFnByName[q]
		if callee.Kind != ast.KindIdentifier || ef == nil {
			return
		}
		if reason := escapeReason(n); reason != "" {
			ef.EscapesAsValue = true
			p.ColdEscapes = append(p.ColdEscapes, ColdEscapeSite{FnName: q, Node: n, Reason: reason})
		}
	}
}

// escapeReason returns "" when the effect value n runs immediately (under
// `try`, a catch, or an Effect combinator), else why it stays cold.
func escapeReason(n *ast.Node) string {
	if n.Flags&ast.NodeFlagsVibeLangTry != 0 {
		return ""
	}
	child, parent := n, n.Parent
	for parent != nil && parent.Kind == ast.KindParenthesizedExpression {
		child, parent = parent, parent.Parent
	}
	if parent == nil {
		return "used as a value without try"
	}
	switch parent.Kind {
	case ast.KindCallExpression:
		if parent.Expression() == child {
			return ""
		}
		if isEffectConsumer(parent) {
			return ""
		}
		return "passed as argument to `" + QualifiedCallee(parent.Expression()) + "` without try"
	case ast.KindArrayLiteralExpression:
		if parent.Parent != nil && isEffectConsumer(parent.Parent) {
			return ""
		}
		return "stored in an array literal without try"
	case ast.KindArrowFunction:
		if parent.Body() == child && parent.Parent != nil && isEffectConsumer(parent.Parent) {
			return ""
		}
		return "returned from a closure without try"
	case ast.KindVariableDeclaration:
		return "stored in variable `" + SourceSlice(ast.GetSourceFileOfNode(parent), parent.Name()) + "` without try"
	case ast.KindReturnStatement:
		return "returned as a cold effect value"
	case ast.KindPropertyAssignment, ast.KindObjectLiteralExpression:
		return "stored in an object literal without try"
	case ast.KindExpressionStatement:
		return "discarded without try"
	}
	return "used as a value without try"
}

// isEffectConsumer reports whether call runs its effect arguments: a compiler
// intrinsic ($try, $tryAll, $catchExpression, ...), an Effect prelude
// combinator, or a Layer constructor.
func isEffectConsumer(call *ast.Node) bool {
	if !ast.IsCallExpression(call) {
		return false
	}
	callee := ast.SkipParentheses(call.Expression())
	if callee.Kind == ast.KindIdentifier && callee.Flags&ast.NodeFlagsReparsed != 0 {
		return true
	}
	q := QualifiedCallee(callee)
	return isEffectBuiltinName(q) || strings.HasPrefix(q, "Layer.") ||
		q == "uninterruptible" || q == "interruptible" || q == "restore"
}

// foreignEffectNames lists local names bound to Effect 4 values: imports
// from the effect package family and `.ts` functions returning Effect.
func (p *Program) foreignEffectNames() map[string]bool {
	names := map[string]bool{}
	for _, f := range p.SourceFiles {
		isTS := strings.HasSuffix(string(f.FileName()), ".ts")
		for _, stmt := range f.Statements.Nodes {
			if stmt.Kind == ast.KindImportDeclaration && IsEffectSpecifier(moduleSpecifierOf(stmt)) {
				p.UsesEffectBridge = addImportNames(stmt, names) || p.UsesEffectBridge
			}
			if isTS && stmt.Kind == ast.KindFunctionDeclaration && stmt.Name() != nil &&
				strings.HasPrefix(CleanTypeText(f, stmt.Type()), "Effect") {
				names[stmt.Name().Text()] = true
			}
		}
	}
	return names
}

func addImportNames(stmt *ast.Node, names map[string]bool) bool {
	clause := stmt.ImportClause()
	if clause == nil || clause.IsTypeOnly() {
		return clause == nil // side-effect import
	}
	runtime := clause.Name() != nil
	if runtime {
		names[clause.Name().Text()] = true
	}
	if bindings := clause.AsImportClause().NamedBindings; bindings != nil {
		if bindings.Kind == ast.KindNamespaceImport {
			names[bindings.Name().Text()] = true
			return true
		}
		elements := bindings.AsNamedImports().Elements.Nodes
		runtime = runtime || len(elements) == 0
		for _, el := range elements {
			if !el.IsTypeOnly() {
				names[el.Name().Text()], runtime = true, true
			}
		}
	}
	return runtime
}
