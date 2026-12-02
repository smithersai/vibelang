package vibelangmapper

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/scanner"
)

// Durable declarations (VIP-55 / VIP-60): `task` and `workflow` declarations
// project to the runtime's `$task` and `$workflow` constants, matching what
// `internal/parser/vibelang_durable.go` and `packages/runtime/src/durable.ts`
// define:
//
//	task FetchIssues {
//	  static readonly retryPolicy = { initialMs: 1000, maxAttempts: 3 }
//	  effect call(repo: string): Issues!string { … }
//	}
//	const FetchIssues = $task<(repo: string) => Effect.Effect<Issues, string, never>>()("FetchIssues",
//	  { retryPolicy: { initialMs: 1000, maxAttempts: 3 } },
//	  { payload: { repo: Schema.String }, success: Issues, error: Schema.String },
//	  function call(repo: string) { return $gen(function* () { … })})
//
//	workflow Triage {
//	  effect call(repo: string) { return try FetchIssues(repo) }
//	}
//	const Triage = $workflow("Triage", {}, { payload: { repo: Schema.String } },
//	  function call(repo: string) { return $gen(function* () { return (yield* $run($try(FetchIssues(repo)))) })},
//	  () => [FetchIssues], (): ReadonlyArray<unknown> => [])

// durableCallKind returns "task" or "workflow" when call is the call a task or
// workflow declaration writes, $task<S>()(…) or $workflow(…), and "" otherwise.
func durableCallKind(call *ast.Node) string {
	if call == nil || !ast.IsCallExpression(call) {
		return ""
	}
	callee := call.Expression()
	if ast.IsCallExpression(callee) {
		callee = callee.Expression()
	}
	if !ast.IsIdentifier(callee) || callee.Flags&ast.NodeFlagsVibeLangIntrinsic == 0 {
		return ""
	}
	switch callee.Text() {
	case "$task":
		return "task"
	case "$workflow":
		return "workflow"
	}
	return ""
}

// durableDeclarationKind returns "task" or "workflow" when node is the
// constant a task or workflow declaration writes, $task<S>()(…) or
// $workflow(…), and "" otherwise.
func durableDeclarationKind(node *ast.Node) string {
	if node.Kind != ast.KindVariableStatement {
		return ""
	}
	declarations := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
	if len(declarations) != 1 {
		return ""
	}
	return durableCallKind(declarations[0].Initializer())
}

// isDurableCallFunction reports whether node is the FunctionExpression the
// parser creates for a task or workflow declaration's `effect call` method.
func isDurableCallFunction(node *ast.Node) bool {
	if node == nil || node.Kind != ast.KindFunctionExpression || node.Parent == nil {
		return false
	}
	call := node.Parent
	if durableCallKind(call) == "" {
		return false
	}
	args := call.Arguments()
	return len(args) >= 4 && args[3] == node
}

// isDurableHandoffCall reports whether node is a self-handoff call the parser
// rewrote from `W.to(…)` inside workflow W's body to `$handoff<[…]>("W", …)`.
func isDurableHandoffCall(node *ast.Node) bool {
	if node == nil || !ast.IsCallExpression(node) {
		return false
	}
	callee := node.Expression()
	return ast.IsIdentifier(callee) && callee.Flags&ast.NodeFlagsVibeLangIntrinsic != 0 && callee.Text() == "$handoff"
}

