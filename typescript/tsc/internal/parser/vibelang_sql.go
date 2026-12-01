package parser

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Schema database declarations (VIP-80): compile-time checked SQL database
// schemas that bind SQL table names to existing VibeLang `schema` types and
// expose parameterized `AppDb.sql`, `AppDb.sql.one`, and `AppDb.sql.oneOrFail`
// tagged templates backed by Effect SqlClient.

// VibeSyntaxSchemaDatabase is the Name recorded in VibeSyntax for a
// `schema database` declaration.
const VibeSyntaxSchemaDatabase = "schema database"

type sqlTableDecl struct {
	name        *ast.Node
	schemaExpr  *ast.Node
	primaryKey  []*ast.Node
	foreignKeys []sqlForeignKeyDecl
	loc         core.TextRange
}

type sqlForeignKeyDecl struct {
	columns    []*ast.Node
	refTable   *ast.Node
	refColumns []*ast.Node
	loc        core.TextRange
}

// isStartOfVibeLangSchemaDatabase reports whether the current `schema` token
// starts a `schema database Name` declaration on the same line.
func (p *Parser) isStartOfVibeLangSchemaDatabase() bool {
	return p.lookAhead(func(p *Parser) bool {
		p.nextToken() // schema
		if p.token != ast.KindIdentifier || p.scanner.TokenText() != "database" || p.hasPrecedingLineBreak() {
			return false
		}
		p.nextToken()
		return !p.hasPrecedingLineBreak() && p.isIdentifier()
	})
}

// parseSchemaDatabaseDeclaration parses:
//
//	export? schema database AppDb (dialect: "postgres" | "sqlite" | "mysql", naming?: "snake_case" | "camelCase") {
//	  table notes: Note {
//	    primary key (id)
//	    foreign key (authorId) references users(id)
//	  }
//	}
func (p *Parser) parseSchemaDatabaseDeclaration(pos int, jsdoc jsdocScannerInfo, modifiers *ast.ModifierList) *ast.Node {
	schemaWord := p.tokenRange()
	p.nextToken() // schema
	if p.scanner.HasUnicodeEscape() || p.scanner.HasExtendedUnicodeEscape() {
		p.parseErrorAtCurrentToken(diagnostics.Keywords_cannot_contain_escape_characters)
	}
	p.nextToken() // database
	name := p.parseBindingIdentifier()
	form := VibeSyntax{
		Kind:    VibeSyntaxDeclaration,
		Name:    VibeSyntaxSchemaDatabase,
		Head:    core.NewTextRange(schemaWord.Pos(), name.End()),
		Ambient: p.isVibeLangAmbientService(modifiers),
	}
	dialect, naming := p.parseSchemaDatabaseOptions(name.Loc)
	tables := p.parseSchemaDatabaseBody(&form, name.Loc)
	p.parseOptional(ast.KindSemicolonToken)
	form.Range = core.NewTextRange(scanner.SkipTrivia(p.sourceText, pos), p.nodePos())
	p.recordVibeSyntax(form)

	initExpr := p.buildSchemaDatabaseObject(name.Loc, dialect, naming, tables)
	declRange := core.NewTextRange(name.Pos(), initExpr.End())
	decl := p.vibelangSpanning(p.factory.NewVariableDeclaration(name, nil, nil, initExpr), declRange)
	list := p.vibelangSpanning(p.factory.NewVariableDeclarationList(p.newNodeList(declRange, []*ast.Node{decl}), ast.NodeFlagsConst), declRange)
	stmt := p.factory.NewVariableStatement(modifiers, list)
	p.finishNode(stmt, pos)
	p.withJSDoc(stmt, jsdoc)
	p.reparseList = append(p.reparseList, p.vibelangSchemaDatabaseType(schemaWord, name, modifiers))
	return stmt
}

