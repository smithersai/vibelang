package vibelang

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// P0 (review round 3): `x IN (SELECT nullable_col ...)` was inferred as
// `boolean`, but SQL answers NULL when x is not among the rows and one of
// them is NULL. The generator pairs a left operand with a subquery column of
// declared or computed nullability; the model is SQL's: the result can be
// NULL when the left operand or the subquery's column can.
func (g *sqlNullGen) inSubquery() sqlNullExpr {
	left := g.number(2)
	columns := []sqlNullExpr{
		{"id", "number", false},
		{"discount", "number", true},
		{"discount + 1", "number", true},
		{"COALESCE(discount, 0)", "number", false},
		{"id * 2", "number", false},
	}
	column := columns[g.next()%len(columns)]
	op := []string{" IN ", " NOT IN "}[g.next()%2]
	where := []string{"", " WHERE paid = true", " WHERE discount IS NOT NULL"}[g.next()%3]
	return sqlNullExpr{left.text + op + "(SELECT " + column.text + " FROM orders" + where + ")", "boolean", left.nullable || column.nullable}
}

func FuzzVibeLangSqlInSubqueryNullability(f *testing.F) {
	f.Add([]byte{0, 1, 0, 0}) // id IN (SELECT discount FROM orders): the reported case
	f.Add([]byte{0, 0, 0, 0}) // id IN (SELECT id FROM orders)
	f.Add([]byte{1, 0, 1, 1}) // discount NOT IN (SELECT id ...)
	f.Add([]byte{0, 2, 1, 2}) // id NOT IN (SELECT discount + 1 ... WHERE discount IS NOT NULL)
	f.Add([]byte{2, 3, 0, 1}) // 1 IN (SELECT COALESCE(discount, 0) ...)
	f.Add([]byte{0, 4, 0, 0})
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) > 16 {
			data = data[:16]
		}
		checkSqlNullability(t, (&sqlNullGen{data: data}).inSubquery())
	})
}

func TestVibeLangSqlInSubqueryNullabilitySweep(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles one program per generated projection")
	}
	t.Parallel()
	state := uint32(0x80c3)
	seen := map[string]bool{}
	for len(seen) < 32 {
		data := make([]byte, 8)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		expr := (&sqlNullGen{data: data}).inSubquery()
		if seen[expr.text] {
			continue
		}
		seen[expr.text] = true
		checkSqlNullability(t, expr)
	}
}

// P0 (review round 3): `SELECT COUNT(*) FROM notes` was given the result key
// `count`, a name no SQLite or MySQL driver answers (`COUNT(*)`). A result
// column that is not a plain column needs `AS`; a subquery used as a value
// needs none. The generator writes a select list of plain columns and
// computed expressions, each with or without an alias, and reads every
// name the model says the row has.
type sqlNamedItem struct {
	text     string
	computed bool
}

var sqlNamedItems = []sqlNamedItem{
	{"id", false}, {"label", false}, {"orders.paid", false},
	{"COUNT(*)", true}, {"COUNT(id)", true}, {"id + 1", true}, {"LOWER(label)", true},
	{"'x'", true}, {"MAX(id)", true}, {"CAST(id AS text)", true}, {"(SELECT MAX(id) FROM orders)", true},
	{"CASE WHEN paid THEN 1 ELSE 0 END", true}, {"id IN (SELECT id FROM orders)", true},
}

func checkSqlResultNames(t *testing.T, data []byte) {
	t.Helper()
	var list, names []string
	unnamed := false
	used := map[int]bool{}
	for i := 0; i+1 < len(data) && len(list) < 4; i += 2 {
		index := int(data[i]) % len(sqlNamedItems)
		item := sqlNamedItems[index]
		aliased := data[i+1]%2 == 1
		if !item.computed && used[index] {
			continue // the same column twice is a duplicate name, another rule
		}
		used[index] = true
		switch {
		case aliased:
			name := fmt.Sprintf("n%d", len(list))
			list, names = append(list, item.text+" AS "+name), append(names, name)
		case item.computed:
			list, unnamed = append(list, item.text), true
		default:
			list, names = append(list, item.text), append(names, item.text[strings.LastIndex(item.text, ".")+1:])
		}
	}
	if len(list) == 0 {
		return
	}
	body := "const rows = try LiteDb.sql`SELECT " + strings.Join(list, ", ") + " FROM orders`\n"
	for _, name := range names {
		body += "void rows[0]!." + name + "\n"
	}
	codes := vip80BodyCodes(t, body)
	if unnamed {
		if !slices.Contains(codes, 8004) {
			t.Fatalf("SELECT %s: a computed result column without AS has no key the driver answers, got %v", strings.Join(list, ", "), codes)
		}
		return
	}
	if len(codes) != 0 {
		t.Fatalf("SELECT %s: every result column is named, got %v", strings.Join(list, ", "), codes)
	}
}

func FuzzVibeLangSqlResultNames(f *testing.F) {
	f.Add([]byte{3, 0})             // SELECT COUNT(*): the reported case
	f.Add([]byte{3, 0, 4, 0})       // COUNT(*), COUNT(id): reported as colliding under `count`
	f.Add([]byte{3, 1, 4, 1})       // both named
	f.Add([]byte{0, 0, 1, 0, 2, 0}) // plain columns
	f.Add([]byte{0, 1, 5, 0})
	f.Add([]byte{10, 0})
	f.Add([]byte{12, 1, 11, 1, 9, 1, 7, 1})
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) > 12 {
			data = data[:12]
		}
		checkSqlResultNames(t, data)
	})
}

func TestVibeLangSqlResultNamesSweep(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles one program per generated select list")
	}
	t.Parallel()
	state := uint32(0x80d4)
	for range 48 {
		data := make([]byte, 8)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		checkSqlResultNames(t, data)
	}
}

// A subquery used as a value, and a CTE's columns, follow the same rule
// where a name is read: the value subquery needs none, the CTE's computed
// column does.
func TestVibeLangSqlComputedColumnNames(t *testing.T) {
	clean := vip80BodyCodes(t, "const rows = try LiteDb.sql`SELECT id FROM orders WHERE id = (SELECT MAX(id) FROM orders)`\nvoid rows")
	if len(clean) != 0 {
		t.Fatalf("a value subquery needs no alias, got %v", clean)
	}
	cte := vip80BodyCodes(t, "const rows = try LiteDb.sql`WITH t AS (SELECT COUNT(*) FROM orders) SELECT count FROM t`\nvoid rows")
	if !slices.Contains(cte, 8004) {
		t.Fatalf("a CTE's computed column needs AS, got %v", cte)
	}
	returning := vip80BodyCodes(t, "const rows = try LiteDb.sql`UPDATE orders SET label = 'x' RETURNING id + 1`\nvoid rows")
	if !slices.Contains(returning, 8004) {
		t.Fatalf("a computed RETURNING column needs AS, got %v", returning)
	}
}
