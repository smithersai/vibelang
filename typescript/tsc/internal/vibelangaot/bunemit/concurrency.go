package bunemit

import (
	"fmt"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// fiberToken is the cancellation tree, declared ahead of $EffectRT.
const fiberToken = `function $noCancel(_by: int32): void {}
function $noWake(): void {}
class $CancelToken {
  cancelled: int32 = 0; interruptorId: int32 = 0; onCancel: (by: int32) => void = $noCancel;
  readonly id: int32; readonly parent: $CancelToken | null; readonly children: $CancelToken[] = [];
  constructor(id: int32, parent: $CancelToken | null) { this.id = id; this.parent = parent; }
  // Monotonic 0 -> 1: cancels this token, then every descendant.
  cancel(by: int32): void {
    if (this.cancelled !== 0) return;
    this.cancelled = 1; this.interruptorId = by;
    this.onCancel(by);
    for (const c of this.children) c.cancel(by);
  }
  child(id: int32): $CancelToken { const t = new $CancelToken(id, this); this.children.push(t); return t; }
  // Unlinks a finished fiber's token from its parent.
  release(): void { const p = this.parent; if (p !== null) p.children.splice(p.children.indexOf(this), 1); }
}
const $ROOT_TOKEN = new $CancelToken(0, null);
`

// fiberMembers are the $EffectRT fields a fiber adds. wake ends its current suspension.
const fiberMembers = "  fiberId: int32 = 0;\n  token: $CancelToken = $ROOT_TOKEN;\n  wake: () => void = $noWake;\n"

// fiberRuntime is the single-thread structured-concurrency runtime. Each fiber
// owns a private $EffectRT, so interleaved fibers never share an error slot.
const fiberRuntime = `type $Run<A> = (rt: $EffectRT) => A | Promise<A>;
let $fiberSeq: int32 = 0;
// Waits for p, or returns early when rt is interrupted.
function $wait(rt: $EffectRT, p: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => { rt.wake = $noWake; resolve(); };
    rt.wake = done; p.then(done);
  });
}
function $sleep(rt: $EffectRT, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { rt.wake = $noWake; resolve(); }, ms);
    rt.wake = (): void => { clearTimeout(timer); rt.wake = $noWake; resolve(); };
  });
}
class $Fiber<A> {
  readonly id: int32; readonly rt: $EffectRT; readonly token: $CancelToken; readonly promise: Promise<void>;
  value: A | undefined = undefined; done: int32 = 0;
  // A null parent starts an independent root fiber (fork.detached, fork.scoped).
  constructor(parent: $CancelToken | null, run: $Run<A>) {
    const id = ($fiberSeq + 1) | 0, rt = new $EffectRT();
    const token = parent === null ? new $CancelToken(id, null) : parent.child(id);
    $fiberSeq = id; this.id = id; this.rt = rt; this.token = token;
    rt.fiberId = id; rt.token = token;
    token.onCancel = (by: int32): void => { if (this.done === 0) { rt.interrupt(by); if (rt.failed !== 0) rt.wake(); } };
    if (parent !== null && parent.cancelled !== 0) token.cancel(parent.interruptorId);
    this.promise = this.start(run);
  }
  // Runs the body one microtask later, closes its scopes, then cancels the children it supervises.
  async start(run: $Run<A>): Promise<void> {
    const rt = this.rt, token = this.token;
    await null;
    if (rt.failed === 0) { try { this.value = await run(rt); } catch (defect) { rt.die(defect); } }
    rt.scopes.closeTo(rt, 0);
    this.done = 1;
    for (const c of token.children) c.cancel(this.id);
    token.release();
  }
  // Copies this fiber's failure into rt, after any failure rt already holds.
  exitInto(rt: $EffectRT): A {
    if (this.done !== 0 && this.rt.failed !== 0) { const earlier = rt.saveError(); rt.restoreError(this.rt.saveError()); rt.mergeFailure(earlier); }
    return this.value as A;
  }
  async join(rt: $EffectRT): Promise<A> { await $wait(rt, this.promise); return this.exitInto(rt); }
}
// Returns the index of the first fiber whose settle matches stop (1 any, 2 a success,
// 3 a failure, 0 none), or -1. A match cancels the rest. All fibers finish cleanup first.
async function $fan<A>(rt: $EffectRT, fibers: $Fiber<A>[], stop: int32): Promise<int32> {
  let winner: int32 = -1;
  for (let i: int32 = 0; i < fibers.length; i = (i + 1) | 0) {
    const f = fibers[i]!;
    f.promise.then(() => {
      if (winner >= 0 || stop === 0 || (stop !== 1 && (stop === 2) !== (f.rt.failed === 0))) return;
      winner = i;
      for (const other of fibers) other.token.cancel(rt.fiberId);
    });
  }
  for (const f of fibers) await f.promise;
  return winner;
}
function $spawn<A>(rt: $EffectRT, runs: $Run<A>[]): $Fiber<A>[] { return runs.map((run) => new $Fiber<A>(rt.token, run)); }
async function $all<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A[]> {
  const fibers = $spawn(rt, runs), failed = await $fan(rt, fibers, 3);
  if (failed >= 0) fibers[failed]!.exitInto(rt);
  return fibers.map((f) => f.value as A);
}
async function $race<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A> {
  const fibers = $spawn(rt, runs), winner = await $fan(rt, fibers, 1);
  if (winner < 0) { rt.die(new Error("try.race needs at least one effect")); return undefined as never; }
  return fibers[winner]!.exitInto(rt);
}
// First success wins. When every branch fails, rt holds all failures in branch order.
async function $any<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A> {
  const fibers = $spawn(rt, runs), winner = await $fan(rt, fibers, 2);
  if (winner >= 0) return fibers[winner]!.value as A;
  for (const f of fibers) f.exitInto(rt);
  if (rt.failed === 0) rt.die(new Error("try.any needs at least one effect"));
  return undefined as never;
}
async function $allSettled<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<($ExitSuccess<A> | $ExitFailure)[]> {
  const fibers = $spawn(rt, runs);
  await $fan(rt, fibers, 0);
  return fibers.map((f) => f.rt.failed === 0 ? new $ExitSuccess(f.value as A) : new $ExitFailure(f.rt.error()));
}
// Runs body over items on child fibers, at most limit at once (0 = no bound). The first failure cancels the rest.
async function $forEach<A>(rt: $EffectRT, items: Iterable<A>, limit: number, body: (rt: $EffectRT, item: A) => void | Promise<void>): Promise<void> {
  const queue = Array.from(items), fibers: $Fiber<void>[] = [];
  let next = 0, active = 0, bad: $Fiber<void> | null = null;
  await new Promise<void>((resolve) => {
    const pump = (): void => {
      while (bad === null && next < queue.length && (limit <= 0 || active < limit)) {
        const item = queue[next++]!;
        const f = new $Fiber<void>(rt.token, (frt: $EffectRT) => body(frt, item));
        fibers.push(f); active++;
        f.promise.then(() => {
          active--;
          if (f.rt.failed !== 0 && bad === null) { bad = f; for (const other of fibers) other.token.cancel(rt.fiberId); }
          pump();
        });
      }
      if (active === 0) resolve();
    };
    pump();
  });
  if (bad !== null) (bad as $Fiber<void>).exitInto(rt);
}
`

// usesFibers reports whether any concurrency site runs outside the Worker pool.
func (e *bunEmitter) usesFibers() bool {
	found := false
	for _, fn := range e.prog.EffectFns {
		found = found || fn.Node.Body() != nil && hasNode(fn.Node.Body(), func(n *ast.Node) bool {
			return e.concForm(n, false) != "" && e.poolSite(n) == nil ||
				vibelangaot.IsIntrinsicCall(n, "$forConcurrent") && e.poolSite(n) == nil
		})
	}
	return found
}

// concForm classifies n as "fork", "scoped", "detached", "join" or a try.* kind.
// tried admits `sleep(ms)` and the `fiber.join()` spelling, valid only as a `try` operand.
func (e *bunEmitter) concForm(n *ast.Node, tried bool) string {
	switch {
	case n == nil || !ast.IsCallExpression(n):
		return ""
	case vibelangaot.IsNamedCall(n, "fork") && len(n.Arguments()) == 1 && n.Expression().Kind == ast.KindIdentifier:
		return "fork"
	case vibelangaot.IsIntrinsicCall(n, "$forkScoped"):
		return "scoped"
	case vibelangaot.IsIntrinsicCall(n, "$forkDetach"):
		return "detached"
	case vibelangaot.IsIntrinsicCall(n, "$join") && len(n.Arguments()) == 1:
		return "join"
	case tried && len(n.Arguments()) == 0 && ast.IsPropertyAccessExpression(n.Expression()) && n.Expression().Name().Text() == "join":
		return "join"
	case tried && vibelangaot.IsNamedCall(n, "sleep") && len(n.Arguments()) == 1:
		return "sleep"
	}
	return vibelangaot.TryOpKind(n)
}

// emitConc lowers one concurrency form in place and returns its value. With
// propagate, a failure of the form returns from the enclosing function.
func (e *bunEmitter) emitConc(file *ast.SourceFile, n *ast.Node, form string, propagate bool) (v string) {
	args := n.Arguments()
	switch form {
	case "fork", "detached":
		parent := map[string]string{"fork": "$rt.token", "detached": "null"}[form]
		return fmt.Sprintf("new $Fiber(%s, %s)", parent, e.thunk(file, args[0]))
	case "scoped":
		// The enclosing scope owns the fiber: closing it cancels the token.
		v = e.fresh("fiber")
		e.line(fmt.Sprintf("const %s = new $Fiber(null, %s);", v, e.thunk(file, args[0])))
		e.line(fmt.Sprintf("$rt.scopes.push(() => %s.token.cancel($rt.fiberId));", v))
		return v
	case "sleep":
		if v = "undefined"; !e.fibers {
			e.line(fmt.Sprintf("await $sleepMs(%s);", e.emitExpr(file, args[0])))
			return v
		}
		e.line(fmt.Sprintf("await $sleep($rt, %s);", e.emitExpr(file, args[0])))
	case "join":
		if v = e.fresh("v"); len(args) == 0 {
			args = []*ast.Node{n.Expression().Expression()}
		}
		e.line(fmt.Sprintf("const %s = await (%s).join($rt);", v, e.emitExpr(file, args[0])))
	default:
		if site := e.poolSite(n); site != nil {
			return e.emitPoolAll(file, site)
		}
		v = e.fresh("v")
		e.line(fmt.Sprintf("const %s = await $%s($rt, %s);", v, form, e.thunks(file, args[0])))
	}
	if propagate {
		e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
	}
	return v
}

// thunk lowers effect op to a `$Run` closure executing on the fiber's own $rt.
func (e *bunEmitter) thunk(file *ast.SourceFile, op *ast.Node) string {
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.masks = false, nil
		s.line(fmt.Sprintf("return %s;", s.emitRun(file, op, true)))
	})
	return fmt.Sprintf("async ($rt: $EffectRT) => {\n%s%s}", s.buf.String(), strings.Repeat("  ", e.indent))
}

