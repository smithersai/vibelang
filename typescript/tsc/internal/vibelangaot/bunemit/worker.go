package bunemit

import (
	"cmp"
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit/rtlib"
)

const (
	// poolMaxTasks is the task capacity of one Worker-pool batch.
	poolMaxTasks = 256
	// poolFaultChars is the longest fault message a Worker passes back through the shared buffer.
	poolFaultChars = 127
	// poolParkMillis is how long the owner waits for every Worker to park before it ends the pool.
	poolParkMillis = 30000
)

// poolSite is a `try.all` or `for concurrent` site the Worker pool executes.
type poolSite struct {
	kernel *vibelangaot.ParallelKernel
	calls  []*ast.Node // one kernel call per task, or the loop body's single call
	params []string    // kernel parameter types
	ret    string      // kernel result type
}

// workerPlan holds the accepted pool sites, the Worker file's kernel functions and the SAB slot strides.
type workerPlan struct {
	sites                map[*ast.Node]*poolSite
	fnNames              []string
	fnText               map[string]string
	structs              []string
	argStride, retStride int
}

func (e *bunEmitter) poolSite(n *ast.Node) *poolSite { return e.plan.sites[n] }

// planPool decides which Sendable kernels run on the Worker pool. The rest stay on fibers.
func (e *bunEmitter) planPool() {
	e.plan = &workerPlan{sites: map[*ast.Node]*poolSite{}, fnText: map[string]string{}, argStride: 8, retStride: 8}
	if e.opts.Threads == 1 {
		return
	}
	for _, k := range e.prog.ParallelKernels {
		site := &poolSite{kernel: k}
		if !e.kernelSig(site) || !e.kernelCalls(site) || !e.kernelFns(k.CalleeName) {
			continue
		}
		args := 0
		for _, ty := range site.params {
			args += e.wireSize(ty)
		}
		e.plan.argStride, e.plan.retStride = max(e.plan.argStride, args), max(e.plan.retStride, e.wireSize(site.ret))
		e.plan.sites[k.CallNode] = site
	}
}

// kernelSig records the kernel's parameter and result types, and reports whether all have a wire form.
func (e *bunEmitter) kernelSig(site *poolSite) bool {
	var params []vibelangaot.ParamDecl
	if ef := e.prog.EffectFnByName[site.kernel.CalleeName]; ef != nil {
		params, site.ret = ef.Params, ef.SuccessTy
	} else if pf := e.prog.PlainFnByName[site.kernel.CalleeName]; pf != nil {
		params, site.ret = pf.Params, pf.ReturnType
	}
	for _, pr := range params {
		ty := cmp.Or(pr.TypeText, "number")
		if pr.Rest || pr.Optional || e.wireSize(ty) == 0 {
			return false
		}
		site.params = append(site.params, ty)
	}
	return site.ret == "void" || e.wireSize(site.ret) != 0
}

// kernelCalls finds the site's kernel calls: every element of a `try.all [...]` literal, or the
// leading call of a `for concurrent` body that forKernel accepts.
func (e *bunEmitter) kernelCalls(site *poolSite) bool {
	call, name := site.kernel.CallNode, site.kernel.CalleeName
	isKernel := func(n *ast.Node) bool {
		return n != nil && ast.IsCallExpression(n) && vibelangaot.CalleeBaseName(n.Expression()) == name && len(n.Arguments()) == len(site.params)
	}
	if vibelangaot.TryOpKind(call) == "all" {
		arr := ast.SkipParentheses(call.Arguments()[0])
		if arr.Kind != ast.KindArrayLiteralExpression || len(arr.AsArrayLiteralExpression().Elements.Nodes) > poolMaxTasks {
			return false
		}
		for _, el := range arr.AsArrayLiteralExpression().Elements.Nodes {
			if el = ast.SkipParentheses(el); !isKernel(el) {
				return false
			}
			site.calls = append(site.calls, el)
		}
		return true
	}
	if k := forKernel(call); isKernel(k) {
		site.calls = []*ast.Node{k}
	}
	return site.calls != nil
}

