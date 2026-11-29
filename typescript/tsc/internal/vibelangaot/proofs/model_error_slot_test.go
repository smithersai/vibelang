package proofs

import (
	"fmt"
	"slices"
)

// Theorem 1 model: an executable $EffectRT error slot with a save stack.

type slotBug int

const (
	slotBugNone slotBug = iota
	slotBugNoRestore
	slotBugMergeDropsLater
	slotBugMergeReversed
	slotBugSharedLog
)

// reason is one Cause reason. stamp is a ghost logical clock value.
type reason struct {
	kind  byte // 'F' fail, 'D' die
	tag   int
	val   int
	stamp int
}

type errState struct {
	failed bool
	tag    int
	val    int
	log    []reason
}

func (e errState) equal(o errState) bool {
	return e.failed == o.failed && e.tag == o.tag && e.val == o.val && slices.Equal(e.log, o.log)
}

func (e errState) clone() errState {
	e.log = slices.Clone(e.log)
	return e
}

const dieTag = -1

// slotImpl is the runtime under test. bug selects a deliberately wrong variant.
type slotImpl struct{ bug slotBug }

func (im slotImpl) extend(log []reason, r reason) []reason {
	return append(slices.Clone(log), r)
}

func (im slotImpl) fail(e errState, t, v, stamp int) errState {
	return errState{true, t, v, im.extend(e.log, reason{'F', t, v, stamp})}
}

func (im slotImpl) die(e errState, v, stamp int) errState {
	out := errState{true, dieTag, v, im.extend(e.log, reason{'D', dieTag, v, stamp})}
	if e.failed {
		out.tag, out.val = e.tag, e.val
	}
	return out
}

func (im slotImpl) clear(errState) errState {
	return errState{}
}

// frameAfterRaise returns the save stack after an inner raise. The correct
// runtime leaves it alone; the shared-log variant lets the raise overwrite
// the first reason of the innermost saved frame, as an aliased array would.
func (im slotImpl) frameAfterRaise(frames []errState, r reason) []errState {
	n := len(frames)
	if im.bug != slotBugSharedLog || n == 0 || len(frames[n-1].log) == 0 {
		return frames
	}
	out := slices.Clone(frames)
	out[n-1].log = slices.Clone(out[n-1].log)
	out[n-1].log[0] = r
	return out
}

func (im slotImpl) restore(cur, saved errState) errState {
	if im.bug == slotBugNoRestore {
		return cur
	}
	return saved
}

func (im slotImpl) merge(cur, saved errState) errState {
	out := errState{failed: saved.failed || cur.failed, tag: cur.tag, val: cur.val}
	if saved.failed {
		out.tag, out.val = saved.tag, saved.val
	}
	switch im.bug {
	case slotBugMergeDropsLater:
		out.log = slices.Clone(saved.log)
	case slotBugMergeReversed:
		out.log = slices.Concat(cur.log, saved.log)
	default:
		out.log = slices.Concat(saved.log, cur.log)
	}
	return out
}

// slotState is the model state: the live slot, the runtime's save stack, and
// ghost deep copies of each frame taken at save time.
type slotState struct {
	rt     errState
	frames []errState
	ghost  []errState
	clock  int
}

func errorSlotModel(bug slotBug) model[slotState] {
	im := slotImpl{bug}
	return model[slotState]{
		name:      fmt.Sprintf("theorem1/error-slot/bug=%d", bug),
		inits:     slotInits(im),
		next:      func(s slotState) []transition[slotState] { return slotNext(im, s) },
		key:       func(s slotState) string { return fmt.Sprintf("%v|%v", s.rt, s.frames) },
		step:      slotStep,
		invariant: slotInvariant,
	}
}

// slotInits returns the clean state plus every state reachable from it in at
// most two steps, so depth-5 exploration covers sequences of up to 7 steps.
func slotInits(im slotImpl) []slotState {
	inits := []slotState{{}}
	frontier := inits
	for round := 0; round < 2; round++ {
		var next []slotState
		for _, s := range frontier {
			for _, tr := range slotNext(im, s) {
				next = append(next, tr.next)
			}
		}
		inits = append(inits, next...)
		frontier = next
	}
	return inits
}

