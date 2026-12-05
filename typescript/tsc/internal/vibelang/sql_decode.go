package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// VIP-80: a driver does not answer every column as the value the checker
// typed it. The emitted query runs through a decode step over the columns
// the compiler names, so the value a program reads has its checked type.
//
//   - SQLite and MySQL have no boolean storage class and answer a boolean
//     column as 0 or 1: `$sqlBooleans(tag, columns)` turns those back into
//     `true` and `false`. PostgreSQL drivers answer real booleans.
//   - PostgreSQL and MySQL drivers answer `bigint` and `numeric` values as
//     strings, and that is what COUNT, SUM and AVG produce and what a
//     `number` column may be declared as: `$sqlNumbers(tag, columns)` turns
//     the columns typed `number` into numbers. SQLite answers numbers.

// sqlDecode names the result columns of one SQL template that need a decode
// step, in the order the query selects them.
type sqlDecode struct {
	booleans []string
	numbers  []string
}

// planSqlDecodes maps the tag of each checked SQL template of file to the
// decode its dialect needs. The checker's own tag resolution decides what a
// SQL template is: a tag may be a binding another module exports, in a file
// that never names a database.
func planSqlDecodes(c *checker.Checker, file *ast.SourceFile) map[*ast.Node]sqlDecode {
	var decodes map[*ast.Node]sqlDecode
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindTaggedTemplateExpression {
			if decode := sqlDecodeOf(c, file, node); len(decode.booleans)+len(decode.numbers) > 0 {
				if decodes == nil {
					decodes = make(map[*ast.Node]sqlDecode)
				}
				decodes[node.AsTaggedTemplateExpression().Tag] = decode
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return decodes
}

func sqlDecodeOf(c *checker.Checker, file *ast.SourceFile, node *ast.Node) sqlDecode {
	var decode sqlDecode
	db, mode := resolveSqlTemplateTarget(c, node)
	if db == nil || mode == sqlModeNone {
		return decode
	}
	res := analyzeSqlTaggedTemplate(c, file, node, db)
	if res == nil || !res.hasRows {
		return decode
	}
	for _, p := range res.projections {
		switch {
		case db.dialect != "postgres" && isSqlColumnOfKind(c, p.typ, checker.TypeFlagsBooleanLike):
			decode.booleans = append(decode.booleans, p.name)
		case db.dialect != "sqlite" && isSqlColumnOfKind(c, p.typ, checker.TypeFlagsNumberLike):
			decode.numbers = append(decode.numbers, p.name)
		}
	}
	return decode
}

// isSqlColumnOfKind reports whether t is a type of kind (boolean or number:
// the primitive, a literal or a brand of it), or one of those with null.
func isSqlColumnOfKind(c *checker.Checker, t *checker.Type, kind checker.TypeFlags) bool {
	if t == nil || t.Flags()&(checker.TypeFlagsAny|checker.TypeFlagsUnknown|checker.TypeFlagsNever) != 0 {
		return false
	}
	members := []*checker.Type{t}
	if t.IsUnion() {
		members = t.Types()
	}
	found := false
	for _, member := range members {
		switch {
		case member.Flags()&kind != 0, kind == checker.TypeFlagsNumberLike && member.IsIntersection() && c.IsTypeAssignableTo(member, c.GetNumberType()):
			found = true
		case member.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined) != 0:
		default:
			return false
		}
	}
	return found
}

// sqlDecodeCall writes `runtime.<helper>(tag, ["a", "b"])`.
func (tx *lowering) sqlDecodeCall(helper string, tag *ast.Node, columns []string) *ast.Node {
	f := tx.Factory()
	names := make([]*ast.Node, 0, len(columns))
	for _, column := range columns {
		names = append(names, f.NewStringLiteral(column, ast.TokenFlagsNone))
	}
	return tx.runtimeCall(helper, tag, f.NewArrayLiteralExpression(f.NewNodeList(names), false))
}

// visitSqlDecodedTag lowers the tag of a SQL template and wraps it in its
// decode steps, `$sqlNumbers($sqlBooleans(tag, [...]), [...])` when it needs
// both. The plan is read, never changed: sqlDecoding marks the tag while its
// own lowering runs, so every lowering of the plan writes the steps.
func (tx *lowering) visitSqlDecodedTag(tag *ast.Node, decode sqlDecode) *ast.Node {
	if tx.sqlDecoding == nil {
		tx.sqlDecoding = make(map[*ast.Node]bool)
	}
	tx.sqlDecoding[tag] = true
	lowered := tx.visit(tag)
	delete(tx.sqlDecoding, tag)
	if len(decode.booleans) != 0 {
		lowered = tx.sqlDecodeCall("$sqlBooleans", lowered, decode.booleans)
	}
	if len(decode.numbers) != 0 {
		lowered = tx.sqlDecodeCall("$sqlNumbers", lowered, decode.numbers)
	}
	return lowered
}
