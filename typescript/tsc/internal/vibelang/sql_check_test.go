package vibelang

import (
	"slices"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

const vip80TestPreamble = `
export schema NoteId = brand string
export schema UserId = brand string

export schema Note {
  readonly id: NoteId
  readonly authorId: UserId
  readonly title: string
  readonly body: string
  readonly archived: boolean
  readonly score: number
}

export schema User {
  readonly id: UserId
  readonly name: string
}

export schema database AppDb (dialect: "postgres") {
  table notes: Note {
    primary key (id)
    foreign key (authorId) references users(id)
  }
  table users: User {
    primary key (id)
  }
}

export schema database SqliteDb (dialect: "sqlite", naming: "snake_case") {
  table notes: Note {
    primary key (id)
    foreign key (authorId) references users(id)
  }
  table users: User {
    primary key (id)
  }
}
`

func vip80ErrorCodes(t *testing.T, src string) ([]int32, []*ast.Diagnostic) {
	t.Helper()
	program, file, _, _ := editorProgram(t, src)
	var codes []int32
	var errs []*ast.Diagnostic
	for _, d := range program.GetSyntacticDiagnostics(t.Context(), file) {
		if d.Category() == diagnostics.CategoryError {
			codes = append(codes, d.Code())
			errs = append(errs, d)
		}
	}
	for _, d := range program.GetSemanticDiagnostics(t.Context(), file) {
		if d.Category() == diagnostics.CategoryError {
			codes = append(codes, d.Code())
			errs = append(errs, d)
		}
	}
	return codes, errs
}

func TestVibeLangSqlValidQueriesAndTypeInference(t *testing.T) {
	src := vip80TestPreamble + `
export effect function listNotes(authorId: UserId) {
  const rows = try AppDb.sql` + "`" + `
    SELECT n.id, n.title, u.name AS authorName, COUNT(*) AS total, SUM(n.score) AS sumScore, COALESCE(u.name, 'anon') AS displayName
    FROM notes n
    LEFT JOIN users u ON u.id = n.authorId
    WHERE n.authorId = ${authorId}
      AND n.archived = false
    GROUP BY n.id, n.title, u.name
    HAVING COUNT(*) > ${0}
    ORDER BY n.title DESC
    LIMIT ${10}
    OFFSET ${0}
  ` + "`" + `
  const first = rows[0]
  if (first !== undefined) {
    const id: NoteId = first.id
    const title: string = first.title
    const authorName: string | null = first.authorName
    const total: number = first.total
    const sumScore: number | null = first.sumScore
    const displayName: string = first.displayName
    return { id, title, authorName, total, sumScore, displayName }
  }
  return undefined
}

export effect function crudAndCte(id: NoteId, note: Note) {
  const maybeNote = try AppDb.sql.one` + "`" + `SELECT * FROM notes WHERE id = ${id}` + "`" + `
  const created = try AppDb.sql.oneOrFail` + "`" + `
    INSERT INTO notes (id, authorId, title, body, archived, score)
    VALUES (${note.id}, ${note.authorId}, ${note.title}, ${note.body}, false, ${note.score})
    RETURNING *
  ` + "`" + `
  const updated = try AppDb.sql.oneOrFail` + "`" + `
    UPDATE notes SET title = ${"new"} WHERE id = ${id} RETURNING id, title
  ` + "`" + `
  const deleted = try AppDb.sql` + "`" + `DELETE FROM notes WHERE id = ${id} RETURNING id` + "`" + `
  const cteRows = try AppDb.sql` + "`" + `
    WITH active AS (
      SELECT id, title FROM notes WHERE archived = false
    )
    SELECT a.id, a.title FROM active a
  ` + "`" + `
  const snakeRows = try SqliteDb.sql` + "`" + `
    SELECT n.id, n.author_id FROM notes n WHERE n.author_id = ${note.authorId}
  ` + "`" + `
  const sql = AppDb.sql
  const aliased = try sql` + "`" + `SELECT id FROM notes WHERE title ILIKE ${"%hi%"}` + "`" + `
  const _createdId: NoteId = created.id
  const _updatedTitle: string = updated.title
  const _snakeAuthor: UserId | undefined = snakeRows[0]?.authorId
  return { maybeNote, _createdId, _updatedTitle, deleted, cteRows, _snakeAuthor, aliased }
}
`
	codes, errs := vip80ErrorCodes(t, src)
	if len(codes) != 0 {
		for _, d := range errs {
			t.Errorf("unexpected error %d: %s", d.Code(), d.String())
		}
		t.Fatalf("expected 0 errors, got %v", codes)
	}
}

func TestVibeLangSqlLeftJoinNullabilityEnforced(t *testing.T) {
	src := vip80TestPreamble + `
export effect function badNullRead(authorId: UserId) {
  const rows = try AppDb.sql` + "`" + `
    SELECT u.name AS authorName
    FROM notes n
    LEFT JOIN users u ON u.id = n.authorId
    WHERE n.authorId = ${authorId}
  ` + "`" + `
  const nonNull: string = rows[0]!.authorName
  return nonNull
}
`
	codes, _ := vip80ErrorCodes(t, src)
	if !slices.Contains(codes, 2322) {
		t.Fatalf("expected TS2322 for assigning nullable LEFT JOIN column to non-null string, got %v", codes)
	}
}

func TestVibeLangSqlDiagnosticsEK8001ToEK8008(t *testing.T) {
	cases := []struct {
		name     string
		body     string
		wantCode int32
	}{
		{
			name:     "EK8001 malformed syntax",
			body:     `const r = try AppDb.sql` + "`" + `SELEKT id FROM notes` + "`",
			wantCode: 8001,
		},
		{
			name:     "EK8002 unknown table",
			body:     `const r = try AppDb.sql` + "`" + `SELECT id FROM missing_table` + "`",
			wantCode: 8002,
		},
		{
			name:     "EK8003 unknown column",
			body:     `const r = try AppDb.sql` + "`" + `SELECT nope FROM notes` + "`",
			wantCode: 8003,
		},
		{
			name:     "EK8004 ambiguous column",
			body:     `const r = try AppDb.sql` + "`" + `SELECT id FROM notes n JOIN users u ON u.id = n.authorId` + "`",
			wantCode: 8004,
		},
		{
			name:     "EK8005 interpolation in table position",
			body:     `const tbl = "notes"; const r = try AppDb.sql` + "`" + `SELECT id FROM ${tbl}` + "`",
			wantCode: 8005,
		},
		{
			name:     "EK8005 interpolation in column identifier",
			body:     `const col = "id"; const r = try AppDb.sql` + "`" + `UPDATE notes SET ${col} = ${"x"}` + "`",
			wantCode: 8005,
		},
		{
			name:     "EK8006 brand mismatch parameter",
			body:     `declare const noteId: NoteId; const r = try AppDb.sql` + "`" + `SELECT id FROM notes WHERE authorId = ${noteId}` + "`",
			wantCode: 8006,
		},
		{
			name:     "EK8007 insert arity mismatch",
			body:     `declare const noteId: NoteId; const r = try AppDb.sql` + "`" + `INSERT INTO notes (id, authorId, title, body, archived, score) VALUES (${noteId})` + "`",
			wantCode: 8007,
		},
		{
			name:     "EK8008 ILIKE on sqlite",
			body:     `const r = try SqliteDb.sql` + "`" + `SELECT id FROM notes WHERE title ILIKE ${"%a%"}` + "`",
			wantCode: 8008,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := vip80TestPreamble + "export effect function f() {\n" + tc.body + "\nreturn 1\n}\n"
			codes, errs := vip80ErrorCodes(t, src)
			if !slices.Contains(codes, tc.wantCode) {
				t.Fatalf("expected EK%d, got codes %v (errs: %v)", tc.wantCode, codes, errs)
			}
		})
	}
}

func TestVibeLangSqlParserUnit(t *testing.T) {
	chunks := []sqlChunk{
		{text: "SELECT n.id, u.name FROM notes n FULL OUTER JOIN users u ON u.id = n.authorId WHERE n.id = ", startPos: 10},
		{text: " LIMIT ", startPos: 108},
		{text: "", startPos: 120},
	}
	holes := []core.TextRange{core.NewTextRange(100, 108), core.NewTextRange(115, 120)}
	q, diags := parseSqlTemplate(chunks, holes)
	if len(diags) != 0 {
		t.Fatalf("unexpected parse diags: %v", diags)
	}
	if q == nil || q.kind != sqlStmtSelect || q.sel == nil || len(q.sel.joins) != 1 || q.sel.joins[0].kind != sqlJoinFull {
		t.Fatalf("unexpected parsed query: %+v", q)
	}
}
