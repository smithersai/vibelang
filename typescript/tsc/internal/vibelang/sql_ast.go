package vibelang

import (
	"strings"
	"unicode"

	"github.com/microsoft/TypeScript/tsc/internal/core"
)

// VIP-80 SQL AST and lexer. Every token carries its exact byte range inside
// the enclosing .vibe source file so diagnostics point directly at the
// offending SQL token or `${expr}` interpolation.

type sqlTokKind int

const (
	sqlTokEOF sqlTokKind = iota
	sqlTokIdent
	sqlTokQuotedIdent
	sqlTokString
	sqlTokNumber
	sqlTokHole
	sqlTokOp
	sqlTokPunct
)

type sqlToken struct {
	kind      sqlTokKind
	text      string
	upper     string
	holeIndex int
	loc       core.TextRange
}

type sqlChunk struct {
	text     string
	startPos int
}

type sqlDiag struct {
	code int32
	loc  core.TextRange
	args []any
	// msg, when set, is the variant of the code's message to report.
	msg *Message
}

type sqlStmtKind int

const (
	sqlStmtSelect sqlStmtKind = iota + 1
	sqlStmtInsert
	sqlStmtUpdate
	sqlStmtDelete
)

type sqlJoinKind int

const (
	sqlJoinInner sqlJoinKind = iota + 1
	sqlJoinLeft
	sqlJoinRight
	sqlJoinFull
	sqlJoinCross
)

type sqlIdent struct {
	name string
	loc  core.TextRange
}

type sqlTableRef struct {
	name     string
	alias    string
	loc      core.TextRange
	aliasLoc core.TextRange
}

type sqlJoin struct {
	kind  sqlJoinKind
	table sqlTableRef
	on    *sqlExpr
	loc   core.TextRange
}

type sqlProj struct {
	star      bool
	qualifier string
	expr      *sqlExpr
	alias     string
	loc       core.TextRange
}

type sqlOrderItem struct {
	expr      *sqlExpr
	desc      bool
	nullsSpec bool
	nullsLoc  core.TextRange
	loc       core.TextRange
}

type sqlSetItem struct {
	col   sqlIdent
	value *sqlExpr
	loc   core.TextRange
}

type sqlCTE struct {
	name    string
	nameLoc core.TextRange
	query   *sqlSelectStmt
}

type sqlQuery struct {
	kind sqlStmtKind
	ctes []sqlCTE
	sel  *sqlSelectStmt
	ins  *sqlInsertStmt
	upd  *sqlUpdateStmt
	del  *sqlDeleteStmt
	loc  core.TextRange
}

type sqlSelectStmt struct {
	distinct    bool
	projections []sqlProj
	from        *sqlTableRef
	joins       []sqlJoin
	where       *sqlExpr
	groupBy     []*sqlExpr
	having      *sqlExpr
	orderBy     []sqlOrderItem
	limit       *sqlExpr
	offset      *sqlExpr
}

type sqlInsertStmt struct {
	table         sqlTableRef
	columns       []sqlIdent
	values        [][]*sqlExpr
	onConflict    bool
	onConflictLoc core.TextRange
	returning     []sqlProj
	returningLoc  core.TextRange
}

type sqlUpdateStmt struct {
	table        sqlTableRef
	sets         []sqlSetItem
	where        *sqlExpr
	returning    []sqlProj
	returningLoc core.TextRange
}

type sqlDeleteStmt struct {
	table        sqlTableRef
	where        *sqlExpr
	returning    []sqlProj
	returningLoc core.TextRange
}

type sqlExprKind int

const (
	sqlExprIdent sqlExprKind = iota + 1
	sqlExprQualIdent
	sqlExprString
	sqlExprNumber
	sqlExprBool
	sqlExprNull
	sqlExprHole
	sqlExprBinary
	sqlExprUnary
	sqlExprCall
	sqlExprIsNull
	sqlExprIn
	sqlExprBetween
	sqlExprCase
	sqlExprCast
	sqlExprStar
	sqlExprSubquery
)

