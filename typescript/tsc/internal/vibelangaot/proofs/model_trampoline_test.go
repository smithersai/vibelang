package proofs

import (
	"fmt"
	"testing"
)

// Theorem 4 model, in two forms: a small-step machine explored exhaustively
// against a direct-recursion reference, and a real trampolined evaluator run
// against real unbounded recursion at the production limit of 256.

type trampBug int

const (
	trampBugNone trampBug = iota
	trampBugNoBounce
	trampBugBounceDropsFrame
)

// absState is the observable computation: what unbounded recursion tracks.
type absState struct {
	phase     int // 0 descending, 1 returning, 2 done
	depth     int // logical recursion depth N reached so far
	remaining int // frames still to return through
	val       int
	failed    bool
	tag       int
}

// directStep is one step of unbounded direct recursion. The program is
// nondeterministic: the label says what the SyncFail body does next.
func directStep(a absState, label string) absState {
	switch label {
	case "call":
		a.depth++
	case "base":
		a.phase, a.remaining, a.val = 1, a.depth, 7
	case "return-ok":
		a.val = a.val*3 + a.remaining
		a.remaining--
	case "return-fail":
		a.failed, a.tag = true, a.remaining
		a.remaining--
	case "propagate":
		a.remaining--
	case "finish":
		a.phase = 2
	}
	return a
}

type trampState struct {
	abs        absState // the trampolined machine's own computation state
	ref        absState // direct recursion, advanced in lockstep
	d          int      // rt.syncDepth
	k          int      // live native frames
	peak       int      // deepest native frame ever entered
	heap       int      // continuations parked on the heap
	bounces    int
	lastBounce bool
}

func trampolineModel(limit int, bug trampBug) model[trampState] {
	var inits []trampState
	for n := 0; n < 240; n++ {
		s := trampState{}
		for made := 0; made < n; {
			tr := trampNext(limit, bug, s)[0] // "bounce" or "call"
			if tr.label == "call" {
				made++
			}
			s = tr.next
		}
		inits = append(inits, s)
		if s.d < limit || bug == trampBugNoBounce {
			for _, tr := range trampNext(limit, bug, s) {
				if tr.label != "base" {
					continue
				}
				inits = append(inits, tr.next)
				for _, ret := range trampNext(limit, bug, tr.next) {
					inits = append(inits, ret.next) // one frame returned: ok, failed, or finished
				}
			}
		}
	}
	return model[trampState]{
		name:  fmt.Sprintf("theorem4/trampoline/limit=%d/bug=%d", limit, bug),
		inits: inits,
		next:  func(s trampState) []transition[trampState] { return trampNext(limit, bug, s) },
		key:   func(s trampState) string { return fmt.Sprintf("%v", s) },
		step:  trampStepCheck,
		invariant: func(s trampState) error {
			return trampInvariant(limit, s)
		},
	}
}

func trampNext(limit int, bug trampBug, s trampState) []transition[trampState] {
	var out []transition[trampState]
	apply := func(label string, n trampState) {
		n.abs, n.ref = directStep(s.abs, label), directStep(s.ref, label)
		n.lastBounce = false
		out = append(out, transition[trampState]{label, n})
	}
	switch s.abs.phase {
	case 0:
		if s.d == limit && bug != trampBugNoBounce {
			return []transition[trampState]{{"bounce", trampBounce(bug, s)}}
		}
		n := s
		n.d, n.k, n.peak = s.d+1, s.k+1, max(s.peak, s.k+1)
		apply("call", n)
		n = s
		n.peak = max(s.peak, s.k+1)
		apply("base", n)
	case 1:
		n := s
		if s.d > 0 {
			n.d, n.k = s.d-1, s.k-1 // return into a native caller frame
		} else {
			n.heap, n.peak = max(s.heap-1, 0), max(s.peak, 1) // trampoline resumes a parked frame
		}
		switch {
		case s.abs.remaining == 0:
			apply("finish", s)
		case s.abs.failed:
			apply("propagate", n)
		default:
			apply("return-ok", n)
			apply("return-fail", n)
		}
	}
	return out
}

// trampBounce suspends the frame entered at the depth limit: the native stack
// unwinds onto the heap and syncDepth resets. The computation is untouched.
func trampBounce(bug trampBug, s trampState) trampState {
	n := s
	n.peak = max(s.peak, s.k+1)
	n.heap = s.heap + s.d + 1
	n.d, n.k = 0, 0
	n.bounces++
	n.lastBounce = true
	if bug == trampBugBounceDropsFrame {
		n.abs.depth-- // wrong: one parked continuation is lost
	}
	return n
}

func trampStepCheck(prev trampState, label string, cur trampState) error {
	if label == "bounce" {
		if prev.lastBounce {
			return fmt.Errorf("two bounces in a row: no progress")
		}
		if cur.ref != prev.ref || cur.d != 0 || cur.k != 0 || cur.heap <= prev.heap {
			return fmt.Errorf("bounce did not suspend cleanly: %+v -> %+v", prev, cur)
		}
	}
	return nil
}

