package proofs

import (
	"fmt"
	"strings"
	"testing"
)

// exploreDepth is the transition-sequence depth every model is explored to.
const exploreDepth = 5

// transition is one labelled successor of a model state.
type transition[S any] struct {
	label string
	next  S
}

// model is a finite-state transition system with the properties to check.
// States are immutable values: next must never modify its argument.
type model[S any] struct {
	name      string
	inits     []S
	next      func(S) []transition[S]
	key       func(S) string
	step      func(prev S, label string, cur S) error
	invariant func(S) error
}

// stats counts what one exploration covered.
type stats struct {
	paths       int // maximal transition sequences (length == depth or deadlocked)
	transitions int // edges walked across all sequences
	states      int // distinct states visited
	deadlocks   int // sequences that ended before the depth bound
}

// counterexample is a property violation with the path that reaches it.
type counterexample struct {
	path []string
	err  error
}

func (c *counterexample) Error() string {
	return fmt.Sprintf("counterexample after [%s]: %v", strings.Join(c.path, " -> "), c.err)
}

// explore walks EVERY transition sequence of length <= depth from every
// initial state (no state deduplication, so each path is checked on its own)
// and returns the first counterexample found.
func explore[S any](m model[S], depth int) (stats, error) {
	var st stats
	seen := map[string]bool{}
	var walk func(s S, d int, path []string) error
	walk = func(s S, d int, path []string) error {
		seen[m.key(s)] = true
		if err := m.invariant(s); err != nil {
			return &counterexample{path: append([]string(nil), path...), err: err}
		}
		succ := m.next(s)
		if d == depth || len(succ) == 0 {
			st.paths++
			if d < depth {
				st.deadlocks++
			}
			return nil
		}
		for _, tr := range succ {
			st.transitions++
			p := append(path, tr.label)
			if err := m.step(s, tr.label, tr.next); err != nil {
				return &counterexample{path: append([]string(nil), p...), err: err}
			}
			if err := walk(tr.next, d+1, p); err != nil {
				return err
			}
		}
		return nil
	}
	for i, init := range m.inits {
		if err := walk(init, 0, []string{fmt.Sprintf("init#%d", i)}); err != nil {
			return st, err
		}
	}
	st.states = len(seen)
	return st, nil
}

// exhaust visits EVERY reachable state of a finite model once (breadth
// first, deduplicated by key), checks the invariant on each state and the
// step property on each transition, and returns the shortest counterexample.
func exhaust[S any](m model[S]) (stats, error) {
	type node struct {
		state  S
		parent int
		label  string
	}
	var st stats
	var nodes []node
	seen := map[string]bool{}
	path := func(i int) []string {
		var p []string
		for ; i >= 0; i = nodes[i].parent {
			p = append([]string{nodes[i].label}, p...)
		}
		return p
	}
	for i, init := range m.inits {
		if k := m.key(init); !seen[k] {
			seen[k] = true
			nodes = append(nodes, node{init, -1, fmt.Sprintf("init#%d", i)})
		}
	}
	for at := 0; at < len(nodes); at++ {
		cur := nodes[at].state
		if err := m.invariant(cur); err != nil {
			return st, &counterexample{path: path(at), err: err}
		}
		succ := m.next(cur)
		if len(succ) == 0 {
			st.deadlocks++
		}
		for _, tr := range succ {
			st.transitions++
			if err := m.step(cur, tr.label, tr.next); err != nil {
				return st, &counterexample{path: append(path(at), tr.label), err: err}
			}
			if k := m.key(tr.next); !seen[k] {
				seen[k] = true
				nodes = append(nodes, node{tr.next, at, tr.label})
			}
		}
	}
	st.states = len(nodes)
	return st, nil
}

// mustHoldExhaustive checks a correct finite model over its whole state space.
func mustHoldExhaustive[S any](t *testing.T, m model[S]) stats {
	t.Helper()
	st, err := exhaust(m)
	if err != nil {
		t.Fatalf("%s: %v", m.name, err)
	}
	t.Logf("%s: exhaustive inits=%d reachable-states=%d transitions=%d terminal-states=%d counterexamples=0",
		m.name, len(m.inits), st.states, st.transitions, st.deadlocks)
	if st.states < 1000 {
		t.Fatalf("%s: only %d reachable states, want thousands", m.name, st.states)
	}
	return st
}

