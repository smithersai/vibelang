package vibelang

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80 SQL static analyzer: table/CTE resolution, column resolution, JOIN
// nullability propagation, parameter type checking, INSERT arity/type checking,
// dialect feature validation, and exact projected row-type inference.

type sqlColSchema struct {
	vibeName string
	sqlName  string
	typ      *checker.Type
	optional bool
	nullable bool
}

type sqlTableSchema struct {
	name    string
	columns []sqlColSchema
}

type sqlDbSchema struct {
	dialect string
	naming  string
	tables  map[string]*sqlTableSchema
}

type sqlBoundTable struct {
	alias    string
	table    *sqlTableSchema
	nullable bool
}

type sqlScope struct {
	tables       []sqlBoundTable
	missingTable bool
	// parent is the enclosing query's scope: a subquery may name its columns.
	parent *sqlScope
	// aliases holds the select list's `AS` names, which ORDER BY and GROUP BY may use.
	aliases map[string]bool
}

type sqlProjectedCol struct {
	name string
	typ  *checker.Type
	// loc is where the column is selected, a `*` for the columns it expands to.
	loc core.TextRange
}

type sqlAnalysisResult struct {
	diags       []sqlDiag
	projections []sqlProjectedCol
	hasRows     bool
}

type sqlAnalyzer struct {
	checker   *checker.Checker
	db        *sqlDbSchema
	holeTypes []*checker.Type
	holeLocs  []core.TextRange
	ctes      map[string]*sqlTableSchema
	diags     []sqlDiag
	// opaque counts inferred subexpressions whose type is any or unknown: a
	// function or cast the analyzer does not model.
	opaque int
	// outer is the scope a subquery under analysis is nested in.
	outer *sqlScope
	// valueSubqueries counts the subqueries used as a value that enclose the
	// select under analysis. Nothing reads their column by name.
	valueSubqueries int
}

func analyzeSqlQuery(c *checker.Checker, db *sqlDbSchema, q *sqlQuery, parseDiags []sqlDiag, holeTypes []*checker.Type, holeLocs []core.TextRange) *sqlAnalysisResult {
	res := &sqlAnalysisResult{diags: append([]sqlDiag(nil), parseDiags...)}
	if q == nil || db == nil {
		return res
	}
	a := &sqlAnalyzer{
		checker:   c,
		db:        db,
		holeTypes: holeTypes,
		holeLocs:  holeLocs,
		ctes:      make(map[string]*sqlTableSchema),
	}
	for _, cte := range q.ctes {
		projs := a.analyzeSelect(cte.query)
		cols := make([]sqlColSchema, 0, len(projs))
		for _, p := range projs {
			cols = append(cols, sqlColSchema{
				vibeName: p.name,
				sqlName:  sqlColumnName(p.name, db.naming),
				typ:      p.typ,
				nullable: typeAllowsNull(c, p.typ),
			})
		}
		a.ctes[cte.name] = &sqlTableSchema{name: cte.name, columns: cols}
	}
	switch q.kind {
	case sqlStmtSelect:
		res.projections = a.analyzeSelect(q.sel)
		res.hasRows = true
	case sqlStmtInsert:
		res.projections, res.hasRows = a.analyzeInsert(q.ins)
	case sqlStmtUpdate:
		res.projections, res.hasRows = a.analyzeUpdate(q.upd)
	case sqlStmtDelete:
		res.projections, res.hasRows = a.analyzeDelete(q.del)
	}
	if res.hasRows {
		a.checkDistinctColumns(res.projections)
	}
	res.diags = append(res.diags, a.diags...)
	return res
}

func (a *sqlAnalyzer) addDiag(code int32, loc core.TextRange, args ...any) {
	if len(a.diags) >= 16 {
		return
	}
	a.diags = append(a.diags, sqlDiag{code: code, loc: loc, args: args})
}

func (a *sqlAnalyzer) lookupTable(name string, loc core.TextRange) *sqlTableSchema {
	if name == "" {
		return nil
	}
	if cte, ok := a.ctes[name]; ok {
		return cte
	}
	if tbl, ok := a.db.tables[name]; ok {
		return tbl
	}
	a.addDiag(8002, loc, name)
	return nil
}

