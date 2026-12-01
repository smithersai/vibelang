package vibelang

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// Names in a lowering file (VIP-43, Appendix F "The lowering file"). Each
// reference prints the lowering-file name of the declaration it resolves to:
// an import alias, a namespace qualifier and a default import name the copied
// declaration directly. When two copied declarations from different modules
// share a name, each one not from the lowered module is renamed to the first
// of name_mN, name_mN_2, name_mN_3, … that no identifier in the file spells,
// where N is the 1-based position of its module among the copied modules
// other than the lowered one, in path order.

// assignNames gives each declaration the lowering of file copies its name in
// the lowering file.
func (l *proofLowering) assignNames(file *ast.SourceFile) {
	l.names = map[*ast.Symbol]string{}
	owners := map[string][]*ast.SourceFile{}
	taken := map[string]bool{}
	var modules []*ast.SourceFile
	var copied []*ast.Symbol
	for _, node := range l.order {
		for name := range spelledNames(node) {
			taken[name] = true
		}
		from := ast.GetSourceFileOfNode(node)
		if from != file && !slices.Contains(modules, from) {
			modules = append(modules, from)
		}
		for _, symbol := range l.copiedSymbols(node) {
			name := copiedName(symbol)
			l.names[symbol] = name
			copied = append(copied, symbol)
			if !slices.Contains(owners[name], from) {
				owners[name] = append(owners[name], from)
			}
		}
	}
	slices.SortFunc(modules, func(a, b *ast.SourceFile) int {
		return strings.Compare(relativeProofPath(a, l.configDirectory), relativeProofPath(b, l.configDirectory))
	})
	for _, symbol := range copied {
		from := ast.GetSourceFileOfNode(symbol.Declarations()[0])
		if from == file || len(owners[copiedName(symbol)]) < 2 {
			continue
		}
		base := copiedName(symbol) + "_m" + strconv.Itoa(slices.Index(modules, from)+1)
		name := base
		for i := 2; taken[name]; i++ {
			name = base + "_" + strconv.Itoa(i)
		}
		taken[name] = true
		l.names[symbol] = name
	}
}

// copiedName is the name symbol's declaration writes: a default export's
// symbol is named default, and its function has its own name.
func copiedName(symbol *ast.Symbol) string {
	if name := symbol.Declarations()[0].Name(); name != nil && ast.IsIdentifier(name) {
		return name.Text()
	}
	return symbol.Name()
}

// isNamespaceMemberName reports whether id is f in M.f, where M is a
// namespace import: a reference to the module's f.
func isNamespaceMemberName(c *checker.Checker, id *ast.Node) bool {
	parent := id.Parent
	if parent == nil || !ast.IsPropertyAccessExpression(parent) || parent.Name() != id || !ast.IsIdentifier(parent.Expression()) {
		return false
	}
	space := c.GetSymbolAtLocation(parent.Expression())
	return space != nil && space.Flags()&ast.SymbolFlagsAlias != 0 && c.SkipAlias(space).Flags()&ast.SymbolFlagsValueModule != 0
}

// copiedSymbols returns the symbols that node, a copied declaration,
// declares: its own, or those of a const statement's variables.
func (l *proofLowering) copiedSymbols(node *ast.Node) []*ast.Symbol {
	var symbols []*ast.Symbol
	add := func(declaration *ast.Node) {
		if symbol := l.c.GetSymbolOfDeclaration(declaration); symbol != nil && len(symbol.Declarations()) > 0 {
			symbols = append(symbols, symbol)
		}
	}
	if node.Kind == ast.KindVariableStatement {
		for _, declaration := range node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
			if ast.IsIdentifier(declaration.Name()) {
				add(declaration)
			}
		}
		return symbols
	}
	if node.Name() != nil {
		add(node)
	}
	return symbols
}

// lowerName returns the lowering-file name of the copied declaration that
// id, an identifier of the source, names or declares.
func (l *proofLowering) lowerName(id *ast.Node) (string, bool) {
	if id.Parent == nil || len(l.names) == 0 {
		return "", false // an identifier the lowering wrote
	}
	symbol := l.c.GetSymbolAtLocation(id)
	if id.Parent.Kind == ast.KindShorthandPropertyAssignment {
		symbol = l.c.GetShorthandAssignmentValueSymbol(id.Parent)
	}
	if symbol == nil {
		return "", false
	}
	if symbol.Flags()&ast.SymbolFlagsAlias != 0 {
		symbol = l.c.SkipAlias(symbol)
	}
	name, ok := l.names[symbol]
	return name, ok
}

// namespaceMember returns the lowering-file name of node when it is M.f or
// M.T, a copied declaration reached through a namespace import M.
func (l *proofLowering) namespaceMember(node *ast.Node) (string, bool) {
	var qualifier, member *ast.Node
	switch node.Kind {
	case ast.KindPropertyAccessExpression:
		qualifier, member = node.Expression(), node.Name()
	case ast.KindQualifiedName:
		qualifier, member = node.AsQualifiedName().Left, node.AsQualifiedName().Right
	default:
		return "", false
	}
	if !ast.IsIdentifier(qualifier) || !ast.IsIdentifier(member) || qualifier.Parent == nil {
		return "", false
	}
	space := l.c.GetSymbolAtLocation(qualifier)
	if space == nil || space.Flags()&ast.SymbolFlagsAlias == 0 || l.c.SkipAlias(space).Flags()&(ast.SymbolFlagsValueModule|ast.SymbolFlagsNamespaceModule) == 0 {
		return "", false
	}
	return l.lowerName(member)
}

// rename returns node, a declaration the lowering prints, with each
// reference and declaration name replaced by its lowering-file name.
func (l *proofLowering) rename(ec *printer.EmitContext, node *ast.Node) *ast.Node {
	f := ec.Factory
	var visitor *ast.NodeVisitor
	visitor = ec.NewNodeVisitor(func(n *ast.Node) *ast.Node {
		switch n.Kind {
		case ast.KindIdentifier:
			if name, ok := l.lowerName(n); ok && name != n.Text() && isReferenceOrDeclarationName(n) {
				return f.NewIdentifier(name)
			}
			return n
		case ast.KindPropertyAccessExpression, ast.KindQualifiedName:
			if name, ok := l.namespaceMember(n); ok {
				return f.NewIdentifier(name)
			}
		case ast.KindShorthandPropertyAssignment:
			if name, ok := l.lowerName(n.Name()); ok && name != n.Name().Text() {
				return f.NewPropertyAssignment(nil /*modifiers*/, n.Name(), nil /*postfixToken*/, nil /*typeNode*/, f.NewIdentifier(name))
			}
			return n
		}
		return visitor.VisitEachChild(n)
	})
	return visitor.VisitNode(node)
}

// isReferenceOrDeclarationName reports whether id names a binding or
// declares one, and is not a property name.
func isReferenceOrDeclarationName(id *ast.Node) bool {
	parent := id.Parent
	switch {
	case parent == nil:
		return false
	case (ast.IsPropertyAccessExpression(parent) || parent.Kind == ast.KindQualifiedName) && parent.Name() == id:
		return false
	case (ast.IsPropertyAssignment(parent) || ast.IsMethodDeclaration(parent) || ast.IsPropertyDeclaration(parent) || ast.IsPropertySignatureDeclaration(parent) || parent.Kind == ast.KindMethodSignature) && parent.Name() == id:
		return false
	}
	return true
}
