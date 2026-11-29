// Theorem 1 -- Error-Slot Isolation & Non-Clobbering (spec/proof-obligations.md).
//
// State: rt = (failed, errTag, errVal, defects). The slot (failed, errTag,
// errVal) is the primary failure of $EffectRT; defects is the chronological
// reason log (the fiber's Cause). The same model is checked by Z3 in
// error_slot.smt2 and explored exhaustively in model_check_test.go.
module ErrorSlot {
  datatype Reason = Fail(tag: int, val: int) | Die(defect: int) | Interrupt(fiberId: int)

  datatype Rt = Rt(failed: bool, errTag: int, errVal: int, defects: seq<Reason>)

  const DieTag: int := -1

  function Clean(): Rt {
    Rt(false, 0, 0, [])
  }

  // fail(rt, t, v): write the slot and append the reason to the log.
  function FailOp(rt: Rt, t: int, v: int): Rt {
    Rt(true, t, v, rt.defects + [Fail(t, v)])
  }

  // die(rt, v): a defect takes the slot only when no failure holds it.
  function DieOp(rt: Rt, v: int): Rt {
    Rt(true,
       if rt.failed then rt.errTag else DieTag,
       if rt.failed then rt.errVal else v,
       rt.defects + [Die(v)])
  }

  // clear(rt): a catch recovered, or a finalizer/handler frame starts clean.
  function Clear(rt: Rt): Rt {
    Clean()
  }

  function SaveError(rt: Rt): Rt {
    rt
  }

  function RestoreError(rt: Rt, saved: Rt): Rt {
    saved
  }

  // saved is the earlier (body) state, rt the later (finalizer) state.
  function MergeFailure(rt: Rt, saved: Rt): Rt {
    Rt(saved.failed || rt.failed,
       if saved.failed then saved.errTag else rt.errTag,
       if saved.failed then saved.errVal else rt.errVal,
       saved.defects + rt.defects)
  }

  // An arbitrary inner region: any sequence of runtime operations.
  datatype Op = OpFail(t: int, v: int) | OpDie(d: int) | OpClear

  function Apply(rt: Rt, op: Op): Rt {
    match op
    case OpFail(t, v) => FailOp(rt, t, v)
    case OpDie(d) => DieOp(rt, d)
    case OpClear => Clear(rt)
  }

  function Run(rt: Rt, ops: seq<Op>): Rt
    decreases |ops|
  {
    if |ops| == 0 then rt else Run(Apply(rt, ops[0]), ops[1..])
  }

  // The hazard is real: without save/restore an inner failure overwrites
  // the outer slot. This keeps Obligation 1A from being vacuous.
  lemma UnprotectedInnerFailClobbers(t1: int, v1: int, t2: int, v2: int)
    requires t1 != t2
    ensures FailOp(FailOp(Clean(), t1, v1), t2, v2).errTag != t1
  {
  }

  // Obligation 1A: nested catch preservation.
  lemma NestedCatchPreservesOuter(rt0: Rt, t1: int, v1: int, t2: int, v2: int)
    ensures
      var outer := FailOp(rt0, t1, v1);
      var saved := SaveError(outer);
      var inner := FailOp(Clear(outer), t2, v2);
      var caught := Clear(inner);
      var final := RestoreError(caught, saved);
      final == outer && final.failed && final.errTag == t1 && final.errVal == v1
  {
  }

  // Obligation 1A, generalised: no inner operation sequence can clobber.
  lemma RestoreIsolatesAnyInnerRun(rt0: Rt, t1: int, v1: int, ops: seq<Op>)
    ensures
      var outer := FailOp(rt0, t1, v1);
      RestoreError(Run(Clear(outer), ops), SaveError(outer)) == outer
  {
  }

  // Obligation 1A at two nesting levels: each level is restored exactly.
  lemma TwoLevelNestingRestoresBoth(rt0: Rt, t1: int, v1: int, t2: int, v2: int,
                                    inner2: seq<Op>)
    ensures
      var l1 := FailOp(rt0, t1, v1);
      var s1 := SaveError(l1);
      var l2 := FailOp(Clear(l1), t2, v2);
      var s2 := SaveError(l2);
      var back2 := RestoreError(Run(Clear(l2), inner2), s2);
      var back1 := RestoreError(Clear(back2), s1);
      back2 == l2 && back1 == l1
  {
  }

