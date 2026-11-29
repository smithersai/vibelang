package vibelang

import "github.com/microsoft/TypeScript/tsc/internal/core"

// VIP-80 SQL DML (INSERT/UPDATE/DELETE) and expression parser.

func (p *sqlParser) parseInsert() *sqlInsertStmt {
	stmt := &sqlInsertStmt{}
	p.next() // INSERT
	if !p.matchKW("INTO") {
		p.addDiag(8001, p.cur().loc, "expected `INTO` after `INSERT`")
		return stmt
	}
	stmt.table = p.parseTableRef()
	if p.matchPunct("(") {
		for !p.matchPunct(")") && p.cur().kind != sqlTokEOF {
			col, ok := p.parseIdentOrRejectHole("INSERT column name")
			if ok {
				stmt.columns = append(stmt.columns, col)
			} else {
				break
			}
			if !p.matchPunct(",") {
				if !p.matchPunct(")") {
					p.addDiag(8001, p.cur().loc, "expected `,` or `)` in INSERT column list")
				}
				break
			}
		}
	}
	if !p.matchKW("VALUES") {
		p.addDiag(8001, p.cur().loc, "expected `VALUES` in INSERT statement")
		return stmt
	}
	stmt.values = p.parseValueTuples()
	if p.isKW("ON") && p.peek(1).kind == sqlTokIdent && p.peek(1).upper == "CONFLICT" {
		stmt.onConflict, stmt.onConflictLoc = p.parseOnConflict()
	}
	if p.isKW("RETURNING") {
		stmt.returningLoc = p.next().loc
		stmt.returning = p.parseProjectionList()
	}
	return stmt
}

func (p *sqlParser) parseValueTuples() [][]*sqlExpr {
	var rows [][]*sqlExpr
	for {
		if !p.matchPunct("(") {
			p.addDiag(8001, p.cur().loc, "expected `(` to start VALUES tuple")
			return rows
		}
		var vals []*sqlExpr
		for p.cur().kind != sqlTokEOF && !(p.cur().kind == sqlTokPunct && p.cur().text == ")") {
			e := p.parseExpr()
			if e == nil {
				break
			}
			vals = append(vals, e)
			if !p.matchPunct(",") {
				break
			}
		}
		if !p.matchPunct(")") {
			p.addDiag(8001, p.cur().loc, "expected `)` after VALUES tuple")
		}
		rows = append(rows, vals)
		if !p.matchPunct(",") {
			break
		}
	}
	return rows
}

func (p *sqlParser) parseOnConflict() (bool, core.TextRange) {
	start := p.next().loc.Pos() // ON
	p.next()                    // CONFLICT
	if p.matchPunct("(") {
		for p.cur().kind != sqlTokEOF && !p.matchPunct(")") {
			p.next()
		}
	}
	if p.matchKW("DO") {
		if !p.matchKW("NOTHING") && p.matchKW("UPDATE") && p.matchKW("SET") {
			_ = p.parseSetList()
		}
	}
	return true, core.NewTextRange(start, p.peek(-1).loc.End())
}

func (p *sqlParser) parseUpdate() *sqlUpdateStmt {
	stmt := &sqlUpdateStmt{}
	p.next() // UPDATE
	stmt.table = p.parseTableRef()
	if !p.matchKW("SET") {
		p.addDiag(8001, p.cur().loc, "expected `SET` in UPDATE statement")
		return stmt
	}
	stmt.sets = p.parseSetList()
	if p.matchKW("WHERE") {
		stmt.where = p.parseExpr()
	}
	if p.isKW("RETURNING") {
		stmt.returningLoc = p.next().loc
		stmt.returning = p.parseProjectionList()
	}
	return stmt
}

func (p *sqlParser) parseSetList() []sqlSetItem {
	var items []sqlSetItem
	for {
		start := p.cur().loc.Pos()
		col, ok := p.parseIdentOrRejectHole("UPDATE column name")
		if !ok {
			break
		}
		if !p.matchOp("=") {
			p.addDiag(8001, p.cur().loc, "expected `=` after column `"+col.name+"` in SET clause")
			break
		}
		val := p.parseExpr()
		if val == nil {
			break
		}
		items = append(items, sqlSetItem{col: col, value: val, loc: core.NewTextRange(start, val.loc.End())})
		if !p.matchPunct(",") {
			break
		}
	}
	return items
}

