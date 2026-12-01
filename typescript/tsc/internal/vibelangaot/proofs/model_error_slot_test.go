package proofs

import "slices"

// Theorem 1 model: the rt.ts $EffectRT error slot (pkgRT) and the emitted
// bunemit/rtlib/core.go one (emRT) run side by side against an abstract Cause
// (the spec log). Both runtimes are transcribed operation by operation; the
// transition system that drives them is in model_error_slot_check_test.go.

type slotBug int

const (
	slotBugNone slotBug = iota
	slotBugNoRestore
	slotBugMergeDropsLater
	slotBugMergeReversed
	slotBugSharedLog
	slotBugSecondFailOverwrites
	slotBugRestoreClearsDefects
	slotBugRestoreLivePayload
	slotBugBoxKeepsDefects
	slotBugLaterFailOutranksDie
)

const (
	tagDie       = -1
	tagInterrupt = -2
)

// reason is one Cause reason: kind 'F' fail, 'D' die, 'I' interrupt.
type reason struct {
	kind byte
	tag  int
	val  int
}

func rank(r reason) int {
	switch r.kind {
	case 'D':
		return 3
	case 'I':
		return 2
	}
	return 1
}

// primaryOf is the class rule: first Die, else first Interrupt, else first Fail.
func primaryOf(log []reason) reason {
	best := log[0]
	for _, r := range log[1:] {
		if rank(r) > rank(best) {
			best = r
		}
	}
	return best
}

// registers returns the (errTag, errObj) a primary reason is stored as.
func registers(r reason) (int, int) {
	switch r.kind {
	case 'F':
		return r.tag, r.val
	case 'D':
		return tagDie, r.val
	}
	return tagInterrupt, 0
}

func lowerTag(t int) bool { return t == tagDie || t == tagInterrupt }

// pkgRT is rt.ts: unboxed when failed with no defects, boxed otherwise.
type pkgRT struct {
	failed bool
	tag    int
	obj    int
	log    []reason
}

func (r pkgRT) reasons() []reason {
	switch {
	case !r.failed:
		return nil
	case len(r.log) != 0:
		return r.log
	}
	return []reason{{'F', r.tag, r.obj}}
}

type pkgImpl struct{ bug slotBug }

// then is reasons().concat(x): a fresh array, never an in-place append.
func (pkgImpl) then(r pkgRT, x reason) []reason {
	return append(slices.Clone(r.reasons()), x)
}

func (im pkgImpl) fail(r pkgRT, t, v int) pkgRT {
	if !r.failed {
		return pkgRT{true, t, v, r.log}
	}
	out := pkgRT{true, r.tag, r.obj, im.then(r, reason{'F', t, v})}
	if im.bug == slotBugSecondFailOverwrites {
		out.tag, out.obj = t, v
	}
	return out
}

func (im pkgImpl) die(r pkgRT, d int) pkgRT {
	if !r.failed {
		return pkgRT{true, tagDie, d, []reason{{'D', 0, d}}}
	}
	out := pkgRT{true, r.tag, r.obj, im.then(r, reason{'D', 0, d})}
	if r.tag != tagDie {
		out.tag, out.obj = tagDie, d
	}
	return out
}

func (im pkgImpl) interrupt(r pkgRT, f int) pkgRT {
	if !r.failed {
		return pkgRT{true, tagInterrupt, 0, []reason{{'I', 0, f}}}
	}
	out := pkgRT{true, r.tag, r.obj, im.then(r, reason{'I', 0, f})}
	if !lowerTag(r.tag) {
		out.tag, out.obj = tagInterrupt, 0
	}
	return out
}

func (im pkgImpl) restore(cur, saved pkgRT) pkgRT {
	switch im.bug {
	case slotBugNoRestore:
		return cur
	case slotBugRestoreClearsDefects:
		saved.log = nil
	}
	saved.log = slices.Clone(saved.log)
	return saved
}