// forKernel returns the kernel call of a `for concurrent` loop the Worker pool may run, else nil.
// The pool computes every kernel result of a batch before any body statement runs, so the loop
// must behave the same when its kernel calls move ahead of everything else:
//   - the limit is absent, so no limit expression runs and the loop is not sequential;
//   - the body's first statement after the item binding is `const r = try k(..)` or `try k(..)`,
//     so the call is unconditional and nothing runs before it;
//   - its arguments name only the loop item and literals: no call, and no outer variable an
//     earlier iteration could have changed;
//   - the rest of the body runs no effect and has no `return`, which would leave only one item.
func forKernel(call *ast.Node) *ast.Node {
	args := call.Arguments()
	if !vibelangaot.IsIntrinsicCall(call, "$forConcurrent") || len(args) != 3 || args[1].Kind != ast.KindVoidExpression {
		return nil
	}
	body := args[2].Body()
	if body == nil || body.Kind != ast.KindBlock || len(body.AsBlock().Statements.Nodes) < 2 {
		return nil
	}
	// The parser writes `(item) => { const x = item; { ...the loop body... } }`.
	stmts := body.AsBlock().Statements.Nodes
	item := map[string]bool{}
	hasNode(stmts[0], func(n *ast.Node) bool {
		if n.Kind == ast.KindVariableDeclaration || n.Kind == ast.KindBindingElement {
			hasNode(n.Name(), func(id *ast.Node) bool {
				item[id.Text()] = item[id.Text()] || id.Kind == ast.KindIdentifier
				return false
			})
		}
		return false
	})
	if stmts = stmts[1:]; len(stmts) == 1 && stmts[0].Kind == ast.KindBlock {
		stmts = stmts[0].AsBlock().Statements.Nodes
	}
	if len(stmts) == 0 {
		return nil
	}
	var first *ast.Node
	switch stmts[0].Kind {
	case ast.KindVariableStatement:
		decls := stmts[0].AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
		if first = decls[0].Initializer(); len(decls) != 1 {
			return nil
		}
	case ast.KindExpressionStatement:
		first = stmts[0].Expression()
	}
	k := vibelangaot.TryOperandOf(first)
	if k == nil || !ast.IsCallExpression(ast.SkipParentheses(k)) {
		return nil
	}
	k = ast.SkipParentheses(k)
	for _, arg := range k.Arguments() {
		if hasNode(arg, func(n *ast.Node) bool {
			outer := n.Kind == ast.KindIdentifier && !item[n.Text()] && !(ast.IsPropertyAccessExpression(n.Parent) && n.Parent.Name() == n)
			return outer || ast.IsCallExpression(n) || n.Kind == ast.KindNewExpression || n.Kind == ast.KindArrowFunction || n.Kind == ast.KindFunctionExpression
		}) {
			return nil
		}
	}
	for _, st := range stmts[1:] {
		if hasNode(st, func(n *ast.Node) bool { return n.Kind == ast.KindReturnStatement || runsEffect(n) }) {
			return nil
		}
	}
	return k
}

// kernelFns lowers the kernel and the effect functions it reaches for the Worker file. It
// rejects a kernel whose lowering needs the fiber context.
func (e *bunEmitter) kernelFns(name string) bool {
	text, order := map[string]string{}, []string{}
	var visit func(name string) bool
	visit = func(name string) bool {
		ef := e.prog.EffectFnByName[name]
		if _, seen := text[name]; ef == nil || seen || e.plan.fnText[name] != "" {
			return true
		}
		text[name] = ""
		for _, callee := range ef.Callees {
			if !visit(callee) {
				return false
			}
		}
		w := e.sub()
		w.indent = 0
		w.emitEffectFn(ef)
		text[name], order = w.buf.String(), append(order, name)
		return !strings.Contains(text[name], "$rt") && !strings.Contains(text[name], "$env") && !strings.Contains(text[name], "$ENV")
	}
	if !visit(name) {
		return false
	}
	for _, fn := range order {
		e.plan.fnText[fn], e.plan.fnNames = text[fn], append(e.plan.fnNames, fn)
	}
	return true
}

