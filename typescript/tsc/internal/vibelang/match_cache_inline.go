package vibelang

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
)

// matchCachePlan records which $matchCache bindings in a file can be lowered
// without allocating a runtime MatchCacheImpl or wrapping the match body in a
// try/catch/finally cleanup block.
//
// A $matchCache binding is eligible when it never uses iterators or hoisted
// start/finish hooks, every cached property observation belongs to one
// immutable parser subject temporary inside the declaring block (with no
// intervening loop or nested function), and every observed property key is a
// static string key. Single-use keys emit direct property/in reads; repeated
// keys cache presence and value in per-call stack locals, preserving VIP-7
// observable-once semantics even for getters and Proxies.
type matchCachePlan struct {
	inlined map[string]*inlinePropertyCache
	kept    bool
}

type inlinePropertyCache struct {
	block *ast.Node
	decl  *ast.Node
	keys  []string
	slots map[string]*inlinePropertySlot
}

type inlinePropertySlot struct {
	hasCount int
	getCount int
	hasName  string
	gotName  string
	valName  string
}

type cacheDeclSite struct {
	block *ast.Node
	stmt  *ast.Node
}

type cacheScan struct {
	propCaches map[*ast.Node]*ast.Node
	decls      map[string]cacheDeclSite
	escaped    map[string]bool
	reads      map[string][]*ast.Node
	intrinsics int
}

func newMatchCachePlan() matchCachePlan {
	return matchCachePlan{inlined: map[string]*inlinePropertyCache{}}
}

func planInlineMatchCaches(file *ast.SourceFile) matchCachePlan {
	plan := newMatchCachePlan()
	scan := scanMatchCaches(file)
	if len(scan.decls) == 0 {
		plan.kept = scan.intrinsics > 0
		return plan
	}
	for name, site := range scan.decls {
		if scan.escaped[name] {
			plan.kept = true
			continue
		}
		if ic := buildInlinePropertyCache(site, scan.reads[name]); ic != nil {
			plan.inlined[name] = ic
		} else {
			plan.kept = true
		}
	}
	if scan.intrinsics != len(plan.inlined) {
		plan.kept = true
	}
	return plan
}

func scanMatchCaches(file *ast.SourceFile) *cacheScan {
	scan := &cacheScan{
		propCaches: parser.MatchPropertyCaches(file),
		decls:      map[string]cacheDeclSite{},
		escaped:    map[string]bool{},
		reads:      map[string][]*ast.Node{},
	}
	declNames := map[*ast.Node]bool{}
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		scan.inspectNode(node, declNames)
		node.ForEachChild(visit)
		return false
	}
	file.AsNode().ForEachChild(visit)
	return scan
}

func (s *cacheScan) inspectNode(node *ast.Node, declNames map[*ast.Node]bool) {
	if node.Kind == ast.KindBlock {
		for _, stmt := range node.Statements() {
			if name := parser.VibeLangMatchCacheDeclaration(stmt); name != nil {
				text := name.Text()
				if _, dup := s.decls[text]; dup {
					s.escaped[text] = true
				} else {
					s.decls[text] = cacheDeclSite{block: node, stmt: stmt}
				}
				declNames[name] = true
			}
		}
	}
	if ast.IsIdentifier(node) && !declNames[node] {
		text := node.Text()
		if text == "$matchCache" && node.Flags&ast.NodeFlagsVibeLangIntrinsic != 0 {
			s.intrinsics++
		} else if strings.HasPrefix(text, "$matchCache") {
			s.escaped[text] = true
		}
	}
	if cache := s.propCaches[node]; cache != nil {
		s.reads[cache.Text()] = append(s.reads[cache.Text()], node)
	}
}

func buildInlinePropertyCache(site cacheDeclSite, reads []*ast.Node) *inlinePropertyCache {
	ic := &inlinePropertyCache{
		block: site.block,
		decl:  site.stmt,
		slots: map[string]*inlinePropertySlot{},
	}
	subjectName := ""
	for _, read := range reads {
		if !readWithinDirectBlock(read, site.block) {
			return nil
		}
		opHas, subject, key, ok := extractStaticPropertyRead(read)
		if !ok || !ast.IsIdentifier(subject) || subject.Flags&ast.NodeFlagsVibeLangTemporary == 0 {
			return nil
		}
		if subjectName == "" {
			subjectName = subject.Text()
		} else if subject.Text() != subjectName {
			return nil
		}
		slot := ic.slots[key]
		if slot == nil {
			slot = &inlinePropertySlot{}
			ic.slots[key] = slot
			ic.keys = append(ic.keys, key)
		}
		if opHas {
			slot.hasCount++
		} else {
			slot.getCount++
		}
	}
	if subjectName != "" && identifierMutatedIn(site.block, subjectName) {
		return nil
	}
	return ic
}

