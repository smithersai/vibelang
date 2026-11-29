package proofs

import (
	"fmt"
	"slices"
	"testing"
)

// slotState runs both runtimes and the abstract Cause in lockstep. pf/ef are
// the save stacks of the two runtimes; sf is the abstract one.
type slotState struct {
	pkg   pkgRT
	em    emRT
	spec  []reason
	pf    []pkgRT
	ef    []emRT
	sf    [][]reason
	clock int
}

func errorSlotModel(bug slotBug) model[slotState] {
	return model[slotState]{
		name:      fmt.Sprintf("theorem1/error-slot/bug=%d", bug),
		inits:     slotInits(bug),
		next:      func(s slotState) []transition[slotState] { return slotNext(bug, s) },
		key:       func(s slotState) string { return fmt.Sprintf("%v", s) },
		step:      func(slotState, string, slotState) error { return nil },
		invariant: slotInvariant,
	}
}

// slotInits is every state reachable in at most two steps, so depth-5
// exploration covers every operation sequence of up to 7 steps.
func slotInits(bug slotBug) []slotState {
	inits := []slotState{{}}
	frontier := inits
	for round := 0; round < 2; round++ {
		var next []slotState
		for _, s := range frontier {
			for _, tr := range slotNext(bug, s) {
				next = append(next, tr.next)
			}
		}
		inits = append(inits, next...)
		frontier = next
	}
	return inits
}

func slotNext(bug slotBug, s slotState) []transition[slotState] {
	p, e := pkgImpl{bug}, emImpl{bug}
	var out []transition[slotState]
	add := func(label string, n slotState) {
		n.clock = s.clock + 1
		out = append(out, transition[slotState]{label, n})
	}
	v := 100 + s.clock
	raise := func(label string, r reason, pkg pkgRT, em emRT) {
		n := s
		n.pkg, n.em, n.spec = pkg, em, append(slices.Clone(s.spec), r)
		n.pf = aliasTop(bug, s.pf, r)
		add(label, n)
	}
	for _, tag := range []int{1, 2} {
		raise(fmt.Sprintf("fail(%d)", tag), reason{'F', tag, v}, p.fail(s.pkg, tag, v), e.fail(s.em, tag, v))
		if !s.pkg.failed {
			raise(fmt.Sprintf("throw(%d)", tag), reason{'F', tag, v}, p.fail(s.pkg, tag, v), e.throwInline(s.em, tag, v))
		}
	}
	raise("die", reason{'D', 0, v}, p.die(s.pkg, v), e.die(s.em, v))
	raise("interrupt", reason{'I', 0, v}, p.interrupt(s.pkg, v), e.interrupt(s.em, v))
	if s.pkg.failed {
		n := s
		n.pkg, n.em, n.spec = pkgRT{}, e.clear(s.em), nil
		add("catch", n)
	}
	n := s
	n.pf, n.ef = append(slices.Clone(s.pf), s.pkg), append(slices.Clone(s.ef), e.save(s.em))
	n.sf = append(slices.Clone(s.sf), s.spec)
	live := s.em
	if live.failed {
		live = e.boxed(live) // saveError() calls error() on the live state
	}
	n.pkg, n.em, n.spec = pkgRT{}, e.clear(live), nil
	add("enter", n)
	if k := len(s.pf); k > 0 {
		pop := func(label string, pkg pkgRT, em emRT, spec []reason) {
			n := s
			n.pkg, n.em, n.spec = pkg, em, spec
			n.pf, n.ef, n.sf = s.pf[:k-1], s.ef[:k-1], s.sf[:k-1]
			add(label, n)
		}
		if !s.pkg.failed {
			pop("exit-restore", p.restore(s.pkg, s.pf[k-1]), e.restore(s.em, s.ef[k-1]), s.sf[k-1])
		}
		pop("exit-merge", p.merge(s.pkg, s.pf[k-1]), e.merge(s.em, s.ef[k-1]), slices.Concat(s.sf[k-1], s.spec))
	}
	return out
}

// aliasTop is the shared-log bug: a raise writes into the innermost saved
// frame's log, as an array shared by reference would.
func aliasTop(bug slotBug, frames []pkgRT, r reason) []pkgRT {
	k := len(frames)
	if bug != slotBugSharedLog || k == 0 || len(frames[k-1].log) == 0 {
		return frames
	}
	out := slices.Clone(frames)
	out[k-1].log = slices.Clone(out[k-1].log)
	out[k-1].log[0] = r
	return out
}

