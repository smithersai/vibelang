package vibelang

import (
	"fmt"
	"strings"
	"unicode"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80 SQL expression type inference, column resolution, and parameter
// assignability checks.

func (a *sqlAnalyzer) checkConditionExpr(scope *sqlScope, expr *sqlExpr) {
	if expr == nil {
		return
	}
	if expr.kind == sqlExprHole {
		a.checkHoleType(expr.holeIndex, expr.loc, a.checker.GetBooleanType(), 8006, "WHERE/ON condition")
		return
	}
	a.inferExpr(scope, expr, nil)
}

func (a *sqlAnalyzer) inferExpr(scope *sqlScope, expr *sqlExpr, expected *checker.Type) *checker.Type {
	if expr == nil {
		return nil
	}
	switch expr.kind {
	case sqlExprHole:
		if expected != nil {
			a.checkHoleType(expr.holeIndex, expr.loc, expected, 8006, "SQL parameter")
		}
		if expr.holeIndex >= 0 && expr.holeIndex < len(a.holeTypes) {
			return a.holeTypes[expr.holeIndex]
		}
		return a.checker.GetUnknownType()
	case sqlExprString:
		return a.checker.GetStringType()
	case sqlExprNumber:
		return a.checker.GetNumberType()
	case sqlExprBool:
		return a.checker.GetBooleanType()
	case sqlExprNull:
		return a.checker.GetNullType()
	case sqlExprIdent:
		return a.resolveUnqualifiedCol(scope, expr.text, expr.loc)
	case sqlExprQualIdent:
		return a.resolveQualifiedCol(scope, expr.qualifier, expr.text, expr.loc)
	case sqlExprUnary:
		return a.inferUnaryExpr(scope, expr)
	case sqlExprBinary:
		return a.inferBinaryExpr(scope, expr)
	case sqlExprIsNull:
		a.inferExpr(scope, expr.left, nil)
		return a.checker.GetBooleanType()
	case sqlExprIn:
		lt := a.inferExpr(scope, expr.left, nil)
		for _, arg := range expr.args {
			a.inferExpr(scope, arg, lt)
		}
		return a.checker.GetBooleanType()
	case sqlExprBetween:
		lt := a.inferExpr(scope, expr.left, nil)
		a.inferExpr(scope, expr.right, lt)
		a.inferExpr(scope, expr.third, lt)
		return a.checker.GetBooleanType()
	case sqlExprCall:
		return a.inferCallExpr(scope, expr)
	case sqlExprCast:
		if expr.pgCast && a.db.dialect != "postgres" {
			a.addDiag(8008, expr.opLoc, ":: type cast", a.db.dialect)
		}
		a.inferExpr(scope, expr.left, nil)
		return a.sqlCastType(expr.typeName)
	case sqlExprCase:
		return a.inferCaseExpr(scope, expr)
	default:
		return a.checker.GetUnknownType()
	}
}

func (a *sqlAnalyzer) inferUnaryExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	if expr.op == "NOT" {
		a.checkConditionExpr(scope, expr.left)
		return a.checker.GetBooleanType()
	}
	a.inferExpr(scope, expr.left, a.checker.GetNumberType())
	return a.checker.GetNumberType()
}

func (a *sqlAnalyzer) inferBinaryExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	switch expr.op {
	case "AND", "OR":
		a.checkConditionExpr(scope, expr.left)
		a.checkConditionExpr(scope, expr.right)
		return a.checker.GetBooleanType()
	case "ILIKE":
		if a.db.dialect != "postgres" {
			a.addDiag(8008, expr.opLoc, "ILIKE", a.db.dialect)
		}
		a.inferExpr(scope, expr.left, a.checker.GetStringType())
		a.inferExpr(scope, expr.right, a.checker.GetStringType())
		return a.checker.GetBooleanType()
	case "LIKE":
		a.inferExpr(scope, expr.left, a.checker.GetStringType())
		a.inferExpr(scope, expr.right, a.checker.GetStringType())
		return a.checker.GetBooleanType()
	case "=", "!=", "<>", "<", "<=", ">", ">=":
		if expr.left.kind == sqlExprHole && expr.right.kind != sqlExprHole {
			rt := a.inferExpr(scope, expr.right, nil)
			a.inferExpr(scope, expr.left, rt)
		} else {
			lt := a.inferExpr(scope, expr.left, nil)
			a.inferExpr(scope, expr.right, lt)
		}
		return a.checker.GetBooleanType()
	case "||":
		a.inferExpr(scope, expr.left, a.checker.GetStringType())
		a.inferExpr(scope, expr.right, a.checker.GetStringType())
		return a.checker.GetStringType()
	default:
		a.inferExpr(scope, expr.left, a.checker.GetNumberType())
		a.inferExpr(scope, expr.right, a.checker.GetNumberType())
		return a.checker.GetNumberType()
	}
}

