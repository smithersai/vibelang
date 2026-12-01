package vibelang

import (
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// The //@ lines of a lowering file (VIP-43, Appendix F "The lowering file"):
// proof statements become comments, and each verification expression prints
// with one pair of parentheses for each operator application.

// formulaEnv is what a verification expression's names print as.
type formulaEnv struct {
	// replace maps a const of a proof block to its initializer's printed
	// form, an ensures parameter to \result, and a quantifier's callback
	// parameters to R[k] and k. Symbols, not names, decide, so substitution
	// is capture-free.
	replace map[*ast.Symbol]string
	// taken are the names a fresh quantifier index must avoid.
	taken map[string]bool
}

func (e *formulaEnv) with(symbol *ast.Symbol, text string) *formulaEnv {
	next := &formulaEnv{replace: map[*ast.Symbol]string{}, taken: e.taken}
	for k, v := range e.replace {
		next.replace[k] = v
	}
	if symbol != nil {
		next.replace[symbol] = text
	}
	return next
}

// proofLines returns block's //@ lines (Appendix F "The lowering file").
func (l *proofLowering) proofLines(block *ast.Node, fn *ast.Node, words map[string]bool) []string {
	env := &formulaEnv{replace: map[*ast.Symbol]string{}, taken: words}
	return l.proofStatementLines(block.Statements(), env, nil, "assert")
}

// proofStatementLines lowers statements under the if conditions conditions.
// assertion is the comment an assert becomes: assert, or ensures in the
// lemma form of a theorem.
func (l *proofLowering) proofStatementLines(statements []*ast.Node, env *formulaEnv, conditions []string, assertion string) []string {
	var lines []string
	for _, statement := range statements {
		if name, ok := isProofStatement(statement); ok {
			args := statement.Expression().Arguments()
			if len(args) == 0 {
				continue
			}
			switch name {
			case "assume":
				lines = append(lines, l.clauseLines("requires", args[0], env)...)
			case "invariant":
				lines = append(lines, l.clauseLines("invariant", args[0], env)...)
			case "decreases":
				lines = append(lines, "//@ decreases "+l.formula(args[0], env))
				l.clause("decreases", args[0])
			case "ensures":
				arrow := args[0]
				if arrow.Kind != ast.KindArrowFunction || len(arrow.Parameters()) != 1 {
					continue
				}
				inner := env.with(l.c.GetSymbolOfDeclaration(arrow.Parameters()[0]), `\result`)
				lines = append(lines, l.clauseLines("ensures", arrow.Body(), inner)...)
			case "assert":
				if len(conditions) == 0 {
					lines = append(lines, l.clauseLines(assertion, args[0], env)...)
				} else {
					lines = append(lines, "//@ "+assertion+" "+implication(conditions, l.formula(args[0], env)))
					l.clause(assertion, args[0])
				}
			}
			continue
		}
		switch statement.Kind {
		case ast.KindVariableStatement:
			if declaration := proofConst(statement); declaration != nil {
				env = env.with(l.c.GetSymbolOfDeclaration(declaration), l.formula(declaration.Initializer(), env))
			}
		case ast.KindIfStatement:
			ifStatement := statement.AsIfStatement()
			condition := l.formula(ifStatement.Expression, env)
			lines = append(lines, l.proofStatementLines(blockStatements(ifStatement.ThenStatement), env, append(slices.Clone(conditions), condition), assertion)...)
			if ifStatement.ElseStatement != nil {
				lines = append(lines, l.proofStatementLines(blockStatements(ifStatement.ElseStatement), env, append(slices.Clone(conditions), "(!"+condition+")"), assertion)...)
			}
		case ast.KindBlock:
			lines = append(lines, l.proofStatementLines(statement.Statements(), env, conditions, assertion)...)
		}
	}
	return lines
}

// blockStatements returns statement's statements: a block's own, or itself.
func blockStatements(statement *ast.Node) []*ast.Node {
	if statement.Kind == ast.KindBlock {
		return statement.Statements()
	}
	return []*ast.Node{statement}
}

// implication prints C1 ==> (C2 ==> … Q).
func implication(conditions []string, conclusion string) string {
	text := conclusion
	for i := len(conditions) - 1; i >= 0; i-- {
		text = "(" + conditions[i] + " ==> " + text + ")"
	}
	return text
}

// clauseLines returns one //@ kind line for each conjunct of node, split at
// its outermost &&, left to right, and records each conjunct as the source of
// its line.
func (l *proofLowering) clauseLines(kind string, node *ast.Node, env *formulaEnv) []string {
	conjuncts := conjunctsOf(node)
	lines := make([]string, 0, len(conjuncts))
	for _, conjunct := range conjuncts {
		lines = append(lines, "//@ "+kind+" "+l.formula(conjunct, env))
		l.clause(kind, conjunct)
	}
	return lines
}

// clause records node as the source of the //@ kind line the lowering
// writes next, for vibelang prove's source locations (prove_report.go).
func (l *proofLowering) clause(kind string, node *ast.Node) {
	if l.clauses != nil {
		l.clauses[kind] = append(l.clauses[kind], node)
	}
}

// conjunctsOf returns node split at its outermost &&, left to right.
func conjunctsOf(node *ast.Node) []*ast.Node {
	node = ast.SkipParentheses(node)
	if ast.IsBinaryExpression(node) && node.AsBinaryExpression().OperatorToken.Kind == ast.KindAmpersandAmpersandToken {
		binary := node.AsBinaryExpression()
		return slices.Concat(conjunctsOf(binary.Left), conjunctsOf(binary.Right))
	}
	return []*ast.Node{node}
}

// formula prints node, a verification expression: each operator application
// in one pair of parentheses; names, literals, member and element accesses
// and calls as written; every and some as LemmaScript's quantifiers.
func (l *proofLowering) formula(node *ast.Node, env *formulaEnv) string {
	switch node.Kind {
	case ast.KindParenthesizedExpression:
		return l.formula(node.Expression(), env)
	case ast.KindIdentifier:
		if symbol := l.c.GetSymbolAtLocation(node); symbol != nil {
			if text, ok := env.replace[symbol]; ok {
				return text
			}
		}
		if name, ok := l.copiedNameOf(node); ok {
			return name
		}
		return node.Text()
	case ast.KindPropertyAccessExpression:
		if name, ok := l.namespaceMember(node); ok {
			return name
		}
		return l.formula(node.Expression(), env) + "." + node.Name().Text()
	case ast.KindElementAccessExpression:
		return l.formula(node.Expression(), env) + "[" + l.formula(node.AsElementAccessExpression().ArgumentExpression, env) + "]"
	case ast.KindCallExpression:
		if quantified, ok := l.quantifier(node, env); ok {
			return quantified
		}
		args := make([]string, 0, len(node.Arguments()))
		for _, arg := range node.Arguments() {
			args = append(args, l.formula(arg, env))
		}
		return l.formula(node.Expression(), env) + "(" + strings.Join(args, ", ") + ")"
	case ast.KindPrefixUnaryExpression:
		unary := node.AsPrefixUnaryExpression()
		return "(" + scanner.TokenToString(unary.Operator) + l.formula(unary.Operand, env) + ")"
	case ast.KindBinaryExpression:
		binary := node.AsBinaryExpression()
		return "(" + l.formula(binary.Left, env) + " " + scanner.TokenToString(binary.OperatorToken.Kind) + " " + l.formula(binary.Right, env) + ")"
	case ast.KindConditionalExpression:
		conditional := node.AsConditionalExpression()
		return "(" + l.formula(conditional.Condition, env) + " ? " + l.formula(conditional.WhenTrue, env) + " : " + l.formula(conditional.WhenFalse, env) + ")"
	case ast.KindArrayLiteralExpression:
		elements := make([]string, 0, len(node.Elements()))
		for _, element := range node.Elements() {
			elements = append(elements, l.formula(element, env))
		}
		return "[" + strings.Join(elements, ", ") + "]"
	case ast.KindObjectLiteralExpression:
		var properties []string
		for _, property := range node.Properties() {
			switch property.Kind {
			case ast.KindPropertyAssignment:
				properties = append(properties, property.Name().Text()+": "+l.formula(property.Initializer(), env))
			case ast.KindShorthandPropertyAssignment:
				properties = append(properties, property.Name().Text()+": "+l.formula(property.Name(), env))
			}
		}
		if len(properties) == 0 {
			return "{}"
		}
		return "{ " + strings.Join(properties, ", ") + " }"
	}
	file := ast.GetSourceFileOfNode(node)
	return file.Text()[scanner.SkipTrivia(file.Text(), node.Pos()):node.End()]
}

// isCopiedName reports whether name is the lowering-file name of a copied
// declaration. A reference may reach one through another spelling, an alias
// or a namespace qualifier, so the declaration that spells the reference
// need not spell name, and a fresh quantifier index must still avoid it.
func (l *proofLowering) isCopiedName(name string) bool {
	for _, copied := range l.names {
		if copied == name {
			return true
		}
	}
	return false
}

// quantifier prints R.every((x, i) => E) as forall(k: nat, ((k < R.length)
// ==> E”)) and R.some((x, i) => E) as exists(k: nat, ((k < R.length) &&
// E”)), with R[k] for x and k for i. k is the first of k0, k1, … that the
// declaration does not spell and that names no copied declaration.
func (l *proofLowering) quantifier(call *ast.Node, env *formulaEnv) (string, bool) {
	callee := call.Expression()
	if !ast.IsPropertyAccessExpression(callee) || len(call.Arguments()) != 1 {
		return "", false
	}
	method := callee.Name().Text()
	arrow := call.Arguments()[0]
	if method != "every" && method != "some" || arrow.Kind != ast.KindArrowFunction || ast.IsBlock(arrow.Body()) {
		return "", false
	}
	parameters := arrow.Parameters()
	if len(parameters) == 0 || len(parameters) > 2 {
		return "", false
	}
	receiver := l.formula(callee.Expression(), env)
	k := ""
	for i := 0; ; i++ {
		k = "k" + strconv.Itoa(i)
		if !env.taken[k] && !l.isCopiedName(k) {
			break
		}
	}
	taken := map[string]bool{}
	for name := range env.taken {
		taken[name] = true
	}
	taken[k] = true
	inner := env.with(l.c.GetSymbolOfDeclaration(parameters[0]), receiver+"["+k+"]")
	if len(parameters) == 2 {
		inner = inner.with(l.c.GetSymbolOfDeclaration(parameters[1]), k)
	}
	inner.taken = taken
	body := l.formula(arrow.Body(), inner)
	bound := "(" + k + " < " + receiver + ".length)"
	if method == "every" {
		return "forall(" + k + ": nat, (" + bound + " ==> " + body + "))", true
	}
	return "exists(" + k + ": nat, (" + bound + " && " + body + "))", true
}
