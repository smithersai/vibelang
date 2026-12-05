package proofs

import (
	"fmt"
	"slices"
)

// Theorem 4 model: an executable trampoline with two real stacks. The native
// stack holds the frames a direct-style call site entered below the depth
// limit; they stay live while the frame at the limit waits for $Trampoline.
// The heap stack holds the suspended generator twins the driver runs. A
// return or a throw pops one frame at a time, runs its finally and restores
// rt.syncDepth. Every run is compared with plain recursion.

type trampBug int

const (
	trampBugNone trampBug = iota
	trampBugNoBounce
	trampBugBounceDropsFrame
	trampBugThrowSkipsGenerators
	trampBugNoDepthRestore
	trampBugBounceEmptiesNative
)

const (
	trampCalling  = 0
	trampReturn   = 1
	trampDone     = 2
	trampThrowing = 3

	trampMaxDepth = 12
	trampBase     = 1000
)

// tframe is one activation of f(n). saved is the rt.syncDepth its native
// caller captured before the call and restores in its finally.
type tframe struct{ n, saved int }

type trampState struct {
	limit, depthN int
	leafThrows    bool
	failAt        int // frame whose combine writes the error slot, or -1

	mode   int
	rem    int
	native []tframe
	heap   []tframe
	driver bool
	entry  int // rt.syncDepth on entry to $Trampoline
	depth  int // rt.syncDepth

	val    int
	failed bool
	tag    int
	thrown bool
	finals []int // frames in the order their finally ran
	peak   int
}

// outcome is what a run produces.
type outcome struct {
	val    int
	failed bool
	tag    int
	thrown bool
}

func combine(n, v int) int { return v*31 + n }

// direct is unbounded native recursion: f(0) = leaf, f(n) = combine(n, f(n-1)).
func direct(n int, leafThrows bool, failAt int, finals *[]int) outcome {
	defer func() { *finals = append(*finals, n) }()
	if n == 0 {
		return outcome{val: trampBase, thrown: leafThrows}
	}
	r := direct(n-1, leafThrows, failAt, finals)
	if r.thrown || r.failed {
		return r
	}
	r.val = combine(n, r.val)
	if n == failAt {
		r.failed, r.tag = true, n
	}
	return r
}

func trampolineModel(limit int, bug trampBug) model[trampState] {
	var inits []trampState
	for n := 0; n <= trampMaxDepth; n++ {
		for _, throws := range []bool{false, true} {
			for failAt := -1; failAt <= n; failAt++ {
				if failAt == 0 {
					continue
				}
				inits = append(inits, trampState{
					limit: limit, depthN: n, leafThrows: throws, failAt: failAt,
					rem: n, native: []tframe{{n, 0}}, peak: 1,
				})
			}
		}
	}
	return model[trampState]{
		name:      fmt.Sprintf("theorem4/trampoline/limit=%d/bug=%d", limit, bug),
		inits:     inits,
		next:      func(s trampState) []transition[trampState] { return trampNext(bug, s) },
		key:       func(s trampState) string { return fmt.Sprintf("%v", s) },
		step:      trampStep,
		invariant: trampInvariant,
	}
}

func nativeDepth(s trampState) int {
	if s.driver {
		return len(s.native) + 2 // the driver and the generator frame it resumes
	}
	return len(s.native)
}

func trampNext(bug trampBug, s trampState) []transition[trampState] {
	n := s
	n.native, n.heap, n.finals = slices.Clone(s.native), slices.Clone(s.heap), slices.Clone(s.finals)
	label := ""
	switch {
	case s.mode == trampDone:
		return nil
	case s.mode == trampCalling && s.rem > 0:
		label = trampCall(bug, &n)
	case s.mode == trampCalling:
		label = "leaf-return"
		n.mode, n.val = trampReturn, trampBase
		if s.leafThrows {
			label, n.mode, n.thrown = "leaf-throw", trampThrowing, true
		}
	default:
		label = trampExit(bug, &n)
	}
	n.peak = max(n.peak, nativeDepth(n))
	return []transition[trampState]{{label, n}}
}

