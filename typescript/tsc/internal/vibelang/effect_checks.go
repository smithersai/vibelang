package vibelang

import (
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode"
	"unicode/utf8"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/checker"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Layer 1 general Effect 4 static checks and deterministic autofixers:
//
//	EK4901  Inline Schema compilation inside function bodies (error + autofix)
//	EK4903  Layer.effect(Tag, Effect.succeed(val)) -> Layer.succeed(Tag, val) (error + autofix)
//	EK4904  Wrapper lambda around Schema.is -> Schema.is(Foo) (error + autofix)
//	EK4905  Barrel import { ... } from "effect" -> subpath namespace imports (error + autofix; opt-in via config/directive/--strict-effect-checks)
//	EK4906  Diagnostic suppression directive missing "-- <reason>" (error; always-on for vibelang-ignore, opt-in for @vibelang-diagnostics/@effect-diagnostics/@ts-*)

var (
	// EK4901: inline Schema compilation inside a function/arrow/method body. {0} is the call.
	// Opt-in via diagnostics/directive/--strict-effect-checks so existing VibeLang
	// fixtures with inline Schema.decode* in helper functions remain unaffected by default.
	EK4901 = errorOff(4901, "{0} compiles a Schema inside a function body; hoist it to module top level as a constant.")
	// EK4903: Layer.effect(Tag, Effect.succeed(val)). {0} is the Layer.succeed replacement.
	EK4903 = message(4903, errorCategory, "Layer.effect with Effect.succeed builds a pure service; write {0} instead.")
	// EK4904: wrapper lambda forwarding directly to Schema.is(Foo). {0} is the Schema.is call.
	EK4904 = message(4904, errorCategory, "This wrapper lambda forwards directly to {0}; pass {0} directly.")
	// EK4905: barrel import from "effect". Opt-in via diagnostics/directive/--strict-effect-checks
	// so existing VibeLang suites that import from "effect" remain unaffected by default.
	EK4905 = errorOff(4905, "Barrel import from \"effect\" loads the whole package; import each module from its \"effect/<Module>\" subpath instead.")
	// EK4906: diagnostic suppression comment without "-- <reason>".
	EK4906 = errorOff(4906, "Diagnostic suppression directive {0} must include a reason after \"--\".")
)

// ek4906Always is EK4906 with Off=false for explicit vibelang-ignore comments
// (which are always checked without opt-in).
var ek4906Always = &Message{
	Code:     EK4906.Code,
	Category: errorCategory,
	Text:     EK4906.Text,
	Off:      false,
}

func errorOff(code int32, text string) *Message {
	return &Message{Code: code, Category: errorCategory, Text: text, Off: true}
}

var (
	strictEffectChecksFlag       atomic.Bool
	requireSuppressionReasonFlag atomic.Bool
)

// SetStrictEffectChecks enables all opt-in Effect 4 static checks (EK4905, EK4906)
// as compile errors for the current process.
func SetStrictEffectChecks(on bool) {
	strictEffectChecksFlag.Store(on)
}

// SetRequireSuppressionReason enables EK4906 for all suppression directives
// (@vibelang-diagnostics, @effect-diagnostics, @ts-expect-error, @ts-ignore, @ts-nocheck)
// for the current process.
func SetRequireSuppressionReason(on bool) {
	requireSuppressionReasonFlag.Store(on)
}

func init() {
	for _, m := range []*Message{EK4901, EK4903, EK4904, EK4905, EK4906} {
		registerDiagnostic(m)
	}
	fileChecks = append(fileChecks, checkEffectStaticRules)
}

// effectCheckFinding represents one detected Layer 1 Effect 4 check violation
// along with optional deterministic source edits to repair it.
type effectCheckFinding struct {
	message     *Message
	loc         core.TextRange
	args        []any
	fixTitle    string
	fixID       string
	edits       []sourceEdit
	hoistInsert int    // >= 0 for EK4901 hoist edits
	hoistExpr   string // canonical Schema.<method>(<args>) text
	hoistName   string // generated module-level constant name
	hoistMethod string
	hoistPrefix string
	hoistArg    *ast.Node
	replaceSpan core.TextRange
}

// checkEffectStaticRules runs all Layer 1 general Effect 4 static checks on file.
func checkEffectStaticRules(c *checker.Checker, file *ast.SourceFile) {
	findings := collectEffectStaticFindings(c, file, false /*includeOff*/)
	for _, f := range findings {
		reportAt(c, file, f.loc, f.message, f.args...)
	}
}

// effectiveMessage returns the message to report for m considering process-level
// strict flags (e.g., --strict-effect-checks or --require-suppression-reason).
func effectiveMessage(m *Message) *Message {
	if (m == EK4901 || m == EK4905) && strictEffectChecksFlag.Load() {
		return &Message{Code: m.Code, Category: errorCategory, Text: m.Text, Off: false}
	}
	if m == EK4906 && (strictEffectChecksFlag.Load() || requireSuppressionReasonFlag.Load()) {
		return ek4906Always
	}
	return m
}

// isEffectCheckEnabled reports whether m is active at pos in file.
func isEffectCheckEnabled(c *checker.Checker, file *ast.SourceFile, pos int, m *Message) bool {
	if !isVibeLangFile(file) {
		return false
	}
	em := effectiveMessage(m)
	cat, on := category(optionsFor(c, file), em, "")
	if slices.Contains(adjustableCodes, em.Code) {
		_, on = directiveCategory(file, pos, em, cat, on)
	}
	return on
}

// collectEffectStaticFindings finds all Layer 1 Effect 4 static check findings
// in file. When includeOff is true (used by explicit autofixers/tests), opt-in
// rules (EK4905) are also evaluated regardless of default Off state.
func collectEffectStaticFindings(c *checker.Checker, file *ast.SourceFile, includeOff bool) []effectCheckFinding {
	if !isVibeLangFile(file) {
		return nil
	}
	var findings []effectCheckFinding

	// 1. Check barrel "effect" imports (EK4905)
	findings = append(findings, findBarrelEffectImports(c, file, includeOff)...)

	// 2. Check AST expressions/calls (EK4901, EK4903, EK4904)
	usedNames := collectFileIdentifiers(file)
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		switch {
		case ast.IsArrowFunction(node) || ast.IsFunctionExpression(node):
			if f, ok := checkSchemaIsWrapperLambda(c, file, node); ok {
				if includeOff || isEffectCheckEnabled(c, file, f.loc.Pos(), f.message) {
					findings = append(findings, f)
				}
			}
		case ast.IsCallExpression(node):
			if f, ok := checkLayerEffectSucceed(c, file, node); ok {
				if includeOff || isEffectCheckEnabled(c, file, f.loc.Pos(), f.message) {
					findings = append(findings, f)
				}
			}
			if f, ok := checkInlineSchemaCompile(c, file, node, usedNames); ok {
				if includeOff || isEffectCheckEnabled(c, file, f.loc.Pos(), f.message) {
					findings = append(findings, f)
				}
			}
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)

	// 3. Check suppression directives without "-- <reason>" (EK4906)
	findings = append(findings, findUnreasonedSuppressions(c, file, includeOff)...)

	return findings
}

// ============================================================================
// Rule 1 (EK4901): Inline Schema compilation inside function bodies
// ============================================================================

// schemaCompilerMethods maps Schema/SchemaParser compiler function names to
// their default hoisted variable name prefix.
var schemaCompilerMethods = map[string]string{
	"decodeUnknownSync":    "decode",
	"decodeSync":           "decode",
	"decodeUnknownEffect":  "decode",
	"decodeEffect":         "decode",
	"decodeUnknownOption":  "decode",
	"decodeOption":         "decode",
	"decodeUnknownExit":    "decode",
	"decodeExit":           "decode",
	"decodeUnknownPromise": "decode",
	"decodePromise":        "decode",
	"decodeUnknownResult":  "decode",
	"decodeResult":         "decode",
	"encodeUnknownSync":    "encode",
	"encodeSync":           "encode",
	"encodeUnknownEffect":  "encode",
	"encodeEffect":         "encode",
	"encodeUnknownOption":  "encode",
	"encodeOption":         "encode",
	"encodeUnknownExit":    "encode",
	"encodeExit":           "encode",
	"encodeUnknownPromise": "encode",
	"encodePromise":        "encode",
	"encodeUnknownResult":  "encode",
	"encodeResult":         "encode",
	"is":                   "is",
	"asserts":              "asserts",
}

func checkInlineSchemaCompile(c *checker.Checker, file *ast.SourceFile, call *ast.Node, usedNames map[string]bool) (effectCheckFinding, bool) {
	if call.Flags&ast.NodeFlagsReparsed != 0 || inHatch(call) {
		return effectCheckFinding{}, false
	}
	module, method := effectMember(c, call.Expression())
	if module != "Schema" && module != "SchemaParser" {
		return effectCheckFinding{}, false
	}
	prefix, ok := schemaCompilerMethods[method]
	if !ok {
		return effectCheckFinding{}, false
	}
	args := call.Arguments()
	if len(args) == 0 || len(args) > 2 || hasSpreadFormArguments(call) {
		return effectCheckFinding{}, false
	}
	// Effect 4's 2-arg Schema.asserts(schema, input) executes directly rather
	// than returning a compiled assertion function; only 1-arg curried asserts
	// can be hoisted.
	if method == "asserts" && len(args) != 1 {
		return effectCheckFinding{}, false
	}
	// Must be inside a function, arrow, method, accessor, or constructor body.
	if enclosingFunctionBody(call) == nil {
		return effectCheckFinding{}, false
	}
	// Verify all referenced identifiers/expressions are statically hoistable to
	// module top-level, and compute the earliest safe insertion position.
	hoistable, minDepEnd := analyzeHoistableSchemaCall(c, file, call)
	if !hoistable {
		return effectCheckFinding{}, false
	}
	enclosingStmt := topLevelStatementOf(file, call)
	if enclosingStmt == nil {
		return effectCheckFinding{}, false
	}
	insertPos := hoistInsertOffset(file, enclosingStmt, minDepEnd)
	callText := expressionText(file, call)
	if callText == "" {
		return effectCheckFinding{}, false
	}
	// Pick a collision-free top-level name (does not mutate usedNames here;
	// batch autofix assigns deduplicated names across all findings).
	name := pickHoistedSchemaName(c, file, enclosingStmt, method, prefix, args[0], usedNames, nil)
	start := nodeStart(file, call)
	loc := core.NewTextRange(start, call.End())
	decl := "const " + name + " = " + callText + "\n"
	edits := []sourceEdit{
		{start: insertPos, end: insertPos, text: decl},
		{start: start, end: call.End(), text: name},
	}
	return effectCheckFinding{
		message:     effectiveMessage(EK4901),
		loc:         loc,
		args:        []any{shortText(callText, "Schema."+method+"(…)")},
		fixTitle:    "Hoist " + shortText(callText, "Schema."+method+"(…)") + " to top-level const " + name,
		fixID:       "vibelang_hoist_schema_compile",
		edits:       edits,
		hoistInsert: insertPos,
		hoistExpr:   callText,
		hoistName:   name,
		hoistMethod: method,
		hoistPrefix: prefix,
		hoistArg:    args[0],
		replaceSpan: loc,
	}, true
}

// enclosingFunctionBody returns the innermost function-like declaration whose
// body contains node, or nil if node is at module top level.
func enclosingFunctionBody(node *ast.Node) *ast.Node {
	child := node
	for n := node.Parent; n != nil; child, n = n, n.Parent {
		if ast.IsFunctionLike(n) && n.Body() != nil && n.Body() == child {
			if inParameterListOf(node, n) {
				return nil
			}
			return n
		}
	}
	return nil
}

// topLevelStatementOf returns the statement in file.Statements.Nodes that
// contains node.
func topLevelStatementOf(file *ast.SourceFile, node *ast.Node) *ast.Node {
	for n := node; n != nil; n = n.Parent {
		if n.Parent == file.AsNode() {
			return n
		}
	}
	return nil
}

// hoistInsertOffset computes the byte offset in file where a hoisted const
// should be inserted so it precedes enclosingStmt while staying after any
// top-level declaration the schema expression depends on.
func hoistInsertOffset(file *ast.SourceFile, enclosingStmt *ast.Node, minDepEnd int) int {
	text := file.Text()
	pos := lineStartOffset(text, nodeStart(file, enclosingStmt))
	if minDepEnd > pos {
		// Insert right after the line of the latest top-level dependency.
		if nl := strings.IndexByte(text[minDepEnd:], '\n'); nl >= 0 {
			return minDepEnd + nl + 1
		}
		return len(text)
	}
	return pos
}

func lineStartOffset(text string, pos int) int {
	if pos <= 0 {
		return 0
	}
	if pos > len(text) {
		pos = len(text)
	}
	if i := strings.LastIndexByte(text[:pos], '\n'); i >= 0 {
		return i + 1
	}
	return 0
}

// analyzeHoistableSchemaCall checks whether call (a Schema.<method>(...) call)
// can be safely hoisted to module top-level without referencing local bindings,
// type parameters, this/super, or effectful/async operators. It also returns
// the maximum End() of any top-level value statement in file that call depends on.
func analyzeHoistableSchemaCall(c *checker.Checker, file *ast.SourceFile, call *ast.Node) (bool, int) {
	ok := true
	minDepEnd := 0

	// Helper to check a symbol referenced inside call.
	checkSymbol := func(sym *ast.Symbol, ident *ast.Node) {
		if sym == nil {
			// Prelude / ambient names might resolve through prelude lookup;
			// check if it's a known effect/prelude name.
			if ident != nil && (isEffectExportName(ident.Text()) || preludeModules[ident.Text()] != "") {
				return
			}
			ok = false
			return
		}
		decls := sym.Declarations()
		if len(decls) == 0 {
			return // built-in / synthetic global
		}
		for _, decl := range decls {
			if ast.GetSourceFileOfNode(decl) != file {
				continue // imported or ambient global
			}
			// Reject type parameters of enclosing functions/classes.
			if decl.Kind == ast.KindTypeParameter {
				ok = false
				return
			}
			// Check if decl lives inside a non-top-level scope of file.
			if !isModuleTopLevelDecl(file, decl) {
				// Allow bindings declared INSIDE the schema call itself (e.g. a
				// pure callback inside a Schema.filter((x) => ...)).
				if isDescendantOf(decl, call) {
					continue
				}
				ok = false
				return
			}
			// Reject mutable module-level let/var bindings so hoisting doesn't
			// capture a different value before mutation.
			if ast.IsVariableDeclaration(decl) && decl.Parent != nil && ast.IsVariableDeclarationList(decl.Parent) {
				if decl.Parent.Flags&ast.NodeFlagsConst == 0 {
					ok = false
					return
				}
			}
			// Track dependency position for TDZ-safe placement (ignore imports,
			// function declarations, and type-only declarations which hoist).
			if stmt := topLevelStatementOf(file, decl); stmt != nil {
				switch stmt.Kind {
				case ast.KindImportDeclaration, ast.KindFunctionDeclaration, ast.KindInterfaceDeclaration, ast.KindTypeAliasDeclaration:
				default:
					if stmt.End() > minDepEnd {
						minDepEnd = stmt.End()
					}
				}
			}
		}
	}

	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if !ok {
			return true
		}
		if node.Flags&ast.NodeFlagsVibeLangTry != 0 {
			ok = false
			return true
		}
		switch node.Kind {
		case ast.KindThisKeyword, ast.KindSuperKeyword, ast.KindMetaProperty,
			ast.KindAwaitExpression, ast.KindYieldExpression:
			ok = false
			return true
		}
		if ast.IsCallExpression(node) && isHelperCall(node) {
			ok = false
			return true
		}
		if ast.IsIdentifier(node) {
			if node.Text() == "arguments" {
				ok = false
				return true
			}
			parent := node.Parent
			switch {
			case parent == nil:
			case ast.IsPropertyAccessExpression(parent) && parent.Name() == node:
				return false
			case ast.IsQualifiedName(parent) && parent.AsQualifiedName().Right == node:
				return false
			case ast.IsPropertyAssignment(parent) && parent.Name() == node:
				return false
			case ast.IsMethodDeclaration(parent) && parent.Name() == node:
				return false
			case parent.Kind == ast.KindPropertySignature && parent.Name() == node:
				return false
			case parent.Kind == ast.KindMethodSignature && parent.Name() == node:
				return false
			case parent.Kind == ast.KindParameter && parent.Name() == node:
				return false
			case ast.IsVariableDeclaration(parent) && parent.Name() == node:
				return false
			case ast.IsBindingElement(parent) && parent.Name() == node:
				return false
			case ast.IsLabeledStatement(parent) && parent.AsLabeledStatement().Label == node:
				return false
			case ast.IsShorthandPropertyAssignment(parent) && parent.Name() == node:
				checkSymbol(c.GetShorthandAssignmentValueSymbol(parent), node)
				return false
			default:
				checkSymbol(c.GetSymbolAtLocation(node), node)
				return false
			}
		}
		return node.ForEachChild(visit)
	}

	// Check callee and arguments (and type arguments if any).
	visit(call.Expression())
	for _, arg := range call.Arguments() {
		visit(arg)
	}
	for _, ta := range call.TypeArguments() {
		visit(ta)
	}
	return ok, minDepEnd
}