// durableDeclaration lowers a `task` or `workflow` declaration to its `$task`
// or `$workflow` constant while keeping the declaration name, `static readonly`
// option keys and values, `call` name, parameters, return type (for workflows),
// and body mapped in place.
func (p *projector) durableDeclaration(node *ast.Node, kind string) {
	declaration := node.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
	name := declaration.Name()
	call := declaration.Initializer()
	args := call.Arguments()
	if name == nil || len(args) < 3 {
		p.unprojected(node)
		return
	}

	// Find the declaration keyword ("task" or "workflow") from the intrinsic callee.
	intrinsic := call.Expression()
	var taskSignature *ast.Node
	if kind == "task" && ast.IsCallExpression(intrinsic) {
		if typeArgs := intrinsic.TypeArguments(); len(typeArgs) == 1 {
			taskSignature = typeArgs[0]
		}
		intrinsic = intrinsic.Expression()
	}
	wordStart := scanner.SkipTrivia(p.text, intrinsic.Pos())
	if wordStart+len(kind) > len(p.text) || p.text[wordStart:wordStart+len(kind)] != kind {
		p.unprojected(node)
		return
	}

	optionsObj := args[1]
	openBrace := scanner.SkipTrivia(p.text, optionsObj.Pos())
	closeBrace := node.End() - 1
	if openBrace >= len(p.text) || p.text[openBrace] != '{' || closeBrace <= openBrace || p.text[closeBrace] != '}' {
		// Unterminated or missing body; let TypeScript report the syntax error.
		return
	}

	// Replace keyword "task"/"workflow" with "const", leaving `name` verbatim.
	p.plan.replace(wordStart, wordStart+len(kind), "const")

	// Build head between `name.End()` and `openBrace+1`.
	var head strings.Builder
	head.WriteString(" = ")
	if kind == "task" {
		head.WriteString(helperRef("$task"))
		if taskSignature != nil {
			head.WriteString("<")
			head.WriteString(p.durableSignatureText(taskSignature))
			head.WriteString(">")
		}
		head.WriteString("()(")
	} else {
		head.WriteString(helperRef("$workflow"))
		head.WriteString("(")
	}
	head.WriteString(strconv.Quote(name.Text()))
	head.WriteString(", {")
	p.plan.replace(name.End(), openBrace+1, head.String())

	var options []*ast.Node
	if ast.IsObjectLiteralExpression(optionsObj) {
		options = optionsObj.AsObjectLiteralExpression().Properties.Nodes
	}
	schemasText := p.durableSchemasText(args[2], p.names.prelude("Schema"))

	// Bodyless declaration (e.g. bodiless task, or malformed empty declaration).
	if len(args) < 4 {
		cursor := openBrace + 1
		for i, opt := range options {
			optName := opt.Name()
			optInit := opt.Initializer()
			if optName == nil || optInit == nil {
				continue
			}
			sep := " "
			if i > 0 {
				sep = ", "
			}
			p.plan.replace(cursor, p.tokenStart(optName), sep)
			p.plan.replace(optName.End(), p.tokenStart(optInit), ": ")
			p.visit(optInit, env{})
			cursor = optInit.End()
		}
		closeOpts := "}, "
		if len(options) > 0 {
			closeOpts = " }, "
		}
		p.plan.replace(cursor, closeBrace+1, closeOpts+schemasText+")")
		return
	}

	// Declaration with `effect call(...) { ... }` body.
	fn := args[3]
	callName := fn.Name()
	body := fn.Body()
	if callName == nil || body == nil {
		p.unprojected(node)
		return
	}
	callStart := p.tokenStart(fn)
	callNameStart := p.tokenStart(callName)
	bodyOpen := p.tokenStart(body)
	bodyClose := body.End() - 1
	if bodyOpen >= len(p.text) || p.text[bodyOpen] != '{' || bodyClose <= bodyOpen || p.text[bodyClose] != '}' {
		return
	}

	var beforeOpts, afterOpts []*ast.Node
	for _, opt := range options {
		if opt.Name() == nil || opt.Initializer() == nil {
			continue
		}
		if p.tokenStart(opt) < callStart {
			beforeOpts = append(beforeOpts, opt)
		} else {
			afterOpts = append(afterOpts, opt)
		}
	}

	cursor := openBrace + 1
	for i, opt := range beforeOpts {
		optName := opt.Name()
		optInit := opt.Initializer()
		sep := " "
		if i > 0 {
			sep = ", "
		}
		p.plan.replace(cursor, p.tokenStart(optName), sep)
		p.plan.replace(optName.End(), p.tokenStart(optInit), ": ")
		p.visit(optInit, env{})
		cursor = optInit.End()
	}

	for j, opt := range afterOpts {
		optName := opt.Name()
		optInit := opt.Initializer()
		sep := " "
		if len(beforeOpts)+j > 0 {
			sep = ", "
		}
		p.plan.insert(cursor, sep)
		p.plan.move(cursor, p.text, p.tokenStart(optName), optName.End())
		p.plan.insert(cursor, ": ")
		p.durableMoveOptionExpr(cursor, optInit)
	}

	closeOpts := "}, "
	if len(beforeOpts)+len(afterOpts) > 0 {
		closeOpts = " }, "
	}
	p.plan.replace(cursor, callNameStart, closeOpts+schemasText+", function ")

	for _, tp := range fn.TypeParameters() {
		p.visit(tp, env{})
	}
	for _, param := range fn.Parameters() {
		p.visit(param, env{})
	}

	// Return annotation between `)` and `{`:
	// - For `task`, the written boundary moved to `$task<S>()`, so drop it
	//   from the implementation function so body service requirements `R` stay inferred.
	// - For `workflow`, keep and lower the return annotation with `(A | $Handoff)` and
	//   `any` for omitted `R`.
	if kind == "task" {
		if paramList := fn.ParameterList(); paramList != nil {
			afterParams := scanner.SkipTrivia(p.text, paramList.End())
			if afterParams < len(p.text) && p.text[afterParams] == ')' {
				afterParams++
			}
			if afterParams < bodyOpen {
				p.plan.replace(afterParams, bodyOpen, " ")
			}
		}
	} else if fn.Type() != nil {
		p.workflowReturnType(fn.Type())
	}

	// Lower `effect call`'s body as an Effect generator body.
	p.plan.mark(editEffectBody, partOpen, bodyOpen+1, bodyOpen+1, selfArg(body))
	p.visitList(body.Statements(), p.bodyEnv(fn, body))
	p.plan.mark(editEffectBody, partClose, bodyClose, bodyClose, "")

	// Close the declaration after `fn.End()` through `closeBrace+1`.
	var tail strings.Builder
	if kind == "workflow" && len(args) >= 6 {
		tail.WriteString(", () => [")
		tail.WriteString(strings.Join(durableReachedElements(args[4]), ", "))
		tail.WriteString("], (): ReadonlyArray<unknown> => [")
		tail.WriteString(strings.Join(durableReachedElements(args[5]), ", "))
		tail.WriteString("]")
	}
	tail.WriteString(")")
	p.plan.replace(fn.End(), closeBrace+1, tail.String())
}