// thunks lowers the operand of a try.* form to a `$Run[]` expression.
func (e *bunEmitter) thunks(file *ast.SourceFile, arg *ast.Node) string {
	arg = ast.SkipParentheses(arg)
	spread := func(n *ast.Node) bool { return n.Kind == ast.KindSpreadElement }
	if arg.Kind != ast.KindArrayLiteralExpression || hasNode(arg, spread) {
		return fmt.Sprintf("Array.from(%s, (eff) => ($rt: $EffectRT) => $force($rt, %s, eff))", e.emitExpr(file, arg), e.env)
	}
	var runs []string
	for _, el := range arg.AsArrayLiteralExpression().Elements.Nodes {
		runs = append(runs, e.thunk(file, el))
	}
	return "[" + strings.Join(runs, ", ") + "]"
}

// forConcurrentCall returns the `$forConcurrent(items, limit, body)` call the
// parser wraps in a labeled block for `for concurrent`, else nil.
func forConcurrentCall(st *ast.Node) (call *ast.Node) {
	if st.Kind == ast.KindLabeledStatement {
		hasNode(st, func(n *ast.Node) bool {
			if vibelangaot.IsIntrinsicCall(n, "$forConcurrent") && len(n.Arguments()) == 3 {
				call = n
			}
			return call != nil
		})
	}
	return call
}

// emitForConcurrent lowers `for concurrent(N)`: a Sendable CPU kernel body runs on the Worker
// pool, any other on single-thread fibers with at most N active (safe for captured mutable state).
func (e *bunEmitter) emitForConcurrent(file *ast.SourceFile, call *ast.Node) {
	args := call.Arguments()
	if site := e.poolSite(call); site != nil {
		e.emitPoolFor(file, site, call)
		return
	}
	limit, item := strings.Replace(e.emitExpr(file, args[1]), "void 0", "0", 1), e.text(file, args[2].Parameters()[0].Name())
	s := e.closure(func(s *bunEmitter) {
		s.gen, s.masks = false, nil
		s.emitStmts(file, args[2].Body())
	})
	e.line(fmt.Sprintf("await $forEach($rt, %s, %s, async ($rt: $EffectRT, %s) => {", e.emitExpr(file, args[0]), limit, item))
	e.buf.WriteString(s.buf.String())
	e.line("});")
	e.line(fmt.Sprintf("if ($rt.failed !== 0) return %s;", e.curZero))
}