// isModuleTopLevelDecl reports whether decl is declared at file's module top level.
func isModuleTopLevelDecl(file *ast.SourceFile, decl *ast.Node) bool {
	for n := decl; n != nil && n != file.AsNode(); n = n.Parent {
		if ast.IsFunctionLike(n) && n != decl {
			return false
		}
		switch n.Kind {
		case ast.KindBlock, ast.KindForStatement, ast.KindForInStatement, ast.KindForOfStatement,
			ast.KindCatchClause, ast.KindCaseBlock, ast.KindClassStaticBlockDeclaration:
			return false
		}
		if ast.IsClassLike(n) && n != decl {
			return false
		}
	}
	return true
}

func isDescendantOf(node, ancestor *ast.Node) bool {
	for n := node; n != nil; n = n.Parent {
		if n == ancestor {
			return true
		}
	}
	return false
}

// collectFileIdentifiers collects every identifier name appearing anywhere in file
// (including imports) so hoisted constants avoid collisions.
func collectFileIdentifiers(file *ast.SourceFile) map[string]bool {
	used := map[string]bool{}
	var visit func(node *ast.Node) bool
	visit = func(node *ast.Node) bool {
		if ast.IsIdentifier(node) {
			used[node.Text()] = true
		}
		return node.ForEachChild(visit)
	}
	file.AsNode().ForEachChild(visit)
	return used
}

