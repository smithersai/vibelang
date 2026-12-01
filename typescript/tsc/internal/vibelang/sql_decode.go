package vibelang

import (
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
)

// VIP-80: SQLite and MySQL have no boolean storage class, so their drivers
// answer a boolean column as 0 or 1. A query whose inferred row has boolean
// columns is emitted with its tag inside the runtime's
// `$sqlBooleans(tag, columns)`, which turns those columns back into `true`
// and `false`, so the value a program reads has the type the checker gave
// it. PostgreSQL drivers answer real booleans and need no step.

// planSqlBooleanColumns maps the tag of each checked SQL template of file to
// the names of the template's boolean result columns, for the dialects that
// need the decode step.
func planSqlBooleanColumns(c *checker.Checker, file *ast.SourceFile) map[*ast.Node][]string {
	if !strings.Contains(file.Text(), "sql") {
		return nil
	}
	var columns map[*ast.Node][]string
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindTaggedTemplateExpression {
			if names := sqlBooleanColumns(c, file, node); len(names) > 0 {
				if columns == nil {
					columns = make(map[*ast.Node][]string)
				}
				columns[node.AsTaggedTemplateExpression().Tag] = names
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return columns
}

func sqlBooleanColumns(c *checker.Checker, file *ast.SourceFile, node *ast.Node) []string {
	db, mode := resolveSqlTemplateTarget(c, node)
	if db == nil || mode == sqlModeNone || db.dialect == "postgres" {
		return nil
	}
	res := analyzeSqlTaggedTemplate(c, file, node, db)
	if res == nil || !res.hasRows {
		return nil
	}
	var names []string
	for _, p := range res.projections {
		if isSqlBooleanColumnType(c, p.typ) {
			names = append(names, p.name)
		}
	}
	return names
}

// isSqlBooleanColumnType reports whether t is boolean, a boolean literal, or
// either of those with null.
func isSqlBooleanColumnType(c *checker.Checker, t *checker.Type) bool {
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
		case member.Flags()&checker.TypeFlagsBooleanLike != 0:
			found = true
		case member.Flags()&(checker.TypeFlagsNull|checker.TypeFlagsUndefined) != 0:
		default:
			return false
		}
	}
	return found
}

// sqlBooleanDecode writes `runtime.$sqlBooleans(tag, ["a", "b"])` around the
// lowered tag of a SQL template.
func (tx *lowering) sqlBooleanDecode(tag *ast.Node, columns []string) *ast.Node {
	f := tx.Factory()
	names := make([]*ast.Node, 0, len(columns))
	for _, column := range columns {
		names = append(names, f.NewStringLiteral(column, ast.TokenFlagsNone))
	}
	return tx.runtimeCall("$sqlBooleans", tag, f.NewArrayLiteralExpression(f.NewNodeList(names), false))
}

// visitSqlBooleanTag lowers the tag of a SQL template and wraps it in its
// decode step. The plan is read, never changed: sqlDecoding marks the tag
// while its own lowering runs, so every lowering of the plan writes the step.
func (tx *lowering) visitSqlBooleanTag(tag *ast.Node, columns []string) *ast.Node {
	if tx.sqlDecoding == nil {
		tx.sqlDecoding = make(map[*ast.Node]bool)
	}
	tx.sqlDecoding[tag] = true
	lowered := tx.visit(tag)
	delete(tx.sqlDecoding, tag)
	return tx.sqlBooleanDecode(lowered, columns)
}