// durableHandoff lowers a self-handoff call `W.to(args…)` inside workflow W's
// own body, which the parser rewrote to `$handoff<[paramTypes]>("W", args…)`.
func (p *projector) durableHandoff(call *ast.Node, e env) {
	callee := call.Expression()
	args := call.Arguments()
	if len(args) < 1 || !ast.IsStringLiteral(args[0]) {
		p.unprojected(call)
		return
	}
	calleeStart := p.tokenStart(callee)
	openParen := scanner.SkipTrivia(p.text, callee.End())
	if openParen >= len(p.text) || p.text[openParen] != '(' {
		p.unprojected(call)
		return
	}
	var head strings.Builder
	head.WriteString(helperRef("$handoff"))
	if typeArgs := call.TypeArguments(); len(typeArgs) == 1 && typeArgs[0].Kind == ast.KindTupleType {
		head.WriteString("<[")
		elems := typeArgs[0].AsTupleTypeNode().Elements.Nodes
		for i, elem := range elems {
			if i > 0 {
				head.WriteString(", ")
			}
			head.WriteString(p.durableTypeText(elem))
		}
		head.WriteString("]>")
	}
	head.WriteString("(")
	head.WriteString(strconv.Quote(args[0].Text()))
	if len(args) > 1 {
		head.WriteString(", ")
	}
	p.plan.replace(calleeStart, openParen+1, head.String())
	for _, arg := range args[1:] {
		p.callArgument(arg, e)
	}
}