// pickHoistedSchemaName generates a readable, collision-free module-level name
// for Schema.<method>(<schemaArg>), such as isFoo or decodeFoo.
func pickHoistedSchemaName(c *checker.Checker, file *ast.SourceFile, scopeNode *ast.Node, method, prefix string, schemaArg *ast.Node, fileUsed, extraUsed map[string]bool) string {
	noun := schemaArgNoun(schemaArg)
	isFree := func(cand string) bool {
		if cand == "" || fileUsed[cand] || extraUsed[cand] {
			return false
		}
		if !scanner.IsIdentifierText(cand, core.LanguageVariantStandard) {
			return false
		}
		if isEffectExportName(cand) || preludeModules[cand] != "" {
			return false
		}
		if c != nil && scopeNode != nil && c.ResolveName(cand, scopeNode, ast.SymbolFlagsAll, false) != nil {
			return false
		}
		return true
	}

	candidates := []string{prefix + noun}
	if method != prefix {
		candidates = append(candidates, method+noun)
	}
	for _, cand := range candidates {
		if isFree(cand) {
			return cand
		}
	}
	base := prefix + noun
	for i := 2; ; i++ {
		cand := base + strconv.Itoa(i)
		if isFree(cand) {
			return cand
		}
	}
}

// schemaArgNoun extracts a PascalCase noun from a Schema expression for naming.
func schemaArgNoun(expr *ast.Node) string {
	expr = ast.SkipParentheses(expr)
	switch {
	case ast.IsIdentifier(expr):
		return capitalizeIdent(expr.Text())
	case ast.IsPropertyAccessExpression(expr) && ast.IsIdentifier(expr.Name()):
		return capitalizeIdent(expr.Name().Text())
	case ast.IsCallExpression(expr):
		if args := expr.Arguments(); len(args) > 0 {
			inner := ast.SkipParentheses(args[0])
			if ast.IsIdentifier(inner) || ast.IsPropertyAccessExpression(inner) {
				innerNoun := schemaArgNoun(inner)
				if ast.IsPropertyAccessExpression(expr.Expression()) && ast.IsIdentifier(expr.Expression().Name()) {
					switch expr.Expression().Name().Text() {
					case "fromJsonString":
						return innerNoun + "Json"
					case "Array":
						return innerNoun + "Array"
					}
				}
				return innerNoun
			}
		}
	}
	return "Schema"
}