func (p *Parser) parseSchemaDatabaseOptions(anchor core.TextRange) (dialect string, naming string) {
	dialect, naming = "postgres", "camelCase"
	if p.token != ast.KindOpenParenToken {
		p.reportSchemaDatabaseError(anchor, 8001, "Expected `(dialect: \"postgres\" | \"sqlite\" | \"mysql\")` after `schema database` name.")
		return dialect, naming
	}
	p.nextToken() // (
	seenDialect := false
	for p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile && p.token != ast.KindOpenBraceToken {
		if p.token != ast.KindIdentifier {
			p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected database option `dialect` or `naming`.")
			p.nextToken()
			continue
		}
		keyLoc := p.tokenRange()
		key := p.scanner.TokenText()
		p.nextToken()
		p.parseExpected(ast.KindColonToken)
		if p.token != ast.KindStringLiteral {
			p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected string literal for `"+key+"` option.")
			if p.token != ast.KindCommaToken && p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile {
				p.nextToken()
			}
		} else {
			valLoc := p.tokenRange()
			val := p.scanner.TokenValue()
			p.nextToken()
			switch key {
			case "dialect":
				seenDialect = true
				if val != "postgres" && val != "sqlite" && val != "mysql" {
					p.reportSchemaDatabaseError(valLoc, 8008, "Unsupported SQL dialect `"+val+"`; expected \"postgres\", \"sqlite\", or \"mysql\".")
				} else {
					dialect = val
				}
			case "naming":
				if val != "snake_case" && val != "camelCase" {
					p.reportSchemaDatabaseError(valLoc, 8001, "Unsupported SQL naming strategy `"+val+"`; expected \"snake_case\" or \"camelCase\".")
				} else {
					naming = val
				}
			default:
				p.reportSchemaDatabaseError(keyLoc, 8001, "Unknown `schema database` option `"+key+"`.")
			}
		}
		if p.token == ast.KindCommaToken {
			p.nextToken()
		} else if p.token != ast.KindCloseParenToken {
			break
		}
	}
	if !seenDialect {
		p.reportSchemaDatabaseError(anchor, 8001, "`schema database` requires a `dialect` option (\"postgres\", \"sqlite\", or \"mysql\").")
	}
	p.parseExpected(ast.KindCloseParenToken)
	return dialect, naming
}

func (p *Parser) parseSchemaDatabaseBody(form *VibeSyntax, anchor core.TextRange) []sqlTableDecl {
	var tables []sqlTableDecl
	if p.token != ast.KindOpenBraceToken {
		p.reportSchemaDatabaseError(anchor, 8001, "Expected `{ table ... }` body for `schema database` declaration.")
		return tables
	}
	form.Open = p.tokenRange()
	p.nextToken() // {
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.token == ast.KindSemicolonToken {
			p.nextToken()
			continue
		}
		if p.token == ast.KindIdentifier && p.scanner.TokenText() == "table" {
			if tbl, ok := p.parseSchemaDatabaseTable(); ok {
				tables = append(tables, tbl)
			}
			continue
		}
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected `table <name>: <Schema>` inside `schema database` body.")
		p.nextToken()
	}
	if p.token == ast.KindCloseBraceToken {
		form.Close = p.tokenRange()
	}
	p.parseExpected(ast.KindCloseBraceToken)
	return tables
}

func (p *Parser) parseSchemaDatabaseTable() (sqlTableDecl, bool) {
	start := p.nodePos()
	p.nextToken() // table
	if !p.isIdentifier() {
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected table name after `table`.")
		return sqlTableDecl{}, false
	}
	name := p.parseIdentifierName()
	p.parseExpected(ast.KindColonToken)
	schemaExpr := p.parseSchemaDatabaseRefExpr()
	decl := sqlTableDecl{name: name, schemaExpr: schemaExpr}
	if p.token == ast.KindOpenBraceToken {
		p.parseSchemaDatabaseConstraints(&decl)
	}
	p.parseOptional(ast.KindSemicolonToken)
	decl.loc = core.NewTextRange(start, p.nodePos())
	return decl, true
}

