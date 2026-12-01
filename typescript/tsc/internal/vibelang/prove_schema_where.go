package vibelang

import (
	"strconv"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// VIP-77 §4: a refined `schema` in a theorem or a spec function is its base
// type plus hypotheses. The lowering file prints the schema's type alias as
// the base type, and each parameter of that type contributes its `where`
// ranges and expression predicates as //@ requires lines. A regex and a
// predicate with a block body add no line: leaving a hypothesis out only
// makes the proof obligation stronger.

// refinedSchemaOf returns the VIP-77 `.pipe(...)` initializer that typeNode
// names and the keyword of its base type, or nil when typeNode is not a
// reference to a refined schema over `number`, `int` or `string`.
func (l *proofLowering) refinedSchemaOf(typeNode *ast.Node) (*ast.Node, ast.Kind) {
	if typeNode == nil || typeNode.Kind != ast.KindTypeReference {
		return nil, ast.KindUnknown
	}
	symbol := l.c.GetSymbolAtLocation(typeNode.AsTypeReferenceNode().TypeName)
	if symbol == nil {
		return nil, ast.KindUnknown
	}
	return refinedSchemaOfSymbol(l.c.SkipAlias(symbol))
}

func refinedSchemaOfSymbol(symbol *ast.Symbol) (*ast.Node, ast.Kind) {
	for _, d := range symbol.Declarations() {
		if !parser.IsSchemaAliasDeclaration(d) || !parser.IsSchemaRefinedPipe(d.Initializer()) {
			continue
		}
		base := d.Initializer().Expression().Expression()
		if base.Kind != ast.KindPropertyAccessExpression || base.Flags&ast.NodeFlagsReparsed == 0 {
			continue
		}
		switch base.Name().Text() {
		case "Number", "Int":
			return d.Initializer(), ast.KindNumberKeyword
		case "String":
			return d.Initializer(), ast.KindStringKeyword
		}
	}
	return nil, ast.KindUnknown
}

// refinedSchemaAlias prints alias, the type of a refined schema, as its base
// type, and reports whether alias is one.
func (l *proofLowering) refinedSchemaAlias(ec *printer.EmitContext, alias *ast.Node) (string, bool) {
	symbol := l.c.GetSymbolOfDeclaration(alias)
	if symbol == nil || alias.Flags&ast.NodeFlagsReparsed == 0 {
		return "", false
	}
	pipe, base := refinedSchemaOfSymbol(symbol)
	if pipe == nil {
		return "", false
	}
	f := ec.Factory
	decl := alias.AsTypeAliasDeclaration()
	copied := f.NewTypeAliasDeclaration(exportModifier(f), decl.Name(), nil /*typeParameters*/, f.NewKeywordTypeNode(base))
	return printProofNode(ec, copied, ast.GetSourceFileOfNode(alias)) + "\n", true
}

// schemaRequires returns the //@ requires lines of fn's parameters whose type
// is a refined schema, in parameter order.
func (l *proofLowering) schemaRequires(fn *ast.Node, env *formulaEnv) []string {
	var lines []string
	for _, parameter := range fn.Parameters() {
		name := parameter.Name()
		pipe, _ := l.refinedSchemaOf(parameter.Type())
		if pipe == nil || name == nil || !ast.IsIdentifier(name) {
			continue
		}
		for _, pipeArg := range pipe.Arguments() {
			if pipeArg.Expression().Name().Text() != "check" {
				continue
			}
			for _, check := range pipeArg.Arguments() {
				for _, hypothesis := range l.schemaCheckHypotheses(check, name.Text(), env) {
					lines = append(lines, "//@ requires "+hypothesis)
				}
			}
		}
	}
	return lines
}

// schemaCheckHypotheses returns what check, one `Schema.isBetween(...)` or
// `Schema.makeFilter(...)` of a refined schema, says of the value named name.
func (l *proofLowering) schemaCheckHypotheses(check *ast.Node, name string, env *formulaEnv) []string {
	if check.Kind != ast.KindCallExpression || check.Expression().Kind != ast.KindPropertyAccessExpression || len(check.Arguments()) == 0 {
		return nil
	}
	argument := check.Arguments()[0]
	switch check.Expression().Name().Text() {
	case "isBetween":
		minimum, maximum, exclusive, ok := extractBetweenBounds(argument)
		if !ok {
			return nil
		}
		upper := " <= "
		if exclusive {
			upper = " < "
		}
		format := func(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }
		return []string{"(" + format(minimum) + " <= " + name + ")", "(" + name + upper + format(maximum) + ")"}
	case "makeFilter":
		if argument.Kind != ast.KindArrowFunction || len(argument.Parameters()) != 1 || argument.Body() == nil || argument.Body().Kind == ast.KindBlock {
			return nil
		}
		inner := env.with(l.c.GetSymbolOfDeclaration(argument.Parameters()[0]), name)
		nodes := conjunctsOf(argument.Body())
		formulas := make([]string, 0, len(nodes))
		for _, conjunct := range nodes {
			formulas = append(formulas, l.formula(conjunct, inner))
		}
		return formulas
	}
	return nil
}