func capitalizeIdent(s string) string {
	if s == "" {
		return "Schema"
	}
	r, size := utf8.DecodeRuneInString(s)
	return string(unicode.ToUpper(r)) + s[size:]
}

// ============================================================================
// Rule 3 (EK4903): Layer.effect(Tag, Effect.succeed(expr)) -> Layer.succeed(Tag, expr)
// ============================================================================

func checkLayerEffectSucceed(c *checker.Checker, file *ast.SourceFile, call *ast.Node) (effectCheckFinding, bool) {
	if call.Flags&ast.NodeFlagsReparsed != 0 || inHatch(call) {
		return effectCheckFinding{}, false
	}
	if !isEffectFunction(c, call.Expression(), "Layer", "effect") {
		return effectCheckFinding{}, false
	}
	args := call.Arguments()
	if len(args) != 2 || hasSpreadFormArguments(call) {
		return effectCheckFinding{}, false
	}
	second := ast.SkipParentheses(args[1])
	if !ast.IsCallExpression(second) || second.Flags&ast.NodeFlagsReparsed != 0 {
		return effectCheckFinding{}, false
	}
	if !isEffectFunction(c, second.Expression(), "Effect", "succeed") {
		return effectCheckFinding{}, false
	}
	succeedArgs := second.Arguments()
	if len(succeedArgs) != 1 || hasSpreadFormArguments(second) {
		return effectCheckFinding{}, false
	}

	valText := expressionText(file, succeedArgs[0])
	tagText := expressionText(file, args[0])
	receiver := "Layer"
	var edits []sourceEdit
	if ast.IsPropertyAccessExpression(call.Expression()) && ast.IsIdentifier(call.Expression().Name()) {
		receiver = expressionText(file, call.Expression().Expression())
		prop := call.Expression().Name()
		candidate := []sourceEdit{
			{start: nodeStart(file, prop), end: prop.End(), text: "succeed"},
			{start: nodeStart(file, args[1]), end: args[1].End(), text: valText},
		}
		if editsPreserveComments(file.Text(), candidate) {
			edits = candidate
		}
	}
	suggestion := receiver + ".succeed(" + shortText(tagText, "…") + ", " + shortText(valText, "…") + ")"
	return effectCheckFinding{
		message:     EK4903,
		loc:         tsFormSpan(file, call),
		args:        []any{suggestion},
		fixTitle:    "Replace with " + suggestion,
		fixID:       "vibelang_layer_effect_to_succeed",
		edits:       edits,
		hoistInsert: -1,
	}, true
}

