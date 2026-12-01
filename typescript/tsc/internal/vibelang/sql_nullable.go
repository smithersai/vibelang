package vibelang

import (
	"fmt"

	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// VIP-80 null propagation and predicate typing. SQL arithmetic, comparison,
// pattern-match and concatenation operators return NULL when an operand is
// NULL, so their inferred type keeps the nullability of every operand.

// nullPropagating returns result, widened with null when any operand type
// admits null.
func (a *sqlAnalyzer) nullPropagating(result *checker.Type, operands ...*checker.Type) *checker.Type {
	for _, operand := range operands {
		if operand != nil && typeAllowsNull(a.checker, operand) {
			return a.widenNullable(result)
		}
	}
	return result
}

// inferExpr infers the host type of a SQL expression and counts the
// subexpressions whose type the analyzer could not model.
func (a *sqlAnalyzer) inferExpr(scope *sqlScope, expr *sqlExpr, expected *checker.Type) *checker.Type {
	t := a.inferExprKind(scope, expr, expected)
	if t != nil && t.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 {
		a.opaque++
	}
	return t
}

// checkConditionExpr infers a WHERE/ON/HAVING/AND/OR/NOT operand and returns
// its type. PostgreSQL rejects a predicate that is not boolean; a nullable
// boolean is accepted, and SQLite and MySQL coerce any value.
func (a *sqlAnalyzer) checkConditionExpr(scope *sqlScope, expr *sqlExpr) *checker.Type {
	if expr == nil {
		return nil
	}
	if expr.kind == sqlExprHole {
		if a.checkHoleIsValue(expr.holeIndex, expr.loc) {
			a.checkHoleType(expr.holeIndex, expr.loc, a.widenNullable(a.checker.GetBooleanType()), 8006, "WHERE/ON condition")
		}
		if expr.holeIndex >= 0 && expr.holeIndex < len(a.holeTypes) && a.holeTypes[expr.holeIndex] != nil {
			return a.holeTypes[expr.holeIndex]
		}
		return a.checker.GetBooleanType()
	}
	t := a.inferExpr(scope, expr, nil)
	if a.db.dialect != "postgres" || t == nil || t.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown) != 0 {
		return t
	}
	if value := stripNullType(a.checker, t); value != nil && !a.checker.IsTypeAssignableTo(value, a.checker.GetBooleanType()) {
		a.addDiag(8008, expr.loc, fmt.Sprintf("non-boolean condition of type %s", a.checker.TypeToString(t)), a.db.dialect)
	}
	return t
}

// checkAssignedValue checks one INSERT VALUES or UPDATE SET value against
// the schema of the column it is written to.
func (a *sqlAnalyzer) checkAssignedValue(scope *sqlScope, col sqlColSchema, expr *sqlExpr) {
	if expr == nil {
		return
	}
	if expr.kind == sqlExprHole {
		if a.checkHoleIsValue(expr.holeIndex, expr.loc) {
			a.checkHoleType(expr.holeIndex, expr.loc, col.typ, 8007, col.sqlName)
		}
		return
	}
	if expr.kind == sqlExprNull {
		if !col.nullable && !col.optional {
			a.addDiag(8007, expr.loc, fmt.Sprintf("NULL is not assignable to non-null column `%s`", col.sqlName))
		}
		return
	}
	opaque := a.opaque
	actual := a.inferExpr(scope, expr, col.typ)
	if a.opaque != opaque {
		// Built on a function or cast the analyzer does not model: its type
		// and nullability are the database's to decide.
		return
	}
	if actual != nil && col.typ != nil && !a.sqlValueCompatible(expr, actual, col.typ) {
		a.addDiag(8007, expr.loc, fmt.Sprintf("value of type `%s` is not assignable to column `%s` of type `%s`", a.checker.TypeToString(actual), col.sqlName, a.checker.TypeToString(col.typ)))
	}
}

// inferSetMembership infers `x IN (...)` and `x BETWEEN lo AND hi`.
func (a *sqlAnalyzer) inferSetMembership(scope *sqlScope, expr *sqlExpr) *checker.Type {
	lt := a.inferExpr(scope, expr.left, nil)
	operands := []*checker.Type{lt}
	if expr.kind == sqlExprBetween {
		operands = append(operands, a.inferExpr(scope, expr.right, lt), a.inferExpr(scope, expr.third, lt))
	} else {
		for _, arg := range expr.args {
			operands = append(operands, a.inferExpr(scope, arg, lt))
		}
	}
	return a.nullPropagating(a.checker.GetBooleanType(), operands...)
}
