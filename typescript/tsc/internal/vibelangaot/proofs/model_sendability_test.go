package proofs

import (
	"fmt"
	"testing"
)

// Theorem 3 model: two OS worker threads draining one batch of a
// SharedArrayBuffer pool, interleaved one atomic action at a time.

type poolBug int

const (
	poolBugNone poolBug = iota
	poolBugRacyClaim
	poolBugOverlappingSlices
	poolBugCancelReset
	poolBugIgnoreCancel
)

const (
	poolWorkers = 2
	poolTasks   = 3
	poolStride  = 2
	poolOffset  = SABHeaderBytes

	pcIdle    = 0 // ready to claim a task
	pcClaimed = 1 // holds idx, must poll the cancel flag
	pcRun     = 2 // polled 0, will write its output slice
	pcDone    = 3 // left the batch
)

// poolState is a comparable value: every field is a scalar or fixed array.
type poolState struct {
	gen, next, cancel, done, errFlag int
	pc, idx, observed                [poolWorkers]int
	// owner[b] is 1 + the worker that wrote output byte b this generation.
	owner [poolTasks * poolStride]int
	// Ghost fields the properties read.
	race         bool
	wroteOutside bool
	ranCancelled bool
}

func workerPoolModel(bug poolBug) model[poolState] {
	fresh := poolState{}
	cancelled := poolState{cancel: 1}
	lastTask := poolState{next: poolTasks - 1}
	bothClaimed := poolState{next: 2, pc: [poolWorkers]int{pcClaimed, pcClaimed}, idx: [poolWorkers]int{0, 1}}
	bothRunning := poolState{next: 2, pc: [poolWorkers]int{pcRun, pcRun}, idx: [poolWorkers]int{0, 1}}
	secondGen := poolState{gen: 1, next: 1, pc: [poolWorkers]int{pcRun, pcIdle}}
	return model[poolState]{
		name:      fmt.Sprintf("theorem3/worker-pool/bug=%d", bug),
		inits:     poolInits(bug, []poolState{fresh, cancelled, lastTask, bothClaimed, bothRunning, secondGen}),
		next:      func(s poolState) []transition[poolState] { return poolNext(bug, s) },
		key:       func(s poolState) string { return fmt.Sprintf("%v", s) },
		step:      poolStep,
		invariant: poolInvariant,
	}
}

// poolInits adds every one-step successor of the seed states, so depth-5
// exploration covers interleavings of up to 6 atomic actions.
func poolInits(bug poolBug, seeds []poolState) []poolState {
	inits := append([]poolState(nil), seeds...)
	for _, s := range seeds {
		for _, tr := range poolNext(bug, s) {
			inits = append(inits, tr.next)
		}
	}
	return inits
}

func poolNext(bug poolBug, s poolState) []transition[poolState] {
	var out []transition[poolState]
	add := func(label string, n poolState) { out = append(out, transition[poolState]{label, n}) }
	for w := 0; w < poolWorkers; w++ {
		switch s.pc[w] {
		case pcIdle:
			add(fmt.Sprintf("w%d:claim", w), poolClaim(bug, s, w))
		case pcClaimed:
			add(fmt.Sprintf("w%d:poll", w), poolPoll(bug, s, w))
		case pcRun:
			add(fmt.Sprintf("w%d:write", w), poolWrite(bug, s, w))
			n := s // the task fails: fail-fast sibling cancellation
			n.errFlag, n.cancel, n.pc[w] = 1, 1, pcDone
			add(fmt.Sprintf("w%d:fail-fast", w), n)
		}
	}
	if s.cancel == 0 {
		n := s
		n.cancel = 1
		add("parent:cancel", n)
	}
	if poolBatchOver(s) {
		add("parent:new-batch", poolState{gen: s.gen + 1})
	}
	return out
}

func poolBatchOver(s poolState) bool {
	for w := 0; w < poolWorkers; w++ {
		if s.pc[w] != pcDone {
			return false
		}
	}
	return true
}

// poolClaim is Atomics.add(header, SABWordNextTask, 1).
func poolClaim(bug poolBug, s poolState, w int) poolState {
	n := s
	n.idx[w] = s.next
	if bug != poolBugRacyClaim || w != 0 {
		n.next++ // racy variant: worker 0 reads the cursor without bumping it
	}
	if n.idx[w] >= poolTasks {
		n.pc[w] = pcDone
	} else {
		n.pc[w] = pcClaimed
	}
	return n
}

// poolPoll is Atomics.load(header, SABWordCancelFlag).
func poolPoll(bug poolBug, s poolState, w int) poolState {
	n := s
	n.observed[w] = s.cancel
	if s.cancel == 1 && bug != poolBugIgnoreCancel {
		n.pc[w] = pcDone
	} else {
		n.pc[w] = pcRun
	}
	return n
}