func (p *Parser) parseSchemaDatabaseRefExpr() *ast.Node {
	if !p.isIdentifier() {
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected schema identifier after `:`.")
		return p.vibelangSynthesized(p.factory.NewIdentifier("undefined"), p.tokenRange())
	}
	expr := p.parseIdentifierName()
	for p.token == ast.KindDotToken {
		dotPos := expr.Pos()
		p.nextToken()
		member := p.parseIdentifierName()
		expr = p.finishNode(p.factory.NewPropertyAccessExpression(expr, nil, member, ast.NodeFlagsNone), dotPos)
	}
	return expr
}

func (p *Parser) parseSchemaDatabaseConstraints(decl *sqlTableDecl) {
	p.nextToken() // {
	for p.token != ast.KindCloseBraceToken && p.token != ast.KindEndOfFile {
		if p.token == ast.KindSemicolonToken || p.token == ast.KindCommaToken {
			p.nextToken()
			continue
		}
		if p.token == ast.KindIdentifier && p.scanner.TokenText() == "primary" {
			decl.primaryKey = append(decl.primaryKey, p.parseSqlKeyClause("primary")...)
			continue
		}
		if p.token == ast.KindIdentifier && p.scanner.TokenText() == "foreign" {
			if fk, ok := p.parseSqlForeignKeyClause(); ok {
				decl.foreignKeys = append(decl.foreignKeys, fk)
			}
			continue
		}
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected `primary key (...)` or `foreign key (...) references ...(...)` inside table block.")
		p.nextToken()
	}
	p.parseExpected(ast.KindCloseBraceToken)
}

func (p *Parser) parseSqlKeyClause(kind string) []*ast.Node {
	p.nextToken() // primary | foreign
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "key" {
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected `key` after `"+kind+"`.")
		return nil
	}
	p.nextToken() // key
	cols := p.parseSqlIdentifierParenList()
	p.parseOptional(ast.KindSemicolonToken)
	return cols
}

func (p *Parser) parseSqlForeignKeyClause() (sqlForeignKeyDecl, bool) {
	start := p.nodePos()
	cols := p.parseSqlKeyClause("foreign")
	if p.token != ast.KindIdentifier || p.scanner.TokenText() != "references" {
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected `references <table>(<columns>)` in `foreign key` constraint.")
		return sqlForeignKeyDecl{}, false
	}
	p.nextToken() // references
	if !p.isIdentifier() {
		p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected referenced table name after `references`.")
		return sqlForeignKeyDecl{}, false
	}
	refTable := p.parseIdentifierName()
	refCols := p.parseSqlIdentifierParenList()
	p.parseOptional(ast.KindSemicolonToken)
	return sqlForeignKeyDecl{
		columns:    cols,
		refTable:   refTable,
		refColumns: refCols,
		loc:        core.NewTextRange(start, p.nodePos()),
	}, true
}

func (p *Parser) parseSqlIdentifierParenList() []*ast.Node {
	var cols []*ast.Node
	if !p.parseExpected(ast.KindOpenParenToken) {
		return cols
	}
	for p.token != ast.KindCloseParenToken && p.token != ast.KindEndOfFile {
		if !p.isIdentifier() {
			p.reportSchemaDatabaseError(p.tokenRange(), 8001, "Expected column name in key list.")
			p.nextToken()
			continue
		}
		cols = append(cols, p.parseIdentifierName())
		if p.token == ast.KindCommaToken {
			p.nextToken()
		} else if p.token != ast.KindCloseParenToken {
			break
		}
	}
	p.parseExpected(ast.KindCloseParenToken)
	return cols
}

