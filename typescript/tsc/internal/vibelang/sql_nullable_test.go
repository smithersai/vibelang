package vibelang

import (
	"slices"
	"testing"
)

const vip80NullablePreamble = `
export schema Order {
  readonly id: number
  readonly label: string
  readonly paid: boolean
  readonly discount: number | null
  readonly note: string | null
}

export schema database ShopDb (dialect: "postgres") {
  table orders: Order {
    primary key (id)
  }
}

export schema database LiteDb (dialect: "sqlite") {
  table orders: Order {
    primary key (id)
  }
}
`

func vip80BodyCodes(t *testing.T, body string) []int32 {
	t.Helper()
	src := vip80NullablePreamble + "export effect function f() {\n" + body + "\nreturn 1\n}\n"
	codes, _ := vip80ErrorCodes(t, src)
	return codes
}

// Null-propagating SQL operators keep the nullability of their operands, so a
// nullable column cannot reach host code typed as non-null.
func TestVibeLangSqlNullPropagatingOperators(t *testing.T) {
	cases := []struct{ name, projection, hostType string }{
		{"arithmetic", "discount + 1", "number"},
		{"unary minus", "-discount", "number"},
		{"comparison", "discount > 1", "boolean"},
		{"concatenation", "note || 'x'", "string"},
		{"like", "note LIKE 'a%'", "boolean"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			query := "const rows = try ShopDb.sql`SELECT " + tc.projection + " AS total FROM orders`\n"
			strict := vip80BodyCodes(t, query+"const v: "+tc.hostType+" = rows[0]!.total")
			if !slices.Contains(strict, 2322) {
				t.Fatalf("expected TS2322 for nullable %s read as %s, got %v", tc.projection, tc.hostType, strict)
			}
			loose := vip80BodyCodes(t, query+"const v: "+tc.hostType+" | null = rows[0]!.total")
			if len(loose) != 0 {
				t.Fatalf("expected nullable read of %s to check, got %v", tc.projection, loose)
			}
		})
	}
	nonNull := vip80BodyCodes(t, "const rows = try ShopDb.sql`SELECT id + 1 AS total, label || 'x' AS l, id > 1 AS big FROM orders`\n"+
		"const v: number = rows[0]!.total; const l: string = rows[0]!.l; const b: boolean = rows[0]!.big")
	if len(nonNull) != 0 {
		t.Fatalf("non-null operands must keep non-null results, got %v", nonNull)
	}
}

// UPDATE SET values obey the same column compatibility rules as INSERT.
func TestVibeLangSqlUpdateSetChecksColumnSchema(t *testing.T) {
	bad := []string{
		"UPDATE orders SET id = NULL",
		"UPDATE orders SET label = 5",
		"UPDATE orders SET id = discount + 1",
	}
	for _, q := range bad {
		if codes := vip80BodyCodes(t, "const r = try ShopDb.sql`"+q+"`"); !slices.Contains(codes, 8007) {
			t.Errorf("%s: expected EK8007, got %v", q, codes)
		}
	}
	good := []string{
		"UPDATE orders SET discount = NULL, note = NULL",
		"UPDATE orders SET id = id + 1, label = 'x', discount = discount + 1",
		"UPDATE orders SET label = ${\"x\"} WHERE id = ${1}",
	}
	for _, q := range good {
		if codes := vip80BodyCodes(t, "const r = try ShopDb.sql`"+q+"`"); len(codes) != 0 {
			t.Errorf("%s: expected no errors, got %v", q, codes)
		}
	}
}

// PostgreSQL requires boolean WHERE/ON/AND/OR/NOT operands; SQLite does not.
func TestVibeLangSqlPostgresConditionsMustBeBoolean(t *testing.T) {
	bad := []string{
		"SELECT label FROM orders WHERE label",
		"SELECT label FROM orders WHERE id",
		"SELECT o.label FROM orders o JOIN orders p ON p.label",
		"SELECT label FROM orders WHERE paid AND discount",
		"DELETE FROM orders WHERE label",
	}
	for _, q := range bad {
		if codes := vip80BodyCodes(t, "const r = try ShopDb.sql`"+q+"`"); !slices.Contains(codes, 8008) {
			t.Errorf("%s: expected EK8008, got %v", q, codes)
		}
	}
	good := []string{
		"SELECT label FROM orders WHERE paid",
		"SELECT label FROM orders WHERE discount > 1 AND NOT paid",
		"SELECT label FROM orders WHERE note IS NULL OR note LIKE 'a%'",
		"SELECT label FROM orders WHERE id IN (1, 2) AND discount BETWEEN 1 AND 2",
	}
	for _, q := range good {
		if codes := vip80BodyCodes(t, "const r = try ShopDb.sql`"+q+"`"); len(codes) != 0 {
			t.Errorf("%s: expected no errors, got %v", q, codes)
		}
	}
	if codes := vip80BodyCodes(t, "const r = try LiteDb.sql`SELECT label FROM orders WHERE id`"); len(codes) != 0 {
		t.Errorf("sqlite accepts a numeric condition, got %v", codes)
	}
}