func readWithinDirectBlock(node, block *ast.Node) bool {
	for p := node.Parent; p != nil; p = p.Parent {
		if p == block {
			return true
		}
		if ast.IsIterationStatement(p, false) || ast.IsFunctionLike(p) {
			return false
		}
	}
	return false
}

func extractStaticPropertyRead(node *ast.Node) (opHas bool, subject *ast.Node, key string, ok bool) {
	switch node.Kind {
	case ast.KindBinaryExpression:
		b := node.AsBinaryExpression()
		key, ok = staticStringKey(b.Left)
		return true, b.Right, key, ok
	case ast.KindPropertyAccessExpression:
		return false, node.Expression(), node.Name().Text(), true
	case ast.KindElementAccessExpression:
		key, ok = staticStringKey(node.AsElementAccessExpression().ArgumentExpression)
		return false, node.Expression(), key, ok
	default:
		return false, nil, "", false
	}
}

func staticStringKey(node *ast.Node) (string, bool) {
	if node == nil {
		return "", false
	}
	switch node.Kind {
	case ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral:
		return node.Text(), true
	default:
		return "", false
	}
}

func identifierMutatedIn(root *ast.Node, name string) bool {
	mutated := false
	var visit func(*ast.Node) bool
	visit = func(node *ast.Node) bool {
		if mutated {
			return true
		}
		if ast.IsIdentifier(node) && node.Text() == name && isWriteTarget(node) {
			mutated = true
			return true
		}
		node.ForEachChild(visit)
		return mutated
	}
	root.ForEachChild(visit)
	return mutated
}

func isWriteTarget(id *ast.Node) bool {
	parent := id.Parent
	if parent == nil {
		return false
	}
	switch parent.Kind {
	case ast.KindBinaryExpression:
		b := parent.AsBinaryExpression()
		return b.Left == id && ast.IsAssignmentOperator(b.OperatorToken.Kind)
	case ast.KindPrefixUnaryExpression:
		op := parent.AsPrefixUnaryExpression().Operator
		return op == ast.KindPlusPlusToken || op == ast.KindMinusMinusToken
	case ast.KindPostfixUnaryExpression:
		return true
	case ast.KindForInStatement:
		return parent.AsForInOrOfStatement().Initializer == id
	case ast.KindForOfStatement:
		return parent.AsForInOrOfStatement().Initializer == id
	default:
		return false
	}
}

// withoutUnusedMatchCache removes $matchCache from names when every match
// cache in the file was inlined to direct or stack-local property reads.
func (p *matchCachePlan) withoutUnusedMatchCache(names []string) []string {
	if p.kept || len(p.inlined) == 0 {
		return names
	}
	return slices.DeleteFunc(names, func(name string) bool { return name == "$matchCache" })
}

func (tx *lowering) prepareInlineCacheLocals(cacheName string, ic *inlinePropertyCache) *ast.Node {
	f := tx.Factory()
	suffix := strings.TrimPrefix(cacheName, "$matchCache")
	var decls []*ast.Node
	for i, key := range ic.keys {
		slot := ic.slots[key]
		tag := suffix + "_" + strconv.Itoa(i)
		if slot.hasCount > 1 {
			slot.hasName = tx.fresh.freshName("$mh" + tag)
			decls = append(decls, f.NewVariableDeclaration(
				f.NewIdentifier(slot.hasName), nil, nil, f.NewNumericLiteral("0", ast.TokenFlagsNone),
			))
		}
		if slot.getCount > 1 {
			slot.gotName = tx.fresh.freshName("$mg" + tag)
			slot.valName = tx.fresh.freshName("$mv" + tag)
			decls = append(decls, f.NewVariableDeclaration(
				f.NewIdentifier(slot.gotName), nil, nil, f.NewKeywordExpression(ast.KindFalseKeyword),
			))
			decls = append(decls, f.NewVariableDeclaration(
				f.NewIdentifier(slot.valName), nil, nil, nil,
			))
		}
	}
	if len(decls) == 0 {
		return nil
	}
	list := f.NewVariableDeclarationList(f.NewNodeList(decls), ast.NodeFlagsLet)
	return tx.generated(f.NewVariableStatement(nil, list))
}