type sqlWhenClause struct {
	cond *sqlExpr
	then *sqlExpr
}

type sqlExpr struct {
	kind      sqlExprKind
	text      string
	qualifier string
	op        string
	opLoc     core.TextRange
	left      *sqlExpr
	right     *sqlExpr
	third     *sqlExpr
	args      []*sqlExpr
	whens     []sqlWhenClause
	elseExpr  *sqlExpr
	holeIndex int
	negated   bool
	boolVal   bool
	pgCast    bool
	inList    bool
	subquery  *sqlSelectStmt
	typeName  string
	loc       core.TextRange
}

func isSqlIdentStart(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || b == '_'
}

func isSqlIdentCont(b byte) bool {
	return isSqlIdentStart(b) || (b >= '0' && b <= '9') || b == '$'
}

func lexSqlTemplate(chunks []sqlChunk, holes []core.TextRange) ([]sqlToken, []sqlDiag) {
	var tokens []sqlToken
	var diags []sqlDiag
	for idx, ch := range chunks {
		chunkToks, chunkDiags, endsOpenQuote := lexSqlChunk(ch, idx < len(holes), holeRangeAt(holes, idx))
		tokens = append(tokens, chunkToks...)
		diags = append(diags, chunkDiags...)
		if idx < len(holes) {
			hLoc := holes[idx]
			if !endsOpenQuote && holeFusedToIdent(ch.text, nextChunkText(chunks, idx+1)) {
				diags = append(diags, sqlDiag{
					code: 8005,
					loc:  hLoc,
					args: []any{"identifier or keyword fragment"},
				})
			}
			tokens = append(tokens, sqlToken{
				kind:      sqlTokHole,
				text:      "${...}",
				holeIndex: idx,
				loc:       hLoc,
			})
		}
	}
	eofPos := 0
	if n := len(chunks); n > 0 {
		eofPos = chunks[n-1].startPos + len(chunks[n-1].text)
	}
	tokens = append(tokens, sqlToken{kind: sqlTokEOF, loc: core.NewTextRange(eofPos, eofPos)})
	return tokens, diags
}

func holeRangeAt(holes []core.TextRange, idx int) core.TextRange {
	if idx >= 0 && idx < len(holes) {
		return holes[idx]
	}
	return core.NewTextRange(0, 0)
}

func nextChunkText(chunks []sqlChunk, idx int) string {
	if idx >= 0 && idx < len(chunks) {
		return chunks[idx].text
	}
	return ""
}

func holeFusedToIdent(prev, next string) bool {
	if len(prev) > 0 && isSqlIdentCont(prev[len(prev)-1]) {
		return true
	}
	if len(next) > 0 && isSqlIdentCont(next[0]) {
		return true
	}
	return false
}

func lexSqlChunk(ch sqlChunk, hasFollowingHole bool, holeLoc core.TextRange) ([]sqlToken, []sqlDiag, bool) {
	var tokens []sqlToken
	var diags []sqlDiag
	s, base, i := ch.text, ch.startPos, 0
	for i < len(s) {
		b := s[i]
		if unicode.IsSpace(rune(b)) {
			i++
			continue
		}
		if b == '-' && i+1 < len(s) && s[i+1] == '-' {
			i = skipSqlLineComment(s, i)
			continue
		}
		if b == '/' && i+1 < len(s) && s[i+1] == '*' {
			nextI, diag := skipSqlBlockComment(s, i, base)
			if diag != nil {
				return tokens, append(diags, *diag), false
			}
			i = nextI
			continue
		}
		if b == '\'' || b == '"' || b == '`' {
			kind := sqlTokQuotedIdent
			if b == '\'' {
				kind = sqlTokString
			}
			tok, nextI, diag, openAtEnd := lexSqlQuoted(s, i, base, b, kind, hasFollowingHole, holeLoc)
			if diag != nil {
				diags = append(diags, *diag)
			} else {
				tokens = append(tokens, tok)
			}
			i = nextI
			if openAtEnd {
				return tokens, diags, true
			}
			continue
		}
		if b >= '0' && b <= '9' {
			tok, nextI := lexSqlNumber(s, i, base)
			tokens, i = append(tokens, tok), nextI
			continue
		}
		if isSqlIdentStart(b) {
			tok, nextI := lexSqlIdent(s, i, base)
			tokens, i = append(tokens, tok), nextI
			continue
		}
		tok, nextI, bad := lexSqlSymbol(s, i, base)
		if bad {
			diags = append(diags, sqlDiag{code: 8001, loc: core.NewTextRange(base+i, base+i+1), args: []any{"unexpected character " + string(b)}})
			i++
			continue
		}
		tokens, i = append(tokens, tok), nextI
	}
	return tokens, diags, false
}

