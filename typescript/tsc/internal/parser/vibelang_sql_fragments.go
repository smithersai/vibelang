package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80: the parts of a `schema database` runner that keep a dynamic query
// safe. `Db.sql.in(values)` marks a list, and the runner hands a marked
// parameter to the client's own `in(values)` helper, which binds every
// element. No parameter ever becomes SQL text.

// vibeSqlInListProperty marks the value `Db.sql.in(values)` returns. The
// checker reads the same name (vibelang/sql_subquery.go).
const vibeSqlInListProperty = "__vibeSqlIn"

func (p *Parser) sqlIdent(anchor core.TextRange, name string) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewIdentifier(name), anchor)
}

func (p *Parser) sqlAccess(anchor core.TextRange, target *ast.Node, name string) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(target, nil, p.sqlIdent(anchor, name), ast.NodeFlagsNone), anchor)
}

func (p *Parser) sqlArrow(anchor core.TextRange, typeParams *ast.NodeList, params []*ast.Node, body *ast.Node) *ast.Node {
	arrow := p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor)
	return p.vibelangSynthesized(p.factory.NewArrowFunction(nil, typeParams, p.newNodeList(anchor, params), nil, nil, arrow, body), anchor)
}

// buildSqlTagTypeParameters writes `<_DB = unknown>`, so `sql<AppDb>` names
// the database a detached tag checks its template against. The checker reads
// the argument at the call; the leading underscore tells the editor that an
// unreferenced type parameter is meant.
func (p *Parser) buildSqlTagTypeParameters(anchor core.TextRange) *ast.NodeList {
	unknown := p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindUnknownKeyword), anchor)
	param := p.vibelangSynthesized(p.factory.NewTypeParameterDeclaration(nil, p.sqlIdent(anchor, "_DB"), nil, nil, unknown), anchor)
	return p.newNodeList(anchor, []*ast.Node{param})
}

// buildSqlInFn writes `<T>(values: ReadonlyArray<T>) => ({ __vibeSqlIn: values })`.
func (p *Parser) buildSqlInFn(anchor core.TextRange) *ast.Node {
	typeParam := p.vibelangSynthesized(p.factory.NewTypeParameterDeclaration(nil, p.sqlIdent(anchor, "T"), nil, nil, nil), anchor)
	elem := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.sqlIdent(anchor, "T"), nil), anchor)
	list := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.sqlIdent(anchor, "ReadonlyArray"), p.newNodeList(anchor, []*ast.Node{elem})), anchor)
	values := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, nil, p.sqlIdent(anchor, "values"), nil, list, nil), anchor)
	marked := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, []*ast.Node{
		p.sqlProp(anchor, vibeSqlInListProperty, p.sqlIdent(anchor, "values")),
	}), false), anchor)
	body := p.vibelangSynthesized(p.factory.NewParenthesizedExpression(marked), anchor)
	return p.sqlArrow(anchor, p.newNodeList(anchor, []*ast.Node{typeParam}), []*ast.Node{values}, body)
}

// buildSqlBoundParams writes the parameters the client binds:
//
//	params.map((param: any) => param != null && param.__vibeSqlIn !== undefined ? client.in(param.__vibeSqlIn) : param)
func (p *Parser) buildSqlBoundParams(anchor core.TextRange) *ast.Node {
	anyType := p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindAnyKeyword), anchor)
	param := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, nil, p.sqlIdent(anchor, "param"), nil, anyType, nil), anchor)
	token := func(kind ast.Kind) *ast.Node { return p.vibelangSynthesized(p.factory.NewToken(kind), anchor) }
	binary := func(left *ast.Node, op ast.Kind, right *ast.Node) *ast.Node {
		return p.vibelangSynthesized(p.factory.NewBinaryExpression(nil, left, nil, token(op), right), anchor)
	}
	present := binary(p.sqlIdent(anchor, "param"), ast.KindExclamationEqualsToken, token(ast.KindNullKeyword))
	isList := binary(p.sqlAccess(anchor, p.sqlIdent(anchor, "param"), vibeSqlInListProperty), ast.KindExclamationEqualsEqualsToken, p.sqlIdent(anchor, "undefined"))
	bound := p.vibelangSynthesized(p.factory.NewCallExpression(
		p.sqlAccess(anchor, p.sqlIdent(anchor, "client"), "in"), nil, nil,
		p.newNodeList(anchor, []*ast.Node{p.sqlAccess(anchor, p.sqlIdent(anchor, "param"), vibeSqlInListProperty)}), ast.NodeFlagsNone), anchor)
	choice := p.vibelangSynthesized(p.factory.NewConditionalExpression(
		binary(present, ast.KindAmpersandAmpersandToken, isList), token(ast.KindQuestionToken), bound, token(ast.KindColonToken), p.sqlIdent(anchor, "param")), anchor)
	mapper := p.sqlArrow(anchor, nil, []*ast.Node{param}, choice)
	return p.vibelangSynthesized(p.factory.NewCallExpression(
		p.sqlAccess(anchor, p.sqlIdent(anchor, "params"), "map"), nil, nil,
		p.newNodeList(anchor, []*ast.Node{mapper}), ast.NodeFlagsNone), anchor)
}
