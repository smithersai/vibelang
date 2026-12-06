package vibelang

import (
	"slices"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
)

// A match without a default arm ends in $noMatch(subject) (match.go). When
// D209's proof covers the match, its subject's declared type is a finite
// union and nothing of it is left after the last arm, so the lowering drops
// $noMatch. The last arm is still tested like every other arm, with its
// reads, matcher calls and comparisons (D405): a literal-typed property may
// be a getter or a proxy trap, a structural object of a class type is no
// instance, and a custom matcher may refuse an instance, so a value of the
// type can fail the test. Each test of the last arm is written as a check
// that ends the match as $noMatch does when it fails, a defect:
//
//	return match (phase) {                 { if (phase === "draft") { return "Draft" } }
//	  when "draft": "Draft";               { { runtime.$assertMatch(phase === "published", phase); return "Published" } }
//	  when "published": "Published";
//	}
//
// The check is a call, not a branch, so tests that reach every arm still
// cover every branch. The arm's declarations, its bindings and any extracted
// values, still run, so its names are bound as before. A match over any
// other type keeps $noMatch, which throws the proposal's TypeError at run
// time.

// exhaustivePlan records what the lowering changes in the matches D209
// proves exhaustive in one file.
type exhaustivePlan struct {
	unreachable map[*ast.Node]bool      // statements that call $noMatch, dropped
	checked     map[*ast.Node]*ast.Node // if statements of a last arm, emitted as a check against the subject and their blocks
	kept        bool                    // some $noMatch call stays, so the file imports $noMatch
}

func newExhaustivePlan() exhaustivePlan {
	return exhaustivePlan{unreachable: map[*ast.Node]bool{}, checked: map[*ast.Node]*ast.Node{}}
}

// planExhaustiveMatch records node, a $noMatch call, and the tests of the
// last arm before it, each checked against the subject, when D209 proves the
// match exhaustive.
func (p *exhaustivePlan) planExhaustiveMatch(c *checker.Checker, node *ast.Node) {
	if patternHelper(node) != "$noMatch" {
		return
	}
	statement := node.Parent
	for statement != nil && !ast.IsStatement(statement) {
		statement = statement.Parent
	}
	if !provenExhaustive(c, node) || statement == nil || statement.Parent == nil || statement.Parent.Kind != ast.KindBlock ||
		statement.Kind != ast.KindReturnStatement && statement.Kind != ast.KindExpressionStatement {
		p.kept = true
		return
	}
	p.unreachable[statement] = true
	// The parser writes each arm as a block whose tests are a chain of if
	// statements, each the last statement of the block before it, around
	// the arm's success statements (emitSteps, vibelang_match.go).
	statements := statement.Parent.Statements()
	i := slices.Index(statements, statement)
	if i < 1 || statements[i-1].Kind != ast.KindBlock {
		return // no arm, or only the subject's declaration
	}
	subject := node.Arguments()[0]
	for arm := statements[i-1]; arm.Kind == ast.KindBlock; {
		body := arm.Statements()
		if len(body) == 0 {
			return
		}
		test := body[len(body)-1]
		if test.Kind != ast.KindIfStatement || test.AsIfStatement().ElseStatement != nil {
			return
		}
		p.checked[test] = subject
		arm = test.AsIfStatement().ThenStatement
	}
}

// withoutUnusedNoMatch removes $noMatch from names, a file's prelude uses,
// when every $noMatch call of the file is dropped.
func (p *exhaustivePlan) withoutUnusedNoMatch(names []string) []string {
	if p.kept || len(p.unreachable) == 0 {
		return names
	}
	return slices.DeleteFunc(names, func(name string) bool { return name == "$noMatch" })
}

// visitCheckedArm emits test, an if statement of a last arm whose tests stay,
// as its block led by runtime.$assertMatch(test, subject), which ends the
// match as $noMatch does when the test fails (D405).
func (tx *lowering) visitCheckedArm(test *ast.Node, subject *ast.Node) *ast.Node {
	f := tx.Factory()
	statement := test.AsIfStatement()
	check := f.NewExpressionStatement(tx.runtimeCall("$assertMatch", tx.Visitor().VisitNode(statement.Expression), f.DeepCloneNode(tx.Visitor().VisitNode(subject))))
	tx.EmitContext().SetOriginal(check, test)
	check.Loc = statement.Expression.Loc
	statements := []*ast.Node{check}
	if then := tx.Visitor().VisitNode(statement.ThenStatement); then != nil && then.Kind == ast.KindBlock {
		statements = append(statements, then.Statements()...)
	} else if then != nil {
		statements = append(statements, then)
	}
	block := f.NewBlock(f.NewNodeList(statements), true /*multiLine*/)
	tx.EmitContext().SetOriginal(block, statement.ThenStatement)
	block.Loc = statement.ThenStatement.Loc
	return block
}