func skipSqlLineComment(s string, i int) int {
	for i < len(s) && s[i] != '\n' {
		i++
	}
	return i
}

func skipSqlBlockComment(s string, start, base int) (int, *sqlDiag) {
	i := start + 2
	for i+1 < len(s) {
		if s[i] == '*' && s[i+1] == '/' {
			return i + 2, nil
		}
		i++
	}
	return len(s), &sqlDiag{code: 8001, loc: core.NewTextRange(base+start, base+len(s)), args: []any{"unterminated SQL block comment"}}
}

func lexSqlNumber(s string, start, base int) (sqlToken, int) {
	i := start
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i+1 < len(s) && s[i] == '.' && s[i+1] >= '0' && s[i+1] <= '9' {
		i++
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
	}
	return sqlToken{kind: sqlTokNumber, text: s[start:i], loc: core.NewTextRange(base+start, base+i)}, i
}

func lexSqlIdent(s string, start, base int) (sqlToken, int) {
	i := start + 1
	for i < len(s) && isSqlIdentCont(s[i]) {
		i++
	}
	word := s[start:i]
	return sqlToken{kind: sqlTokIdent, text: word, upper: strings.ToUpper(word), loc: core.NewTextRange(base+start, base+i)}, i
}

func lexSqlQuoted(s string, start, base int, quote byte, kind sqlTokKind, hasHole bool, holeLoc core.TextRange) (sqlToken, int, *sqlDiag, bool) {
	i := start + 1
	var buf strings.Builder
	for i < len(s) {
		if s[i] == quote {
			if i+1 < len(s) && s[i+1] == quote {
				buf.WriteByte(quote)
				i += 2
				continue
			}
			i++
			text := buf.String()
			return sqlToken{kind: kind, text: text, upper: strings.ToUpper(text), loc: core.NewTextRange(base+start, base+i)}, i, nil, false
		}
		buf.WriteByte(s[i])
		i++
	}
	if hasHole {
		return sqlToken{}, len(s), &sqlDiag{code: 8005, loc: holeLoc, args: []any{"quoted SQL literal or identifier"}}, true
	}
	return sqlToken{}, len(s), &sqlDiag{code: 8001, loc: core.NewTextRange(base+start, base+len(s)), args: []any{"unterminated SQL string or quoted identifier"}}, false
}

func lexSqlSymbol(s string, i, base int) (sqlToken, int, bool) {
	if i+1 < len(s) {
		two := s[i : i+2]
		switch two {
		case "!=", "<>", "<=", ">=", "||", "::":
			return sqlToken{kind: sqlTokOp, text: two, upper: two, loc: core.NewTextRange(base+i, base+i+2)}, i + 2, false
		}
	}
	b := s[i]
	loc := core.NewTextRange(base+i, base+i+1)
	switch b {
	case '(', ')', ',', '.', ';':
		return sqlToken{kind: sqlTokPunct, text: string(b), upper: string(b), loc: loc}, i + 1, false
	case '=', '<', '>', '+', '-', '*', '/', '%':
		return sqlToken{kind: sqlTokOp, text: string(b), upper: string(b), loc: loc}, i + 1, false
	}
	return sqlToken{}, i + 1, true
}
