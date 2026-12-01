package vibelangfuzz

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// sqlNullExpr is a generated SQL expression, its host type, and whether a row
// can hold NULL for it: an operator returns NULL when an operand is NULL.
type sqlNullExpr struct {
	text     string
	host     string
	nullable bool
}

const sqlNullSchema = `export schema Order {
  readonly id: number
  readonly qty: number
  readonly label: string
  readonly paid: boolean
  readonly discount: number | null
  readonly bonus: number | null
  readonly note: string | null
}
export schema database ShopDb (dialect: %q) {
  table orders: Order {
    primary key (id)
  }
}
`

var sqlNullDialects = [...]string{"postgres", "sqlite", "mysql"}

// FuzzSqlNullPropagation generates typed SQL projections around a P0 review
// finding: arithmetic, comparison, pattern-match and concatenation
// expressions over nullable and non-null columns, nested up to three deep,
// in each dialect. Reading a projection as its non-null host type must be a
// TS2322 exactly when one of its columns is nullable, and reading it as the
// nullable type must always check.
func FuzzSqlNullPropagation(f *testing.F) {
	startShortBudget(f)
	p0Seeds(f.Add, len(sqlNullDialects), []byte{2, 0, 0, 1, 1, 0, 4, 2, 2, 5, 3, 1, 0, 6}, []byte{4, 1, 2, 3, 0, 5, 1, 4, 2, 0, 3, 3, 1, 6, 2, 5, 0, 1, 4, 2, 3},
		[]byte{3, 0, 1, 0, 0, 2, 0, 0, 1, 1, 0, 1, 2, 3, 0, 0, 1, 1, 0, 3, 0, 1, 2, 0, 1, 1, 4, 0, 2, 1, 2}, []byte{1, 0, 2, 1, 0, 0, 2, 1, 3, 0, 1, 4, 1, 2, 0, 1, 1, 3, 2})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, seed []byte) {
		b := &p0Bytes{data: seed}
		dialect := sqlNullDialects[b.pick(len(sqlNullDialects))]
		exprs := make([]sqlNullExpr, 2+b.pick(5))
		var columns, reads []string
		strict := map[int]int{} // line of the non-null read -> projection
		for i := range exprs {
			exprs[i] = generateSqlNullExpr(b, b.pick(3), 3)
			columns = append(columns, fmt.Sprintf("%s AS c%d", exprs[i].text, i))
		}
		head := fmt.Sprintf(sqlNullSchema, dialect) + "export effect function read() {\n  const rows = try ShopDb.sql`SELECT " + strings.Join(columns, ", ") + " FROM orders`\n"
		line := strings.Count(head, "\n")
		for i, e := range exprs {
			reads = append(reads, fmt.Sprintf("  const wide%d: %s | null = rows[0]!.c%d", i, e.host, i), fmt.Sprintf("  const strict%d: %s = rows[0]!.c%d", i, e.host, i))
			strict[line+2*i+2] = i
		}
		source := head + strings.Join(reads, "\n") + "\n  return rows.length\n}\n"
		config := strings.TrimSuffix(DefaultConfig, "\n  }\n}") + ",\n    \"noEmit\": true\n  },\n  \"files\": [\"main.vibe\"]\n}"
		r, err := w.Compile(t.Context(), Project{Files: map[string]string{"main.vibe": source}, Config: config})
		if err != nil {
			t.Fatal(err)
		}
		defer r.Remove()
		var refused []int
		for _, d := range r.Diagnostics {
			if d.Category() != diagnostics.CategoryError {
				continue
			}
			at, _ := LineAndColumn(d)
			i, ok := strict[at]
			if d.Code() != 2322 || d.File() == nil || !ok {
				t.Fatalf("seed %x: unexpected %s%d on line %d: %v\n%s", seed, d.Source(), d.Code(), at, d.MessageText(), source)
			}
			refused = append(refused, i)
		}
		for i, e := range exprs {
			if got := slices.Contains(refused, i); got != e.nullable {
				t.Fatalf("seed %x (%s): `%s` read as %s: refused=%t, but NULL possible=%t\n%s", seed, dialect, e.text, e.host, got, e.nullable, source)
			}
		}
	})
}

// generateSqlNullExpr builds an expression of the wanted kind: 0 a number, 1
// a string, 2 a boolean.
func generateSqlNullExpr(b *p0Bytes, kind, depth int) sqlNullExpr {
	if depth == 0 || b.pick(3) == 0 {
		return sqlNullLeaf(b, kind)
	}
	binary := func(op string, operands int, host string) sqlNullExpr {
		l, r := generateSqlNullExpr(b, operands, depth-1), generateSqlNullExpr(b, operands, depth-1)
		return sqlNullExpr{text: "(" + l.text + " " + op + " " + r.text + ")", host: host, nullable: l.nullable || r.nullable}
	}
	switch kind {
	case 0:
		if b.pick(5) == 0 {
			inner := generateSqlNullExpr(b, 0, depth-1)
			return sqlNullExpr{text: "(-" + inner.text + ")", host: "number", nullable: inner.nullable}
		}
		return binary([...]string{"+", "-", "*", "/"}[b.pick(4)], 0, "number")
	case 1:
		return binary("||", 1, "string")
	}
	switch b.pick(3) {
	case 0:
		return binary([...]string{"=", "<>", "<", "<=", ">", ">="}[b.pick(6)], 0, "boolean")
	case 1:
		return binary([...]string{"=", "<>"}[b.pick(2)], 1, "boolean")
	}
	inner := generateSqlNullExpr(b, 1, depth-1)
	return sqlNullExpr{text: "(" + inner.text + " LIKE 'a%')", host: "boolean", nullable: inner.nullable}
}

func sqlNullLeaf(b *p0Bytes, kind int) sqlNullExpr {
	switch kind {
	case 0:
		leaves := [...]sqlNullExpr{{"id", "number", false}, {"qty", "number", false}, {"discount", "number", true}, {"bonus", "number", true}, {"7", "number", false}}
		return leaves[b.pick(len(leaves))]
	case 1:
		leaves := [...]sqlNullExpr{{"label", "string", false}, {"note", "string", true}, {"'x'", "string", false}}
		return leaves[b.pick(len(leaves))]
	}
	l, r := sqlNullLeaf(b, 0), sqlNullLeaf(b, 0)
	return sqlNullExpr{text: "(" + l.text + " > " + r.text + ")", host: "boolean", nullable: l.nullable || r.nullable}
}