// poolWrite stores the task result into outputOffset + idx*outputStride.
func poolWrite(bug poolBug, s poolState, w int) poolState {
	n := s
	width := poolStride
	if bug == poolBugOverlappingSlices {
		width = poolStride + 1 // wrong: spills into the next task's slice
	}
	if n.observed[w] == 1 {
		n.ranCancelled = true
	}
	start := poolOffset + s.idx[w]*poolStride
	for addr := start; addr < start+width; addr++ {
		b := addr - poolOffset
		if addr < SABHeaderBytes || b >= len(n.owner) {
			n.wroteOutside = true
			continue
		}
		if n.owner[b] != 0 {
			n.race = true
		}
		n.owner[b] = w + 1
	}
	n.done++
	n.pc[w] = pcIdle
	if bug == poolBugCancelReset {
		n.cancel = 0 // wrong: a worker clears the flag
	}
	return n
}

func poolStep(prev poolState, label string, cur poolState) error {
	// 3B: monotone 0 -> 1 inside a generation; a reset needs a new one.
	if cur.gen == prev.gen && cur.cancel < prev.cancel {
		return fmt.Errorf("cancel flag not monotone in generation %d: %d -> %d", cur.gen, prev.cancel, cur.cancel)
	}
	if cur.gen != prev.gen && (cur.gen != prev.gen+1 || cur.cancel != 0 || label != "parent:new-batch") {
		return fmt.Errorf("bad generation change %d -> %d via %s", prev.gen, cur.gen, label)
	}
	// 3B: every worker polling after the flag is set observes it and stops.
	for w := 0; w < poolWorkers; w++ {
		if label == fmt.Sprintf("w%d:poll", w) && prev.cancel == 1 && (cur.observed[w] != 1 || cur.pc[w] != pcDone) {
			return fmt.Errorf("worker %d observed cancellation but kept working", w)
		}
	}
	return nil
}

func poolInvariant(s poolState) error {
	if s.cancel != 0 && s.cancel != 1 {
		return fmt.Errorf("cancel flag %d", s.cancel)
	}
	// 3A: no byte is written twice, by anyone, within a generation.
	if s.race {
		return fmt.Errorf("data race: two task writes hit the same output byte (owners %v)", s.owner)
	}
	if s.wroteOutside {
		return fmt.Errorf("data race: a task wrote outside the output region")
	}
	if s.ranCancelled {
		return fmt.Errorf("a worker that observed cancellation ran its task")
	}
	// 3A: the atomic cursor gives each live task index to one worker.
	if s.pc[0] != pcIdle && s.pc[0] != pcDone && s.pc[1] != pcIdle && s.pc[1] != pcDone && s.idx[0] == s.idx[1] {
		return fmt.Errorf("data race: both workers claimed task %d", s.idx[0])
	}
	return nil
}

// capKind mirrors vibelangaot.SendabilityKind.
type capKind int

const (
	kindPure capKind = iota + 1
	kindValue
	kindMutableCapture
	kindService
)

type binding struct{ mutable, service, sendableService bool }

func classifyCaptures(bindings []binding, captures uint) capKind {
	kind := kindPure
	for i, b := range bindings {
		if captures&(1<<i) == 0 {
			continue
		}
		switch {
		case b.mutable:
			return kindMutableCapture
		case b.service && !b.sendableService:
			kind = kindService
		case kind == kindPure:
			kind = kindValue
		}
	}
	return kind
}

// TestSendabilityCheckerExhaustive enumerates every program of three bindings
// (each with every mutable/service/sendable-service combination) and every
// pair of task capture sets, and checks Obligation 3A on all of them.
func TestSendabilityCheckerExhaustive(t *testing.T) {
	const nb = 3
	programs, pairs, acceptedPairs, rejected := 0, 0, 0, 0
	for mask := 0; mask < 1<<(3*nb); mask++ {
		bindings := make([]binding, nb)
		for i := range bindings {
			bits := mask >> (3 * i)
			bindings[i] = binding{bits&1 != 0, bits&2 != 0, bits&4 != 0}
		}
		programs++
		for c1 := uint(0); c1 < 1<<nb; c1++ {
			for c2 := uint(0); c2 < 1<<nb; c2++ {
				pairs++
				k1, k2 := classifyCaptures(bindings, c1), classifyCaptures(bindings, c2)
				if k1 > kindValue || k2 > kindValue {
					rejected++
					continue
				}
				acceptedPairs++
				for i, b := range bindings {
					captured := (c1|c2)&(1<<i) != 0
					if captured && (b.mutable || (b.service && !b.sendableService)) {
						t.Fatalf("accepted tasks %03b/%03b capture non-sendable binding %d of %+v", c1, c2, i, bindings)
					}
				}
			}
		}
	}
	t.Logf("theorem3/sendability-checker: programs=%d task-pairs=%d accepted=%d rejected=%d counterexamples=0",
		programs, pairs, acceptedPairs, rejected)
	if acceptedPairs == 0 || rejected == 0 {
		t.Fatalf("degenerate enumeration: accepted=%d rejected=%d", acceptedPairs, rejected)
	}
}