  // Obligation 1A: the inner recovery leaves no residue.
  lemma InnerRecoveryLeavesNoResidue(rt: Rt, t2: int, v2: int)
    ensures Clear(FailOp(Clear(rt), t2, v2)) == Clean()
  {
  }

  // Obligation 1B: body fails r1, finalizer fails r2 => Cause is [r1, r2].
  lemma MergeBothFail(t1: int, v1: int, t2: int, v2: int)
    ensures
      var body := FailOp(Clean(), t1, v1);
      var fin := FailOp(Clear(body), t2, v2);
      var merged := MergeFailure(fin, SaveError(body));
      merged.failed && merged.errTag == t1 && merged.errVal == v1
      && merged.defects == [Fail(t1, v1), Fail(t2, v2)]
  {
    var body := FailOp(Clean(), t1, v1);
    var fin := FailOp(Clear(body), t2, v2);
    assert body.defects == [Fail(t1, v1)];
    assert fin.defects == [Fail(t2, v2)];
    assert [Fail(t1, v1)] + [Fail(t2, v2)] == [Fail(t1, v1), Fail(t2, v2)];
  }

  // Obligation 1B: body fails r1, finalizer dies r2 => Cause is [r1, r2].
  lemma MergeFailThenDie(t1: int, v1: int, d2: int)
    ensures
      var body := FailOp(Clean(), t1, v1);
      var fin := DieOp(Clear(body), d2);
      var merged := MergeFailure(fin, SaveError(body));
      merged.failed && merged.errTag == t1 && merged.errVal == v1
      && merged.defects == [Fail(t1, v1), Die(d2)]
  {
    var body := FailOp(Clean(), t1, v1);
    var fin := DieOp(Clear(body), d2);
    assert body.defects == [Fail(t1, v1)];
    assert fin.defects == [Die(d2)];
    assert [Fail(t1, v1)] + [Die(d2)] == [Fail(t1, v1), Die(d2)];
  }

  // Obligation 1B, general: zero dropped reasons, exact chronological order.
  lemma MergeIsCompleteAndChronological(rt: Rt, saved: Rt)
    ensures
      var m := MergeFailure(rt, saved);
      |m.defects| == |saved.defects| + |rt.defects|
      && (forall k :: 0 <= k < |saved.defects| ==> m.defects[k] == saved.defects[k])
      && (forall k :: 0 <= k < |rt.defects| ==>
            m.defects[|saved.defects| + k] == rt.defects[k])
  {
  }

  // Obligation 1B: the earlier primary failure keeps the slot.
  lemma MergeKeepsPrimarySlot(rt: Rt, saved: Rt)
    requires saved.failed
    ensures
      var m := MergeFailure(rt, saved);
      m.failed && m.errTag == saved.errTag && m.errVal == saved.errVal
  {
  }

  // A clean finalizer leaves the body failure untouched.
  lemma CleanFinalizerKeepsBodyFailure(rt0: Rt, t1: int, v1: int)
    ensures
      var body := FailOp(rt0, t1, v1);
      MergeFailure(Clear(body), SaveError(body)) == body
  {
    var body := FailOp(rt0, t1, v1);
    assert body.defects + [] == body.defects;
  }

  // A finalizer failure after a successful body is surfaced, not swallowed.
  lemma FinalizerFailureSurfaces(t2: int, v2: int)
    ensures
      var fin := FailOp(Clear(Clean()), t2, v2);
      var m := MergeFailure(fin, SaveError(Clean()));
      m.failed && m.errTag == t2 && m.errVal == v2 && m.defects == [Fail(t2, v2)]
  {
    var fin := FailOp(Clear(Clean()), t2, v2);
    assert fin.defects == [Fail(t2, v2)];
    assert [] + fin.defects == fin.defects;
  }
}