// mustRefuteExhaustive is mustRefute over the whole state space.
func mustRefuteExhaustive[S any](t *testing.T, m model[S], want string) {
	t.Helper()
	_, err := exhaust(m)
	if err == nil {
		t.Fatalf("%s: broken model passed; the properties do not detect the bug", m.name)
	}
	if !strings.Contains(err.Error(), want) {
		t.Fatalf("%s: counterexample %q does not mention %q", m.name, err, want)
	}
	t.Logf("%s: refuted as expected: %v", m.name, err)
}

// mustHold explores a correct model and fails the test on any counterexample.
func mustHold[S any](t *testing.T, m model[S]) stats {
	t.Helper()
	st, err := explore(m, exploreDepth)
	if err != nil {
		t.Fatalf("%s: %v", m.name, err)
	}
	t.Logf("%s: depth=%d inits=%d paths=%d transitions=%d distinct-states=%d deadlocked-paths=%d counterexamples=0",
		m.name, exploreDepth, len(m.inits), st.paths, st.transitions, st.states, st.deadlocks)
	if st.paths < 1000 {
		t.Fatalf("%s: only %d paths explored, want thousands", m.name, st.paths)
	}
	return st
}

// mustRefute explores a deliberately broken model and fails the test unless
// the checker finds a counterexample mentioning want. It proves the checked
// properties are not tautologies.
func mustRefute[S any](t *testing.T, m model[S], want string) {
	t.Helper()
	_, err := explore(m, exploreDepth)
	if err == nil {
		t.Fatalf("%s: broken model passed; the properties do not detect the bug", m.name)
	}
	if !strings.Contains(err.Error(), want) {
		t.Fatalf("%s: counterexample %q does not mention %q", m.name, err, want)
	}
	t.Logf("%s: refuted as expected: %v", m.name, err)
}

func TestModelCheckTheorem2ScopeMask(t *testing.T) {
	mustHold(t, scopeMaskModel(scopeBugNone))
	mustRefute(t, scopeMaskModel(scopeBugFIFO), "LIFO")
	mustRefute(t, scopeMaskModel(scopeBugUnmaskedClose), "uninterruptible")
	mustRefute(t, scopeMaskModel(scopeBugLeakMask), "mask depth")
	mustRefute(t, scopeMaskModel(scopeBugLateDelivery), "not delivered")
	mustRefute(t, scopeMaskModel(scopeBugOverlap), "started before")
	mustRefute(t, scopeMaskModel(scopeBugAbortOnFailure), "after closeTo")
	mustRefute(t, scopeMaskModel(scopeBugUnmaskOnSuspend), "uninterruptible")
}

func TestModelCheckTheorem3Sendability(t *testing.T) {
	mustHoldExhaustive(t, workerPoolModel(poolBugNone))
	mustRefuteExhaustive(t, workerPoolModel(poolBugRacyClaim), "data race")
	mustRefuteExhaustive(t, workerPoolModel(poolBugOverlappingSlices), "data race")
	mustRefuteExhaustive(t, workerPoolModel(poolBugCancelReset), "monotone")
	mustRefuteExhaustive(t, workerPoolModel(poolBugIgnoreCancel), "observed cancellation")
	mustRefuteExhaustive(t, workerPoolModel(poolBugNoQuiesce), "header reset")
	mustRefuteExhaustive(t, workerPoolModel(poolBugRereadBeforeUnpark), "header reset")
	mustRefuteExhaustive(t, workerPoolModel(poolBugResetBeforeFence), "header reset")
}

func TestModelCheckTheorem4Trampoline(t *testing.T) {
	for _, limit := range []int{1, 2, 3} {
		mustHoldExhaustive(t, trampolineModel(limit, trampBugNone))
	}
	mustRefuteExhaustive(t, trampolineModel(2, trampBugNoBounce), "native stack depth")
	mustRefuteExhaustive(t, trampolineModel(2, trampBugBounceDropsFrame), "skipped a finally")
	mustRefuteExhaustive(t, trampolineModel(2, trampBugThrowSkipsGenerators), "finally blocks ran")
	mustRefuteExhaustive(t, trampolineModel(2, trampBugNoDepthRestore), "not restored")
	mustRefuteExhaustive(t, trampolineModel(2, trampBugBounceEmptiesNative), "native ancestors must stay live")
}