// workflowReturnType lowers a workflow's `effect call` return annotation. The
// parser wrapped its success slot in `(A | $Handoff)` and replaced an omitted
// requirements slot with `any` so workflow calls do not force `WorkflowEngine`
// onto the body's signature.
func (p *projector) workflowReturnType(node *ast.Node) {
	slots := node.TypeArguments()
	if node.Kind != ast.KindTypeReference || len(slots) != 3 {
		p.visit(node, env{})
		return
	}
	success := slots[0]
	hasHandoff := false
	if unwrapped := unwrapWorkflowHandoff(success); unwrapped != nil {
		success = unwrapped
		hasHandoff = true
	}
	if isEffectType(node) {
		p.plan.insert(p.tokenStart(success), p.names.prelude("Effect")+".Effect<")
		if hasHandoff {
			p.plan.insert(p.tokenStart(success), "(")
		}
		p.visit(success, env{})
		if hasHandoff {
			p.plan.insert(success.End(), " | "+helperRef("$Handoff")+")")
		}
		previous := success
		for idx, slot := range slots[1:] {
			bang := scanner.SkipTrivia(p.text, previous.End())
			hasBang := bang < len(p.text) && p.text[bang] == '!'
			synthesized := slot.Flags&ast.NodeFlagsReparsed != 0
			defaultSlot := "never"
			if idx == 1 && slot.Kind == ast.KindAnyKeyword {
				defaultSlot = "any"
			}
			switch {
			case !synthesized && hasBang:
				p.plan.replace(bang, bang+1, ", ")
				if slot.Kind == ast.KindInferType {
					p.plan.replace(p.tokenStart(slot), slot.End(), helperRef("$Infer"))
				} else {
					p.visit(slot, env{})
				}
			case synthesized && hasBang && slot.Pos() == bang:
				p.plan.replace(bang, bang+1, ", "+defaultSlot)
			case synthesized:
				p.plan.insert(previous.End(), ", "+defaultSlot)
			default:
				p.unprojected(slot)
			}
			previous = slot
		}
		p.plan.insert(node.End(), ">")
		return
	}
	if hasHandoff {
		p.visit(node.AsTypeReferenceNode().TypeName, env{})
		p.plan.insert(p.tokenStart(success), "(")
		p.visit(success, env{})
		p.plan.insert(success.End(), " | "+helperRef("$Handoff")+")")
		p.visit(slots[1], env{})
		p.visit(slots[2], env{})
		return
	}
	p.visit(node, env{})
}

// unwrapWorkflowHandoff returns `A` when node is the parser's reparsed
// `(A | $Handoff)` wrapper on a workflow's success slot, or nil otherwise.
func unwrapWorkflowHandoff(node *ast.Node) *ast.Node {
	if node == nil || node.Kind != ast.KindParenthesizedType || node.Flags&ast.NodeFlagsReparsed == 0 {
		return nil
	}
	union := node.AsParenthesizedTypeNode().Type
	if union == nil || union.Kind != ast.KindUnionType {
		return nil
	}
	types := union.AsUnionTypeNode().Types.Nodes
	if len(types) != 2 {
		return nil
	}
	second := types[1]
	if second.Kind != ast.KindTypeReference {
		return nil
	}
	name := second.AsTypeReferenceNode().TypeName
	if !ast.IsIdentifier(name) || name.Flags&ast.NodeFlagsVibeLangIntrinsic == 0 || name.Text() != "$Handoff" {
		return nil
	}
	return types[0]
}

// durableSignatureText renders the boundary function type `<S>` of a `$task<S>()`
// call from the parser's reparsed FunctionTypeNode.
func (p *projector) durableSignatureText(signature *ast.Node) string {
	var out strings.Builder
	out.WriteString("(")
	for i, param := range signature.Parameters() {
		if i > 0 {
			out.WriteString(", ")
		}
		pd := param.AsParameterDeclaration()
		if pd.DotDotDotToken != nil {
			out.WriteString("...")
		}
		if pd.Name() != nil {
			start := p.tokenStart(pd.Name())
			if start >= 0 && pd.Name().End() >= start && pd.Name().End() <= len(p.text) {
				out.WriteString(p.text[start:pd.Name().End()])
			} else if ast.IsIdentifier(pd.Name()) {
				out.WriteString(pd.Name().Text())
			} else {
				out.WriteString("_")
			}
		} else {
			out.WriteString("_")
		}
		if pd.QuestionToken != nil || pd.Initializer != nil {
			out.WriteString("?")
		}
		if pd.Type != nil {
			out.WriteString(": ")
			out.WriteString(p.durableTypeText(pd.Type))
		}
	}
	out.WriteString(") => ")
	out.WriteString(p.durableTypeText(signature.Type()))
	return out.String()
}

// isDurableEffectTypeRef reports whether t is a 3-argument `Effect.Effect<A, E, R>`
// TypeReferenceNode (including deep-cloned reparsed nodes from `A!E`).
func isDurableEffectTypeRef(t *ast.Node) bool {
	if t == nil || t.Kind != ast.KindTypeReference {
		return false
	}
	ref := t.AsTypeReferenceNode()
	name := ref.TypeName
	return name.Kind == ast.KindQualifiedName &&
		name.AsQualifiedName().Right.Text() == "Effect" &&
		ast.IsIdentifier(name.AsQualifiedName().Left) &&
		name.AsQualifiedName().Left.Text() == "Effect" &&
		ref.TypeArguments != nil && len(ref.TypeArguments.Nodes) == 3
}

