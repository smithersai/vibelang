package vibelang

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// VIP-80 compile-time checked `sql\`...\`` tagged template queries:
//   - EK8001: malformed SQL syntax inside checked `sql\`...\``
//   - EK8002: unknown table or CTE reference
//   - EK8003: unknown column reference
//   - EK8004: ambiguous unqualified column across joined tables
//   - EK8005: interpolated `${expr}` in non-value SQL position
//   - EK8006: interpolated `${expr}` type incompatible with target SQL type
//   - EK8007: INSERT column/VALUES arity, INSERT/UPDATE value type mismatch, or missing NOT NULL column
//   - EK8008: dialect-specific feature incompatible with declared dialect,
//     including a non-boolean PostgreSQL WHERE/ON condition

var (
	EK8001 = message(8001, errorCategory, "Malformed SQL syntax: {0}.")
	EK8002 = message(8002, errorCategory, "Unknown SQL table or CTE `{0}`.")
	EK8003 = message(8003, errorCategory, "Unknown SQL column `{0}` on `{1}`.")
	EK8004 = message(8004, errorCategory, "Ambiguous SQL column `{0}` across joined tables ({1}); qualify it with a table alias.")
	EK8005 = message(8005, errorCategory, "Interpolated `${...}` expression is not allowed in {0} position; only SQL value parameters may be interpolated.")
	EK8006 = message(8006, errorCategory, "Interpolated SQL parameter of type `{0}` is not assignable to expected type `{1}`.")
	EK8007 = message(8007, errorCategory, "Invalid SQL INSERT or UPDATE statement: {0}.")
	EK8008 = message(8008, errorCategory, "SQL feature `{0}` is not supported by dialect `{1}`.")
)

func init() {
	registerDiagnostic(EK8001)
	registerDiagnostic(EK8002)
	registerDiagnostic(EK8003)
	registerDiagnostic(EK8004)
	registerDiagnostic(EK8005)
	registerDiagnostic(EK8006)
	registerDiagnostic(EK8007)
	registerDiagnostic(EK8008)
	checker.RegisterExpressionTypeHook(sqlExpressionType)
	fileChecks = append(fileChecks, checkSqlQueries)
}

type sqlCheckMode int

const (
	sqlModeNone sqlCheckMode = iota
	sqlModeAll
	sqlModeOne
	sqlModeOneOrFail
)

type sqlStateKey struct{}

type sqlCheckState struct {
	cache map[*ast.Node]*sqlAnalysisResult
	dbs   map[*checker.Type]*sqlDbSchema
}

func sqlStateOf(c *checker.Checker) *sqlCheckState {
	return c.ExtensionState(sqlStateKey{}, func() any {
		return &sqlCheckState{
			cache: make(map[*ast.Node]*sqlAnalysisResult),
			dbs:   make(map[*checker.Type]*sqlDbSchema),
		}
	}).(*sqlCheckState)
}

func sqlExpressionType(c *checker.Checker, node *ast.Node, t *checker.Type) *checker.Type {
	if node == nil || node.Kind != ast.KindTaggedTemplateExpression || t == nil {
		return t
	}
	file := ast.GetSourceFileOfNode(node)
	if !isVibeLangFile(file) {
		return t
	}
	db, mode := resolveSqlTemplateTarget(c, node)
	if db == nil || mode == sqlModeNone {
		return t
	}
	res := analyzeSqlTaggedTemplate(c, file, node, db)
	return rewriteSqlEffectReturnType(c, t, res, mode)
}