// wireStruct returns one layout per variant of ty, or nil unless ty is a `data` or `schema` of numeric and boolean fields.
func (e *bunEmitter) wireStruct(ty string) []vibelangaot.WireLayout {
	var out []vibelangaot.WireLayout
	add := func(class string, tag int, fields []vibelangaot.FieldDecl) bool {
		layout := vibelangaot.ComputeWireLayout(class, tag, fields)
		for i, f := range fields {
			if f.TypeText != "number" && f.TypeText != "float64" && rtlib.WireNames[layout.Fields[i].Type] != f.TypeText {
				return false
			}
		}
		out = append(out, layout)
		return true
	}
	if s := e.prog.SchemaByName[ty]; s != nil && s.AliasText == "" {
		add("", 0, s.Fields)
	} else if d := e.prog.DataByName[ty]; d != nil {
		for _, v := range d.Variants {
			if !add(d.Name+"_"+v.Name, v.TagID, v.Fields) {
				return nil
			}
		}
	}
	return out
}

// wireSize returns the SAB slot bytes of a ty value, or 0 when the pool cannot carry it.
// The first use of a struct emits its codec.
func (e *bunEmitter) wireSize(ty string) int {
	switch ty {
	case "number", "int32", "float64", "boolean":
		return 8
	}
	size, variants := 0, e.wireStruct(ty)
	for _, l := range variants {
		size = max(size, (l.ByteSize+7)&^7)
	}
	if size != 0 && !strings.Contains(strings.Join(e.plan.structs, "\n"), "function $enc_"+ty+"(") {
		e.plan.structs = append(e.plan.structs, rtlib.StructCodec(ty, variants))
	}
	return size
}

// poolPut writes the arguments of kernel call c into the task slot at.
func (e *bunEmitter) poolPut(file *ast.SourceFile, site *poolSite, c *ast.Node, at string) {
	off := 0
	for j, arg := range c.Arguments() {
		_, put := rtlib.WireIO(site.params[j], fmt.Sprintf("%s + %d", at, off), e.emitExpr(file, arg))
		e.line(put + ";")
		off += e.wireSize(site.params[j])
	}
}

// poolRun publishes a batch and returns from the function on a Worker defect.
func (e *bunEmitter) poolRun(site *poolSite, count string) {
	e.line(fmt.Sprintf("$POOL.runBatch($rt, %d, %s);", site.kernel.ID, count))
	e.failCheck()
}

// emitPoolAll lowers `try.all [k(a), k(b), ...]` to one Worker-pool batch.
func (e *bunEmitter) emitPoolAll(file *ast.SourceFile, site *poolSite) string {
	results := make([]string, len(site.calls))
	for i, c := range site.calls {
		e.poolPut(file, site, c, fmt.Sprint(vibelangaot.SABHeaderBytes+i*e.plan.argStride))
		results[i], _ = rtlib.WireIO(site.ret, fmt.Sprintf("$RETS + %d", i*e.plan.retStride), "")
	}
	e.poolRun(site, fmt.Sprint(len(site.calls)))
	v := e.fresh("par")
	e.line(fmt.Sprintf("const %s = [%s];", v, strings.Join(results, ", ")))
	return v
}