func (p *Parser) buildSchemaDatabaseObject(anchor core.TextRange, dialect, naming string, tables []sqlTableDecl) *ast.Node {
	tablesObj := p.buildSqlTablesObject(anchor, tables)
	constraintsObj := p.buildSqlConstraintsObject(anchor, tables)
	metaObj := p.buildSqlMetaObject(anchor, dialect, naming, p.buildSqlTablesObject(anchor, tables))
	sqlObj := p.buildSqlRunnerObject(anchor, dialect, metaObj)

	props := []*ast.Node{
		p.sqlProp(anchor, "__vibeSqlDb", p.vibelangSynthesized(p.factory.NewToken(ast.KindTrueKeyword), anchor)),
		p.sqlProp(anchor, "dialect", p.sqlStr(anchor, dialect)),
		p.sqlProp(anchor, "naming", p.sqlStr(anchor, naming)),
		p.sqlProp(anchor, "tables", tablesObj),
		p.sqlProp(anchor, "constraints", constraintsObj),
		p.sqlProp(anchor, "sql", sqlObj),
	}
	obj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), true), anchor)
	constType := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangSynthesized(p.factory.NewIdentifier("const"), anchor), nil), anchor)
	asConst := p.vibelangSynthesized(p.factory.NewAsExpression(obj, constType), anchor)
	asConst.Flags |= ast.NodeFlagsVibeLang
	return asConst
}

func (p *Parser) buildSqlTablesObject(anchor core.TextRange, tables []sqlTableDecl) *ast.Node {
	props := make([]*ast.Node, 0, len(tables))
	for _, tbl := range tables {
		val := p.cloneSqlRefExpr(tbl.schemaExpr)
		name := p.vibelangSynthesized(p.factory.NewIdentifier(tbl.name.Text()), tbl.name.Loc)
		props = append(props, p.vibelangSpanning(p.factory.NewPropertyAssignment(nil, name, nil, nil, val), tbl.loc))
	}
	return p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), true), anchor)
}

func (p *Parser) cloneSqlRefExpr(expr *ast.Node) *ast.Node {
	if expr == nil {
		return p.vibelangSynthesized(p.factory.NewIdentifier("undefined"), core.NewTextRange(0, 0))
	}
	if ast.IsPropertyAccessExpression(expr) {
		left := p.cloneSqlRefExpr(expr.Expression())
		right := p.vibelangSynthesized(p.factory.NewIdentifier(expr.Name().Text()), expr.Name().Loc)
		return p.vibelangSpanning(p.factory.NewPropertyAccessExpression(left, nil, right, ast.NodeFlagsNone), expr.Loc)
	}
	return p.vibelangSynthesized(p.factory.NewIdentifier(expr.Text()), expr.Loc)
}

func (p *Parser) buildSqlConstraintsObject(anchor core.TextRange, tables []sqlTableDecl) *ast.Node {
	props := make([]*ast.Node, 0, len(tables))
	for _, tbl := range tables {
		pkElems := make([]*ast.Node, 0, len(tbl.primaryKey))
		for _, col := range tbl.primaryKey {
			pkElems = append(pkElems, p.sqlStr(col.Loc, col.Text()))
		}
		fkElems := make([]*ast.Node, 0, len(tbl.foreignKeys))
		for _, fk := range tbl.foreignKeys {
			colStrs := make([]*ast.Node, 0, len(fk.columns))
			for _, c := range fk.columns {
				colStrs = append(colStrs, p.sqlStr(c.Loc, c.Text()))
			}
			refStrs := make([]*ast.Node, 0, len(fk.refColumns))
			for _, c := range fk.refColumns {
				refStrs = append(refStrs, p.sqlStr(c.Loc, c.Text()))
			}
			fkObj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(fk.loc, []*ast.Node{
				p.sqlProp(fk.loc, "columns", p.vibelangSynthesized(p.factory.NewArrayLiteralExpression(p.newNodeList(fk.loc, colStrs), false), fk.loc)),
				p.sqlProp(fk.loc, "refTable", p.sqlStr(fk.refTable.Loc, fk.refTable.Text())),
				p.sqlProp(fk.loc, "refColumns", p.vibelangSynthesized(p.factory.NewArrayLiteralExpression(p.newNodeList(fk.loc, refStrs), false), fk.loc)),
			}), false), fk.loc)
			fkElems = append(fkElems, fkObj)
		}
		tblObj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(tbl.loc, []*ast.Node{
			p.sqlProp(tbl.loc, "primaryKey", p.vibelangSynthesized(p.factory.NewArrayLiteralExpression(p.newNodeList(tbl.loc, pkElems), false), tbl.loc)),
			p.sqlProp(tbl.loc, "foreignKeys", p.vibelangSynthesized(p.factory.NewArrayLiteralExpression(p.newNodeList(tbl.loc, fkElems), false), tbl.loc)),
		}), false), tbl.loc)
		props = append(props, p.sqlProp(tbl.loc, tbl.name.Text(), tblObj))
	}
	return p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), true), anchor)
}

