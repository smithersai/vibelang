package proofs

import (
	"fmt"
	"slices"
)

// Theorem 2 model: scope stack, uninterruptible mask and deferred interrupts,
// with closeTo executed one finalizer at a time so interrupts interleave.

type scopeBug int

const (
	scopeBugNone scopeBug = iota
	scopeBugFIFO
	scopeBugUnmaskedClose
	scopeBugLeakMask
	scopeBugLateDelivery
)

type scopeState struct {
	unint       int
	userMask    int
	interrupted bool
	delivered   bool
	scopes      []int
	nextID      int

	closing bool
	mark    int
	// Ghost values captured when closeTo starts.
	preUnint  int
	preScopes []int
	invoked   []int
	masks     []int
}

func scopeMaskModel(bug scopeBug) model[scopeState] {
	var inits []scopeState
	for n := 0; n <= 3; n++ {
		for mask := 0; mask <= 1; mask++ {
			s := scopeState{unint: mask, userMask: mask, nextID: n}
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

// deliver is the runtime's interrupt check, run after every operation.
func deliver(bug scopeBug, s scopeState, afterUnmask bool) scopeState {
	if bug == scopeBugLateDelivery && afterUnmask {
		return s // wrong: forgets to re-check when the mask returns to 0
	}
	if s.interrupted && s.unint == 0 {
		s.delivered = true
	}
	return s
}

func scopeNext(bug scopeBug, s scopeState) []transition[scopeState] {
	if s.delivered {
		return nil // the fiber is being torn down
	}
	var out []transition[scopeState]
	add := func(label string, n scopeState, afterUnmask bool) {
		out = append(out, transition[scopeState]{label, deliver(bug, n, afterUnmask)})
	}
	if !s.interrupted {
		n := s
		n.interrupted = true
		add("interrupt", n, false)
	}
	if s.closing {
		return append(out, closeNext(bug, s)...)
	}
	n := s
	n.scopes = append(slices.Clone(s.scopes), s.nextID)
	n.nextID++
	add("push", n, false)

	n = s
	n.unint++
	n.userMask++
	add("mask", n, false)
	if s.userMask > 0 {
		n = s
		n.unint--
		n.userMask--
		add("unmask", n, true)
	}
	for mark := 0; mark <= len(s.scopes); mark++ {
		n = s
		n.closing, n.mark = true, mark
		n.preUnint, n.preScopes = s.unint, slices.Clone(s.scopes)
		n.invoked, n.masks = nil, nil
		if bug != scopeBugUnmaskedClose {
			n.unint++
		}
		add(fmt.Sprintf("closeTo(%d)", mark), n, false)
	}
	return out
}

// closeNext is one iteration of the closeTo loop, or its exit.
func closeNext(bug scopeBug, s scopeState) []transition[scopeState] {
	n := s
	if len(s.scopes) > s.mark {
		pick := len(s.scopes) - 1
		if bug == scopeBugFIFO {
			pick = s.mark
		}
		n.invoked = append(slices.Clone(s.invoked), s.scopes[pick])
		n.masks = append(slices.Clone(s.masks), s.unint)
		n.scopes = slices.Delete(slices.Clone(s.scopes), pick, pick+1)
		return []transition[scopeState]{{"run-finalizer", deliver(bug, n, false)}}
	}
	n.closing = false
	if bug != scopeBugUnmaskedClose && bug != scopeBugLeakMask {
		n.unint--
	}
	return []transition[scopeState]{{"close-return", deliver(bug, n, true)}}
}

func scopeStep(prev scopeState, label string, cur scopeState) error {
	if prev.interrupted && !cur.interrupted {
		return fmt.Errorf("pending interrupt was lost")
	}
	switch label {
	case "interrupt":
		// 2C: a request only records; it never changes the stack or the mask.
		if !slices.Equal(cur.scopes, prev.scopes) || cur.unint != prev.unint || cur.closing != prev.closing {
			return fmt.Errorf("interrupt aborted work: %+v -> %+v", prev, cur)
		}
	case "run-finalizer":
		// 2B: cleanup runs masked.
		if prev.unint < 1 {
			return fmt.Errorf("finalizer %d ran with uninterruptible=%d", cur.invoked[len(cur.invoked)-1], prev.unint)
		}
		// 2A: the finalizer invoked is the top of the stack.
		if got, want := cur.invoked[len(cur.invoked)-1], prev.scopes[len(prev.scopes)-1]; got != want {
			return fmt.Errorf("not LIFO: ran finalizer %d, top of stack is %d", got, want)
		}
	case "close-return":
		return closeReturnStep(prev, cur)
	}
	return nil
}

func closeReturnStep(prev, cur scopeState) error {
	want := slices.Clone(prev.preScopes[prev.mark:])
	slices.Reverse(want)
	if !slices.Equal(cur.invoked, want) {
		return fmt.Errorf("not LIFO: invoked %v, want %v", cur.invoked, want)
	}
	if !slices.Equal(cur.scopes, prev.preScopes[:prev.mark]) {
		return fmt.Errorf("scopes %v after closeTo(%d), want %v", cur.scopes, prev.mark, prev.preScopes[:prev.mark])
	}
	if cur.unint != prev.preUnint {
		return fmt.Errorf("mask depth %d after closeTo, want %d", cur.unint, prev.preUnint)
	}
	for i, m := range cur.masks {
		if m < 1 {
			return fmt.Errorf("finalizer %d ran with uninterruptible=%d", cur.invoked[i], m)
		}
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
	if s.delivered && s.closing {
		return fmt.Errorf("interrupt delivered during cleanup: uninterruptible mask not held")
	}
	if s.delivered && (s.unint != 0 || !s.interrupted) {
		return fmt.Errorf("delivered with uninterruptible=%d interrupted=%v", s.unint, s.interrupted)
	}
	// 2C: delivery is immediate once the mask is 0.
	if s.interrupted && s.unint == 0 && !s.delivered {
		return fmt.Errorf("interrupt pending at uninterruptible=0 but not delivered")
	}
	return nil
}