// ============================================================================
// Rule 4 (EK4904): Wrapper lambda around Schema.is -> Schema.is(Foo)
// ============================================================================

func checkSchemaIsWrapperLambda(c *checker.Checker, file *ast.SourceFile, fn *ast.Node) (effectCheckFinding, bool) {
	if fn.Flags&ast.NodeFlagsReparsed != 0 || inHatch(fn) {
		return effectCheckFinding{}, false
	}
	if ast.GetFunctionFlags(fn) != 0 || isMarkedEffect(fn) || fn.Body() == nil {
		return effectCheckFinding{}, false
	}
	// If the author wrote an explicit return type annotation, preserve it.
	if fn.Type() != nil {
		return effectCheckFinding{}, false
	}
	params := fn.Parameters()
	if len(params) != 1 {
		return effectCheckFinding{}, false
	}
	param := params[0].AsParameterDeclaration()
	if param.DotDotDotToken != nil || param.Initializer != nil || param.Name() == nil || !ast.IsIdentifier(param.Name()) {
		return effectCheckFinding{}, false
	}
	paramName := param.Name()

	var bodyExpr *ast.Node
	if ast.IsBlock(fn.Body()) {
		stmts := fn.Body().AsBlock().Statements.Nodes
		if len(stmts) != 1 || !ast.IsReturnStatement(stmts[0]) || stmts[0].Expression() == nil {
			return effectCheckFinding{}, false
		}
		bodyExpr = stmts[0].Expression()
	} else {
		bodyExpr = fn.Body()
	}

	outerCall := ast.SkipParentheses(bodyExpr)
	if !ast.IsCallExpression(outerCall) || outerCall.Flags&ast.NodeFlagsReparsed != 0 {
		return effectCheckFinding{}, false
	}
	outerArgs := outerCall.Arguments()
	if len(outerArgs) != 1 || hasSpreadFormArguments(outerCall) {
		return effectCheckFinding{}, false
	}
	forwarded := ast.SkipParentheses(outerArgs[0])
	if !ast.IsIdentifier(forwarded) || forwarded.Text() != paramName.Text() {
		return effectCheckFinding{}, false
	}
	paramSym := c.GetSymbolAtLocation(paramName)
	if argSym := c.GetSymbolAtLocation(forwarded); paramSym != nil && argSym != nil && argSym != paramSym {
		return effectCheckFinding{}, false
	}

	innerCall := ast.SkipParentheses(outerCall.Expression())
	if !ast.IsCallExpression(innerCall) || innerCall.Flags&ast.NodeFlagsReparsed != 0 {
		return effectCheckFinding{}, false
	}
	if len(innerCall.Arguments()) == 0 || hasSpreadFormArguments(innerCall) {
		return effectCheckFinding{}, false
	}
	if !isEffectFunction(c, innerCall.Expression(), "Schema", "is") && !isEffectFunction(c, innerCall.Expression(), "SchemaParser", "is") {
		return effectCheckFinding{}, false
	}
	// Ensure paramName is not referenced inside the Schema.is(...) expression itself.
	if nodeReferencesSymbolOrName(c, innerCall, paramSym, paramName.Text()) {
		return effectCheckFinding{}, false
	}

	innerText := expressionText(file, innerCall)
	if innerText == "" {
		return effectCheckFinding{}, false
	}
	span := tsFormSpan(file, fn)
	var edits []sourceEdit
	candidate := []sourceEdit{{start: span.Pos(), end: span.End(), text: innerText}}
	if editsPreserveComments(file.Text(), candidate) {
		edits = candidate
	}
	return effectCheckFinding{
		message:     EK4904,
		loc:         span,
		args:        []any{shortText(innerText, "Schema.is(…)")},
		fixTitle:    "Replace wrapper lambda with " + shortText(innerText, "Schema.is(…)"),
		fixID:       "vibelang_unwrap_schema_is_lambda",
		edits:       edits,
		hoistInsert: -1,
	}, true
}

func nodeReferencesSymbolOrName(c *checker.Checker, root *ast.Node, sym *ast.Symbol, name string) bool {
	found := false
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if found {
			return true
		}
		if ast.IsIdentifier(n) && n.Text() == name {
			if sym == nil || c.GetSymbolAtLocation(n) == sym {
				found = true
				return true
			}
		}
		return n.ForEachChild(visit)
	}
	visit(root)
	return found
}

// ============================================================================
// Rule 5 (EK4905): Barrel import { Effect, ... } from "effect" -> subpath imports
// ============================================================================

type barrelImportTarget struct {
	module    string
	namespace bool
}

func findBarrelEffectImports(c *checker.Checker, file *ast.SourceFile, includeOff bool) []effectCheckFinding {
	var findings []effectCheckFinding
	text := file.Text()
	for _, stmt := range file.Statements.Nodes {
		if !ast.IsImportDeclaration(stmt) || stmt.ImportClause() == nil {
			continue
		}
		spec := stmt.ModuleSpecifier()
		if spec == nil || !ast.IsStringLiteral(spec) || spec.Text() != "effect" {
			continue
		}
		clause := stmt.ImportClause().AsImportClause()
		if clause.NamedBindings == nil || !ast.IsNamedImports(clause.NamedBindings) {
			continue
		}
		elements := clause.NamedBindings.AsNamedImports().Elements.Nodes
		if len(elements) == 0 {
			continue
		}
		span := tsFormSpan(file, stmt)
		msg := effectiveMessage(EK4905)
		if !includeOff && !isEffectCheckEnabled(c, file, span.Pos(), msg) {
			continue
		}
		edits := planBarrelImportRewrite(c, file, stmt, text)
		findings = append(findings, effectCheckFinding{
			message:     msg,
			loc:         span,
			fixTitle:    "Convert barrel \"effect\" import to subpath imports",
			fixID:       "vibelang_barrel_effect_import",
			edits:       edits,
			hoistInsert: -1,
		})
	}
	return findings
}