func (a *sqlAnalyzer) inferCallExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	switch expr.text {
	case "COUNT":
		for _, arg := range expr.args {
			if arg.kind != sqlExprStar {
				a.inferExpr(scope, arg, nil)
			}
		}
		return a.checker.GetNumberType()
	case "SUM", "AVG":
		for _, arg := range expr.args {
			a.inferExpr(scope, arg, a.checker.GetNumberType())
		}
		return a.widenNullable(a.checker.GetNumberType())
	case "MIN", "MAX":
		if len(expr.args) > 0 {
			return a.widenNullable(a.inferExpr(scope, expr.args[0], nil))
		}
		return a.checker.GetUnknownType()
	case "COALESCE":
		return a.inferCoalesceExpr(scope, expr.args)
	case "LOWER", "UPPER", "TRIM", "CONCAT":
		nullable := false
		for _, arg := range expr.args {
			t := a.inferExpr(scope, arg, a.checker.GetStringType())
			if typeAllowsNull(a.checker, t) {
				nullable = true
			}
		}
		if nullable {
			return a.widenNullable(a.checker.GetStringType())
		}
		return a.checker.GetStringType()
	case "LENGTH", "CHAR_LENGTH":
		nullable := false
		for _, arg := range expr.args {
			t := a.inferExpr(scope, arg, a.checker.GetStringType())
			if typeAllowsNull(a.checker, t) {
				nullable = true
			}
		}
		if nullable {
			return a.widenNullable(a.checker.GetNumberType())
		}
		return a.checker.GetNumberType()
	default:
		for _, arg := range expr.args {
			a.inferExpr(scope, arg, nil)
		}
		return a.checker.GetUnknownType()
	}
}

func (a *sqlAnalyzer) inferCoalesceExpr(scope *sqlScope, args []*sqlExpr) *checker.Type {
	var nonNullParts []*checker.Type
	hasNonNullArg := false
	for _, arg := range args {
		t := a.inferExpr(scope, arg, nil)
		if t == nil {
			continue
		}
		if !typeAllowsNull(a.checker, t) {
			hasNonNullArg = true
		}
		stripped := stripNullType(a.checker, t)
		if stripped != nil {
			nonNullParts = append(nonNullParts, stripped)
		}
	}
	if len(nonNullParts) == 0 {
		return a.checker.GetNullType()
	}
	result := a.checker.GetUnionType(nonNullParts)
	if !hasNonNullArg {
		result = a.widenNullable(result)
	}
	return result
}

func (a *sqlAnalyzer) inferCaseExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	var subjType *checker.Type
	if expr.left != nil {
		subjType = a.inferExpr(scope, expr.left, nil)
	}
	var branchTypes []*checker.Type
	for _, w := range expr.whens {
		if subjType != nil {
			a.inferExpr(scope, w.cond, subjType)
		} else {
			a.checkConditionExpr(scope, w.cond)
		}
		if tt := a.inferExpr(scope, w.then, nil); tt != nil {
			branchTypes = append(branchTypes, tt)
		}
	}
	if expr.elseExpr != nil {
		if et := a.inferExpr(scope, expr.elseExpr, nil); et != nil {
			branchTypes = append(branchTypes, et)
		}
	} else {
		branchTypes = append(branchTypes, a.checker.GetNullType())
	}
	if len(branchTypes) == 0 {
		return a.checker.GetUnknownType()
	}
	return a.checker.GetUnionType(branchTypes)
}

func (a *sqlAnalyzer) resolveQualifiedCol(scope *sqlScope, qual, colName string, loc core.TextRange) *checker.Type {
	bt := findBoundTable(scope, qual)
	if bt == nil {
		a.addDiag(8002, loc, qual)
		return a.checker.GetUnknownType()
	}
	if colName == "" {
		return a.checker.GetUnknownType()
	}
	col, ok := findTableColumn(bt.table, colName, a.db.naming)
	if !ok {
		a.addDiag(8003, loc, colName, bt.table.name)
		return a.checker.GetUnknownType()
	}
	if bt.nullable {
		return a.widenNullable(col.typ)
	}
	return col.typ
}

func (a *sqlAnalyzer) resolveUnqualifiedCol(scope *sqlScope, colName string, loc core.TextRange) *checker.Type {
	var matched []*sqlBoundTable
	var matchedCol sqlColSchema
	for i := range scope.tables {
		bt := &scope.tables[i]
		if col, ok := findTableColumn(bt.table, colName, a.db.naming); ok {
			matched = append(matched, bt)
			matchedCol = col
		}
	}
	if len(matched) == 0 {
		if scope.missingTable {
			return a.checker.GetUnknownType()
		}
		tableList := "current query"
		if len(scope.tables) == 1 {
			tableList = scope.tables[0].table.name
		}
		a.addDiag(8003, loc, colName, tableList)
		return a.checker.GetUnknownType()
	}
	if len(matched) > 1 {
		aliases := make([]string, 0, len(matched))
		for _, bt := range matched {
			aliases = append(aliases, bt.alias)
		}
		a.addDiag(8004, loc, colName, strings.Join(aliases, ", "))
		return a.checker.GetUnknownType()
	}
	if matched[0].nullable {
		return a.widenNullable(matchedCol.typ)
	}
	return matchedCol.typ
}

