package vibelangfuzz

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// VIP-80 P0: a result column the checker typed `boolean` came back from
// SQLite and MySQL as 0 or 1. The emitted query now runs through
// `$sqlBooleans(tag, columns)`, which decodes the columns the compiler names.

var sqlBooleanDecodeCall = regexp.MustCompile(`\$sqlBooleans\(Db\.sql, \[([^\]]*)\]\)`)

type sqlBoolColumn struct {
	name, hostType string
	boolean        bool
}

// sqlBoolQuery is a generated query with what an independent reading of it
// knows: the names of its result columns that hold a boolean.
type sqlBoolQuery struct {
	text     string
	booleans []string
}

type sqlBoolGen struct {
	data []byte
	pos  int
}

func (g *sqlBoolGen) next() int {
	if g.pos >= len(g.data) {
		return 0
	}
	g.pos++
	return int(g.data[g.pos-1])
}

func (g *sqlBoolGen) columns() []sqlBoolColumn {
	kinds := []struct {
		hostType string
		boolean  bool
	}{{"boolean", true}, {"boolean | null", true}, {"number", false}, {"string", false}, {"number | null", false}}
	cols := make([]sqlBoolColumn, 1+g.next()%5)
	for i := range cols {
		kind := kinds[g.next()%len(kinds)]
		cols[i] = sqlBoolColumn{fmt.Sprintf("k%d", i), kind.hostType, kind.boolean}
	}
	return cols
}

// selected picks a non-empty run of columns, each under its own name or an alias.
func (g *sqlBoolGen) selected(cols []sqlBoolColumn, qualifier string) (list []string, booleans []string) {
	for i, col := range cols {
		if g.next()%3 == 0 && !(i == len(cols)-1 && len(list) == 0) {
			continue
		}
		name, item := col.name, qualifier+col.name
		if g.next()%2 == 0 {
			name = fmt.Sprintf("a%d", i)
			item += " AS " + name
		}
		list = append(list, item)
		if col.boolean {
			booleans = append(booleans, name)
		}
	}
	return list, booleans
}

func (g *sqlBoolGen) query(cols []sqlBoolColumn, dialect string) sqlBoolQuery {
	switch form := g.next() % 5; {
	case form == 1:
		var booleans []string
		for _, col := range cols {
			if col.boolean {
				booleans = append(booleans, col.name)
			}
		}
		return sqlBoolQuery{"SELECT * FROM items", booleans}
	case form == 2:
		// A left join makes the joined table's columns nullable; `flag` stays a boolean.
		list, booleans := g.selected(cols, "i.")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + ", t.flag AS joined, t.label AS label FROM items i LEFT JOIN tags t ON t.item = i.id", append(booleans, "joined")}
	case form == 3:
		// A comparison is a boolean whatever its operands are; a count is not.
		list, booleans := g.selected(cols, "")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + ", id = 1 AS same, id + 1 AS following FROM items", append(booleans, "same")}
	case form == 4 && dialect != "mysql":
		list, booleans := g.selected(cols, "")
		return sqlBoolQuery{"UPDATE items SET id = id + 1 RETURNING " + strings.Join(list, ", "), booleans}
	default:
		list, booleans := g.selected(cols, "")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + " FROM items", booleans}
	}
}

// FuzzSqlBooleanDecode generates a table of boolean, nullable boolean and
// other columns and a query over it (a column list with aliases, `*`, a left
// join, an expression, RETURNING), compiles it for each dialect, and checks
// the emitted module: under SQLite and MySQL the query's tag is wrapped in
// `$sqlBooleans` over exactly the boolean result columns, and under
// PostgreSQL, whose driver answers booleans, it is not wrapped.
func FuzzSqlBooleanDecode(f *testing.F) {
	startShortBudget(f)
	f.Add(uint8(0), []byte{1, 0, 1, 0, 1, 1}) // SELECT of one boolean column: the reported case
	f.Add(uint8(0), []byte{4, 0, 1, 2, 3, 4, 1})
	f.Add(uint8(1), []byte{2, 1, 2, 0, 2, 1, 1, 1, 1, 1})
	f.Add(uint8(0), []byte{3, 2, 0, 3, 3, 1, 0, 1, 1})
	f.Add(uint8(0), []byte{2, 0, 1, 4, 1, 0, 1, 1, 1, 0})
	f.Add(uint8(2), []byte{1, 0, 1, 0, 1, 1})
	f.Add(uint8(1), []byte{0, 2, 0, 1, 1})
	w := NewWorkspace(f)
	f.Fuzz(func(t *testing.T, dialectIndex uint8, data []byte) {
		checkSqlBooleanDecode(t, w, dialectIndex, data)
	})
}

// TestSqlBooleanDecodeSweep runs the fuzz target's generator over a fixed
// deterministic spread of inputs, so a plain `go test` checks more than the
// seeds.
func TestSqlBooleanDecodeSweep(t *testing.T) {
	w := NewWorkspace(t)
	state := uint32(0x80b0)
	for range 240 {
		data := make([]byte, 14)
		for i := range data {
			state = state*1664525 + 1013904223
			data[i] = byte(state >> 16)
		}
		checkSqlBooleanDecode(t, w, data[0], data[1:])
	}
}

func checkSqlBooleanDecode(t *testing.T, w *Workspace, dialectIndex uint8, data []byte) {
	t.Helper()
	if len(data) > 24 {
		data = data[:24]
	}
	dialect := []string{"sqlite", "mysql", "postgres"}[dialectIndex%3]
	g := &sqlBoolGen{data: data}
	cols := g.columns()
	query := g.query(cols, dialect)
	var fields strings.Builder
	for _, col := range cols {
		fields.WriteString("  readonly " + col.name + ": " + col.hostType + "\n")
	}
	source := "export schema Item {\n  readonly id: number\n" + fields.String() + "}\n" +
		"export schema Tag {\n  readonly id: number\n  readonly item: number\n  readonly flag: boolean\n  readonly label: string\n}\n" +
		"export schema database Db (dialect: \"" + dialect + "\") {\n  table items: Item {\n    primary key (id)\n  }\n  table tags: Tag {\n    primary key (id)\n  }\n}\n" +
		"export effect function run() {\n  return try Db.sql`" + query.text + "`\n}\n"
	r, err := w.Compile(t.Context(), Single(source))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Remove()
	if errors := r3Errors(r.Diagnostics); len(errors) != 0 {
		t.Fatalf("%s %q: %v\n%s", dialect, query.text, errors, source)
	}
	js := r.Outputs["out/main.js"]
	var decoded []string
	match := sqlBooleanDecodeCall.FindStringSubmatch(js)
	if match != nil && strings.TrimSpace(match[1]) != "" {
		for _, name := range strings.Split(match[1], ",") {
			decoded = append(decoded, strings.Trim(strings.TrimSpace(name), `"`))
		}
	}
	want := query.booleans
	if dialect == "postgres" {
		want = nil
	}
	if (match != nil) != (len(want) != 0) || !slices.Equal(decoded, want) {
		t.Fatalf("%s %q: the emitted query decodes %v, but its boolean result columns are %v\n%s", dialect, query.text, decoded, want, js)
	}
}
