package vibelang

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80: checks that hold whatever a hole or a column is compared with. A
// hole binds one SQL value, the columns a subquery is compared through have
// comparable types, and the columns of a result row have distinct names.

var (
	sqlHoleNotValue       = EK8005.With("Interpolated `${...}` expression of type `{0}` is not a SQL value. A hole binds one string, number, bigint, boolean, Date, byte array or null; the client would splice anything else into the statement.")
	sqlInListNotArray     = EK8005.With("Interpolated `${...}` expression after IN is not a `sql.in(values)` list: its values have type `{0}`, which is not an array.")
	sqlSubqueryColumnType = EK8006.With("SQL subquery column of type `{0}` is not comparable to the `{1}` it is compared with.")
	sqlDuplicateColumn    = EK8004.With("SQL result column `{0}` is selected more than once, so one would replace the other in the row. Give each a distinct name with `AS`.")
)

// sqlBindableObjects are the object types an Effect SQL client binds as one
// parameter.
var sqlBindableObjects = map[string]bool{"Date": true, "Uint8Array": true, "Int8Array": true, "Buffer": true}

// addDiagMessage reports msg, a variant of an EK80xx message.
func (a *sqlAnalyzer) addDiagMessage(msg *Message, loc core.TextRange, args ...any) {
	if len(a.diags) >= 16 {
		return
	}
	a.diags = append(a.diags, sqlDiag{code: msg.Code, loc: loc, args: args, msg: msg})
}

func (a *sqlAnalyzer) holeLoc(holeIdx int, fallback core.TextRange) core.TextRange {
	if holeIdx >= 0 && holeIdx < len(a.holeLocs) {
		return a.holeLocs[holeIdx]
	}
	return fallback
}

// checkHoleIsValue reports a hole whose type is not one SQL value (EK8005).
// It runs for every hole in a value position, typed by its context or not:
// `SELECT ${fragment}` has no column to compare with, and is still refused.
func (a *sqlAnalyzer) checkHoleIsValue(holeIdx int, loc core.TextRange) {
	if holeIdx < 0 || holeIdx >= len(a.holeTypes) || a.holeTypes[holeIdx] == nil {
		return
	}
	if t := a.holeTypes[holeIdx]; !a.isSqlValueType(t) {
		a.addDiagMessage(sqlHoleNotValue, a.holeLoc(holeIdx, loc), a.checker.TypeToString(t))
	}
}

func (a *sqlAnalyzer) isSqlValueType(t *checker.Type) bool {
	if t.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsNever) != 0 {
		return true
	}
	if t.IsUnion() {
		for _, member := range t.Types() {
			if !a.isSqlValueType(member) {
				return false
			}
		}
		return true
	}
	c := a.checker
	primitives := c.GetUnionType([]*checker.Type{c.GetStringType(), c.GetNumberType(), c.GetBigIntType(), c.GetBooleanType(), c.GetNullType(), c.GetUndefinedType()})
	if c.IsTypeAssignableTo(t, primitives) {
		return true
	}
	name := c.TypeToString(t)
	if cut := strings.IndexByte(name, '<'); cut >= 0 {
		name = name[:cut]
	}
	return sqlBindableObjects[name]
}

// checkSubqueryColumn reports `x IN (SELECT y ...)` whose y cannot be
// compared with x (EK8006). The column's type is checked, not its rows: an
// empty subquery still names a column the database compares through.
func (a *sqlAnalyzer) checkSubqueryColumn(left, column *checker.Type, loc core.TextRange) {
	c := a.checker
	l, r := stripNullType(c, left), stripNullType(c, column)
	if l == nil || r == nil || (l.Flags()|r.Flags())&(checker.TypeFlagsAny|checker.TypeFlagsUnknown|checker.TypeFlagsNever) != 0 {
		return
	}
	if !c.IsTypeAssignableTo(l, r) && !c.IsTypeAssignableTo(r, l) {
		a.addDiagMessage(sqlSubqueryColumnType, loc, c.TypeToString(r), c.TypeToString(l))
	}
}

// checkDistinctColumns reports a result column that repeats an earlier name
// (EK8004). A row is an object, so the second would replace the first.
func (a *sqlAnalyzer) checkDistinctColumns(cols []sqlProjectedCol) {
	seen := make(map[string]bool, len(cols))
	for _, col := range cols {
		if seen[col.name] {
			a.addDiagMessage(sqlDuplicateColumn, col.loc, col.name)
			continue
		}
		seen[col.name] = true
	}
}