func resolveEffectBarrelExport(c *checker.Checker, specifier *ast.Node, importedName string) (barrelImportTarget, bool) {
	if mod, ok := preludeModules[importedName]; ok && strings.HasPrefix(mod, "effect/") {
		return barrelImportTarget{module: mod, namespace: true}, true
	}
	if root, ok := effectRootNames[importedName]; ok {
		return barrelImportTarget{module: root.module, namespace: root.namespace}, true
	}
	// Fallback: ask the type checker where the symbol is declared.
	if c != nil && specifier != nil {
		if sym := c.GetSymbolAtLocation(specifier.Name()); sym != nil {
			if sym.Flags()&ast.SymbolFlagsAlias != 0 {
				sym = c.GetAliasedSymbol(sym)
			}
			for _, decl := range sym.Declarations() {
				if ast.IsSourceFile(decl) {
					if mod := effectModuleOfFile(decl.AsSourceFile()); mod != "" {
						return barrelImportTarget{module: "effect/" + mod, namespace: true}, true
					}
				} else if mod := effectModuleOfFile(ast.GetSourceFileOfNode(decl)); mod != "" {
					return barrelImportTarget{module: "effect/" + mod, namespace: false}, true
				}
			}
		}
	}
	return barrelImportTarget{}, false
}

func planBarrelImportRewrite(c *checker.Checker, file *ast.SourceFile, stmt *ast.Node, text string) []sourceEdit {
	clause := stmt.ImportClause().AsImportClause()
	if clause.Name() != nil || clause.PhaseModifier == ast.KindDeferKeyword {
		return nil
	}
	elements := clause.NamedBindings.AsNamedImports().Elements.Nodes
	specRaw := expressionText(file, stmt.ModuleSpecifier())
	quote := `"`
	if strings.HasPrefix(specRaw, `'`) {
		quote = `'`
	}
	stmtStart := nodeStart(file, stmt)
	stmtEnd := stmt.End()
	semi := ""
	if strings.HasSuffix(strings.TrimSpace(text[stmtStart:stmtEnd]), ";") {
		semi = ";"
	}
	indent := lineIndent(text, stmtStart)

	type namedGroupKey struct {
		module   string
		typeOnly bool
	}
	type emittedItem struct {
		isGroup bool
		line    string
		group   namedGroupKey
	}
	var order []emittedItem
	groups := map[namedGroupKey][]string{}
	var unmapped []string

	for _, el := range elements {
		impSpec := el.AsImportSpecifier()
		imported := el.Name().Text()
		if impSpec.PropertyName != nil {
			imported = impSpec.PropertyName.Text()
		}
		local := el.Name().Text()
		typeOnly := clause.IsTypeOnly() || impSpec.IsTypeOnly

		target, ok := resolveEffectBarrelExport(c, el, imported)
		if !ok {
			unmapped = append(unmapped, expressionText(file, el))
			continue
		}
		if target.namespace {
			kw := "import "
			if typeOnly {
				kw = "import type "
			}
			line := kw + "* as " + local + " from " + quote + target.module + quote + semi
			order = append(order, emittedItem{line: line})
		} else {
			key := namedGroupKey{module: target.module, typeOnly: typeOnly}
			if _, exists := groups[key]; !exists {
				order = append(order, emittedItem{isGroup: true, group: key})
			}
			specText := imported
			if local != imported {
				specText = imported + " as " + local
			}
			groups[key] = append(groups[key], specText)
		}
	}

	if len(order) == 0 {
		return nil
	}
	var lines []string
	for _, item := range order {
		if !item.isGroup {
			lines = append(lines, item.line)
			continue
		}
		kw := "import "
		if item.group.typeOnly {
			kw = "import type "
		}
		lines = append(lines, kw+"{ "+strings.Join(groups[item.group], ", ")+" } from "+quote+item.group.module+quote+semi)
	}
	if len(unmapped) > 0 {
		kw := "import "
		if clause.IsTypeOnly() {
			kw = "import type "
		}
		lines = append(lines, kw+"{ "+strings.Join(unmapped, ", ")+" } from "+quote+"effect"+quote+semi)
	}
	replacement := strings.Join(lines, "\n"+indent)
	candidate := []sourceEdit{{start: stmtStart, end: stmtEnd, text: replacement}}
	if !editsPreserveComments(text, candidate) {
		return nil
	}
	return candidate
}

// ============================================================================
// Rule 6 (EK4906): Require "-- <reason>" on diagnostic suppression directives
// ============================================================================

