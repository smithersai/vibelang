package proofs

import "fmt"

// Theorem 3 model: the owner and two OS worker threads run two batches on one
// SharedArrayBuffer, interleaved one atomic operation at a time. It is the
// protocol of bunemit/rtlib/pool.go and packages/aot-runtime/src/pool.ts:
// the owner bumps SAB_GEN to an odd value, waits until every worker is
// parked, rewrites the header (SAB_CANCEL reset included) and only then
// publishes the next even generation. Header words are int32, as in the SAB.

type poolBug int

const (
	poolBugNone poolBug = iota
	poolBugRacyClaim
	poolBugOverlappingSlices
	poolBugCancelReset
	poolBugIgnoreCancel
	poolBugNoQuiesce
	poolBugRereadBeforeUnpark
	poolBugResetBeforeFence
)

const (
	poolWorkers = 2
	poolTasks   = 2
	poolStride  = 2
	poolBatches = 2

	// Owner program counters.
	ownIdle    = 0 // next: bump GEN to odd
	ownQuiesce = 1 // next: observe READY == workers
	ownReset   = 2 // next: rewrite the header
	ownPublish = 3 // next: bump GEN to even, notify
	ownWait    = 4 // next: observe DONE >= TOTAL

	// Worker program counters.
	wkUnparked = 0 // next: READY += 1
	wkParked   = 1 // next: woken by a new GEN, READY -= 1
	wkReread   = 2 // next: re-read GEN
	wkClaim    = 3 // next: fetch-add NEXT
	wkPoll     = 4 // next: load CANCEL
	wkRun      = 5 // next: run the task, write its slice
	wkDone     = 6 // next: DONE += 1
	wkStore    = 7 // racy-claim bug only: write back NEXT
)

// poolState is a comparable value: every field is a scalar or fixed array.
type poolState struct {
	gen, next, total, cancel, done, ready int32
	pcO, batches                          int8
	cancelled                             bool // the parent already cancelled this run
	pc                                    [poolWorkers]int8
	idx, seen                             [poolWorkers]int32
	polled                                [poolWorkers]int32
	// owner[b] is 1 + the worker that wrote output byte b in this batch.
	owner [poolTasks * poolStride]int8
	// Ghost flags the properties read.
	race         bool
	ranCancelled bool
	badIndex     bool
}

func workerPoolModel(bug poolBug) model[poolState] {
	return model[poolState]{
		name:      fmt.Sprintf("theorem3/worker-pool/bug=%d", bug),
		inits:     []poolState{{}},
		next:      func(s poolState) []transition[poolState] { return poolNext(bug, s) },
		key:       func(s poolState) string { return fmt.Sprintf("%v", s) },
		step:      poolStep,
		invariant: poolInvariant,
	}
}

func poolNext(bug poolBug, s poolState) []transition[poolState] {
	var out []transition[poolState]
	if label, n, ok := ownerStep(bug, s); ok {
		out = append(out, transition[poolState]{label, n})
	}
	if s.pcO == ownWait && !s.cancelled {
		n := s
		n.cancel, n.cancelled = 1, true
		out = append(out, transition[poolState]{"parent-cancel", n})
	}
	for w := range poolWorkers {
		out = append(out, workerSteps(bug, s, w)...)
	}
	return out
}

// nextGen is (GEN + 1) & 0x3fffffff: it flips the parity and stays >= 0.
func nextGen(g int32) int32 { return (g + 1) & 0x3fffffff }

func resetHeader(n poolState) poolState {
	n.cancel, n.total, n.done, n.next = 0, poolTasks, 0, 0
	n.owner = [poolTasks * poolStride]int8{}
	return n
}

func ownerStep(bug poolBug, s poolState) (string, poolState, bool) {
	n := s
	switch s.pcO {
	case ownIdle:
		if s.batches == poolBatches {
			return "", s, false
		}
		n.batches++
		if bug == poolBugResetBeforeFence {
			// The pre-fix protocol: reset first, publish second, no quiesce.
			n = resetHeader(n)
			n.pcO = ownPublish
			return "o-reset", n, true
		}
		n.gen, n.pcO = nextGen(s.gen), ownQuiesce
		return "o-begin", n, true
	case ownQuiesce:
		if s.ready < poolWorkers && bug != poolBugNoQuiesce {
			return "", s, false
		}
		n.pcO = ownReset
		return "o-parked", n, true
	case ownReset:
		n = resetHeader(n)
		n.pcO = ownPublish
		return "o-reset", n, true
	case ownPublish:
		n.gen, n.pcO = nextGen(s.gen), ownWait
		return "o-publish", n, true
	}
	if s.done < s.total {
		return "", s, false
	}
	n.pcO = ownIdle
	return "o-finish", n, true
}

