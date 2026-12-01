package vibelang

import (
	"strings"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// FuzzVibeLangSqlChecker ensures arbitrary SQL templates, multi-hole
// interpolations, and `schema database` declarations never panic or hang.
func FuzzVibeLangSqlChecker(f *testing.F) {
	seeds := []string{
		"SELECT * FROM notes WHERE id = $HOLE$",
		"SELECT n.id, u.name AS authorName FROM notes n LEFT JOIN users u ON u.id = n.authorId WHERE n.archived = false",
		"SELECT id FROM $HOLE$",
		"INSERT INTO notes (id, title) VALUES ($HOLE$, $HOLE$) RETURNING *",
		"UPDATE notes SET title = $HOLE$ WHERE id = $HOLE$",
		"DELETE FROM notes WHERE id = $HOLE$ RETURNING id",
		"WITH c AS (SELECT id FROM notes) SELECT * FROM c",
		"SELECT 'unterminated $HOLE$ string",
		"SELECT /* unterminated comment",
		"SELECT ((((((((((1)))))))))) FROM notes",
		"SELECT COUNT(*), SUM(score), COALESCE(name, 'x') FROM notes GROUP BY id HAVING COUNT(*) > 1 ORDER BY id DESC NULLS LAST LIMIT 5 OFFSET 1",
		"SELECT * FROM notes WHERE title ILIKE $HOLE$ AND id::text = $HOLE$",
		"SELECT id FROM notes WHERE id IN $HOLE$ AND title NOT IN $HOLE$",
		"SELECT id FROM notes WHERE id IN (SELECT id FROM users WHERE id = $HOLE$) ORDER BY total",
		"SELECT (SELECT COUNT(*) FROM users) AS n, COUNT(*) AS total FROM notes GROUP BY n ORDER BY total",
		"SELECT id FROM notes WHERE id IN (SELECT",
		"SELECT id FROM notes WHERE id IN ((((SELECT id FROM (SELECT",
		"",
		"$HOLE$",
		";;;",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		if len(raw) > 2048 {
			raw = raw[:2048]
		}
		parts := strings.Split(raw, "$HOLE$")
		if len(parts) > 16 {
			parts = parts[:16]
		}
		chunks := make([]sqlChunk, len(parts))
		holes := make([]core.TextRange, 0, len(parts)-1)
		offset := 1
		for i, part := range parts {
			chunks[i] = sqlChunk{text: part, startPos: offset}
			offset += len(part)
			if i+1 < len(parts) {
				holes = append(holes, core.NewTextRange(offset, offset+4))
				offset += 4
			}
		}
		_, _ = parseSqlTemplate(chunks, holes)

		declSrc := "export schema database FuzzDb (dialect: \"postgres\") {\n" + raw + "\n}\n"
		_ = parser.ParseSourceFile(ast.SourceFileParseOptions{
			FileName: tspath.RootedFilePathFromAbsolute("/fuzz_sql.vibe"),
			PathKey:  tspath.PathKey("/fuzz_sql.vibe"),
		}, declSrc, core.ScriptKindTS)
	})
}
