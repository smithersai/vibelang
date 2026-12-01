package vibelang

import (
	"slices"
	"testing"
)

// sqlNullExpr is a generated projection with the facts an independent model
// of SQL knows about it: its host type and whether it can be NULL.
type sqlNullExpr struct {
	text     string
	hostType string
	nullable bool
}

// sqlNullGen builds expressions from a byte stream. Its nullability rule is
// SQL's, stated without reference to the analyzer: a column is nullable as
// declared, a literal is never NULL, an operator or cast is NULL when any
// operand is, and COALESCE is NULL only when every argument is.
type sqlNullGen struct {
	data []byte
	pos  int
}

func (g *sqlNullGen) next() int {
	if g.pos >= len(g.data) {
		return 0
	}
	g.pos++
	return int(g.data[g.pos-1])
}

func (g *sqlNullGen) number(depth int) sqlNullExpr {
	choice := g.next() % 9
	if depth <= 0 {
		choice %= 3
	}
	switch choice {
	case 0:
		return sqlNullExpr{"id", "number", false}
	case 1:
		return sqlNullExpr{"discount", "number", true}
	case 2:
		return sqlNullExpr{"1", "number", false}
	case 3:
		l, r := g.number(depth-1), g.number(depth-1)
		op := []string{"+", "-", "*"}[g.next()%3]
		return sqlNullExpr{"(" + l.text + " " + op + " " + r.text + ")", "number", l.nullable || r.nullable}
	case 4:
		inner := g.number(depth - 1)
		return sqlNullExpr{"(-" + inner.text + ")", "number", inner.nullable}
	case 5:
		inner := g.number(depth - 1)
		typ := []string{"integer", "numeric", "bigint", "float8"}[g.next()%4]
		return sqlNullExpr{"(" + inner.text + ")::" + typ, "number", inner.nullable}
	case 6:
		inner := g.number(depth - 1)
		return sqlNullExpr{"CAST(" + inner.text + " AS integer)", "number", inner.nullable}
	case 7:
		l, r := g.number(depth-1), g.number(depth-1)
		return sqlNullExpr{"COALESCE(" + l.text + ", " + r.text + ")", "number", l.nullable && r.nullable}
	default:
		inner := g.text(depth - 1)
		return sqlNullExpr{"LENGTH(" + inner.text + ")", "number", inner.nullable}
	}
}

func (g *sqlNullGen) text(depth int) sqlNullExpr {
	choice := g.next() % 7
	if depth <= 0 {
		choice %= 3
	}
	switch choice {
	case 0:
		return sqlNullExpr{"label", "string", false}
	case 1:
		return sqlNullExpr{"note", "string", true}
	case 2:
		return sqlNullExpr{"'x'", "string", false}
	case 3:
		l, r := g.text(depth-1), g.text(depth-1)
		return sqlNullExpr{"(" + l.text + " || " + r.text + ")", "string", l.nullable || r.nullable}
	case 4:
		inner := g.number(depth - 1)
		return sqlNullExpr{"(" + inner.text + ")::text", "string", inner.nullable}
	case 5:
		inner := g.text(depth - 1)
		return sqlNullExpr{"LOWER(" + inner.text + ")", "string", inner.nullable}
	default:
		inner := g.text(depth - 1)
		return sqlNullExpr{"CAST(" + inner.text + " AS text)", "string", inner.nullable}
	}
}

func (g *sqlNullGen) projection() sqlNullExpr {
	switch g.next() % 3 {
	case 0:
		return g.number(3)
	case 1:
		return g.text(3)
	default:
		l, r := g.number(2), g.number(2)
		op := []string{"=", "<", ">=", "<>"}[g.next()%4]
		return sqlNullExpr{l.text + " " + op + " " + r.text, "boolean", l.nullable || r.nullable}
	}
}

// checkSqlNullability compiles one read of the projection as its non-null
// host type and one as the nullable type. The strict read must be rejected
// exactly when SQL can return NULL, and the nullable read must always check.
func checkSqlNullability(t *testing.T, expr sqlNullExpr) {
	t.Helper()
	body := "const rows = try ShopDb.sql`SELECT " + expr.text + " AS total FROM orders`\n" +
		"const loose: " + expr.hostType + " | null = rows[0]!.total\n"
	if codes := vip80BodyCodes(t, body); len(codes) != 0 {
		t.Fatalf("SELECT %s: reading it as %s | null reported %v", expr.text, expr.hostType, codes)
	}
	codes := vip80BodyCodes(t, body+"const strict: "+expr.hostType+" = rows[0]!.total")
	if rejected := slices.Contains(codes, 2322); rejected != expr.nullable {
		t.Fatalf("SELECT %s: SQL nullable=%v, but reading it as %s reported %v", expr.text, expr.nullable, expr.hostType, codes)
	}
}

// P0 (review rounds 2 and 3): `discount + 1` and `discount::integer + 1` over
// a nullable column were inferred as `number`. Generated projections over
// nullable and non-null operands, with casts, operators and functions, are
// checked against SQL's null propagation.
func FuzzVibeLangSqlNullPropagation(f *testing.F) {
	f.Add([]byte{0, 3, 1, 2, 0})             // (discount + 1)
	f.Add([]byte{0, 3, 5, 1, 0, 2, 0})       // (discount)::integer + 1
	f.Add([]byte{0, 6, 1})                   // CAST(discount AS integer)
	f.Add([]byte{0, 7, 1, 0})                // COALESCE(discount, id)
	f.Add([]byte{0, 7, 1, 1})                // COALESCE(discount, discount)
	f.Add([]byte{1, 4, 5, 1, 2})             // ((discount)::numeric)::text
	f.Add([]byte{1, 3, 1, 2})                // (note || 'x')
	f.Add([]byte{2, 5, 1, 1, 2, 0})          // (discount)::bigint = 1
	f.Add([]byte{0, 8, 5, 1})                // LENGTH(LOWER(note))
	f.Add([]byte{0, 3, 3, 0, 2, 0, 4, 0, 1}) // non-null arithmetic
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) > 32 {
			data = data[:32]
		}
		g := &sqlNullGen{data: data}
		checkSqlNullability(t, g.projection())
	})
}

// The fuzz target's generator over a fixed deterministic sweep, so plain
// `go test` checks a spread of generated projections.
func TestVibeLangSqlNullPropagationSweep(t *testing.T) {
	if testing.Short() {
		t.Skip("compiles one program per generated projection")
	}
	t.Parallel()
	state := uint32(0x80a1)
	seen := map[string]bool{}
	for len(seen) < 48 {
		data := make([]byte, 12)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		expr := (&sqlNullGen{data: data}).projection()
		if seen[expr.text] {
			continue
		}
		seen[expr.text] = true
		checkSqlNullability(t, expr)
	}
}
