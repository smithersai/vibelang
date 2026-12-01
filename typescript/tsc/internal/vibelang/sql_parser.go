package vibelang

import "github.com/microsoft/TypeScript/tsc/internal/core"

// VIP-80 recursive-descent SQL statement parser. Every syntax error records an
// exact source span inside the template literal (EK8001), and any `${expr}`
// interpolation in a non-value SQL position (table, column, alias, keyword,
// clause, or operator) is rejected with EK8005.

const maxSqlExprDepth = 64

type sqlParser struct {
	tokens []sqlToken
	pos    int
	diags  []sqlDiag
	depth  int
}

func parseSqlTemplate(chunks []sqlChunk, holes []core.TextRange) (*sqlQuery, []sqlDiag) {
	tokens, lexDiags := lexSqlTemplate(chunks, holes)
	p := &sqlParser{tokens: tokens, diags: lexDiags}
	if len(lexDiags) > 0 && p.cur().kind == sqlTokEOF {
		return nil, p.diags
	}
	q := p.parseQuery()
	for p.cur().kind == sqlTokPunct && p.cur().text == ";" {
		p.pos++
	}
	if p.cur().kind != sqlTokEOF {
		if p.cur().kind == sqlTokHole {
			p.addDiag(8005, p.cur().loc, "SQL clause or keyword")
		} else {
			p.addDiag(8001, p.cur().loc, "unexpected token `"+p.cur().text+"` after SQL statement")
		}
	}
	return q, p.diags
}

func (p *sqlParser) cur() sqlToken {
	if p.pos >= len(p.tokens) {
		return sqlToken{kind: sqlTokEOF}
	}
	return p.tokens[p.pos]
}

func (p *sqlParser) peek(offset int) sqlToken {
	idx := p.pos + offset
	if idx < 0 || idx >= len(p.tokens) {
		return sqlToken{kind: sqlTokEOF}
	}
	return p.tokens[idx]
}

func (p *sqlParser) next() sqlToken {
	tok := p.cur()
	if p.pos < len(p.tokens) {
		p.pos++
	}
	return tok
}

func (p *sqlParser) isKW(kw string) bool {
	tok := p.cur()
	return tok.kind == sqlTokIdent && tok.upper == kw
}

func (p *sqlParser) matchKW(kw string) bool {
	if p.isKW(kw) {
		p.pos++
		return true
	}
	return false
}

func (p *sqlParser) matchPunct(ch string) bool {
	tok := p.cur()
	if tok.kind == sqlTokPunct && tok.text == ch {
		p.pos++
		return true
	}
	return false
}

func (p *sqlParser) matchOp(op string) bool {
	tok := p.cur()
	if tok.kind == sqlTokOp && tok.text == op {
		p.pos++
		return true
	}
	return false
}

func (p *sqlParser) addDiag(code int32, loc core.TextRange, args ...any) {
	if len(p.diags) >= 16 {
		return
	}
	p.diags = append(p.diags, sqlDiag{code: code, loc: loc, args: args})
}

func (p *sqlParser) parseQuery() *sqlQuery {
	start := p.cur().loc.Pos()
	q := &sqlQuery{}
	if p.matchKW("WITH") {
		p.matchKW("RECURSIVE")
		q.ctes = p.parseCTEs()
	}
	switch {
	case p.isKW("SELECT"):
		q.kind = sqlStmtSelect
		q.sel = p.parseSelect()
	case p.isKW("INSERT"):
		q.kind = sqlStmtInsert
		q.ins = p.parseInsert()
	case p.isKW("UPDATE"):
		q.kind = sqlStmtUpdate
		q.upd = p.parseUpdate()
	case p.isKW("DELETE"):
		q.kind = sqlStmtDelete
		q.del = p.parseDelete()
	case p.cur().kind == sqlTokHole:
		p.addDiag(8005, p.cur().loc, "SQL statement keyword")
		p.next()
	default:
		p.addDiag(8001, p.cur().loc, "expected SELECT, INSERT, UPDATE, DELETE, or WITH")
	}
	q.loc = core.NewTextRange(start, p.cur().loc.End())
	return q
}

func (p *sqlParser) parseCTEs() []sqlCTE {
	var ctes []sqlCTE
	for {
		name, ok := p.parseIdentOrRejectHole("CTE name")
		if !ok {
			return ctes
		}
		if !p.matchKW("AS") {
			p.addDiag(8001, p.cur().loc, "expected `AS` after CTE name `"+name.name+"`")
			return ctes
		}
		if !p.matchPunct("(") {
			p.addDiag(8001, p.cur().loc, "expected `(` to start CTE query")
			return ctes
		}
		sel := p.parseSelect()
		if !p.matchPunct(")") {
			p.addDiag(8001, p.cur().loc, "expected `)` after CTE query")
		}
		ctes = append(ctes, sqlCTE{name: name.name, nameLoc: name.loc, query: sel})
		if !p.matchPunct(",") {
			break
		}
	}
	return ctes
}