func (p *Parser) buildSqlMetaObject(anchor core.TextRange, dialect, naming string, tablesObj *ast.Node) *ast.Node {
	props := []*ast.Node{
		p.sqlProp(anchor, "dialect", p.sqlStr(anchor, dialect)),
		p.sqlProp(anchor, "naming", p.sqlStr(anchor, naming)),
		p.sqlProp(anchor, "tables", tablesObj),
	}
	obj := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, props), false), anchor)
	constType := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangSynthesized(p.factory.NewIdentifier("const"), anchor), nil), anchor)
	return p.vibelangSynthesized(p.factory.NewAsExpression(obj, constType), anchor)
}

func (p *Parser) buildSqlRunnerObject(anchor core.TextRange, dialect string, metaObj *ast.Node) *ast.Node {
	allFn := p.buildSqlTagFn(anchor, dialect, "all")
	oneFn := p.buildSqlTagFn(anchor, dialect, "one")
	oneOrFailFn := p.buildSqlTagFn(anchor, dialect, "oneOrFail")
	extras := p.vibelangSynthesized(p.factory.NewObjectLiteralExpression(p.newNodeList(anchor, []*ast.Node{
		p.sqlProp(anchor, "one", oneFn),
		p.sqlProp(anchor, "oneOrFail", oneOrFailFn),
		p.sqlProp(anchor, "in", p.buildSqlInFn(anchor)),
		p.sqlProp(anchor, "__vibeSqlMeta", metaObj),
	}), true), anchor)
	assign := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(
		p.vibelangSynthesized(p.factory.NewIdentifier("Object"), anchor), nil,
		p.vibelangSynthesized(p.factory.NewIdentifier("assign"), anchor), ast.NodeFlagsNone), anchor)
	return p.vibelangSynthesized(p.factory.NewCallExpression(assign, nil, nil, p.newNodeList(anchor, []*ast.Node{allFn, extras}), ast.NodeFlagsNone), anchor)
}