// Keep the original property/in tests for TypeScript flow, and cache their
// observations only in executable output. Each match/is evaluation owns cache.
func (tx *lowering) visitCachedPatternRead(node, cache *ast.Node) *ast.Node {
	if ic := tx.plan.matchCachePlan.inlined[cache.Text()]; ic != nil {
		return tx.visitInlinePatternRead(node, ic)
	}
	f := tx.Factory()
	method := "get"
	var subject, key *ast.Node
	switch node.Kind {
	case ast.KindBinaryExpression:
		method = "propertyHas"
		b := node.AsBinaryExpression()
		subject, key = b.Right, b.Left
	case ast.KindPropertyAccessExpression:
		subject = node.Expression()
		key = f.NewStringLiteral(node.Name().Text(), ast.TokenFlagsNone)
	case ast.KindElementAccessExpression:
		subject = node.Expression()
		key = node.AsElementAccessExpression().ArgumentExpression
	}
	callee := f.NewPropertyAccessExpression(f.NewIdentifier(cache.Text()), nil, f.NewIdentifier(method), ast.NodeFlagsNone)
	read := tx.visitCachedSubject(subject)
	result := f.NewCallExpression(callee, nil, nil, f.NewNodeList([]*ast.Node{read, tx.visit(key)}), ast.NodeFlagsNone)
	tx.EmitContext().SetOriginal(result, node)
	result.Loc = node.Loc
	return result
}

func (tx *lowering) visitCachedSubject(subject *ast.Node) *ast.Node {
	read := tx.visit(subject)
	if ast.IsIdentifier(subject) && subject.Flags&ast.NodeFlagsVibeLangTemporary != 0 {
		// The parser anchors the generated subject at the match for checking.
		// A later arm's cached read must not map back there: range consumers
		// would end its binding before the binding begins. Only this generated
		// cache argument is unmapped; the written subject and keys keep maps.
		tx.EmitContext().AddEmitFlags(read, printer.EFNoSourcePosition|printer.EFNoTrailingSourceMap)
	}
	return read
}

func (tx *lowering) visitInlinePatternRead(node *ast.Node, ic *inlinePropertyCache) *ast.Node {
	f := tx.Factory()
	opHas, subject, key, _ := extractStaticPropertyRead(node)
	slot := ic.slots[key]
	read := tx.visitCachedSubject(subject)
	var expr *ast.Node
	if opHas {
		rawIn := f.NewBinaryExpression(nil, f.NewStringLiteral(key, ast.TokenFlagsNone), nil, f.NewToken(ast.KindInKeyword), read)
		expr = tx.wrapInlineHas(rawIn, slot)
	} else {
		var rawGet *ast.Node
		if node.Kind == ast.KindPropertyAccessExpression {
			rawGet = f.NewPropertyAccessExpression(read, nil, f.NewIdentifier(key), ast.NodeFlagsNone)
		} else {
			rawGet = f.NewElementAccessExpression(read, nil, f.NewStringLiteral(key, ast.TokenFlagsNone), ast.NodeFlagsNone)
		}
		expr = tx.wrapInlineGet(rawGet, slot)
	}
	tx.EmitContext().SetOriginal(expr, node)
	expr.Loc = node.Loc
	return expr
}

func (tx *lowering) wrapInlineHas(rawIn *ast.Node, slot *inlinePropertySlot) *ast.Node {
	if slot.hasName == "" {
		return rawIn
	}
	f := tx.Factory()
	hasId := func() *ast.Node { return tx.generated(f.NewIdentifier(slot.hasName)) }
	two := func() *ast.Node { return tx.generated(f.NewNumericLiteral("2", ast.TokenFlagsNone)) }
	one := tx.generated(f.NewNumericLiteral("1", ast.TokenFlagsNone))
	zero := tx.generated(f.NewNumericLiteral("0", ast.TokenFlagsNone))
	cond := f.NewConditionalExpression(rawIn, f.NewToken(ast.KindQuestionToken), two(), f.NewToken(ast.KindColonToken), one)
	assign := f.NewParenthesizedExpression(f.NewBinaryExpression(nil, hasId(), nil, f.NewToken(ast.KindEqualsToken), cond))
	populated := f.NewBinaryExpression(nil, assign, nil, f.NewToken(ast.KindEqualsEqualsEqualsToken), two())
	unchecked := f.NewBinaryExpression(nil, hasId(), nil, f.NewToken(ast.KindEqualsEqualsEqualsToken), zero)
	probe := f.NewParenthesizedExpression(f.NewBinaryExpression(nil, unchecked, nil, f.NewToken(ast.KindAmpersandAmpersandToken), populated))
	hit := f.NewBinaryExpression(nil, hasId(), nil, f.NewToken(ast.KindEqualsEqualsEqualsToken), two())
	return f.NewParenthesizedExpression(f.NewBinaryExpression(nil, hit, nil, f.NewToken(ast.KindBarBarToken), probe))
}

func (tx *lowering) wrapInlineGet(rawGet *ast.Node, slot *inlinePropertySlot) *ast.Node {
	if slot.gotName == "" {
		return rawGet
	}
	f := tx.Factory()
	gotId := func() *ast.Node { return tx.generated(f.NewIdentifier(slot.gotName)) }
	valId := func() *ast.Node { return tx.generated(f.NewIdentifier(slot.valName)) }
	storeVal := f.NewBinaryExpression(nil, valId(), nil, f.NewToken(ast.KindEqualsToken), rawGet)
	markGot := f.NewBinaryExpression(nil, gotId(), nil, f.NewToken(ast.KindEqualsToken), tx.generated(f.NewKeywordExpression(ast.KindTrueKeyword)))
	seq1 := f.NewBinaryExpression(nil, storeVal, nil, f.NewToken(ast.KindCommaToken), markGot)
	miss := f.NewParenthesizedExpression(f.NewBinaryExpression(nil, seq1, nil, f.NewToken(ast.KindCommaToken), valId()))
	return f.NewParenthesizedExpression(f.NewConditionalExpression(gotId(), f.NewToken(ast.KindQuestionToken), valId(), f.NewToken(ast.KindColonToken), miss))
}