func slotNext(im slotImpl, s slotState) []transition[slotState] {
	var out []transition[slotState]
	with := func(label string, rt errState, frames, ghost []errState) {
		out = append(out, transition[slotState]{label, slotState{rt, frames, ghost, s.clock + 1}})
	}
	if !s.rt.failed {
		// Direct-style code raises only while not failed: after a failure,
		// control goes straight to a handler or finalizer frame.
		for _, tag := range []int{1, 2} {
			raised := im.fail(s.rt, tag, 100+s.clock, s.clock)
			with(fmt.Sprintf("fail(%d)", tag), raised, im.frameAfterRaise(s.frames, raised.log[len(raised.log)-1]), s.ghost)
		}
		with("die", im.die(s.rt, 200+s.clock, s.clock), s.frames, s.ghost)
	} else {
		with("catch", im.clear(s.rt), s.frames, s.ghost)
	}
	// Enter a handler/finalizer frame: saveError then clear.
	with("enter", im.clear(s.rt),
		append(slices.Clone(s.frames), s.rt), append(slices.Clone(s.ghost), s.rt.clone()))
	if n := len(s.frames); n > 0 {
		top := s.frames[n-1]
		if !s.rt.failed {
			with("exit-restore", im.restore(s.rt, top), s.frames[:n-1], s.ghost[:n-1])
		}
		with("exit-merge", im.merge(s.rt, top), s.frames[:n-1], s.ghost[:n-1])
	}
	return out
}

func slotStep(prev slotState, label string, cur slotState) error {
	n := len(prev.ghost)
	switch label {
	case "exit-restore":
		// 1A: the outer state is back, bit for bit.
		if !cur.rt.equal(prev.ghost[n-1]) {
			return fmt.Errorf("restore did not reinstate the outer state: got %v, want %v", cur.rt, prev.ghost[n-1])
		}
	case "exit-merge":
		saved := prev.ghost[n-1]
		// 1B: no reason dropped, earlier reasons first.
		if want := slices.Concat(saved.log, prev.rt.log); !slices.Equal(cur.rt.log, want) {
			return fmt.Errorf("merged log %v, want chronological %v", cur.rt.log, want)
		}
		if saved.failed && (cur.rt.tag != saved.tag || cur.rt.val != saved.val || !cur.rt.failed) {
			return fmt.Errorf("merge clobbered the primary slot: got (%d,%d), want (%d,%d)",
				cur.rt.tag, cur.rt.val, saved.tag, saved.val)
		}
		if cur.rt.failed != (saved.failed || prev.rt.failed) {
			return fmt.Errorf("merge lost the failed bit")
		}
	}
	return nil
}

func slotInvariant(s slotState) error {
	// Isolation: nothing the inner region does may alter a saved frame.
	for i := range s.frames {
		if !s.frames[i].equal(s.ghost[i]) {
			return fmt.Errorf("saved frame %d was clobbered: %v, saved as %v", i, s.frames[i], s.ghost[i])
		}
	}
	if s.rt.failed != (len(s.rt.log) > 0) {
		return fmt.Errorf("failed=%v but log=%v", s.rt.failed, s.rt.log)
	}
	for i := 1; i < len(s.rt.log); i++ {
		if s.rt.log[i-1].stamp >= s.rt.log[i].stamp {
			return fmt.Errorf("log is not chronological: %v", s.rt.log)
		}
	}
	// The slot always names the primary (first) reason.
	if s.rt.failed && (s.rt.tag != s.rt.log[0].tag || s.rt.val != s.rt.log[0].val) {
		return fmt.Errorf("slot (%d,%d) is not the primary reason %v", s.rt.tag, s.rt.val, s.rt.log[0])
	}
	return nil
}