func slotInvariant(s slotState) error {
	e := emImpl{}
	if got := s.pkg.reasons(); !slices.Equal(got, s.spec) {
		return fmt.Errorf("rt.ts reasons %v, Cause is %v", got, s.spec)
	}
	if got := e.reasons(s.em); !slices.Equal(got, s.spec) {
		return fmt.Errorf("emitted reasons %v, Cause is %v", got, s.spec)
	}
	if !s.pkg.failed && (s.pkg.tag != 0 || len(s.pkg.log) != 0) {
		return fmt.Errorf("rt.ts clean state carries %+v", s.pkg)
	}
	if s.pkg.failed && len(s.pkg.log) == 0 && s.pkg.tag <= 0 {
		return fmt.Errorf("rt.ts unboxed state holds non-typed tag %d", s.pkg.tag)
	}
	for i := range s.pf {
		if !slices.Equal(s.pf[i].reasons(), s.sf[i]) {
			return fmt.Errorf("saved frame %d was clobbered: %v, saved as %v", i, s.pf[i].reasons(), s.sf[i])
		}
	}
	if len(s.spec) == 0 {
		return nil
	}
	tag, val := registers(primaryOf(s.spec))
	if s.pkg.tag != tag || s.pkg.obj != val {
		return fmt.Errorf("rt.ts dispatch (%d,%d), class rule gives (%d,%d) for %v", s.pkg.tag, s.pkg.obj, tag, val, s.spec)
	}
	if s.em.tag != tag {
		return fmt.Errorf("emitted dispatch tag %d, class rule gives %d", s.em.tag, tag)
	}
	if tag > 0 && s.em.pay != val {
		return fmt.Errorf("emitted payload register %d, dispatch payload is %d", s.em.pay, val)
	}
	return nil
}

func TestModelCheckTheorem1ErrorSlot(t *testing.T) {
	mustHold(t, errorSlotModel(slotBugNone))
	for bug, want := range map[slotBug]string{
		slotBugNoRestore:            "reasons",
		slotBugMergeDropsLater:      "reasons",
		slotBugMergeReversed:        "reasons",
		slotBugSharedLog:            "saved frame",
		slotBugSecondFailOverwrites: "rt.ts dispatch",
		slotBugRestoreClearsDefects: "rt.ts reasons",
		slotBugRestoreLivePayload:   "payload register",
		slotBugBoxKeepsDefects:      "emitted reasons",
		slotBugLaterFailOutranksDie: "rt.ts dispatch",
	} {
		mustRefute(t, errorSlotModel(bug), want)
	}
}

// slotTraceVector is one operation sequence with the primary reason both
// runtimes must report: first Die, else first Interrupt, else first Fail.
type slotTraceVector struct {
	name    string
	ops     []reason
	wantTag int
	wantVal int
}

// TestErrorSlotTraceVectors runs fixed traces through both runtimes and
// checks the outcomes rt.ts documents: primary reason and full Cause.
func TestErrorSlotTraceVectors(t *testing.T) {
	A, B := reason{'F', 1, 10}, reason{'F', 2, 20}
	D, I := reason{'D', 0, 30}, reason{'I', 0, 40}
	vectors := []slotTraceVector{
		{"Fail(A);Fail(B)", []reason{A, B}, 1, 10},
		{"Die;Fail(A)", []reason{D, A}, tagDie, 30},
		{"Fail(A);Die", []reason{A, D}, tagDie, 30},
		{"Interrupt;Die", []reason{I, D}, tagDie, 30},
		{"Interrupt;Fail(B);Die", []reason{I, B, D}, tagDie, 30},
		{"Die;Interrupt", []reason{D, I}, tagDie, 30},
		{"Fail(A);Interrupt", []reason{A, I}, tagInterrupt, 0},
		{"Interrupt;Fail(A)", []reason{I, A}, tagInterrupt, 0},
	}
	p, e := pkgImpl{}, emImpl{}
	for _, v := range vectors {
		pkg, em := pkgRT{}, emRT{}
		for _, r := range v.ops {
			switch r.kind {
			case 'F':
				pkg, em = p.fail(pkg, r.tag, r.val), e.fail(em, r.tag, r.val)
			case 'D':
				pkg, em = p.die(pkg, r.val), e.die(em, r.val)
			default:
				pkg, em = p.interrupt(pkg, r.val), e.interrupt(em, r.val)
			}
		}
		if pkg.tag != v.wantTag || pkg.obj != v.wantVal || em.tag != v.wantTag {
			t.Fatalf("%s: dispatch rt.ts (%d,%d) emitted %d, want (%d,%d)", v.name, pkg.tag, pkg.obj, em.tag, v.wantTag, v.wantVal)
		}
		if !slices.Equal(pkg.reasons(), v.ops) || !slices.Equal(e.reasons(em), v.ops) {
			t.Fatalf("%s: reasons %v / %v, want %v", v.name, pkg.reasons(), e.reasons(em), v.ops)
		}
		// Merge: the same trace split into a body and a finalizer half.
		for cut := 1; cut < len(v.ops); cut++ {
			body, fin := replay(v.ops[:cut]), replay(v.ops[cut:])
			m := p.merge(fin, body)
			if m.tag != v.wantTag || m.obj != v.wantVal || !slices.Equal(m.reasons(), v.ops) {
				t.Fatalf("%s split at %d: merge gives (%d,%d) %v", v.name, cut, m.tag, m.obj, m.reasons())
			}
		}
	}
	t.Logf("theorem1/trace-vectors: %d vectors, both runtimes and every merge split agree with rt.ts", len(vectors))
}

func replay(ops []reason) pkgRT {
	p, r := pkgImpl{}, pkgRT{}
	for _, op := range ops {
		switch op.kind {
		case 'F':
			r = p.fail(r, op.tag, op.val)
		case 'D':
			r = p.die(r, op.val)
		default:
			r = p.interrupt(r, op.val)
		}
	}
	return r
}