func (p *sqlParser) parseDelete() *sqlDeleteStmt {
	stmt := &sqlDeleteStmt{}
	p.next() // DELETE
	if !p.matchKW("FROM") {
		p.addDiag(8001, p.cur().loc, "expected `FROM` after `DELETE`")
		return stmt
	}
	stmt.table = p.parseTableRef()
	if p.matchKW("WHERE") {
		stmt.where = p.parseExpr()
	}
	if p.isKW("RETURNING") {
		stmt.returningLoc = p.next().loc
		stmt.returning = p.parseProjectionList()
	}
	return stmt
}

func (p *sqlParser) parseExpr() *sqlExpr {
	if p.depth >= maxSqlExprDepth {
		p.addDiag(8001, p.cur().loc, "SQL expression nesting too deep")
		return nil
	}
	p.depth++
	defer func() { p.depth-- }()
	return p.parseOrExpr()
}

func (p *sqlParser) parseOrExpr() *sqlExpr {
	left := p.parseAndExpr()
	if left == nil {
		return nil
	}
	for p.isKW("OR") {
		op := p.next()
		right := p.parseAndExpr()
		if right == nil {
			return left
		}
		left = &sqlExpr{kind: sqlExprBinary, op: "OR", opLoc: op.loc, left: left, right: right, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	return left
}

func (p *sqlParser) parseAndExpr() *sqlExpr {
	left := p.parseNotExpr()
	if left == nil {
		return nil
	}
	for p.isKW("AND") {
		op := p.next()
		right := p.parseNotExpr()
		if right == nil {
			return left
		}
		left = &sqlExpr{kind: sqlExprBinary, op: "AND", opLoc: op.loc, left: left, right: right, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	return left
}

func (p *sqlParser) parseNotExpr() *sqlExpr {
	if p.isKW("NOT") {
		op := p.next()
		inner := p.parseNotExpr()
		if inner == nil {
			return nil
		}
		return &sqlExpr{kind: sqlExprUnary, op: "NOT", opLoc: op.loc, left: inner, loc: core.NewTextRange(op.loc.Pos(), inner.loc.End())}
	}
	return p.parseComparisonExpr()
}

func (p *sqlParser) parseComparisonExpr() *sqlExpr {
	left := p.parseAdditiveExpr()
	if left == nil {
		return nil
	}
	if p.cur().kind == sqlTokHole {
		p.addDiag(8005, p.cur().loc, "SQL operator")
		p.next()
		return left
	}
	if p.isKW("IS") {
		op := p.next()
		neg := p.matchKW("NOT")
		if p.matchKW("NULL") {
			return &sqlExpr{kind: sqlExprIsNull, opLoc: op.loc, left: left, negated: neg, loc: core.NewTextRange(left.loc.Pos(), p.peek(-1).loc.End())}
		}
		if p.matchKW("TRUE") || p.matchKW("FALSE") {
			bTok := p.peek(-1)
			r := &sqlExpr{kind: sqlExprBool, boolVal: bTok.upper == "TRUE", loc: bTok.loc}
			return &sqlExpr{kind: sqlExprBinary, op: "=", opLoc: op.loc, left: left, right: r, loc: core.NewTextRange(left.loc.Pos(), bTok.loc.End())}
		}
		p.addDiag(8001, p.cur().loc, "expected NULL, TRUE, or FALSE after IS")
		return left
	}
	neg := false
	negStart := p.cur().loc.Pos()
	if p.isKW("NOT") && (p.peek(1).upper == "IN" || p.peek(1).upper == "LIKE" || p.peek(1).upper == "ILIKE" || p.peek(1).upper == "BETWEEN") {
		neg = true
		p.next()
	}
	if p.isKW("IN") {
		return p.parseInExpr(left, neg, negStart)
	}
	if p.isKW("LIKE") || p.isKW("ILIKE") {
		op := p.next()
		right := p.parseAdditiveExpr()
		if right == nil {
			return left
		}
		return &sqlExpr{kind: sqlExprBinary, op: op.upper, opLoc: op.loc, left: left, right: right, negated: neg, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	if p.isKW("BETWEEN") {
		op := p.next()
		lo := p.parseAdditiveExpr()
		if !p.matchKW("AND") {
			p.addDiag(8001, p.cur().loc, "expected `AND` in BETWEEN expression")
			return left
		}
		hi := p.parseAdditiveExpr()
		if lo == nil || hi == nil {
			return left
		}
		return &sqlExpr{kind: sqlExprBetween, opLoc: op.loc, left: left, right: lo, third: hi, negated: neg, loc: core.NewTextRange(left.loc.Pos(), hi.loc.End())}
	}
	if p.cur().kind == sqlTokOp && isSqlCmpOp(p.cur().text) {
		op := p.next()
		right := p.parseAdditiveExpr()
		if right == nil {
			return left
		}
		return &sqlExpr{kind: sqlExprBinary, op: op.text, opLoc: op.loc, left: left, right: right, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	return left
}

func (p *sqlParser) parseInExpr(left *sqlExpr, neg bool, _ int) *sqlExpr {
	op := p.next() // IN
	if !p.matchPunct("(") {
		p.addDiag(8001, p.cur().loc, "expected `(` after IN")
		return left
	}
	var args []*sqlExpr
	for p.cur().kind != sqlTokEOF && !(p.cur().kind == sqlTokPunct && p.cur().text == ")") {
		e := p.parseExpr()
		if e == nil {
			break
		}
		args = append(args, e)
		if !p.matchPunct(",") {
			break
		}
	}
	if !p.matchPunct(")") {
		p.addDiag(8001, p.cur().loc, "expected `)` after IN list")
	}
	return &sqlExpr{kind: sqlExprIn, opLoc: op.loc, left: left, args: args, negated: neg, loc: core.NewTextRange(left.loc.Pos(), p.peek(-1).loc.End())}
}

func (p *sqlParser) parseAdditiveExpr() *sqlExpr {
	left := p.parseMultiplicativeExpr()
	if left == nil {
		return nil
	}
	for p.cur().kind == sqlTokOp && (p.cur().text == "+" || p.cur().text == "-" || p.cur().text == "||") {
		op := p.next()
		right := p.parseMultiplicativeExpr()
		if right == nil {
			return left
		}
		left = &sqlExpr{kind: sqlExprBinary, op: op.text, opLoc: op.loc, left: left, right: right, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	return left
}

func (p *sqlParser) parseMultiplicativeExpr() *sqlExpr {
	left := p.parseUnaryExpr()
	if left == nil {
		return nil
	}
	for p.cur().kind == sqlTokOp && (p.cur().text == "*" || p.cur().text == "/" || p.cur().text == "%") {
		op := p.next()
		right := p.parseUnaryExpr()
		if right == nil {
			return left
		}
		left = &sqlExpr{kind: sqlExprBinary, op: op.text, opLoc: op.loc, left: left, right: right, loc: core.NewTextRange(left.loc.Pos(), right.loc.End())}
	}
	return left
}

func (p *sqlParser) parseUnaryExpr() *sqlExpr {
	if p.cur().kind == sqlTokOp && (p.cur().text == "-" || p.cur().text == "+") {
		op := p.next()
		inner := p.parseUnaryExpr()
		if inner == nil {
			return nil
		}
		return &sqlExpr{kind: sqlExprUnary, op: op.text, opLoc: op.loc, left: inner, loc: core.NewTextRange(op.loc.Pos(), inner.loc.End())}
	}
	return p.parsePostfixExpr()
}

func (p *sqlParser) parsePostfixExpr() *sqlExpr {
	expr := p.parsePrimaryExpr()
	if expr == nil {
		return nil
	}
	for p.cur().kind == sqlTokOp && p.cur().text == "::" {
		op := p.next()
		typeName, ok := p.parseIdentOrRejectHole("cast target type")
		if !ok {
			return expr
		}
		expr = &sqlExpr{kind: sqlExprCast, opLoc: op.loc, left: expr, typeName: typeName.name, pgCast: true, loc: core.NewTextRange(expr.loc.Pos(), typeName.loc.End())}
	}
	return expr
}

func (p *sqlParser) parsePrimaryExpr() *sqlExpr {
	tok := p.cur()
	switch tok.kind {
	case sqlTokHole:
		p.next()
		if p.matchPunct(".") {
			p.addDiag(8005, tok.loc, "table or column qualifier")
			if p.cur().kind == sqlTokIdent || p.cur().kind == sqlTokQuotedIdent || p.cur().kind == sqlTokHole {
				p.next()
			}
		}
		return &sqlExpr{kind: sqlExprHole, holeIndex: tok.holeIndex, loc: tok.loc}
	case sqlTokString:
		p.next()
		return &sqlExpr{kind: sqlExprString, text: tok.text, loc: tok.loc}
	case sqlTokNumber:
		p.next()
		return &sqlExpr{kind: sqlExprNumber, text: tok.text, loc: tok.loc}
	case sqlTokPunct:
		if tok.text == "(" {
			p.next()
			inner := p.parseExpr()
			if !p.matchPunct(")") {
				p.addDiag(8001, p.cur().loc, "expected `)` to close parenthesized SQL expression")
			}
			return inner
		}
	case sqlTokIdent, sqlTokQuotedIdent:
		return p.parseIdentOrCallExpr()
	}
	p.addDiag(8001, tok.loc, "expected SQL expression")
	return nil
}

func (p *sqlParser) parseIdentOrCallExpr() *sqlExpr {
	tok := p.next()
	if tok.kind == sqlTokIdent {
		switch tok.upper {
		case "NULL":
			return &sqlExpr{kind: sqlExprNull, loc: tok.loc}
		case "TRUE", "FALSE":
			return &sqlExpr{kind: sqlExprBool, boolVal: tok.upper == "TRUE", loc: tok.loc}
		case "CASE":
			return p.parseCaseExpr(tok.loc)
		case "CAST":
			if p.matchPunct("(") {
				return p.parseCastExpr(tok.loc)
			}
		}
	}
	if p.matchPunct("(") {
		return p.parseCallExpr(tok)
	}
	if p.matchPunct(".") {
		if p.cur().kind == sqlTokHole {
			h := p.next()
			p.addDiag(8005, h.loc, "column name")
			return &sqlExpr{kind: sqlExprQualIdent, qualifier: tok.text, text: "", loc: core.NewTextRange(tok.loc.Pos(), h.loc.End())}
		}
		if p.matchOp("*") {
			return &sqlExpr{kind: sqlExprStar, qualifier: tok.text, loc: core.NewTextRange(tok.loc.Pos(), p.peek(-1).loc.End())}
		}
		col, ok := p.parseIdentOrRejectHole("column name")
		if !ok {
			return &sqlExpr{kind: sqlExprIdent, text: tok.text, loc: tok.loc}
		}
		return &sqlExpr{kind: sqlExprQualIdent, qualifier: tok.text, text: col.name, loc: core.NewTextRange(tok.loc.Pos(), col.loc.End())}
	}
	return &sqlExpr{kind: sqlExprIdent, text: tok.text, loc: tok.loc}
}

func (p *sqlParser) parseCallExpr(fn sqlToken) *sqlExpr {
	var args []*sqlExpr
	if !p.matchPunct(")") {
		p.matchKW("DISTINCT")
		for p.cur().kind != sqlTokEOF {
			if p.matchOp("*") {
				args = append(args, &sqlExpr{kind: sqlExprStar, loc: p.peek(-1).loc})
			} else if e := p.parseExpr(); e != nil {
				args = append(args, e)
			} else {
				break
			}
			if !p.matchPunct(",") {
				break
			}
		}
		if !p.matchPunct(")") {
			p.addDiag(8001, p.cur().loc, "expected `)` after arguments to `"+fn.text+"`")
		}
	}
	return &sqlExpr{kind: sqlExprCall, text: fn.upper, args: args, loc: core.NewTextRange(fn.loc.Pos(), p.peek(-1).loc.End())}
}

func (p *sqlParser) parseCastExpr(start core.TextRange) *sqlExpr {
	inner := p.parseExpr()
	if !p.matchKW("AS") {
		p.addDiag(8001, p.cur().loc, "expected `AS` in CAST expression")
	}
	typeName, _ := p.parseIdentOrRejectHole("cast target type")
	if !p.matchPunct(")") {
		p.addDiag(8001, p.cur().loc, "expected `)` after CAST target type")
	}
	return &sqlExpr{kind: sqlExprCast, left: inner, typeName: typeName.name, loc: core.NewTextRange(start.Pos(), p.peek(-1).loc.End())}
}

func (p *sqlParser) parseCaseExpr(start core.TextRange) *sqlExpr {
	var subject *sqlExpr
	if !p.isKW("WHEN") {
		subject = p.parseExpr()
	}
	var whens []sqlWhenClause
	for p.matchKW("WHEN") {
		cond := p.parseExpr()
		if !p.matchKW("THEN") {
			p.addDiag(8001, p.cur().loc, "expected `THEN` in CASE expression")
			break
		}
		then := p.parseExpr()
		whens = append(whens, sqlWhenClause{cond: cond, then: then})
	}
	var elseExpr *sqlExpr
	if p.matchKW("ELSE") {
		elseExpr = p.parseExpr()
	}
	if !p.matchKW("END") {
		p.addDiag(8001, p.cur().loc, "expected `END` to close CASE expression")
	}
	return &sqlExpr{kind: sqlExprCase, left: subject, whens: whens, elseExpr: elseExpr, loc: core.NewTextRange(start.Pos(), p.peek(-1).loc.End())}
}

func isSqlCmpOp(op string) bool {
	switch op {
	case "=", "!=", "<>", "<", "<=", ">", ">=":
		return true
	}
	return false
}