func findUnreasonedSuppressions(c *checker.Checker, file *ast.SourceFile, includeOff bool) []effectCheckFinding {
	text := file.Text()
	// Fast path: skip comment scan if none of the suppression markers appear anywhere in text.
	hasVibeIgnore := strings.Contains(text, "vibelang-ignore")
	hasVibeDiag := len(file.VibeDiagnosticComments) > 0
	hasTSDirective := len(file.CommentDirectives) > 0 || strings.Contains(text, "@ts-nocheck")
	hasEffectDiag := strings.Contains(text, "@effect-diagnostics")
	if !hasVibeIgnore && !hasVibeDiag && !hasTSDirective && !hasEffectDiag {
		return nil
	}

	var findings []effectCheckFinding
	seenComments := map[int]bool{}
	inspectComment := func(start, end int) {
		if seenComments[start] || start < 0 || end > len(text) || start >= end {
			return
		}
		seenComments[start] = true
		raw := text[start:end]
		// Process line by line so multi-line block comments are checked accurately.
		lineOffset := start
		for _, rawLine := range strings.Split(raw, "\n") {
			lineEnd := lineOffset + len(rawLine)
			if directive, alwaysOn, missing := checkSuppressionLine(rawLine); missing {
				msg := effectiveMessage(EK4906)
				if alwaysOn {
					msg = ek4906Always
				}
				if includeOff || alwaysOn || isEffectCheckEnabled(c, file, lineOffset, msg) {
					trimmedStart := lineOffset + len(rawLine) - len(strings.TrimLeft(rawLine, " \t"))
					trimmedEnd := lineEnd - (len(rawLine) - len(strings.TrimRight(rawLine, " \t\r")))
					if trimmedEnd <= trimmedStart {
						trimmedStart, trimmedEnd = lineOffset, lineEnd
					}
					findings = append(findings, effectCheckFinding{
						message:     msg,
						loc:         core.NewTextRange(trimmedStart, trimmedEnd),
						args:        []any{directive},
						hoistInsert: -1,
					})
				}
			}
			lineOffset = lineEnd + 1
		}
	}

	// 1. Always inspect parser-collected directive comments first.
	for _, r := range file.VibeDiagnosticComments {
		inspectComment(r.Pos(), r.End())
	}
	for _, d := range file.CommentDirectives {
		inspectComment(d.Loc.Pos(), d.Loc.End())
	}

	// 2. If text contains vibelang-ignore, @effect-diagnostics, or @ts-nocheck,
	// collect real comments via AST trivia ranges (never matching inside strings/templates).
	if hasVibeIgnore || hasEffectDiag || strings.Contains(text, "@ts-nocheck") {
		scanPos := func(pos int) {
			for cr := range scanner.GetLeadingCommentRanges(nil, text, pos) {
				inspectComment(cr.Pos(), cr.End())
			}
		}
		scanTrailing := func(end int) {
			for cr := range scanner.GetTrailingCommentRanges(nil, text, end) {
				inspectComment(cr.Pos(), cr.End())
			}
		}
		var visit func(n *ast.Node) bool
		visit = func(n *ast.Node) bool {
			scanPos(n.Pos())
			scanTrailing(n.End())
			return n.ForEachChild(visit)
		}
		file.AsNode().ForEachChild(visit)
		if file.EndOfFileToken != nil {
			scanPos(file.EndOfFileToken.Pos())
		}
	}

	return findings
}

// checkSuppressionLine checks a single line of a comment for a diagnostic
// suppression directive. It returns (directiveName, alwaysOn, missingReason).
func checkSuppressionLine(rawLine string) (string, bool, bool) {
	body := strings.TrimSpace(rawLine)
	body = strings.TrimSuffix(body, "*/")
	body = strings.TrimSpace(body)
	// Strip leading comment syntax: //, ///, /*, /**, or *
	switch {
	case strings.HasPrefix(body, "//"):
		body = strings.TrimLeft(body, "/")
	case strings.HasPrefix(body, "/*"):
		body = strings.TrimPrefix(body, "/*")
		body = strings.TrimLeft(body, "*")
	case strings.HasPrefix(body, "*"):
		body = strings.TrimLeft(body, "*")
	}
	body = strings.TrimSpace(body)
	if body == "" {
		return "", false, false
	}

	// 1. vibelang-ignore / @vibelang-ignore (always checked)
	for _, prefix := range []string{"@vibelang-ignore", "vibelang-ignore"} {
		if rest, ok := cutDirectivePrefix(body, prefix); ok {
			if !hasSuppressionReason(rest) {
				return prefix, true, true
			}
			return "", false, false
		}
	}

	// 2. @vibelang-diagnostics(-next-line) (only when suppressing via :off)
	for _, prefix := range []string{"@vibelang-diagnostics-next-line", "@vibelang-diagnostics"} {
		if rest, ok := cutDirectivePrefix(body, prefix); ok {
			if directiveSuppresses(rest, false /*allowSkipFile*/) && !hasSuppressionReason(rest) {
				return prefix, false, true
			}
			return "", false, false
		}
	}

	// 3. @effect-diagnostics(-next-line) (only when suppressing via :off or :skip-file)
	for _, prefix := range []string{"@effect-diagnostics-next-line", "@effect-diagnostics"} {
		if rest, ok := cutDirectivePrefix(body, prefix); ok {
			if directiveSuppresses(rest, true /*allowSkipFile*/) && !hasSuppressionReason(rest) {
				return prefix, false, true
			}
			return "", false, false
		}
	}

	// 4. @ts-expect-error / @ts-ignore / @ts-nocheck
	for _, prefix := range []string{"@ts-expect-error", "@ts-ignore", "@ts-nocheck"} {
		if rest, ok := cutDirectivePrefix(body, prefix); ok {
			if !hasSuppressionReason(rest) {
				return prefix, false, true
			}
			return "", false, false
		}
	}

	return "", false, false
}

// cutDirectivePrefix matches prefix at the start of body on a directive word boundary.
func cutDirectivePrefix(body, prefix string) (string, bool) {
	if !strings.HasPrefix(body, prefix) {
		return "", false
	}
	rest := body[len(prefix):]
	if rest == "" {
		return "", true
	}
	c := rest[0]
	if c == ' ' || c == '\t' || c == ':' || c == '-' {
		return rest, true
	}
	return "", false
}

// directiveSuppresses reports whether rest (after @vibelang-diagnostics or
// @effect-diagnostics) contains any rule:off (or rule:skip-file) setting before "--".
func directiveSuppresses(rest string, allowSkipFile bool) bool {
	for field := range strings.FieldsSeq(rest) {
		if field == "--" {
			break
		}
		_, val, ok := strings.Cut(field, ":")
		if !ok {
			continue
		}
		val = strings.TrimRight(val, ":;,.")
		if val == "off" || (allowSkipFile && val == "skip-file") {
			return true
		}
	}
	return false
}

