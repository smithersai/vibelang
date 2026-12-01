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

// PostgreSQL and MySQL drivers answer `bigint` and `numeric` values, which
// is what COUNT, SUM and AVG are, as strings; the emitted query runs through
// `$sqlNumbers(tag, columns)` over the columns the checker typed `number`.

var (
	sqlBooleanDecodeCall = regexp.MustCompile(`\$sqlBooleans\(([\w.]+), \[([^\]]*)\]\)`)
	sqlNumberDecodeCall  = regexp.MustCompile("\\$sqlNumbers\\((.+), \\[([^\\]]*)\\]\\) ?`")
)

// sqlTagForms are the ways a checked query names its tag. The last reaches
// the database through a binding another module exports, in a file that
// never spells `sql`.
var sqlTagForms = []struct{ setup, tag, tagJS string }{
	{"", "Db.sql", "Db.sql"},
	{"", "Db.sql.one", "Db.sql.one"},
	{"", "Db.sql.oneOrFail", "Db.sql.oneOrFail"},
	{"  const local = Db.sql\n", "local", "local"},
	{"  const sql = Db.sql\n", "sql<Db>", "sql"},
	{"", "query", "query"},
}

const sqlImportedTagForm = 5

type sqlBoolColumn struct {
	name, hostType string
	boolean        bool
}

// sqlBoolQuery is a generated query with what an independent reading of it
// knows: the names of its result columns that hold a boolean.
type sqlBoolQuery struct {
	text     string
	booleans []string
	numbers  []string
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
func (g *sqlBoolGen) selected(cols []sqlBoolColumn, qualifier string) (list, booleans, numbers []string) {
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
		if strings.HasPrefix(col.hostType, "number") {
			numbers = append(numbers, name)
		}
	}
	return list, booleans, numbers
}

func (g *sqlBoolGen) query(cols []sqlBoolColumn, dialect string) sqlBoolQuery {
	switch form := g.next() % 6; {
	case form == 1:
		booleans, numbers := []string(nil), []string{"id"}
		for _, col := range cols {
			if col.boolean {
				booleans = append(booleans, col.name)
			}
			if strings.HasPrefix(col.hostType, "number") {
				numbers = append(numbers, col.name)
			}
		}
		return sqlBoolQuery{"SELECT * FROM items", booleans, numbers}
	case form == 2:
		// A left join makes the joined table's columns nullable; `flag` stays a boolean.
		list, booleans, numbers := g.selected(cols, "i.")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + ", t.flag AS joined, t.label AS label FROM items i LEFT JOIN tags t ON t.item = i.id", append(booleans, "joined"), numbers}
	case form == 3:
		// A comparison is a boolean whatever its operands are; a count is not.
		list, booleans, numbers := g.selected(cols, "")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + ", id = 1 AS same, id + 1 AS following FROM items", append(booleans, "same"), append(numbers, "following")}
	case form == 4 && dialect != "mysql":
		list, booleans, numbers := g.selected(cols, "")
		return sqlBoolQuery{"UPDATE items SET id = id + 1 RETURNING " + strings.Join(list, ", "), booleans, numbers}
	case form == 5:
		// Aggregates are bigint and numeric values: strings from a PostgreSQL or MySQL driver.
		aggregates := []string{"COUNT(*)", "SUM(id)", "AVG(id)", "MAX(id)", "COUNT(*) + 1", "COALESCE(SUM(id), 0)"}
		var list, numbers []string
		for i := range 1 + g.next()%3 {
			name := fmt.Sprintf("g%d", i)
			list, numbers = append(list, aggregates[g.next()%len(aggregates)]+" AS "+name), append(numbers, name)
		}
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + ", COUNT(*) > 1 AS many FROM items", []string{"many"}, numbers}
	default:
		list, booleans, numbers := g.selected(cols, "")
		return sqlBoolQuery{"SELECT " + strings.Join(list, ", ") + " FROM items", booleans, numbers}
	}
}