func workerSteps(bug poolBug, s poolState, w int) []transition[poolState] {
	n := s
	one := func(label string) []transition[poolState] {
		return []transition[poolState]{{fmt.Sprintf("w%d-%s", w, label), n}}
	}
	switch s.pc[w] {
	case wkUnparked:
		n.ready++
		n.pc[w] = wkParked
		return one("park")
	case wkParked:
		if s.gen == s.seen[w] {
			return nil // Atomics.wait(GEN, seen) blocks
		}
		n.ready--
		n.pc[w] = wkReread
		if bug == poolBugRereadBeforeUnpark {
			// Wrong order: the generation is read while still counted parked.
			n.ready++
			n.seen[w] = s.gen
			if s.gen%2 != 0 {
				return one("peek-odd")
			}
			n.ready--
			n.pc[w] = wkClaim
		}
		return one("unpark")
	case wkReread:
		n.seen[w] = s.gen
		n.pc[w] = wkClaim
		if s.gen < 0 || s.gen%2 != 0 {
			n.pc[w] = wkUnparked
		}
		return one("reread")
	case wkClaim:
		return one(claim(bug, &n, w))
	case wkStore:
		n.next = s.idx[w] + 1
		n.pc[w] = afterClaim(s, w)
		return one("store-next")
	case wkPoll:
		n.polled[w] = s.cancel
		n.pc[w] = wkRun
		if s.cancel != 0 && bug != poolBugIgnoreCancel {
			n.pc[w] = wkDone
		}
		return one("poll")
	case wkRun:
		ok := runTask(bug, n, w, false)
		failed := runTask(bug, n, w, true)
		return []transition[poolState]{{fmt.Sprintf("w%d-run", w), ok}, {fmt.Sprintf("w%d-run-fail", w), failed}}
	}
	n.done++
	n.pc[w] = wkClaim
	return one("done")
}

func afterClaim(s poolState, w int) int8 {
	if s.idx[w] < 0 || s.idx[w] >= s.total {
		return wkUnparked
	}
	return wkPoll
}

// claim is Atomics.add(ctrl, SAB_NEXT, 1). The racy bug splits it into a
// plain read and a later plain write.
func claim(bug poolBug, n *poolState, w int) string {
	n.idx[w] = n.next
	if bug == poolBugRacyClaim {
		n.pc[w] = wkStore
		return "load-next"
	}
	n.next++
	n.pc[w] = afterClaim(*n, w)
	return "claim"
}

// runTask writes the task's output slice. A failing task stores CANCEL := 1.
func runTask(bug poolBug, n poolState, w int, fails bool) poolState {
	i := n.idx[w]
	if i < 0 || i >= poolTasks {
		n.badIndex = true
	} else {
		lo := int(i) * poolStride
		if bug == poolBugOverlappingSlices {
			lo = int(i)
		}
		for b := lo; b < lo+poolStride; b++ {
			if n.owner[b] != 0 && n.owner[b] != int8(w+1) {
				n.race = true
			}
			n.owner[b] = int8(w + 1)
		}
	}
	if n.polled[w] != 0 {
		n.ranCancelled = true
	}
	if fails {
		n.cancel = 1
	} else if bug == poolBugCancelReset {
		n.cancel = 0
	}
	n.pc[w] = wkDone
	return n
}

func claiming(s poolState) int {
	for w := range poolWorkers {
		if s.pc[w] >= wkClaim {
			return w
		}
	}
	return -1
}

func poolStep(prev poolState, label string, cur poolState) error {
	if prev.cancel == 1 && cur.cancel == 0 {
		// 3B: only the fenced owner reset may clear the flag.
		if label != "o-reset" {
			return fmt.Errorf("cancel flag is not monotone: %s stored 0 over 1 in generation %d", label, prev.gen)
		}
	}
	if label == "o-reset" {
		if w := claiming(prev); w >= 0 || prev.gen%2 == 0 {
			return fmt.Errorf("header reset inside a live generation (gen=%d, claiming worker %d): cancel flag not monotone", prev.gen, w)
		}
	}
	if prev.gen != cur.gen && (prev.gen%2 == 0) == (cur.gen%2 == 0) {
		return fmt.Errorf("generation %d -> %d kept its parity", prev.gen, cur.gen)
	}
	return nil
}

func poolInvariant(s poolState) error {
	if s.race {
		return fmt.Errorf("data race: two workers wrote one output byte in a batch (owner=%v)", s.owner)
	}
	if s.badIndex {
		return fmt.Errorf("data race: a worker ran a task index outside [0, total)")
	}
	if s.ranCancelled {
		return fmt.Errorf("a worker observed cancellation and still ran its task")
	}
	if w := claiming(s); w >= 0 && (s.pcO == ownReset || s.pcO == ownPublish) {
		return fmt.Errorf("worker %d is in its claim loop during the header reset", w)
	}
	if s.next < 0 || s.next > s.total+poolWorkers*poolBatches {
		return fmt.Errorf("int32 cursor %d left [0, total + claims]", s.next)
	}
	if s.gen < 0 {
		return fmt.Errorf("generation %d collides with the shutdown value", s.gen)
	}
	if s.cancel != 0 && s.cancel != 1 {
		return fmt.Errorf("cancel flag %d is neither 0 nor 1", s.cancel)
	}
	return nil
}
