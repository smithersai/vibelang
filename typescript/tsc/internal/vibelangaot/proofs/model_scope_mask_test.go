package proofs

import (
	"fmt"
	"slices"
)

// Theorem 2 model: scope stack, uninterruptible mask and deferred interrupts.
// closeTo runs one transition at a time: a finalizer is invoked, may suspend
// on a promise, and settles later (resolved or rejected), so interrupts and
// failures interleave with every step. Masked regions leave through
// restoreMask(prev), an absolute write of the captured depth.

type scopeBug int

const (
	scopeBugNone scopeBug = iota
	scopeBugFIFO
	scopeBugUnmaskedClose
	scopeBugLeakMask
	scopeBugLateDelivery
	scopeBugOverlap
	scopeBugAbortOnFailure
	scopeBugUnmaskOnSuspend
)

// Finalizer outcomes: the three failure modes of scope.ts plus suspension.
const (
	finOK = iota
	finSlotFail
	finThrow
	finAsync
)

type scopeState struct {
	unint       int
	pend        bool // pendingInterrupt
	interrupted bool // an interrupt was requested (at most one per run)
	delivered   int
	scopes      []int
	nextID      int
	saved       []int // mask depths captured by enterUninterruptible

	closing   bool
	mark      int
	suspended bool
	running   []int // finalizers invoked and not yet settled
	// Ghost values captured when closeTo starts.
	preUnint     int
	preScopes    []int
	preDelivered int
	events       []int // 2*id = invoked, 2*id+1 = settled
	fails        int
}

func scopeMaskModel(bug scopeBug) model[scopeState] {
	var inits []scopeState
	for n := 0; n <= 3; n++ {
		for mask := 0; mask <= 1; mask++ {
			s := scopeState{unint: mask, nextID: n}
			if mask == 1 {
				s.saved = []int{0}
			}
			for id := 0; id < n; id++ {
				s.scopes = append(s.scopes, id)
			}
			inits = append(inits, s)
		}
	}
	return model[scopeState]{
		name:      fmt.Sprintf("theorem2/scope-mask/bug=%d", bug),
		inits:     inits,
		next:      func(s scopeState) []transition[scopeState] { return scopeNext(bug, s) },
		key:       func(s scopeState) string { return fmt.Sprintf("%+v", s) },
		step:      scopeStep,
		invariant: scopeInvariant,
	}
}

// checkInterrupt delivers a deferred interrupt once the mask is 0.
func checkInterrupt(s scopeState) scopeState {
	if s.unint == 0 && s.pend {
		s.pend = false
		s.delivered++
	}
	return s
}

// restoreMask writes the captured depth and polls when it is 0.
func restoreMask(bug scopeBug, s scopeState, prev int) scopeState {
	s.unint = prev
	if prev != 0 || bug == scopeBugLateDelivery {
		return s // the bug forgets to poll when the mask returns to 0
	}
	return checkInterrupt(s)
}

func scopeNext(bug scopeBug, s scopeState) []transition[scopeState] {
	if s.delivered > 0 {
		return nil // the fiber is being torn down
	}
	var out []transition[scopeState]
	add := func(label string, n scopeState) { out = append(out, transition[scopeState]{label, n}) }
	if !s.interrupted {
		n := s
		n.interrupted = true
		if n.unint > 0 {
			n.pend = true
		} else {
			n.delivered++
		}
		add("interrupt", n)
	}
	if s.closing {
		return append(out, closeNext(bug, s)...)
	}
	n := s
	n.scopes = append(slices.Clone(s.scopes), s.nextID)
	n.nextID++
	add("push", n)

	n = s
	n.saved = append(slices.Clone(s.saved), s.unint)
	n.unint++
	add("mask", n)
	if k := len(s.saved); k > 0 {
		n = s
		n.saved = s.saved[:k-1]
		add("restoreMask", restoreMask(bug, n, s.saved[k-1]))
	}
	for mark := 0; mark < len(s.scopes); mark++ {
		n = s
		n.closing, n.mark = true, mark
		n.preUnint, n.preScopes, n.preDelivered = s.unint, slices.Clone(s.scopes), s.delivered
		n.events, n.running, n.fails = nil, nil, 0
		if bug != scopeBugUnmaskedClose {
			n.unint++
		}
		add(fmt.Sprintf("closeTo(%d)", mark), n)
	}
	return out
}

// closeNext is one transition of the closeTo/closeAsync loop.
func closeNext(bug scopeBug, s scopeState) []transition[scopeState] {
	var out []transition[scopeState]
	if s.suspended {
		for _, rejected := range []bool{false, true} {
			out = append(out, transition[scopeState]{fmt.Sprintf("settle(rejected=%v)", rejected), settle(bug, s, rejected)})
		}
		if bug != scopeBugOverlap {
			return out
		}
	}
	if len(s.scopes) > s.mark {
		for outcome := finOK; outcome <= finAsync; outcome++ {
			out = append(out, invoke(bug, s, outcome))
		}
		return out
	}
	if s.suspended {
		return out
	}
	return append(out, transition[scopeState]{"close-return", closeReturn(bug, s)})
}