// FuzzSqlBooleanDecode generates a table of boolean, nullable boolean and
// other columns and a query over it (a column list with aliases, `*`, a left
// join, an expression, RETURNING), compiles it for each dialect, and checks
// the emitted module: under SQLite and MySQL the query's tag is wrapped in
// `$sqlBooleans` over exactly the boolean result columns, and under
// PostgreSQL, whose driver answers booleans, it is not wrapped. Under
// PostgreSQL and MySQL the tag is wrapped in `$sqlNumbers` over exactly the
// number result columns, aggregates among them, and under SQLite it is not.
// The tag is written in each form the checker resolves: `Db.sql`, `.one`,
// `.oneOrFail`, a local binding, `sql<Db>`, and a binding another module
// exports.
func FuzzSqlBooleanDecode(f *testing.F) {
	startShortBudget(f)
	f.Add(uint8(0), []byte{1, 0, 1, 0, 1, 1}) // SELECT of one boolean column: the reported case
	f.Add(uint8(0), []byte{4, 0, 1, 2, 3, 4, 1})
	f.Add(uint8(1), []byte{2, 1, 2, 0, 2, 1, 1, 1, 1, 1})
	f.Add(uint8(0), []byte{3, 2, 0, 3, 3, 1, 0, 1, 1})
	f.Add(uint8(0), []byte{2, 0, 1, 4, 1, 0, 1, 1, 1, 0})
	f.Add(uint8(2), []byte{1, 0, 1, 0, 1, 1})
	f.Add(uint8(1), []byte{0, 2, 0, 1, 1})
	f.Add(uint8(15), []byte{1, 0, 1, 0, 1, 1})    // P0: the tag imported from another module, in a file that never spells `sql`
	f.Add(uint8(3), []byte{1, 0, 1, 0, 1, 1})     // Db.sql.one
	f.Add(uint8(7), []byte{4, 0, 1, 2, 3, 4, 1})  // Db.sql.oneOrFail, MySQL
	f.Add(uint8(9), []byte{1, 0, 1, 0, 1, 1})     // a local binding of Db.sql
	f.Add(uint8(12), []byte{1, 0, 1, 0, 1, 1})    // sql<Db>
	f.Add(uint8(2), []byte{0, 0, 5, 0, 0})        // P0: SELECT COUNT(*) AS g0 under PostgreSQL
	f.Add(uint8(2), []byte{0, 0, 5, 2, 1, 2, 4})  // SUM, AVG, COUNT(*) + 1 under PostgreSQL
	f.Add(uint8(1), []byte{0, 0, 5, 1, 1, 5})     // SUM under MySQL
	f.Add(uint8(0), []byte{0, 0, 5, 1, 0})        // SQLite answers numbers
	f.Add(uint8(17), []byte{0, 2, 5, 2, 0, 3, 5}) // aggregates through the imported tag, PostgreSQL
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
	// dialectIndex chooses the dialect and the form of the tag.
	dialect := []string{"sqlite", "mysql", "postgres"}[dialectIndex%3]
	g := &sqlBoolGen{data: data}
	cols := g.columns()
	query := g.query(cols, dialect)
	var fields strings.Builder
	for _, col := range cols {
		fields.WriteString("  readonly " + col.name + ": " + col.hostType + "\n")
	}
	form := int(dialectIndex/3) % len(sqlTagForms)
	tag := sqlTagForms[form]
	schemas := "export schema Item {\n  readonly id: number\n" + fields.String() + "}\n" +
		"export schema Tag {\n  readonly id: number\n  readonly item: number\n  readonly flag: boolean\n  readonly label: string\n}\n" +
		"export schema database Db (dialect: \"" + dialect + "\") {\n  table items: Item {\n    primary key (id)\n  }\n  table tags: Tag {\n    primary key (id)\n  }\n}\n"
	run := "export effect function run() {\n" + tag.setup + "  return try " + tag.tag + "`" + query.text + "`\n}\n"
	project := Single(schemas + run)
	if form == sqlImportedTagForm {
		project = Project{Files: map[string]string{
			"db.vibe":   schemas + "export const query = Db.sql\n",
			"main.vibe": "import { query } from \"./db.js\"\n" + run,
		}}
	}
	source := project.Files["main.vibe"]
	r, err := w.Compile(t.Context(), project)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Remove()
	if errors := r3Errors(r.Diagnostics); len(errors) != 0 {
		t.Fatalf("%s %q: %v\n%s", dialect, query.text, errors, source)
	}
	js := r.Outputs["out/main.js"]
	wantBooleans, wantNumbers := query.booleans, query.numbers
	if dialect == "postgres" {
		wantBooleans = nil
	}
	if dialect == "sqlite" {
		wantNumbers = nil
	}
	numbers := sqlNumberDecodeCall.FindStringSubmatch(js)
	booleans := sqlBooleanDecodeCall.FindStringSubmatch(js)
	if (booleans != nil) != (len(wantBooleans) != 0) || (booleans != nil && (booleans[1] != tag.tagJS || !slices.Equal(sqlDecodedNames(booleans[2]), wantBooleans))) {
		t.Fatalf("%s %s`%s`: the emitted query decodes booleans %v, but its boolean result columns are %v\n%s", dialect, tag.tag, query.text, booleans, wantBooleans, js)
	}
	if (numbers != nil) != (len(wantNumbers) != 0) || (numbers != nil && !slices.Equal(sqlDecodedNames(numbers[2]), wantNumbers)) {
		t.Fatalf("%s %s`%s`: the emitted query decodes numbers %v, but its number result columns are %v\n%s", dialect, tag.tag, query.text, numbers, wantNumbers, js)
	}
	if numbers != nil && booleans == nil && numbers[1] != tag.tagJS {
		t.Fatalf("%s %s`%s`: the number decode wraps %q, not the query's tag\n%s", dialect, tag.tag, query.text, numbers[1], js)
	}
}

func sqlDecodedNames(list string) []string {
	var names []string
	for _, name := range strings.Split(list, ",") {
		if name = strings.Trim(strings.TrimSpace(name), `"`); name != "" {
			names = append(names, name)
		}
	}
	return names
}