// emitPoolFor lowers a Sendable `for concurrent` body. Each batch marshals the kernel arguments of up to
// $POOL_MAX_TASKS items, runs them on the pool, then runs the body in item order with the call replaced by its result.
func (e *bunEmitter) emitPoolFor(file *ast.SourceFile, site *poolSite, call *ast.Node) {
	items, base, n, i := e.fresh("items"), e.fresh("base"), e.fresh("n"), e.fresh("i")
	body := call.Arguments()[2]
	item := fmt.Sprintf("const %s = %s[%s + %s]!;", e.text(file, body.Parameters()[0].Name()), items, base, i)
	loop := fmt.Sprintf("for (let %s = 0; %s < %s; %s++) {", i, i, n, i)
	e.line(fmt.Sprintf("const %s = Array.from(%s);", items, e.emitExpr(file, call.Arguments()[0])))
	e.line(fmt.Sprintf("for (let %s = 0; %s < %s.length; %s += $POOL_MAX_TASKS) {", base, base, items, base))
	e.indent++
	e.line(fmt.Sprintf("const %s = Math.min($POOL_MAX_TASKS, %s.length - %s) | 0;", n, items, base))
	e.line(loop)
	e.indent++
	e.line(item)
	e.emitEffectStmt(file, body.Body().AsBlock().Statements.Nodes[0])
	e.poolPut(file, site, site.calls[0], fmt.Sprintf("$SAB_HEADER + %s * $ARG_STRIDE", i))
	e.indent--
	e.line("}")
	e.poolRun(site, n)
	e.line(loop)
	e.indent++
	e.line(item)
	e.subst[site.calls[0]], _ = rtlib.WireIO(site.ret, fmt.Sprintf("$RETS + %s * $RET_STRIDE", i), "")
	e.emitStmts(file, body.Body())
	delete(e.subst, site.calls[0])
	e.indent--
	e.line("}")
	e.indent--
	e.line("}")
}

// poolShared returns the declarations both threads compile: the frozen SAB header words, the slot
// strides, the fault-message region after the result slots, and the fault helpers.
func (e *bunEmitter) poolShared() string {
	return fmt.Sprintf("const $SAB_GEN = %d, $SAB_NEXT = %d, $SAB_TOTAL = %d, $SAB_CANCEL = %d, $SAB_DONE = %d, $SAB_KERNEL = %d, $SAB_READY = %d, $SAB_ERR_FLAG = %d, $SAB_ERR_TAG = %d, $SAB_PAYLOAD = %d, $SAB_HEADER = %d;\n",
		vibelangaot.SABWordGeneration, vibelangaot.SABWordNextTask, vibelangaot.SABWordTotalTasks, vibelangaot.SABWordCancelFlag, vibelangaot.SABWordCompletedTasks,
		vibelangaot.SABWordKernelID, vibelangaot.SABWordReadyWorkers, vibelangaot.SABWordErrorFlag, vibelangaot.SABWordErrorTag, vibelangaot.SABWordPayloadBytes, vibelangaot.SABHeaderBytes) +
		fmt.Sprintf("const $POOL_MAX_TASKS = %d, $ARG_STRIDE = %d, $RET_STRIDE = %d, $RETS = $SAB_HEADER + $POOL_MAX_TASKS * $ARG_STRIDE;\n", poolMaxTasks, e.plan.argStride, e.plan.retStride) +
		fmt.Sprintf("const $ERR_MSG = $RETS + $POOL_MAX_TASKS * $RET_STRIDE, $ERR_MSG_CHARS = %d, $POOL_PARK_MS = %d;\n", poolFaultChars, poolParkMillis) + rtlib.PoolFault
}

// emitThreadPool writes the pool declarations into the main module.
func (e *bunEmitter) emitThreadPool() {
	e.buf.WriteString(e.poolShared() + strings.Join(e.plan.structs, ""))
	e.line(fmt.Sprintf("const $POOL_THREADS: int32 = %d;", cmp.Or(max(e.opts.Threads, 0), 8)))
	e.buf.WriteString(strings.Replace(rtlib.PoolClass, "$WORKER", e.workerBaseName, 1))
	e.line("")
}