func (p *Parser) buildSqlTagFn(anchor core.TextRange, dialect, mode string) *ast.Node {
	strType := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(p.vibelangSynthesized(p.factory.NewIdentifier("TemplateStringsArray"), anchor), nil), anchor)
	unknownArr := p.vibelangSynthesized(p.factory.NewTypeReferenceNode(
		p.vibelangSynthesized(p.factory.NewIdentifier("ReadonlyArray"), anchor),
		p.newNodeList(anchor, []*ast.Node{p.vibelangSynthesized(p.factory.NewKeywordTypeNode(ast.KindUnknownKeyword), anchor)}),
	), anchor)
	p1 := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, nil, p.vibelangSynthesized(p.factory.NewIdentifier("strings"), anchor), nil, strType, nil), anchor)
	p2 := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindDotDotDotToken), anchor), p.vibelangSynthesized(p.factory.NewIdentifier("params"), anchor), nil, unknownArr, nil), anchor)

	clientCall := p.vibelangSynthesized(p.factory.NewCallExpression(
		p.vibelangSynthesized(p.factory.NewIdentifier("client"), anchor), nil, nil,
		p.newNodeList(anchor, []*ast.Node{
			p.vibelangSynthesized(p.factory.NewIdentifier("strings"), anchor),
			p.vibelangSynthesized(p.factory.NewSpreadElement(p.buildSqlBoundParams(anchor, dialect)), anchor),
		}), ast.NodeFlagsNone), anchor)

	innerBody := p.buildSqlModeBody(anchor, mode, clientCall)
	clientParam := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, nil, p.vibelangSynthesized(p.factory.NewIdentifier("client"), anchor), nil, nil, nil), anchor)
	clientArrow := p.vibelangSynthesized(p.factory.NewArrowFunction(nil, nil, p.newNodeList(anchor, []*ast.Node{clientParam}), nil, nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor), innerBody), anchor)

	sqlClientMod := p.vibelangIntrinsic("SqlClient", anchor)
	sqlClientTag := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(sqlClientMod, nil, p.vibelangSynthesized(p.factory.NewIdentifier("SqlClient"), anchor), ast.NodeFlagsNone), anchor)
	useProp := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(sqlClientTag, nil, p.vibelangSynthesized(p.factory.NewIdentifier("use"), anchor), ast.NodeFlagsNone), anchor)
	useCall := p.vibelangSynthesized(p.factory.NewCallExpression(useProp, nil, nil, p.newNodeList(anchor, []*ast.Node{clientArrow}), ast.NodeFlagsNone), anchor)

	return p.vibelangSynthesized(p.factory.NewArrowFunction(nil, p.buildSqlTagTypeParameters(anchor), p.newNodeList(anchor, []*ast.Node{p1, p2}), nil, nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor), useCall), anchor)
}

func (p *Parser) buildSqlModeBody(anchor core.TextRange, mode string, clientCall *ast.Node) *ast.Node {
	if mode == "all" {
		return clientCall
	}
	rowsParam := p.vibelangSynthesized(p.factory.NewParameterDeclaration(nil, nil, p.vibelangSynthesized(p.factory.NewIdentifier("rows"), anchor), nil, nil, nil), anchor)
	row0 := p.vibelangSynthesized(p.factory.NewElementAccessExpression(
		p.vibelangSynthesized(p.factory.NewIdentifier("rows"), anchor), nil,
		p.vibelangSynthesized(p.factory.NewNumericLiteral("0", ast.TokenFlagsNone), anchor), ast.NodeFlagsNone), anchor)
	if mode == "one" {
		optCall := p.vibelangSynthesized(p.factory.NewCallExpression(
			p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Option", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("fromUndefinedOr"), anchor), ast.NodeFlagsNone), anchor),
			nil, nil, p.newNodeList(anchor, []*ast.Node{row0}), ast.NodeFlagsNone), anchor)
		rowsArrow := p.vibelangSynthesized(p.factory.NewArrowFunction(nil, nil, p.newNodeList(anchor, []*ast.Node{rowsParam}), nil, nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor), optCall), anchor)
		effMap := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Effect", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("map"), anchor), ast.NodeFlagsNone), anchor)
		return p.vibelangSynthesized(p.factory.NewCallExpression(effMap, nil, nil, p.newNodeList(anchor, []*ast.Node{clientCall, rowsArrow}), ast.NodeFlagsNone), anchor)
	}
	// mode == "oneOrFail"
	rowsLen := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangSynthesized(p.factory.NewIdentifier("rows"), anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("length"), anchor), ast.NodeFlagsNone), anchor)
	cond := p.vibelangSynthesized(p.factory.NewBinaryExpression(nil, rowsLen, nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindGreaterThanToken), anchor), p.vibelangSynthesized(p.factory.NewNumericLiteral("0", ast.TokenFlagsNone), anchor)), anchor)
	succeed := p.vibelangSynthesized(p.factory.NewCallExpression(
		p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Effect", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("succeed"), anchor), ast.NodeFlagsNone), anchor),
		nil, nil, p.newNodeList(anchor, []*ast.Node{p.vibelangSynthesized(p.factory.NewNonNullExpression(row0, ast.NodeFlagsNone), anchor)}), ast.NodeFlagsNone), anchor)
	errCtor := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Cause", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("NoSuchElementError"), anchor), ast.NodeFlagsNone), anchor)
	newErr := p.vibelangSynthesized(p.factory.NewNewExpression(errCtor, nil, p.newNodeList(anchor, []*ast.Node{p.sqlStr(anchor, "Expected at least one row")})), anchor)
	fail := p.vibelangSynthesized(p.factory.NewCallExpression(
		p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Effect", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("fail"), anchor), ast.NodeFlagsNone), anchor),
		nil, nil, p.newNodeList(anchor, []*ast.Node{newErr}), ast.NodeFlagsNone), anchor)
	branch := p.vibelangSynthesized(p.factory.NewConditionalExpression(cond, p.vibelangSynthesized(p.factory.NewToken(ast.KindQuestionToken), anchor), succeed, p.vibelangSynthesized(p.factory.NewToken(ast.KindColonToken), anchor), fail), anchor)
	rowsArrow := p.vibelangSynthesized(p.factory.NewArrowFunction(nil, nil, p.newNodeList(anchor, []*ast.Node{rowsParam}), nil, nil, p.vibelangSynthesized(p.factory.NewToken(ast.KindEqualsGreaterThanToken), anchor), branch), anchor)
	effFlatMap := p.vibelangSynthesized(p.factory.NewPropertyAccessExpression(p.vibelangIntrinsic("Effect", anchor), nil, p.vibelangSynthesized(p.factory.NewIdentifier("flatMap"), anchor), ast.NodeFlagsNone), anchor)
	return p.vibelangSynthesized(p.factory.NewCallExpression(effFlatMap, nil, nil, p.newNodeList(anchor, []*ast.Node{clientCall, rowsArrow}), ast.NodeFlagsNone), anchor)
}