func trampInvariant(limit int, s trampState) error {
	// 4A: the native stack never exceeds limit + 1 frames.
	if s.d < 0 || s.d > limit || s.k != s.d || s.peak > limit+1 || s.k+1 > limit+1 {
		return fmt.Errorf("native stack depth out of bounds: syncDepth=%d live=%d peak=%d limit=%d", s.d, s.k, s.peak, limit)
	}
	// 4B: the trampolined computation equals unbounded recursion at every step.
	if s.abs != s.ref {
		return fmt.Errorf("trampoline diverged from direct recursion: %+v vs %+v", s.abs, s.ref)
	}
	return nil
}

// result is the (value, failed, errTag) triple of Obligation 4B.
type result struct {
	value  int
	failed bool
	tag    int
}

// combineFrame is the body of frame n. It fails at frame failAt.
func combineFrame(n int, r result, failAt int) result {
	if r.failed {
		return r
	}
	if n == failAt {
		return result{r.value, true, 1000 + n}
	}
	return result{(r.value*31 + n) % 1000003, false, 0}
}

// directEval is unbounded direct recursion; it reports its native depth.
func directEval(n, failAt, depth int, peak *int) result {
	*peak = max(*peak, depth)
	if n == 0 {
		return result{value: 7}
	}
	return combineFrame(n, directEval(n-1, failAt, depth+1, peak), failAt)
}

type heapFrame struct {
	call bool // true: evaluate f(n); false: combine frame n with the result
	n    int
}

// trampEvaluator is a real heap-trampolined evaluator of the same recursion.
type trampEvaluator struct {
	limit     int
	failAt    int
	syncDepth int
	native    int
	peak      int
	bounces   int
	parked    []heapFrame
}

// eval runs f(n) direct-style. At syncDepth == limit it suspends, and every
// native frame below parks its continuation as it unwinds.
func (e *trampEvaluator) eval(n int) (result, bool) {
	e.native++
	defer func() { e.native-- }()
	e.peak = max(e.peak, e.native)
	if e.syncDepth == e.limit {
		e.parked = append(e.parked, heapFrame{call: true, n: n})
		return result{}, true
	}
	if n == 0 {
		return result{value: 7}, false
	}
	e.syncDepth++
	r, suspended := e.eval(n - 1)
	e.syncDepth--
	if suspended {
		e.parked = append(e.parked, heapFrame{n: n})
		return result{}, true
	}
	return combineFrame(n, r, e.failAt), false
}

// run is the trampoline loop: it owns the heap stack of parked frames.
func (e *trampEvaluator) run(n int) result {
	stack := []heapFrame{{call: true, n: n}}
	var cur result
	for len(stack) > 0 {
		top := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if !top.call {
			cur = combineFrame(top.n, cur, e.failAt)
			continue
		}
		e.syncDepth, e.parked = 0, e.parked[:0]
		r, suspended := e.eval(top.n)
		if !suspended {
			cur = r
			continue
		}
		e.bounces++
		// Parked innermost-first; the innermost must run next.
		for i := len(e.parked) - 1; i >= 0; i-- {
			stack = append(stack, e.parked[i])
		}
	}
	return cur
}

// TestTrampolineEvaluatorMatchesDirectRecursion checks 4A and 4B on a real
// evaluator, including the production limit of 256 at logical depth 100000.
func TestTrampolineEvaluatorMatchesDirectRecursion(t *testing.T) {
	runs := 0
	check := func(limit, n, failAt int) {
		runs++
		directPeak := 0
		want := directEval(n, failAt, 1, &directPeak)
		e := &trampEvaluator{limit: limit, failAt: failAt}
		got := e.run(n)
		if got != want {
			t.Fatalf("limit=%d N=%d failAt=%d: trampoline %+v, direct %+v", limit, n, failAt, got, want)
		}
		if wantPeak := min(n+1, limit+1); e.peak != wantPeak {
			t.Fatalf("limit=%d N=%d: native peak %d, want %d", limit, n, e.peak, wantPeak)
		}
		if directPeak != n+1 {
			t.Fatalf("N=%d: direct recursion peak %d, want %d", n, directPeak, n+1)
		}
		if wantBounces := n / limit; e.bounces != wantBounces {
			t.Fatalf("limit=%d N=%d: %d bounces, want %d", limit, n, e.bounces, wantBounces)
		}
	}
	for _, limit := range []int{1, 2, 3, 5} {
		for n := 0; n <= 4*limit+3; n++ {
			for failAt := 0; failAt <= n; failAt++ { // failAt 0 never fails
				check(limit, n, failAt)
			}
		}
	}
	for _, n := range []int{0, 1, 255, 256, 257, 511, 512, 513, 1000, 10000, 100000} {
		for _, failAt := range []int{0, 1, n/2 + 1, n} {
			check(MaxSyncDepth, n, failAt)
		}
	}
	e := &trampEvaluator{limit: MaxSyncDepth}
	e.run(100000)
	t.Logf("theorem4/evaluator: runs=%d; at MAX_SYNC_DEPTH=%d and N=100000: native peak=%d (bound %d), bounces=%d, direct recursion peak=%d",
		runs, MaxSyncDepth, e.peak, MaxSyncDepth+1, e.bounces, 100001)
	if e.peak != MaxSyncDepth+1 {
		t.Fatalf("peak %d, want %d", e.peak, MaxSyncDepth+1)
	}
}