// literalConst reports whether stmt is `const NAME = <literal>`, a module constant a kernel may
// read, which the Worker module therefore declares too.
func literalConst(stmt *ast.Node) bool {
	if stmt.Kind != ast.KindVariableStatement {
		return false
	}
	dl := stmt.AsVariableStatement().DeclarationList.AsVariableDeclarationList()
	for _, d := range dl.Declarations.Nodes {
		init := d.Initializer()
		if init != nil && init.Kind == ast.KindPrefixUnaryExpression {
			init = init.AsPrefixUnaryExpression().Operand
		}
		if d.Name().Kind != ast.KindIdentifier || init == nil || !isLiteral(init) {
			return false
		}
	}
	return dl.Flags&ast.NodeFlagsConst != 0
}

// workerHelpers returns the names of the pure plain functions that the Worker
// kernels call, directly or through other helpers. Only these are copied into
// the Worker module: another helper may read state of the main module.
func (e *bunEmitter) workerHelpers() map[string]bool {
	used := map[string]bool{}
	var visit func(n *ast.Node) bool
	visit = func(n *ast.Node) bool {
		if n.Kind == ast.KindIdentifier {
			if pf := e.prog.PlainFnByName[n.Text()]; pf != nil && pf.PureCPU && !used[pf.Name] {
				used[pf.Name] = true
				pf.Node.ForEachChild(visit)
			}
		}
		n.ForEachChild(visit)
		return false
	}
	for _, name := range e.plan.fnNames {
		if ef := e.prog.EffectFnByName[name]; ef != nil && ef.Node != nil {
			ef.Node.ForEachChild(visit)
		}
	}
	for _, k := range e.prog.ParallelKernels {
		if pf := e.prog.PlainFnByName[k.CalleeName]; pf != nil && pf.PureCPU && !used[pf.Name] {
			used[pf.Name] = true
			pf.Node.ForEachChild(visit)
		}
	}
	return used
}

// emitBunWorker generates the Worker module: module constants, pure helpers, kernel functions and the dispatch loop.
func (e *bunEmitter) emitBunWorker() string {
	w := e.sub()
	w.indent = 0
	w.line("// Generated by vibelang aot (--target=bun): Multi-Core Effect Worker Pool.\nimport type { int32 } from \"bun\";")
	w.line("let $i32: Int32Array = new Int32Array(0), $f64: Float64Array = new Float64Array(0);")
	w.buf.WriteString(e.poolShared() + rtlib.Match)
	w.buf.WriteString(rtlib.DataAndSchemas(e.prog))
	w.buf.WriteString(strings.Join(e.plan.structs, ""))
	for _, stmt := range e.prog.TopLevelStmts {
		if literalConst(stmt) {
			w.line(e.text(ast.GetSourceFileOfNode(stmt), stmt))
		}
	}
	helpers := e.workerHelpers()
	for _, pf := range e.prog.PlainFns {
		if helpers[pf.Name] {
			w.line(e.text(ast.GetSourceFileOfNode(pf.Node), pf.Node))
		}
	}
	for _, name := range e.plan.fnNames {
		w.buf.WriteString(e.plan.fnText[name])
	}
	w.line("function $dispatch(kernelId: int32, a: number, r: number): void {")
	for _, k := range e.prog.ParallelKernels {
		site := e.plan.sites[k.CallNode]
		if site == nil {
			continue
		}
		args, off := make([]string, len(site.params)), 0
		for j, ty := range site.params {
			args[j], _ = rtlib.WireIO(ty, fmt.Sprintf("a + %d", off), "")
			off += e.wireSize(ty)
		}
		_, put := rtlib.WireIO(site.ret, "r", fmt.Sprintf("%s(%s)", k.CalleeName, strings.Join(args, ", ")))
		w.line(fmt.Sprintf("  if (kernelId === %d) { %s; return; }", k.ID, put))
	}
	w.line("}")
	return w.buf.String() + rtlib.WorkerLoop
}
