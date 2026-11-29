package bunemit

import (
	"cmp"
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// poolMaxTasks is the task capacity of one Worker-pool batch.
const poolMaxTasks = 256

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

var wireNames = map[vibelangaot.WireFieldType]string{vibelangaot.WireInt32: "int32", vibelangaot.WireBool: "boolean", vibelangaot.WireFloat64: "number"}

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
// one call in a `for concurrent` body whose arguments depend only on the loop item.
func (e *bunEmitter) kernelCalls(site *poolSite) bool {
	call, name := site.kernel.CallNode, site.kernel.CalleeName
	isKernel := func(n *ast.Node) bool {
		return ast.IsCallExpression(n) && vibelangaot.CalleeBaseName(n.Expression()) == name && len(n.Arguments()) == len(site.params)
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
	body := call.Arguments()[len(call.Arguments())-1].Body()
	if !vibelangaot.IsIntrinsicCall(call, "$forConcurrent") || body == nil || body.Kind != ast.KindBlock || len(body.AsBlock().Statements.Nodes) < 2 {
		return false
	}
	// Names bound after the item binding are unknown when arguments are marshaled.
	late := map[string]bool{}
	for _, st := range body.AsBlock().Statements.Nodes[1:] {
		hasNode(st, func(n *ast.Node) bool {
			if n.Kind == ast.KindVariableDeclaration || n.Kind == ast.KindParameter || n.Kind == ast.KindBindingElement {
				hasNode(n.Name(), func(id *ast.Node) bool {
					if id.Kind == ast.KindIdentifier {
						late[id.Text()] = true
					}
					return false
				})
			}
			if site.calls == nil && isKernel(n) {
				site.calls = []*ast.Node{n}
			}
			return false
		})
	}
	return site.calls != nil && !hasNode(site.calls[0], func(n *ast.Node) bool { return n.Kind == ast.KindIdentifier && late[n.Text()] })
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
			if f.TypeText != "number" && f.TypeText != "float64" && wireNames[layout.Fields[i].Type] != f.TypeText {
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
		e.plan.structs = append(e.plan.structs, structCodec(ty, variants))
	}
	return size
}

// wireIO returns the expressions that read a ty value at SAB byte offset at and write v there.
// The $f64 and $i32 views are fully typed by `bun compile`; DataView calls are looked up by name.
func wireIO(ty, at, v string) (get, put string) {
	f64, i32 := fmt.Sprintf("$f64[(%s) >> 3]", at), fmt.Sprintf("$i32[(%s) >> 2]", at)
	switch ty {
	case "void":
		return "undefined", v
	case "boolean":
		return i32 + "! !== 0", fmt.Sprintf("%s = %s ? 1 : 0", i32, v)
	case "int32":
		return i32 + "!", fmt.Sprintf("%s = %s", i32, v)
	case "number", "float64":
		return f64 + "!", fmt.Sprintf("%s = %s", f64, v)
	}
	return fmt.Sprintf("$dec_%s(%s)", ty, at), fmt.Sprintf("$enc_%s(%s, %s)", ty, at, v)
}

// structCodec writes the $enc/$dec pair of struct type ty, which moves it by field offset with no serialization.
func structCodec(ty string, variants []vibelangaot.WireLayout) string {
	enc, dec := "", ""
	for i, l := range variants {
		var puts, gets []string
		for _, f := range l.Fields {
			get, put := wireIO(wireNames[f.Type], fmt.Sprintf("at + %d", f.Offset), "v."+f.Name)
			puts, gets = append(puts, put+";"), append(gets, f.Name+": "+get)
		}
		value := "{ " + strings.Join(gets, ", ") + " }"
		if l.TypeName == "" {
			enc += fmt.Sprintf("  %s\n", strings.Join(puts, " "))
		} else {
			enc += fmt.Sprintf("  if (v instanceof %s) { $i32[at >> 2] = %d; %s return; }\n", l.TypeName, l.TagID, strings.Join(puts, " "))
			if value = fmt.Sprintf("new %s(%s)", l.TypeName, value); len(gets) == 0 {
				value = fmt.Sprintf("new %s()", l.TypeName)
			}
		}
		if i < len(variants)-1 {
			dec += fmt.Sprintf("  if ($i32[at >> 2] === %d) return %s;\n", l.TagID, value)
		} else {
			dec += fmt.Sprintf("  return %s;\n", value)
		}
	}
	return fmt.Sprintf("function $enc_%s(at: number, v: %s): void {\n%s}\nfunction $dec_%s(at: number): %s {\n%s}\n", ty, ty, enc, ty, ty, dec)
}

// poolPut writes the arguments of kernel call c into the task slot at.
func (e *bunEmitter) poolPut(file *ast.SourceFile, site *poolSite, c *ast.Node, at string) {
	off := 0
	for j, arg := range c.Arguments() {
		_, put := wireIO(site.params[j], fmt.Sprintf("%s + %d", at, off), e.emitExpr(file, arg))
		e.line(put + ";")
		off += e.wireSize(site.params[j])
	}
}

// poolRun publishes a batch and returns from the function on a Worker defect.
func (e *bunEmitter) poolRun(site *poolSite, count string) {
	e.line(fmt.Sprintf("$POOL.runBatch($rt, %d, %s);\n%sif ($rt.failed !== 0) return %s;", site.kernel.ID, count, strings.Repeat("  ", e.indent), e.curZero))
}

// emitPoolAll lowers `try.all [k(a), k(b), ...]` to one Worker-pool batch.
func (e *bunEmitter) emitPoolAll(file *ast.SourceFile, site *poolSite) string {
	results := make([]string, len(site.calls))
	for i, c := range site.calls {
		e.poolPut(file, site, c, fmt.Sprint(vibelangaot.SABHeaderBytes+i*e.plan.argStride))
		results[i], _ = wireIO(site.ret, fmt.Sprintf("$RETS + %d", i*e.plan.retStride), "")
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
	e.subst[site.calls[0]], _ = wireIO(site.ret, fmt.Sprintf("$RETS + %s * $RET_STRIDE", i), "")
	e.emitStmts(file, body.Body())
	delete(e.subst, site.calls[0])
	e.indent--
	e.line("}")
	e.indent--
	e.line("}")
}

// poolShared returns the declarations both threads compile: the frozen SAB header words and the slot strides.
func (e *bunEmitter) poolShared() string {
	return fmt.Sprintf("const $SAB_GEN = %d, $SAB_NEXT = %d, $SAB_TOTAL = %d, $SAB_CANCEL = %d, $SAB_DONE = %d, $SAB_KERNEL = %d, $SAB_READY = %d, $SAB_ERR_FLAG = %d, $SAB_ERR_TAG = %d, $SAB_PAYLOAD = %d, $SAB_HEADER = %d;\n",
		vibelangaot.SABWordGeneration, vibelangaot.SABWordNextTask, vibelangaot.SABWordTotalTasks, vibelangaot.SABWordCancelFlag, vibelangaot.SABWordCompletedTasks,
		vibelangaot.SABWordKernelID, vibelangaot.SABWordReadyWorkers, vibelangaot.SABWordErrorFlag, vibelangaot.SABWordErrorTag, vibelangaot.SABWordPayloadBytes, vibelangaot.SABHeaderBytes) +
		fmt.Sprintf("const $POOL_MAX_TASKS = %d, $ARG_STRIDE = %d, $RET_STRIDE = %d, $RETS = $SAB_HEADER + $POOL_MAX_TASKS * $ARG_STRIDE;\n", poolMaxTasks, e.plan.argStride, e.plan.retStride)
}

// poolClass is the main-thread half. runBatch publishes the task count last, so a claiming Worker reads a complete header.
const poolClass = `class $ThreadPool {
  readonly sab: SharedArrayBuffer = new SharedArrayBuffer($SAB_HEADER + $POOL_MAX_TASKS * ($ARG_STRIDE + $RET_STRIDE));
  readonly ctrl: Int32Array = new Int32Array(this.sab);
  workers: Worker[] = [];
  ensureStarted(): void {
    if (this.workers.length !== 0) return;
    const c = this.ctrl;
    Atomics.store(c, $SAB_GEN, 0); Atomics.store(c, $SAB_NEXT, 0); Atomics.store(c, $SAB_READY, 0);
    Atomics.store(c, $SAB_PAYLOAD, $ARG_STRIDE);
    const url = new URL("./$WORKER", import.meta.url).href;
    for (let i: int32 = 0; i < $POOL_THREADS; i = (i + 1) | 0) { const w = new Worker(url); w.postMessage(this.sab); this.workers.push(w); }
    while (Atomics.load(c, $SAB_READY) < $POOL_THREADS) Atomics.wait(c, $SAB_READY, Atomics.load(c, $SAB_READY), 10);
  }
  // Blocks until count tasks of one kernel settle. A Worker defect cancels the batch (Theorem 3B) and becomes rt's defect.
  runBatch(rt: $EffectRT, kernelId: int32, count: int32): void {
    this.ensureStarted();
    const c = this.ctrl;
    Atomics.store(c, $SAB_TOTAL, count); Atomics.store(c, $SAB_KERNEL, kernelId); Atomics.store(c, $SAB_DONE, 0);
    Atomics.store(c, $SAB_CANCEL, 0); Atomics.store(c, $SAB_ERR_FLAG, 0); Atomics.store(c, $SAB_ERR_TAG, 0);
    Atomics.store(c, $SAB_NEXT, count);
    Atomics.store(c, $SAB_GEN, (Atomics.load(c, $SAB_GEN) + 1) & 0x3fffffff);
    Atomics.notify(c, $SAB_GEN);
    for (let done = 0; done < count; done = Atomics.load(c, $SAB_DONE)) Atomics.wait(c, $SAB_DONE, done, 10);
    if (Atomics.load(c, $SAB_ERR_FLAG) !== 0) rt.die(new Error("Worker kernel defect"));
  }
  shutdown(): void {
    if (this.workers.length === 0) return;
    Atomics.store(this.ctrl, $SAB_GEN, -1); Atomics.notify(this.ctrl, $SAB_GEN);
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}
const $POOL = new $ThreadPool();
const $i32 = $POOL.ctrl, $f64 = new Float64Array($POOL.sab);
`

// emitThreadPool writes the pool declarations into the main module.
func (e *bunEmitter) emitThreadPool() {
	e.buf.WriteString(e.poolShared() + strings.Join(e.plan.structs, ""))
	e.line(fmt.Sprintf("const $POOL_THREADS: int32 = %d;", cmp.Or(max(e.opts.Threads, 0), 8)))
	e.buf.WriteString(strings.Replace(poolClass, "$WORKER", e.workerBaseName, 1))
	e.line("")
}

// workerLoop claims tasks by decrementing the shared cursor, and skips the rest of a batch once cancelled.
const workerLoop = `function $serve(sab: SharedArrayBuffer): void {
  const ctrl = new Int32Array(sab);
  $i32 = ctrl; $f64 = new Float64Array(sab);
  const stride = Atomics.load(ctrl, $SAB_PAYLOAD);
  let seen = 0;
  Atomics.add(ctrl, $SAB_READY, 1); Atomics.notify(ctrl, $SAB_READY);
  while (true) {
    Atomics.wait(ctrl, $SAB_GEN, seen);
    seen = Atomics.load(ctrl, $SAB_GEN);
    if (seen < 0) break;
    while (true) {
      const left = Atomics.sub(ctrl, $SAB_NEXT, 1);
      if (left <= 0) break;
      const total = Atomics.load(ctrl, $SAB_TOTAL), idx = total - left;
      if (Atomics.load(ctrl, $SAB_CANCEL) === 0) {
        try { $dispatch(Atomics.load(ctrl, $SAB_KERNEL) | 0, $SAB_HEADER + idx * stride, $RETS + idx * $RET_STRIDE); } catch (_defect) {
          if (Atomics.compareExchange(ctrl, $SAB_ERR_FLAG, 0, 1) === 0) Atomics.store(ctrl, $SAB_ERR_TAG, -1);
          Atomics.store(ctrl, $SAB_CANCEL, 1);
        }
      }
      if (Atomics.add(ctrl, $SAB_DONE, 1) + 1 === total) Atomics.notify(ctrl, $SAB_DONE);
    }
  }
}
onmessage = (ev: MessageEvent<SharedArrayBuffer>) => $serve(ev.data);
`

// emitBunWorker generates the Worker module: pure helpers, kernel functions and the dispatch loop.
func (e *bunEmitter) emitBunWorker() string {
	w := e.sub()
	w.indent = 0
	w.line("// Generated by vibelang aot (--target=bun): Multi-Core Effect Worker Pool.\nimport type { int32 } from \"bun\";")
	w.line("let $i32: Int32Array = new Int32Array(0), $f64: Float64Array = new Float64Array(0);")
	w.buf.WriteString(e.poolShared())
	w.emitDataAndSchemas()
	w.buf.WriteString(strings.Join(e.plan.structs, ""))
	for _, pf := range e.prog.PlainFns {
		if pf.PureCPU {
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
			args[j], _ = wireIO(ty, fmt.Sprintf("a + %d", off), "")
			off += e.wireSize(ty)
		}
		_, put := wireIO(site.ret, "r", fmt.Sprintf("%s(%s)", k.CalleeName, strings.Join(args, ", ")))
		w.line(fmt.Sprintf("  if (kernelId === %d) { %s; return; }", k.ID, put))
	}
	w.line("}")
	return w.buf.String() + workerLoop
}