// durableTypeText prints a (possibly deep-cloned/reparsed) type node as valid
// TypeScript, expanding `A!E` shorthands, shadowed prelude types, `Effect.<mod>`
// qualified modules, and `mutable` property modifiers.
func (p *projector) durableTypeText(t *ast.Node) string {
	if t == nil {
		return "unknown"
	}
	switch t.Kind {
	case ast.KindNeverKeyword:
		return "never"
	case ast.KindVoidKeyword:
		return "void"
	case ast.KindAnyKeyword:
		return "any"
	case ast.KindUnknownKeyword:
		return "unknown"
	case ast.KindStringKeyword:
		return "string"
	case ast.KindNumberKeyword:
		return "number"
	case ast.KindBooleanKeyword:
		return "boolean"
	case ast.KindBigIntKeyword:
		return "bigint"
	case ast.KindSymbolKeyword:
		return "symbol"
	case ast.KindUndefinedKeyword:
		return "undefined"
	case ast.KindObjectKeyword:
		return "object"
	case ast.KindNullKeyword:
		return "null"
	case ast.KindInferType:
		return helperRef("$Infer")
	}
	if isDurableEffectTypeRef(t) {
		args := t.TypeArguments()
		return p.names.prelude("Effect") + ".Effect<" +
			p.durableTypeText(args[0]) + ", " +
			p.durableTypeText(args[1]) + ", " +
			p.durableTypeText(args[2]) + ">"
	}
	start := p.tokenStart(t)
	end := t.End()
	if start < 0 || end < start || end > len(p.text) {
		return "unknown"
	}
	type textRewrite struct {
		pos, end int
		text     string
	}
	var rewrites []textRewrite
	var visit func(*ast.Node) bool
	visit = func(n *ast.Node) bool {
		if n == nil {
			return false
		}
		if isDurableEffectTypeRef(n) {
			ns := p.tokenStart(n)
			if ns >= start && n.End() <= end {
				rewrites = append(rewrites, textRewrite{ns, n.End(), p.durableTypeText(n)})
			}
			return false
		}
		if n.Kind == ast.KindTypeReference && ast.IsIdentifier(n.AsTypeReferenceNode().TypeName) &&
			p.names.shadowsPreludeType(n.AsTypeReferenceNode().TypeName.Text()) {
			name := n.AsTypeReferenceNode().TypeName
			ns := p.tokenStart(name)
			if ns >= start && name.End() <= end {
				rewrites = append(rewrites, textRewrite{ns, name.End(), p.names.prelude(name.Text())})
			}
			for _, arg := range n.TypeArguments() {
				visit(arg)
			}
			return false
		}
		if n.Kind == ast.KindQualifiedName {
			q := n.AsQualifiedName()
			if ast.IsIdentifier(q.Left) && q.Left.Text() == "Effect" &&
				ast.IsIdentifier(q.Right) && effectQualifiedModules[q.Right.Text()] &&
				!p.names.declared["Effect"] && !p.names.topLevel["Effect"] {
				ns := p.tokenStart(n)
				if ns >= start && n.End() <= end {
					rewrites = append(rewrites, textRewrite{ns, n.End(), p.names.qualifiedModule(q.Right.Text())})
				}
				return false
			}
		}
		if n.Kind == ast.KindPropertySignature || n.Kind == ast.KindIndexSignature {
			ns := p.tokenStart(n)
			if ns >= start && ns < end && strings.HasPrefix(p.text[ns:], "mutable") {
				next := scanner.SkipTrivia(p.text, ns+len("mutable"))
				if next > ns+len("mutable") && (n.Name() == nil || next <= p.tokenStart(n.Name())) {
					rewrites = append(rewrites, textRewrite{ns, next, ""})
				}
			}
		}
		if n.Kind == ast.KindInferType {
			ns := p.tokenStart(n)
			if ns >= start && n.End() <= end {
				rewrites = append(rewrites, textRewrite{ns, n.End(), helperRef("$Infer")})
			}
			return false
		}
		n.ForEachChild(visit)
		return false
	}
	visit(t)
	if len(rewrites) == 0 {
		return p.text[start:end]
	}
	slices.SortStableFunc(rewrites, func(a, b textRewrite) int { return cmp.Compare(a.pos, b.pos) })
	var out strings.Builder
	cur := start
	for _, rw := range rewrites {
		if rw.pos < cur || rw.end < rw.pos || rw.end > end {
			continue
		}
		out.WriteString(p.text[cur:rw.pos])
		out.WriteString(rw.text)
		cur = rw.end
	}
	out.WriteString(p.text[cur:end])
	return out.String()
}