// hasSuppressionReason reports whether rest contains "--" followed by non-empty
// reason text (at least one non-whitespace character after "--").
func hasSuppressionReason(rest string) bool {
	trimmed := strings.TrimSpace(rest)
	if trimmed == "" {
		return false
	}
	// Check leading "-- <reason>"
	if strings.HasPrefix(trimmed, "--") {
		after := trimmed[2:]
		if len(after) > 0 && (after[0] == ' ' || after[0] == '\t') && strings.TrimSpace(after) != "" {
			return true
		}
	}
	// Check whitespace-delimited " -- <reason>"
	for i := 0; i < len(trimmed); i++ {
		if trimmed[i] != ' ' && trimmed[i] != '\t' {
			continue
		}
		j := i
		for j < len(trimmed) && (trimmed[j] == ' ' || trimmed[j] == '\t') {
			j++
		}
		if strings.HasPrefix(trimmed[j:], "--") {
			after := trimmed[j+2:]
			if len(after) > 0 && (after[0] == ' ' || after[0] == '\t') && strings.TrimSpace(after) != "" {
				return true
			}
		}
		i = j - 1
	}
	return false
}

// ============================================================================
// Deterministic Multi-Pass Autofixer (for FixAll, CLI --fix, and tests)
// ============================================================================

// collectFixAllEdits computes a non-overlapping, deterministic batch of
// sourceEdits for all fixable findings in file in a single pass.
//
// When two edits overlap (e.g., EK4904's "(x) => Schema.is(Foo)(x)" and
// EK4901's inner "Schema.is(Foo)"), the outer replacement (EK4904) is chosen
// first so a second pass cleanly hoists the resulting "Schema.is(Foo)".
func collectFixAllEdits(c *checker.Checker, file *ast.SourceFile, includeOff bool) []sourceEdit {
	findings := collectEffectStaticFindings(c, file, includeOff)
	if len(findings) == 0 {
		return nil
	}

	// First collect non-hoist edits (EK4903, EK4904, EK4905) and sort by span
	// (outermost first) to filter out overlaps cleanly.
	var nonHoist []sourceEdit
	var hoistFindings []effectCheckFinding
	for _, f := range findings {
		if len(f.edits) == 0 {
			continue
		}
		if f.hoistInsert >= 0 {
			hoistFindings = append(hoistFindings, f)
		} else {
			nonHoist = append(nonHoist, f.edits...)
		}
	}

	// Sort non-hoist edits by start ascending, end descending (outer before inner).
	slices.SortFunc(nonHoist, func(a, b sourceEdit) int {
		if a.start != b.start {
			return a.start - b.start
		}
		return b.end - a.end
	})
	var accepted []sourceEdit
	for _, e := range nonHoist {
		if overlapsAny(e, accepted) {
			continue
		}
		accepted = append(accepted, e)
	}

	// Process hoist findings (EK4901): skip any whose replacement span overlaps an
	// already-accepted edit (e.g. EK4904 will unwrap the lambda on this pass,
	// and the next pass will hoist Schema.is(Foo)).
	usedNames := collectFileIdentifiers(file)
	extraUsed := map[string]bool{}
	type hoistedDecl struct {
		name      string
		insertPos int
		expr      string
	}
	// Deduplicate identical hoisted expressions when their insertion positions are compatible.
	dedup := map[string]*hoistedDecl{}
	var orderedHoists []*hoistedDecl

	// Sort hoist findings deterministically by source position.
	slices.SortFunc(hoistFindings, func(a, b effectCheckFinding) int {
		return a.replaceSpan.Pos() - b.replaceSpan.Pos()
	})
	for _, f := range hoistFindings {
		replaceEdit := sourceEdit{start: f.replaceSpan.Pos(), end: f.replaceSpan.End()}
		if overlapsAny(replaceEdit, accepted) {
			continue
		}
		decl, exists := dedup[f.hoistExpr]
		if !exists {
			enclosingStmt := topLevelStatementOf(file, f.hoistArg)
			name := pickHoistedSchemaName(c, file, enclosingStmt, f.hoistMethod, f.hoistPrefix, f.hoistArg, usedNames, extraUsed)
			extraUsed[name] = true
			decl = &hoistedDecl{
				name:      name,
				insertPos: f.hoistInsert,
				expr:      f.hoistExpr,
			}
			dedup[f.hoistExpr] = decl
			orderedHoists = append(orderedHoists, decl)
		} else if f.hoistInsert < decl.insertPos {
			// Ensure the shared hoisted const is placed before the earliest use
			// (hoistInsert already respects all dependency TDZ bounds).
			decl.insertPos = f.hoistInsert
		}
		replaceEdit.text = decl.name
		accepted = append(accepted, replaceEdit)
	}

	// Group hoisted declarations that share the same insertion offset so they
	// appear in deterministic source order without overlapping zero-width edits.
	if len(orderedHoists) > 0 {
		byOffset := map[int][]string{}
		var offsets []int
		for _, h := range orderedHoists {
			if _, ok := byOffset[h.insertPos]; !ok {
				offsets = append(offsets, h.insertPos)
			}
			byOffset[h.insertPos] = append(byOffset[h.insertPos], "const "+h.name+" = "+h.expr+"\n")
		}
		slices.Sort(offsets)
		for _, off := range offsets {
			insertEdit := sourceEdit{start: off, end: off, text: strings.Join(byOffset[off], "")}
			// Do not insert inside a replaced range (only exact boundary or outside).
			if overlapsInterior(off, accepted) {
				continue
			}
			accepted = append(accepted, insertEdit)
		}
	}

	return joinEditsAt(accepted)
}

func overlapsAny(e sourceEdit, existing []sourceEdit) bool {
	for _, x := range existing {
		if e.start < x.end && x.start < e.end {
			return true
		}
		if e.start == e.end && x.start == x.end && e.start == x.start {
			return true
		}
	}
	return false
}

func overlapsInterior(pos int, existing []sourceEdit) bool {
	for _, x := range existing {
		if x.start < pos && pos < x.end {
			return true
		}
	}
	return false
}