func (a *sqlAnalyzer) analyzeSelect(stmt *sqlSelectStmt) []sqlProjectedCol {
	if stmt == nil {
		return nil
	}
	scope := &sqlScope{parent: a.outer, aliases: sqlSelectAliases(stmt.projections)}
	if stmt.from != nil {
		if tbl := a.lookupTable(stmt.from.name, stmt.from.loc); tbl != nil {
			alias := stmt.from.alias
			if alias == "" {
				alias = stmt.from.name
			}
			scope.tables = append(scope.tables, sqlBoundTable{alias: alias, table: tbl, nullable: false})
		} else {
			scope.missingTable = true
		}
	}
	for _, j := range stmt.joins {
		a.bindJoin(scope, j)
	}
	if stmt.where != nil {
		a.checkConditionExpr(scope, stmt.where)
	}
	for _, g := range stmt.groupBy {
		if !scope.namesSelectAlias(g) {
			a.inferExpr(scope, g, nil)
		}
	}
	if stmt.having != nil {
		a.checkConditionExpr(scope, stmt.having)
	}
	for _, o := range stmt.orderBy {
		if o.nullsSpec && a.db.dialect == "mysql" {
			a.addDiag(8008, o.nullsLoc, "NULLS FIRST/LAST", a.db.dialect)
		}
		if !scope.namesSelectAlias(o.expr) {
			a.inferExpr(scope, o.expr, nil)
		}
	}
	if stmt.limit != nil {
		a.inferExpr(scope, stmt.limit, a.checker.GetNumberType())
	}
	if stmt.offset != nil {
		a.inferExpr(scope, stmt.offset, a.checker.GetNumberType())
	}
	return a.resolveProjections(scope, stmt.projections)
}

func (a *sqlAnalyzer) bindJoin(scope *sqlScope, j sqlJoin) {
	if j.kind == sqlJoinFull && a.db.dialect == "mysql" {
		a.addDiag(8008, j.loc, "FULL JOIN", a.db.dialect)
	}
	if j.kind == sqlJoinRight || j.kind == sqlJoinFull {
		for i := range scope.tables {
			scope.tables[i].nullable = true
		}
	}
	tbl := a.lookupTable(j.table.name, j.table.loc)
	if tbl != nil {
		alias := j.table.alias
		if alias == "" {
			alias = j.table.name
		}
		rightNullable := j.kind == sqlJoinLeft || j.kind == sqlJoinFull
		scope.tables = append(scope.tables, sqlBoundTable{alias: alias, table: tbl, nullable: rightNullable})
	} else {
		scope.missingTable = true
	}
	if j.on != nil {
		a.checkConditionExpr(scope, j.on)
	}
}

func (a *sqlAnalyzer) analyzeInsert(stmt *sqlInsertStmt) ([]sqlProjectedCol, bool) {
	if stmt == nil {
		return nil, false
	}
	if stmt.onConflict && a.db.dialect == "mysql" {
		a.addDiag(8008, stmt.onConflictLoc, "ON CONFLICT", a.db.dialect)
	}
	if len(stmt.returning) > 0 && a.db.dialect == "mysql" {
		a.addDiag(8008, stmt.returningLoc, "RETURNING", a.db.dialect)
	}
	tbl := a.lookupTable(stmt.table.name, stmt.table.loc)
	if tbl == nil {
		return nil, len(stmt.returning) > 0
	}
	targetCols := a.resolveInsertColumns(tbl, stmt)
	scope := &sqlScope{tables: []sqlBoundTable{{alias: tableAliasOf(stmt.table), table: tbl}}}
	for _, tuple := range stmt.values {
		if len(targetCols) > 0 && len(tuple) != len(targetCols) {
			loc := stmt.table.loc
			if len(tuple) > 0 {
				loc = core.NewTextRange(tuple[0].loc.Pos(), tuple[len(tuple)-1].loc.End())
			}
			a.addDiag(8007, loc, fmt.Sprintf("expected %d values for INSERT into `%s`, got %d", len(targetCols), tbl.name, len(tuple)))
		}
		limit := min(len(tuple), len(targetCols))
		for i := 0; i < limit; i++ {
			a.checkAssignedValue(scope, targetCols[i], tuple[i])
		}
	}
	if len(stmt.returning) > 0 {
		return a.resolveProjections(scope, stmt.returning), true
	}
	return nil, false
}

func (a *sqlAnalyzer) resolveInsertColumns(tbl *sqlTableSchema, stmt *sqlInsertStmt) []sqlColSchema {
	if len(stmt.columns) == 0 {
		return tbl.columns
	}
	seen := make(map[string]bool, len(stmt.columns))
	out := make([]sqlColSchema, 0, len(stmt.columns))
	for _, colId := range stmt.columns {
		col, ok := findTableColumn(tbl, colId.name, a.db.naming)
		if !ok {
			a.addDiag(8003, colId.loc, colId.name, tbl.name)
			continue
		}
		seen[col.vibeName] = true
		out = append(out, col)
	}
	if len(out) == len(stmt.columns) {
		for _, col := range tbl.columns {
			if !seen[col.vibeName] && !col.optional && !col.nullable {
				a.addDiag(8007, stmt.table.loc, fmt.Sprintf("missing required NOT NULL column `%s` in INSERT into `%s`", col.sqlName, tbl.name))
			}
		}
	}
	return out
}