// trampCall is one recursive call site.
func trampCall(bug trampBug, n *trampState) string {
	callee := tframe{n: n.rem - 1, saved: n.depth}
	n.rem--
	switch {
	case n.driver:
		// A generator yields its callee's twin; the driver pushes it.
		n.heap, n.depth = append(n.heap, callee), 0
		return "heap-call"
	case n.depth >= n.limit && bug != trampBugNoBounce:
		// The native frame hands the twin to $Trampoline and stays live.
		n.driver, n.entry, n.depth = true, n.depth, 0
		if bug == trampBugBounceEmptiesNative {
			n.native = nil
		}
		if bug != trampBugBounceDropsFrame {
			n.heap = append(n.heap, callee)
		}
		return "bounce"
	}
	n.native, n.depth = append(n.native, callee), n.depth+1
	return "native-call"
}

// trampExit pops the top frame on a return or a throw, runs its finally and
// resumes the frame below it.
func trampExit(bug trampBug, n *trampState) string {
	label := "native-exit"
	if n.driver && len(n.heap) > 0 {
		label = "generator-exit"
		top := n.heap[len(n.heap)-1]
		n.heap = n.heap[:len(n.heap)-1]
		n.finals = append(n.finals, top.n)
		if n.mode == trampThrowing && bug == trampBugThrowSkipsGenerators {
			n.heap = nil // the throw skips every suspended parent generator
		}
		n.depth = 0
	} else if !n.driver {
		top := n.native[len(n.native)-1]
		n.native = n.native[:len(n.native)-1]
		n.finals = append(n.finals, top.n)
		n.depth = top.saved
	}
	if n.driver && len(n.heap) == 0 {
		// $Trampoline's own finally restores the depth it was entered at.
		n.driver = false
		if bug != trampBugNoDepthRestore {
			n.depth = n.entry
		}
	}
	resumed, ok := trampTop(*n)
	if !ok {
		n.mode = trampDone
		return label
	}
	if n.mode == trampReturn && !n.failed {
		n.val = combine(resumed.n, n.val)
		if resumed.n == n.failAt {
			n.failed, n.tag = true, resumed.n
		}
	}
	return label
}

func trampTop(s trampState) (tframe, bool) {
	if s.driver && len(s.heap) > 0 {
		return s.heap[len(s.heap)-1], true
	}
	if len(s.native) > 0 {
		return s.native[len(s.native)-1], true
	}
	return tframe{}, false
}

func trampStep(prev trampState, label string, cur trampState) error {
	if label == "bounce" && len(cur.native) != len(prev.native) {
		return fmt.Errorf("bounce changed the native stack from %d to %d frames: native ancestors must stay live", len(prev.native), len(cur.native))
	}
	if prev.mode == trampThrowing && cur.mode != trampDone && len(cur.finals) != len(prev.finals)+1 {
		return fmt.Errorf("a throw skipped a finally: %v -> %v", prev.finals, cur.finals)
	}
	return nil
}

func trampInvariant(s trampState) error {
	// 4A: the bound holds in every state.
	if got := nativeDepth(s); got > s.limit+3 || len(s.native) > s.limit+1 {
		return fmt.Errorf("native stack depth %d with %d frames of f exceeds the bound (%d in total, %d frames of f)", got, len(s.native), s.limit+3, s.limit+1)
	}
	if s.depth < 0 || s.depth > s.limit {
		return fmt.Errorf("syncDepth %d left [0, %d]", s.depth, s.limit)
	}
	if !s.driver && len(s.native) > 0 && s.depth != len(s.native)-1 {
		return fmt.Errorf("syncDepth %d was not restored: %d native frames are live", s.depth, len(s.native))
	}
	if s.mode != trampDone {
		return nil
	}
	// 4B: the finished run equals plain recursion.
	var wantFinals []int
	want := direct(s.depthN, s.leafThrows, s.failAt, &wantFinals)
	if got := (outcome{s.val, s.failed, s.tag, s.thrown}); got != want && !(want.thrown && got.thrown) {
		return fmt.Errorf("diverged from direct recursion: got %+v, want %+v", got, want)
	}
	if !slices.Equal(s.finals, wantFinals) {
		return fmt.Errorf("finally blocks ran %v, direct recursion runs %v", s.finals, wantFinals)
	}
	if s.depth != 0 || len(s.heap) != 0 || s.driver {
		return fmt.Errorf("syncDepth %d, heap %d, driver %v after the run", s.depth, len(s.heap), s.driver)
	}
	return nil
}