func (p *Parser) vibelangSchemaDatabaseType(keyword core.TextRange, name *ast.Node, modifiers *ast.ModifierList) *ast.Node {
	var aliasModifiers *ast.ModifierList
	if modifiers != nil {
		var copies []*ast.Node
		for _, modifier := range modifiers.Nodes {
			if ast.IsDecorator(modifier) {
				continue
			}
			copies = append(copies, p.vibelangSynthesized(p.factory.NewModifier(modifier.Kind), keyword))
		}
		aliasModifiers = p.newModifierList(keyword, copies)
	}
	typeName := p.vibelangSynthesized(p.factory.NewIdentifier(name.Text()), name.Loc)
	query := p.vibelangSynthesized(p.factory.NewTypeQueryNode(p.vibelangSynthesized(p.factory.NewIdentifier(name.Text()), name.Loc), nil), name.Loc)
	alias := p.factory.NewTypeAliasDeclaration(aliasModifiers, typeName, nil, query)
	return p.vibelangSynthesized(alias, keyword)
}

func (p *Parser) sqlProp(anchor core.TextRange, name string, value *ast.Node) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewPropertyAssignment(nil, p.vibelangSynthesized(p.factory.NewIdentifier(name), anchor), nil, nil, value), anchor)
}

func (p *Parser) sqlStr(anchor core.TextRange, value string) *ast.Node {
	return p.vibelangSynthesized(p.factory.NewStringLiteral(value, ast.TokenFlagsNone), anchor)
}

func (p *Parser) reportSchemaDatabaseError(loc core.TextRange, code int32, msg string) {
	start := scanner.SkipTrivia(p.sourceText, loc.Pos())
	end := max(loc.End(), start)
	p.diagnostics = append(p.diagnostics, ast.NewExternalDiagnostic(nil, core.NewTextRange(start, end), "EK", diagnostics.CategoryError, code, msg))
	p.hasParseError = true
}