func invoke(bug scopeBug, s scopeState, outcome int) transition[scopeState] {
	pick := len(s.scopes) - 1
	if bug == scopeBugFIFO {
		pick = s.mark
	}
	id := s.scopes[pick]
	n := s
	n.scopes = slices.Delete(slices.Clone(s.scopes), pick, pick+1)
	n.events = append(slices.Clone(s.events), 2*id)
	n.running = append(slices.Clone(s.running), id)
	label := fmt.Sprintf("invoke(outcome=%d)", outcome)
	if outcome == finAsync {
		n.suspended = true
		if bug == scopeBugUnmaskOnSuspend {
			n = restoreMask(bug, n, n.unint-1)
		}
		return transition[scopeState]{label, n}
	}
	n = finish(n, id, outcome != finOK)
	if outcome != finOK && bug == scopeBugAbortOnFailure {
		return transition[scopeState]{"close-return", closeReturn(bug, n)}
	}
	return transition[scopeState]{label, n}
}

// finish is $settle: the finalizer's outcome is folded in and it leaves the
// running set.
func finish(n scopeState, id int, failed bool) scopeState {
	n.events = append(slices.Clone(n.events), 2*id+1)
	n.running = slices.DeleteFunc(slices.Clone(n.running), func(r int) bool { return r == id })
	if failed {
		n.fails++
	}
	return n
}

func settle(bug scopeBug, s scopeState, rejected bool) scopeState {
	n := s
	n.suspended = false
	if bug == scopeBugUnmaskOnSuspend {
		n.unint++
	}
	return finish(n, s.running[0], rejected)
}

func closeReturn(bug scopeBug, s scopeState) scopeState {
	n := s
	n.closing = false
	if bug == scopeBugLeakMask {
		return n
	}
	return restoreMask(bug, n, s.preUnint)
}

func scopeStep(prev scopeState, label string, cur scopeState) error {
	if prev.pend && !cur.pend && cur.delivered == prev.delivered {
		return fmt.Errorf("pending interrupt was lost")
	}
	switch {
	case label == "interrupt":
		// 2C: a request only records; it never changes the stack or the mask.
		if !slices.Equal(cur.scopes, prev.scopes) || cur.unint != prev.unint || cur.closing != prev.closing || cur.suspended != prev.suspended {
			return fmt.Errorf("interrupt aborted work: %+v -> %+v", prev, cur)
		}
	case label == "close-return":
		return closeReturnStep(prev, cur)
	case len(label) > 6 && label[:6] == "invoke":
		id := cur.events[len(prev.events)] / 2
		// 2B: cleanup runs masked.
		if prev.unint < 1 {
			return fmt.Errorf("finalizer %d ran with uninterruptible=%d", id, prev.unint)
		}
		// 2A: the finalizer invoked is the top of the stack, and the previous
		// one has settled.
		if want := prev.scopes[len(prev.scopes)-1]; id != want {
			return fmt.Errorf("not LIFO: ran finalizer %d, top of stack is %d", id, want)
		}
		if len(prev.running) != 0 {
			return fmt.Errorf("finalizer %d started before %d settled", id, prev.running[0])
		}
	case len(label) > 6 && label[:6] == "settle":
		if prev.unint < 1 {
			return fmt.Errorf("finalizer %d settled with uninterruptible=%d", prev.running[0], prev.unint)
		}
	}
	return nil
}

func closeReturnStep(prev, cur scopeState) error {
	var want []int
	for i := len(prev.preScopes) - 1; i >= prev.mark; i-- {
		want = append(want, 2*prev.preScopes[i], 2*prev.preScopes[i]+1)
	}
	if !slices.Equal(cur.scopes, prev.preScopes[:prev.mark]) {
		return fmt.Errorf("scopes %v after closeTo(%d), want %v", cur.scopes, prev.mark, prev.preScopes[:prev.mark])
	}
	if !slices.Equal(cur.events, want) {
		return fmt.Errorf("not LIFO: events %v, want %v", cur.events, want)
	}
	if cur.unint != prev.preUnint {
		return fmt.Errorf("mask depth %d after closeTo, want %d", cur.unint, prev.preUnint)
	}
	if len(cur.running) != 0 {
		return fmt.Errorf("closeTo returned with finalizers %v unsettled", cur.running)
	}
	return nil
}

func scopeInvariant(s scopeState) error {
	if s.unint < 0 {
		return fmt.Errorf("negative mask depth %d", s.unint)
	}
	if s.closing && s.unint < 1 {
		return fmt.Errorf("closeTo is running with uninterruptible=%d", s.unint)
	}
	if s.closing && s.delivered != s.preDelivered {
		return fmt.Errorf("interrupt delivered during cleanup: uninterruptible mask not held")
	}
	// 2C: delivery is immediate once the mask is 0.
	if s.pend && s.unint == 0 {
		return fmt.Errorf("interrupt pending at uninterruptible=0 but not delivered")
	}
	if s.interrupted && !s.pend && s.delivered != 1 {
		return fmt.Errorf("interrupt neither pending nor delivered exactly once (delivered=%d)", s.delivered)
	}
	return nil
}
