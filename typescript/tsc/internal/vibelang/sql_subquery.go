package vibelang

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80: `IN` lists, the `sql.in(values)` combinator, subqueries, and the
// select aliases that ORDER BY and GROUP BY may name.

// sqlInListProperty is the property that marks the value `sql.in(values)`
// returns. The runner replaces such a parameter with the client's own
// `in(values)` helper, which binds every element.
const sqlInListProperty = "__vibeSqlIn"

func (p *sqlParser) parseInExpr(left *sqlExpr, neg bool, _ int) *sqlExpr {
	op := p.next() // IN
	if hole := p.cur(); hole.kind == sqlTokHole {
		p.next()
		arg := &sqlExpr{kind: sqlExprHole, holeIndex: hole.holeIndex, loc: hole.loc}
		return &sqlExpr{kind: sqlExprIn, opLoc: op.loc, left: left, args: []*sqlExpr{arg}, negated: neg, inList: true, loc: core.NewTextRange(left.loc.Pos(), hole.loc.End())}
	}
	open := p.cur()
	if !p.matchPunct("(") {
		p.addDiag(8001, p.cur().loc, "expected `(` after IN")
		return left
	}
	var args []*sqlExpr
	if p.isKW("SELECT") {
		args = append(args, p.parseSubqueryExpr(open))
		return &sqlExpr{kind: sqlExprIn, opLoc: op.loc, left: left, args: args, negated: neg, loc: core.NewTextRange(left.loc.Pos(), p.peek(-1).loc.End())}
	}
	for p.cur().kind != sqlTokEOF && !(p.cur().kind == sqlTokPunct && p.cur().text == ")") {
		e := p.parseExpr()
		if e == nil {
			break
		}
		args = append(args, e)
		if !p.matchPunct(",") {
			break
		}
	}
	if !p.matchPunct(")") {
		p.addDiag(8001, p.cur().loc, "expected `)` after IN list")
	}
	return &sqlExpr{kind: sqlExprIn, opLoc: op.loc, left: left, args: args, negated: neg, loc: core.NewTextRange(left.loc.Pos(), p.peek(-1).loc.End())}
}

// parseSubqueryExpr parses `SELECT ... )` after the opening parenthesis open.
func (p *sqlParser) parseSubqueryExpr(open sqlToken) *sqlExpr {
	sel := p.parseSelect()
	if !p.matchPunct(")") {
		p.addDiag(8001, p.cur().loc, "expected `)` to close SQL subquery")
	}
	return &sqlExpr{kind: sqlExprSubquery, subquery: sel, loc: core.NewTextRange(open.loc.Pos(), p.peek(-1).loc.End())}
}

func (a *sqlAnalyzer) inferInExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	lt := a.inferExpr(scope, expr.left, nil)
	operands := []*checker.Type{lt}
	for _, arg := range expr.args {
		switch {
		case expr.inList:
			a.checkInListHole(arg, lt)
		case arg.kind == sqlExprSubquery:
			// `x IN (SELECT c ...)` is NULL when x is not among the rows and
			// one of them is NULL, so c's own nullability is an operand's.
			// An empty subquery contributes no value, and no NULL.
			column := a.subqueryColumn(scope, arg)
			a.checkSubqueryColumn(lt, column, arg.loc)
			operands = append(operands, column)
		default:
			operands = append(operands, a.inferExpr(scope, arg, lt))
		}
	}
	return a.nullPropagating(a.checker.GetBooleanType(), operands...)
}

// checkInListHole checks the parameter of `x IN ${...}`: it must be a
// `sql.in(values)` list (EK8005), whose elements fit x (EK8006).
func (a *sqlAnalyzer) checkInListHole(arg *sqlExpr, left *checker.Type) {
	if arg.holeIndex < 0 || arg.holeIndex >= len(a.holeTypes) || a.holeTypes[arg.holeIndex] == nil {
		return
	}
	loc := arg.loc
	if arg.holeIndex < len(a.holeLocs) {
		loc = a.holeLocs[arg.holeIndex]
	}
	list := a.checker.GetTypeOfPropertyOfType(a.holeTypes[arg.holeIndex], sqlInListProperty)
	if list == nil {
		a.addDiag(8005, loc, "IN list (write `IN ${Db.sql.in(values)}`)")
		return
	}
	if !a.checker.IsArrayLikeType(list) {
		a.addDiagMessage(sqlInListNotArray, loc, a.checker.TypeToString(list))
		return
	}
	elem := a.checker.GetIndexTypeOfType(list, a.checker.GetNumberType())
	if elem == nil || left == nil || left.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 {
		return
	}
	if !a.checker.IsTypeAssignableTo(elem, left) {
		a.addDiag(8006, loc, a.checker.TypeToString(elem), a.checker.TypeToString(left))
	}
}

// inferSubqueryExpr analyzes a subquery with the enclosing scope in reach
// and gives the type of its single column, which may be absent (null).
func (a *sqlAnalyzer) inferSubqueryExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	column := a.subqueryColumn(scope, expr)
	if column.Flags()&checker.TypeFlagsUnknown != 0 {
		return column
	}
	return a.widenNullable(column)
}

// subqueryColumn analyzes a subquery used as a value and gives the type of
// the one column it selects, as its rows hold it: unknown when the subquery
// does not select exactly one column of a known type.
func (a *sqlAnalyzer) subqueryColumn(scope *sqlScope, expr *sqlExpr) *checker.Type {
	saved := a.outer
	a.outer = scope
	a.valueSubqueries++
	cols := a.analyzeSelect(expr.subquery)
	a.valueSubqueries--
	a.outer = saved
	if len(cols) > 1 {
		a.addDiag(8001, expr.loc, "a SQL subquery used as a value must select exactly one column")
	}
	if len(cols) != 1 || cols[0].typ == nil {
		return a.checker.GetUnknownType()
	}
	return cols[0].typ
}

// checkColumnHasName reports a result column without `AS` that is not a
// plain column (EK8004). SQLite and MySQL answer `COUNT(*)` under the key
// `COUNT(*)` and PostgreSQL under `count`, so no one name is the row's
// property. A subquery used as a value is exempt: nothing reads its column
// by name.
func (a *sqlAnalyzer) checkColumnHasName(p sqlProj) {
	if a.valueSubqueries != 0 || p.expr == nil || p.expr.kind == sqlExprIdent || p.expr.kind == sqlExprQualIdent {
		return
	}
	a.addDiagMessage(sqlUnnamedColumn, p.loc)
}

func sqlSelectAliases(projs []sqlProj) map[string]bool {
	var aliases map[string]bool
	for _, p := range projs {
		if p.alias == "" {
			continue
		}
		if aliases == nil {
			aliases = make(map[string]bool)
		}
		aliases[strings.ToLower(p.alias)] = true
	}
	return aliases
}

// namesSelectAlias reports whether expr is a bare name of one of the select
// list's aliases, as `ORDER BY total` names `COUNT(*) AS total`.
func (s *sqlScope) namesSelectAlias(expr *sqlExpr) bool {
	return expr != nil && expr.kind == sqlExprIdent && s.aliases[strings.ToLower(expr.text)]
}