// durableSchemasText serializes the parser's derived boundary schemas object
// `{ payload: { ... }, success?: ..., error?: ... }` using the same schema
// rules as `schema.go`, preserving synthesized outer and parameter keys.
func (p *projector) durableSchemasText(schemasNode *ast.Node, schema string) string {
	if schemasNode == nil || !ast.IsObjectLiteralExpression(schemasNode) {
		return "{ payload: {} }"
	}
	props := schemasNode.AsObjectLiteralExpression().Properties.Nodes
	if len(props) == 0 {
		return "{}"
	}
	var out strings.Builder
	out.WriteString("{ ")
	for i, prop := range props {
		if i > 0 {
			out.WriteString(", ")
		}
		name := prop.Name().Text()
		out.WriteString(name)
		out.WriteString(": ")
		if name == "payload" && ast.IsObjectLiteralExpression(prop.Initializer()) {
			p.writeDurablePayloadSchemas(&out, prop.Initializer(), schema)
		} else {
			out.WriteString(p.schemaExpression(prop.Initializer(), schema))
		}
	}
	out.WriteString(" }")
	return out.String()
}

func (p *projector) writeDurablePayloadSchemas(out *strings.Builder, payload *ast.Node, schema string) {
	fields := payload.AsObjectLiteralExpression().Properties.Nodes
	if len(fields) == 0 {
		out.WriteString("{}")
		return
	}
	out.WriteString("{ ")
	for i, field := range fields {
		if i > 0 {
			out.WriteString(", ")
		}
		out.WriteString(field.Name().Text())
		out.WriteString(": ")
		out.WriteString(p.schemaExpression(field.Initializer(), schema))
	}
	out.WriteString(" }")
}

// durableReachedElements extracts the identifiers and namespace accesses from
// a workflow's `() => [...]` reached/others thunk built by finalizeDurableWorkflows.
func durableReachedElements(thunk *ast.Node) []string {
	if thunk == nil || !ast.IsArrowFunction(thunk) {
		return nil
	}
	arr := thunk.Body()
	if arr == nil || !ast.IsArrayLiteralExpression(arr) {
		return nil
	}
	elems := arr.AsArrayLiteralExpression().Elements.Nodes
	if len(elems) == 0 {
		return nil
	}
	out := make([]string, 0, len(elems))
	for _, elem := range elems {
		switch {
		case ast.IsIdentifier(elem):
			out = append(out, elem.Text())
		case ast.IsPropertyAccessExpression(elem) && ast.IsIdentifier(elem.Expression()) && ast.IsIdentifier(elem.Name()):
			out = append(out, elem.Expression().Text()+"."+elem.Name().Text())
		}
	}
	return out
}

// durableMoveOptionExpr moves an option initializer written after `effect call`
// into the options object before `function call`. Plain expressions move with
// verbatim span mapping; if the expression contains VibeLang syntax that cannot
// be lowered in place, report it rather than emit broken text.
func (p *projector) durableMoveOptionExpr(cursor int, expr *ast.Node) {
	start := p.tokenStart(expr)
	end := expr.End()
	needsLowering := false
	for _, kw := range p.keywords {
		if kw.at >= start && kw.at < end {
			needsLowering = true
			break
		}
	}
	if !needsLowering {
		var scan func(*ast.Node) bool
		scan = func(n *ast.Node) bool {
			if n == nil {
				return false
			}
			if n.Flags&(ast.NodeFlagsVibeLang|ast.NodeFlagsReparsed|ast.NodeFlagsVibeLangEffect|ast.NodeFlagsVibeLangTry) != 0 || isEffectType(n) {
				needsLowering = true
				return true
			}
			return n.ForEachChild(scan)
		}
		scan(expr)
	}
	if needsLowering {
		p.unprojected(expr)
	}
	p.plan.move(cursor, p.text, start, end)
}