func (p *sqlParser) parseSelect() *sqlSelectStmt {
	stmt := &sqlSelectStmt{}
	if !p.matchKW("SELECT") {
		p.addDiag(8001, p.cur().loc, "expected `SELECT`")
		return stmt
	}
	if p.matchKW("DISTINCT") {
		stmt.distinct = true
	}
	stmt.projections = p.parseProjectionList()
	if p.matchKW("FROM") {
		tbl := p.parseTableRef()
		stmt.from = &tbl
		stmt.joins = p.parseJoins()
	}
	if p.matchKW("WHERE") {
		stmt.where = p.parseExpr()
	}
	if p.matchKW("GROUP") {
		if !p.matchKW("BY") {
			p.addDiag(8001, p.cur().loc, "expected `BY` after `GROUP`")
		} else {
			stmt.groupBy = p.parseGroupByList()
		}
	}
	if p.matchKW("HAVING") {
		stmt.having = p.parseExpr()
	}
	if p.matchKW("ORDER") {
		if !p.matchKW("BY") {
			p.addDiag(8001, p.cur().loc, "expected `BY` after `ORDER`")
		} else {
			stmt.orderBy = p.parseOrderByList()
		}
	}
	if p.matchKW("LIMIT") {
		stmt.limit = p.parseExpr()
	}
	if p.matchKW("OFFSET") {
		stmt.offset = p.parseExpr()
	}
	return stmt
}

func (p *sqlParser) parseProjectionList() []sqlProj {
	var projs []sqlProj
	for {
		proj, ok := p.parseProjection()
		if !ok {
			break
		}
		projs = append(projs, proj)
		if !p.matchPunct(",") {
			break
		}
	}
	if len(projs) == 0 {
		p.addDiag(8001, p.cur().loc, "expected at least one projection in SELECT list")
	}
	return projs
}

func (p *sqlParser) parseProjection() (sqlProj, bool) {
	start := p.cur().loc.Pos()
	if p.matchOp("*") {
		return sqlProj{star: true, loc: core.NewTextRange(start, p.peek(-1).loc.End())}, true
	}
	if (p.cur().kind == sqlTokIdent || p.cur().kind == sqlTokQuotedIdent) &&
		p.peek(1).kind == sqlTokPunct && p.peek(1).text == "." &&
		p.peek(2).kind == sqlTokOp && p.peek(2).text == "*" {
		qual := p.next().text
		p.next() // .
		star := p.next()
		return sqlProj{star: true, qualifier: qual, loc: core.NewTextRange(start, star.loc.End())}, true
	}
	expr := p.parseExpr()
	if expr == nil {
		return sqlProj{}, false
	}
	alias := ""
	if p.matchKW("AS") {
		id, ok := p.parseIdentOrRejectHole("column alias")
		if ok {
			alias = id.name
		}
	} else if p.cur().kind == sqlTokIdent && !isSqlClauseKeyword(p.cur().upper) {
		alias = p.next().text
	} else if p.cur().kind == sqlTokQuotedIdent {
		alias = p.next().text
	}
	return sqlProj{expr: expr, alias: alias, loc: core.NewTextRange(start, p.peek(-1).loc.End())}, true
}

func (p *sqlParser) parseTableRef() sqlTableRef {
	id, ok := p.parseIdentOrRejectHole("table name")
	if !ok {
		return sqlTableRef{loc: p.cur().loc}
	}
	ref := sqlTableRef{name: id.name, loc: id.loc}
	if p.matchKW("AS") {
		al, ok := p.parseIdentOrRejectHole("table alias")
		if ok {
			ref.alias = al.name
			ref.aliasLoc = al.loc
		}
	} else if p.cur().kind == sqlTokIdent && !isSqlClauseKeyword(p.cur().upper) {
		tok := p.next()
		ref.alias = tok.text
		ref.aliasLoc = tok.loc
	} else if p.cur().kind == sqlTokQuotedIdent {
		tok := p.next()
		ref.alias = tok.text
		ref.aliasLoc = tok.loc
	}
	return ref
}

func (p *sqlParser) parseJoins() []sqlJoin {
	var joins []sqlJoin
	for {
		kind, start, ok := p.parseJoinPrefix()
		if !ok {
			break
		}
		tbl := p.parseTableRef()
		var onExpr *sqlExpr
		if p.matchKW("ON") {
			onExpr = p.parseExpr()
		} else if kind != sqlJoinCross {
			p.addDiag(8001, p.cur().loc, "expected `ON <condition>` after JOIN table")
		}
		joins = append(joins, sqlJoin{kind: kind, table: tbl, on: onExpr, loc: core.NewTextRange(start, p.peek(-1).loc.End())})
	}
	return joins
}