func (a *sqlAnalyzer) tryResolveUnqualified(scope *sqlScope, colName string) (sqlColSchema, bool) {
	var found sqlColSchema
	count := 0
	for i := range scope.tables {
		if col, ok := findTableColumn(scope.tables[i].table, colName, a.db.naming); ok {
			found = col
			count++
		}
	}
	return found, count == 1
}

func (a *sqlAnalyzer) checkHoleType(holeIdx int, loc core.TextRange, expected *checker.Type, code int32, targetDesc string) {
	if holeIdx < 0 || holeIdx >= len(a.holeTypes) || expected == nil {
		return
	}
	actual := a.holeTypes[holeIdx]
	if actual == nil || expected.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 {
		return
	}
	if !a.checker.IsTypeAssignableTo(actual, expected) {
		if holeIdx < len(a.holeLocs) {
			loc = a.holeLocs[holeIdx]
		}
		if code == 8007 {
			a.addDiag(8007, loc, fmt.Sprintf("expression of type `%s` is not assignable to column `%s` of type `%s`", a.checker.TypeToString(actual), targetDesc, a.checker.TypeToString(expected)))
		} else {
			a.addDiag(8006, loc, a.checker.TypeToString(actual), a.checker.TypeToString(expected))
		}
	}
}

func (a *sqlAnalyzer) sqlValueCompatible(expr *sqlExpr, actual, target *checker.Type) bool {
	if a.checker.IsTypeAssignableTo(actual, target) {
		return true
	}
	// Allow SQL string/number literals to satisfy branded string/number columns
	// (e.g., `n_1` for `brand string` when target is assignable to `string`).
	if expr.kind == sqlExprString && a.checker.IsTypeAssignableTo(target, a.widenNullable(a.checker.GetStringType())) {
		return true
	}
	if expr.kind == sqlExprNumber && a.checker.IsTypeAssignableTo(target, a.widenNullable(a.checker.GetNumberType())) {
		return true
	}
	return false
}

func (a *sqlAnalyzer) sqlCastType(name string) *checker.Type {
	switch strings.ToUpper(name) {
	case "INT", "INT2", "INT4", "INT8", "INTEGER", "BIGINT", "SMALLINT", "FLOAT", "FLOAT4", "FLOAT8", "REAL", "DOUBLE", "NUMERIC", "DECIMAL":
		return a.checker.GetNumberType()
	case "TEXT", "VARCHAR", "CHAR", "CHARACTER", "UUID":
		return a.checker.GetStringType()
	case "BOOL", "BOOLEAN":
		return a.checker.GetBooleanType()
	default:
		return a.checker.GetUnknownType()
	}
}

func (a *sqlAnalyzer) widenNullable(t *checker.Type) *checker.Type {
	if t == nil {
		return a.checker.GetNullType()
	}
	return a.checker.GetUnionType([]*checker.Type{t, a.checker.GetNullType()})
}

func typeAllowsNull(c *checker.Checker, t *checker.Type) bool {
	if t == nil {
		return false
	}
	return c.IsTypeAssignableTo(c.GetNullType(), t) || c.IsTypeAssignableTo(c.GetUndefinedType(), t)
}

func stripNullType(c *checker.Checker, t *checker.Type) *checker.Type {
	if t == nil {
		return nil
	}
	return c.FilterType(t, func(m *checker.Type) bool {
		return m.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined) == 0
	})
}

func findBoundTable(scope *sqlScope, name string) *sqlBoundTable {
	for i := range scope.tables {
		if scope.tables[i].alias == name || scope.tables[i].table.name == name {
			return &scope.tables[i]
		}
	}
	return nil
}

func findTableColumn(tbl *sqlTableSchema, colName, naming string) (sqlColSchema, bool) {
	for _, col := range tbl.columns {
		if col.sqlName == colName {
			return col, true
		}
		if naming != "snake_case" && col.vibeName == colName {
			return col, true
		}
	}
	return sqlColSchema{}, false
}

func tableAliasOf(ref sqlTableRef) string {
	if ref.alias != "" {
		return ref.alias
	}
	return ref.name
}

func sqlColumnName(vibeName, naming string) string {
	if naming != "snake_case" {
		return vibeName
	}
	var b strings.Builder
	for i, r := range vibeName {
		if unicode.IsUpper(r) {
			if i > 0 {
				b.WriteByte('_')
			}
			b.WriteRune(unicode.ToLower(r))
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}