func (a *sqlAnalyzer) analyzeUpdate(stmt *sqlUpdateStmt) ([]sqlProjectedCol, bool) {
	if stmt == nil {
		return nil, false
	}
	if len(stmt.returning) > 0 && a.db.dialect == "mysql" {
		a.addDiag(8008, stmt.returningLoc, "RETURNING", a.db.dialect)
	}
	tbl := a.lookupTable(stmt.table.name, stmt.table.loc)
	if tbl == nil {
		return nil, len(stmt.returning) > 0
	}
	scope := &sqlScope{tables: []sqlBoundTable{{alias: tableAliasOf(stmt.table), table: tbl}}}
	for _, set := range stmt.sets {
		col, ok := findTableColumn(tbl, set.col.name, a.db.naming)
		if !ok {
			a.addDiag(8003, set.col.loc, set.col.name, tbl.name)
			a.inferExpr(scope, set.value, nil)
			continue
		}
		if set.value != nil && set.value.kind == sqlExprHole {
			a.inferExpr(scope, set.value, col.typ)
			continue
		}
		a.checkAssignedValue(scope, col, set.value)
	}
	if stmt.where != nil {
		a.checkConditionExpr(scope, stmt.where)
	}
	if len(stmt.returning) > 0 {
		return a.resolveProjections(scope, stmt.returning), true
	}
	return nil, false
}

func (a *sqlAnalyzer) analyzeDelete(stmt *sqlDeleteStmt) ([]sqlProjectedCol, bool) {
	if stmt == nil {
		return nil, false
	}
	if len(stmt.returning) > 0 && a.db.dialect == "mysql" {
		a.addDiag(8008, stmt.returningLoc, "RETURNING", a.db.dialect)
	}
	tbl := a.lookupTable(stmt.table.name, stmt.table.loc)
	if tbl == nil {
		return nil, len(stmt.returning) > 0
	}
	scope := &sqlScope{tables: []sqlBoundTable{{alias: tableAliasOf(stmt.table), table: tbl}}}
	if stmt.where != nil {
		a.checkConditionExpr(scope, stmt.where)
	}
	if len(stmt.returning) > 0 {
		return a.resolveProjections(scope, stmt.returning), true
	}
	return nil, false
}

func (a *sqlAnalyzer) resolveProjections(scope *sqlScope, projs []sqlProj) []sqlProjectedCol {
	var out []sqlProjectedCol
	for _, p := range projs {
		if p.star {
			out = append(out, a.expandStar(scope, p.qualifier, p.loc)...)
			continue
		}
		typ := a.inferExpr(scope, p.expr, nil)
		if typ == nil {
			typ = a.checker.GetUnknownType()
		}
		name := p.alias
		if name == "" {
			name = a.defaultProjName(scope, p.expr)
			a.checkColumnHasName(p)
		}
		out = append(out, sqlProjectedCol{name: name, typ: typ, loc: p.loc})
	}
	return out
}

func (a *sqlAnalyzer) expandStar(scope *sqlScope, qualifier string, loc core.TextRange) []sqlProjectedCol {
	var out []sqlProjectedCol
	matched := false
	for _, bt := range scope.tables {
		if qualifier != "" && bt.alias != qualifier && bt.table.name != qualifier {
			continue
		}
		matched = true
		for _, col := range bt.table.columns {
			t := col.typ
			if bt.nullable {
				t = a.widenNullable(t)
			}
			out = append(out, sqlProjectedCol{name: col.vibeName, typ: t, loc: loc})
		}
	}
	if qualifier != "" && !matched {
		a.addDiag(8002, loc, qualifier)
	}
	return out
}

func (a *sqlAnalyzer) defaultProjName(scope *sqlScope, expr *sqlExpr) string {
	if expr == nil {
		return "column"
	}
	switch expr.kind {
	case sqlExprIdent:
		if col, ok := a.tryResolveUnqualified(scope, expr.text); ok {
			return col.vibeName
		}
		return expr.text
	case sqlExprQualIdent:
		if bt := findBoundTable(scope, expr.qualifier); bt != nil {
			if col, ok := findTableColumn(bt.table, expr.text, a.db.naming); ok {
				return col.vibeName
			}
		}
		return expr.text
	case sqlExprCall:
		return strings.ToLower(expr.text)
	default:
		return "expr"
	}
}