func checkSqlQueries(c *checker.Checker, file *ast.SourceFile) {
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if node.Kind == ast.KindTaggedTemplateExpression {
			if db, mode := resolveSqlTemplateTarget(c, node); db != nil && mode != sqlModeNone {
				res := analyzeSqlTaggedTemplate(c, file, node, db)
				reportSqlDiagnostics(c, file, res.diags)
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
}

func reportSqlDiagnostics(c *checker.Checker, file *ast.SourceFile, diags []sqlDiag) {
	for _, d := range diags {
		msg := d.msg
		if msg == nil {
			msg = sqlDiagMessage(d.code)
		}
		if msg == nil {
			continue
		}
		reportAt(c, file, d.loc, msg, d.args...)
	}
}

func sqlDiagMessage(code int32) *Message {
	switch code {
	case 8001:
		return EK8001
	case 8002:
		return EK8002
	case 8003:
		return EK8003
	case 8004:
		return EK8004
	case 8005:
		return EK8005
	case 8006:
		return EK8006
	case 8007:
		return EK8007
	case 8008:
		return EK8008
	default:
		return nil
	}
}

func resolveSqlTemplateTarget(c *checker.Checker, node *ast.Node) (*sqlDbSchema, sqlCheckMode) {
	tt := node.AsTaggedTemplateExpression()
	if tt == nil || tt.Tag == nil {
		return nil, sqlModeNone
	}
	if tt.TypeArguments != nil && len(tt.TypeArguments.Nodes) == 1 {
		if argType := c.GetTypeFromTypeNode(tt.TypeArguments.Nodes[0]); argType != nil {
			if db := extractSqlDbFromType(c, argType); db != nil {
				return db, sqlTagModeFromName(tt.Tag)
			}
		}
	}
	tag := ast.SkipParentheses(tt.Tag)
	if ast.IsPropertyAccessExpression(tag) {
		prop := tag.Name().Text()
		if prop == "one" || prop == "oneOrFail" {
			recvType := c.GetTypeAtLocation(tag.Expression())
			if db := extractSqlDbFromMetaOwner(c, recvType); db != nil {
				if prop == "one" {
					return db, sqlModeOne
				}
				return db, sqlModeOneOrFail
			}
		}
	}
	tagType := c.GetTypeAtLocation(tag)
	if db := extractSqlDbFromMetaOwner(c, tagType); db != nil {
		return db, sqlModeAll
	}
	return nil, sqlModeNone
}

func sqlTagModeFromName(tag *ast.Node) sqlCheckMode {
	tag = ast.SkipParentheses(tag)
	if ast.IsPropertyAccessExpression(tag) {
		switch tag.Name().Text() {
		case "one":
			return sqlModeOne
		case "oneOrFail":
			return sqlModeOneOrFail
		}
	}
	return sqlModeAll
}

func extractSqlDbFromMetaOwner(c *checker.Checker, t *checker.Type) *sqlDbSchema {
	if t == nil {
		return nil
	}
	meta := c.GetTypeOfPropertyOfType(t, "__vibeSqlMeta")
	if meta == nil {
		return nil
	}
	return extractSqlDbFromMeta(c, meta)
}

func extractSqlDbFromType(c *checker.Checker, t *checker.Type) *sqlDbSchema {
	if t == nil {
		return nil
	}
	if c.GetTypeOfPropertyOfType(t, "__vibeSqlDb") != nil {
		return extractSqlDbFromMeta(c, t)
	}
	return extractSqlDbFromMetaOwner(c, t)
}

func extractSqlDbFromMeta(c *checker.Checker, meta *checker.Type) *sqlDbSchema {
	state := sqlStateOf(c)
	if cached, ok := state.dbs[meta]; ok {
		return cached
	}
	dialectType := c.GetTypeOfPropertyOfType(meta, "dialect")
	tablesType := c.GetTypeOfPropertyOfType(meta, "tables")
	if dialectType == nil || tablesType == nil {
		return nil
	}
	dialect := stringLiteralOf(dialectType)
	if dialect == "" {
		return nil
	}
	naming := stringLiteralOf(c.GetTypeOfPropertyOfType(meta, "naming"))
	if naming == "" {
		naming = "camelCase"
	}
	db := &sqlDbSchema{
		dialect: dialect,
		naming:  naming,
		tables:  make(map[string]*sqlTableSchema),
	}
	for _, tblSym := range c.GetPropertiesOfType(tablesType) {
		tblSchemaType := c.GetTypeOfSymbol(tblSym)
		rowType := c.GetTypeOfPropertyOfType(tblSchemaType, "Type")
		if rowType == nil {
			rowType = tblSchemaType
		}
		var cols []sqlColSchema
		for _, colSym := range c.GetPropertiesOfType(rowType) {
			colType := c.GetTypeOfSymbol(colSym)
			vibeName := colSym.Name()
			cols = append(cols, sqlColSchema{
				vibeName: vibeName,
				sqlName:  sqlColumnName(vibeName, naming),
				typ:      colType,
				optional: colSym.Flags()&ast.SymbolFlagsOptional != 0,
				nullable: typeAllowsNull(c, colType),
			})
		}
		db.tables[tblSym.Name()] = &sqlTableSchema{name: tblSym.Name(), columns: cols}
	}
	state.dbs[meta] = db
	return db
}

func stringLiteralOf(t *checker.Type) string {
	if t == nil || t.Flags()&checker.TypeFlagsStringLiteral == 0 {
		return ""
	}
	lit := t.AsLiteralType()
	if lit == nil {
		return ""
	}
	if s, ok := lit.Value().(string); ok {
		return s
	}
	return ""
}

func analyzeSqlTaggedTemplate(c *checker.Checker, file *ast.SourceFile, node *ast.Node, db *sqlDbSchema) *sqlAnalysisResult {
	state := sqlStateOf(c)
	if cached, ok := state.cache[node]; ok {
		return cached
	}
	chunks, holeExprs, holeLocs := extractSqlTemplateParts(file, node.AsTaggedTemplateExpression().Template)
	holeTypes := make([]*checker.Type, len(holeExprs))
	for i, expr := range holeExprs {
		holeTypes[i] = c.GetTypeAtLocation(expr)
	}
	q, parseDiags := parseSqlTemplate(chunks, holeLocs)
	res := analyzeSqlQuery(c, db, q, parseDiags, holeTypes, holeLocs)
	state.cache[node] = res
	return res
}

func extractSqlTemplateParts(file *ast.SourceFile, tmpl *ast.Node) ([]sqlChunk, []*ast.Node, []core.TextRange) {
	if file == nil || tmpl == nil {
		return nil, nil, nil
	}
	src := file.Text()
	if tmpl.Kind == ast.KindNoSubstitutionTemplateLiteral {
		start := clampPos(scanner.SkipTrivia(src, tmpl.Pos())+1, len(src))
		end := clampPos(tmpl.End()-1, len(src))
		if end < start {
			end = start
		}
		return []sqlChunk{{text: src[start:end], startPos: start}}, nil, nil
	}
	if tmpl.Kind != ast.KindTemplateExpression {
		return nil, nil, nil
	}
	te := tmpl.AsTemplateExpression()
	headStart := clampPos(scanner.SkipTrivia(src, te.Head.Pos())+1, len(src))
	headEnd := clampPos(te.Head.End()-2, len(src))
	if headEnd < headStart {
		headEnd = headStart
	}
	chunks := []sqlChunk{{text: src[headStart:headEnd], startPos: headStart}}
	var holeExprs []*ast.Node
	var holeLocs []core.TextRange
	for _, spanNode := range te.TemplateSpans.Nodes {
		span := spanNode.AsTemplateSpan()
		holeExprs = append(holeExprs, span.Expression)
		holeLocs = append(holeLocs, scanner.GetErrorRangeForNode(file, span.Expression))
		lit := span.Literal
		lStart := clampPos(scanner.SkipTrivia(src, lit.Pos())+1, len(src))
		trim := 1
		if lit.Kind == ast.KindTemplateMiddle {
			trim = 2
		}
		lEnd := clampPos(lit.End()-trim, len(src))
		if lEnd < lStart {
			lEnd = lStart
		}
		chunks = append(chunks, sqlChunk{text: src[lStart:lEnd], startPos: lStart})
	}
	return chunks, holeExprs, holeLocs
}

func clampPos(pos, maxLen int) int {
	if pos < 0 {
		return 0
	}
	if pos > maxLen {
		return maxLen
	}
	return pos
}

func rewriteSqlEffectReturnType(c *checker.Checker, orig *checker.Type, res *sqlAnalysisResult, mode sqlCheckMode) *checker.Type {
	if orig == nil || res == nil {
		return orig
	}
	rowType := buildSqlRowType(c, res)
	if isEffectType(c, orig) {
		target := effectInterface(c, orig)
		origA := channelType(c, orig, "_A")
		origE := channelType(c, orig, "_E")
		origR := channelType(c, orig, "_R")
		if target == nil || origE == nil || origR == nil {
			return orig
		}
		success := sqlModeResultType(c, origA, rowType, mode)
		if success == nil {
			return orig
		}
		return c.NewTypeReference(target, []*checker.Type{success, origE, origR})
	}
	// When `try AppDb.sql\`...\`` already unwrapped the Effect via callExpressionType,
	// orig is the unwrapped success channel (ReadonlyArray<Row>, Option<Row>, or Row).
	if success := sqlModeResultType(c, orig, rowType, mode); success != nil {
		return success
	}
	return orig
}

func sqlModeResultType(c *checker.Checker, origSuccess, rowType *checker.Type, mode sqlCheckMode) *checker.Type {
	switch mode {
	case sqlModeAll:
		return c.CreateArrayType(rowType, true)
	case sqlModeOne:
		return rewriteSqlOptionType(c, origSuccess, rowType)
	case sqlModeOneOrFail:
		return rowType
	default:
		return nil
	}
}

func buildSqlRowType(c *checker.Checker, res *sqlAnalysisResult) *checker.Type {
	if !res.hasRows || len(res.projections) == 0 {
		return c.NewReadonlyObjectType(nil)
	}
	fields := make([]checker.ReadonlyProperty, 0, len(res.projections))
	for _, p := range res.projections {
		t := p.typ
		if t == nil {
			t = c.GetUnknownType()
		}
		fields = append(fields, checker.ReadonlyProperty{Name: p.name, Type: t})
	}
	return c.NewReadonlyObjectType(fields)
}

func rewriteSqlOptionType(c *checker.Checker, origOpt, rowType *checker.Type) *checker.Type {
	if origOpt == nil {
		return nil
	}
	if origOpt.Flags()&checker.TypeFlagsUnion != 0 {
		members := origOpt.Types()
		rebuilt := make([]*checker.Type, 0, len(members))
		for _, m := range members {
			if tgt := m.Target(); tgt != nil {
				rebuilt = append(rebuilt, c.NewTypeReference(tgt, []*checker.Type{rowType}))
			} else {
				rebuilt = append(rebuilt, m)
			}
		}
		return c.GetUnionType(rebuilt)
	}
	if tgt := origOpt.Target(); tgt != nil {
		return c.NewTypeReference(tgt, []*checker.Type{rowType})
	}
	return nil
}