// merge is mergeFailure(other): other happened first.
func (im pkgImpl) merge(cur, other pkgRT) pkgRT {
	if !other.failed {
		return cur
	}
	if !cur.failed {
		return im.restore(cur, other)
	}
	out := pkgRT{true, cur.tag, cur.obj, slices.Concat(other.reasons(), cur.reasons())}
	wins := other.tag == tagDie || !lowerTag(cur.tag) || other.tag == tagInterrupt && cur.tag != tagDie
	if im.bug == slotBugLaterFailOutranksDie {
		wins = !lowerTag(other.tag) || lowerTag(cur.tag) && (other.tag == tagDie || cur.tag == tagInterrupt)
	}
	if wins {
		out.tag, out.obj = other.tag, other.obj
	}
	switch im.bug {
	case slotBugMergeDropsLater:
		out.log = slices.Clone(other.reasons())
	case slotBugMergeReversed:
		out.log = slices.Concat(cur.reasons(), other.reasons())
	}
	return out
}

// box is the emitted error object: tag 0 is $NO_ERROR.
type box struct{ tag, val int }

// emRT is the emitted runtime: clear() leaves obj and log stale; an inline
// register throw writes tag and pay and leaves obj = $NO_ERROR.
type emRT struct {
	failed bool
	tag    int
	obj    box
	pay    int
	log    []reason
}

type emImpl struct{ bug slotBug }

// boxed is error(): rebuild a stale object and drop the stale reason log.
func (im emImpl) boxed(e emRT) emRT {
	if e.failed && e.obj.tag != e.tag {
		e.obj = box{e.tag, e.pay}
		if im.bug != slotBugBoxKeepsDefects {
			e.log = nil
		}
	}
	return e
}

func (im emImpl) reasons(e emRT) []reason {
	if !e.failed {
		return nil
	}
	b := im.boxed(e)
	if len(b.log) != 0 {
		return b.log
	}
	return []reason{{'F', b.tag, b.obj.val}}
}

func (im emImpl) fail(e emRT, t, v int) emRT {
	if e.failed {
		b := im.boxed(e)
		b.log = append(slices.Clone(im.reasons(e)), reason{'F', t, v})
		return b
	}
	return emRT{true, t, box{t, v}, v, nil}
}

func (emImpl) throwInline(e emRT, t, v int) emRT {
	return emRT{true, t, box{}, v, e.log}
}

func (im emImpl) die(e emRT, d int) emRT {
	if !e.failed {
		return emRT{true, tagDie, box{tagDie, d}, e.pay, []reason{{'D', 0, d}}}
	}
	log := append(slices.Clone(im.reasons(e)), reason{'D', 0, d})
	if e.tag != tagDie {
		return emRT{true, tagDie, box{tagDie, d}, e.pay, log}
	}
	b := im.boxed(e)
	b.log = log
	return b
}

func (im emImpl) interrupt(e emRT, f int) emRT {
	if !e.failed {
		return emRT{true, tagInterrupt, box{tagInterrupt, 0}, e.pay, []reason{{'I', 0, f}}}
	}
	log := append(slices.Clone(im.reasons(e)), reason{'I', 0, f})
	if e.tag > 0 {
		return emRT{true, tagInterrupt, box{tagInterrupt, 0}, e.pay, log}
	}
	b := im.boxed(e)
	b.log = log
	return b
}

func (emImpl) clear(e emRT) emRT { e.failed, e.tag = false, 0; return e }

func (im emImpl) save(e emRT) emRT {
	if !e.failed {
		return emRT{}
	}
	return im.boxed(e)
}

func (im emImpl) restore(e, s emRT) emRT {
	out := emRT{s.failed, s.tag, s.obj, e.pay, s.log}
	if s.failed && s.obj.tag > 0 && im.bug != slotBugRestoreLivePayload {
		out.pay = s.obj.val
	}
	return out
}

func (im emImpl) merge(e, s emRT) emRT {
	if !s.failed {
		return e
	}
	if !e.failed {
		return im.restore(e, s)
	}
	first := s.log
	if len(first) == 0 {
		first = []reason{{'F', s.tag, s.obj.val}}
	}
	merged := slices.Concat(first, im.reasons(e))
	out := im.boxed(e)
	out.log = merged
	if s.tag == tagDie || e.tag > 0 || s.tag == tagInterrupt && e.tag != tagDie {
		out.tag, out.obj = s.tag, s.obj
		if s.obj.tag > 0 {
			out.pay = s.obj.val
		}
	}
	return out
}