func (p *sqlParser) parseJoinPrefix() (sqlJoinKind, int, bool) {
	start := p.cur().loc.Pos()
	switch {
	case p.matchKW("JOIN"):
		return sqlJoinInner, start, true
	case p.matchKW("INNER"):
		if !p.matchKW("JOIN") {
			p.addDiag(8001, p.cur().loc, "expected `JOIN` after `INNER`")
			return 0, start, false
		}
		return sqlJoinInner, start, true
	case p.matchKW("LEFT"):
		p.matchKW("OUTER")
		if !p.matchKW("JOIN") {
			p.addDiag(8001, p.cur().loc, "expected `JOIN` after `LEFT`")
			return 0, start, false
		}
		return sqlJoinLeft, start, true
	case p.matchKW("RIGHT"):
		p.matchKW("OUTER")
		if !p.matchKW("JOIN") {
			p.addDiag(8001, p.cur().loc, "expected `JOIN` after `RIGHT`")
			return 0, start, false
		}
		return sqlJoinRight, start, true
	case p.matchKW("FULL"):
		p.matchKW("OUTER")
		if !p.matchKW("JOIN") {
			p.addDiag(8001, p.cur().loc, "expected `JOIN` after `FULL`")
			return 0, start, false
		}
		return sqlJoinFull, start, true
	case p.matchKW("CROSS"):
		if !p.matchKW("JOIN") {
			p.addDiag(8001, p.cur().loc, "expected `JOIN` after `CROSS`")
			return 0, start, false
		}
		return sqlJoinCross, start, true
	default:
		return 0, start, false
	}
}

func (p *sqlParser) parseGroupByList() []*sqlExpr {
	var out []*sqlExpr
	for {
		if p.cur().kind == sqlTokHole {
			p.addDiag(8005, p.cur().loc, "GROUP BY column")
			p.next()
		} else if e := p.parseExpr(); e != nil {
			out = append(out, e)
		} else {
			break
		}
		if !p.matchPunct(",") {
			break
		}
	}
	return out
}

func (p *sqlParser) parseOrderByList() []sqlOrderItem {
	var out []sqlOrderItem
	for {
		start := p.cur().loc.Pos()
		if p.cur().kind == sqlTokHole {
			p.addDiag(8005, p.cur().loc, "ORDER BY column")
			p.next()
			if !p.matchPunct(",") {
				break
			}
			continue
		}
		e := p.parseExpr()
		if e == nil {
			break
		}
		item := sqlOrderItem{expr: e}
		if p.matchKW("DESC") {
			item.desc = true
		} else {
			p.matchKW("ASC")
		}
		if p.cur().kind == sqlTokHole {
			p.addDiag(8005, p.cur().loc, "ORDER BY direction")
			p.next()
		}
		if p.isKW("NULLS") {
			nStart := p.next().loc.Pos()
			if !p.matchKW("FIRST") && !p.matchKW("LAST") {
				p.addDiag(8001, p.cur().loc, "expected `FIRST` or `LAST` after `NULLS`")
			}
			item.nullsSpec = true
			item.nullsLoc = core.NewTextRange(nStart, p.peek(-1).loc.End())
		}
		item.loc = core.NewTextRange(start, p.peek(-1).loc.End())
		out = append(out, item)
		if !p.matchPunct(",") {
			break
		}
	}
	return out
}

func (p *sqlParser) parseIdentOrRejectHole(role string) (sqlIdent, bool) {
	tok := p.cur()
	if tok.kind == sqlTokHole {
		p.addDiag(8005, tok.loc, role)
		p.next()
		return sqlIdent{}, false
	}
	if tok.kind == sqlTokIdent || tok.kind == sqlTokQuotedIdent {
		p.next()
		return sqlIdent{name: tok.text, loc: tok.loc}, true
	}
	p.addDiag(8001, tok.loc, "expected "+role)
	return sqlIdent{}, false
}

func isSqlClauseKeyword(upper string) bool {
	switch upper {
	case "FROM", "WHERE", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "OUTER",
		"ON", "GROUP", "BY", "HAVING", "ORDER", "LIMIT", "OFFSET", "SET", "VALUES",
		"RETURNING", "UNION", "INTERSECT", "EXCEPT", "AND", "OR", "AS", "INTO",
		"ASC", "DESC", "NULLS", "FIRST", "LAST", "WHEN", "THEN", "ELSE", "END", "CONFLICT", "DO":
		return true
	}
	return false
}
