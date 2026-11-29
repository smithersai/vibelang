// Theorem 1 -- Error-Slot Isolation & Non-Clobbering (spec/proof-obligations.md).
//
// Rt transcribes packages/aot-runtime/src/rt.ts: rt = (failed, errTag, errObj,
// defects). A failed state with empty defects is UNBOXED (one typed failure
// in the registers); with non-empty defects it is BOXED (defects is the whole
// chronological Cause). The registers hold the primary reason: the first Die,
// otherwise the first Interrupt, otherwise the first Fail.
//
// Em transcribes the inline payload register of the emitted runtime
// (bunemit/rtlib/core.go): restoreError reloads it from the saved error object.
// The same model is checked by Z3 in error_slot.smt2 and explored exhaustively
// in model_error_slot_check_test.go.
module ErrorSlot {
  datatype Reason = Fail(tag: int, val: int) | Die(defect: int) | Interrupt(fiberId: int)

  datatype Rt = Rt(failed: bool, errTag: int, errObj: int, defects: seq<Reason>)

  const DieTag: int := -1
  const InterruptTag: int := -2

  predicate Lower(t: int) {
    t == DieTag || t == InterruptTag
  }

  function Clean(): Rt {
    Rt(false, 0, 0, [])
  }

  // reasons(): the Cause of either representation.
  function Reasons(rt: Rt): seq<Reason> {
    if !rt.failed then []
    else if |rt.defects| > 0 then rt.defects
    else [Fail(rt.errTag, rt.errObj)]
  }

  // fail(tag, err): a later failure appends and never replaces the primary.
  function FailOp(rt: Rt, t: int, v: int): Rt {
    if !rt.failed then Rt(true, t, v, rt.defects)
    else Rt(true, rt.errTag, rt.errObj, Reasons(rt) + [Fail(t, v)])
  }

  // die(defect): a defect outranks every Fail and Interrupt recorded so far.
  function DieOp(rt: Rt, d: int): Rt {
    if !rt.failed then Rt(true, DieTag, d, [Die(d)])
    else if rt.errTag != DieTag then Rt(true, DieTag, d, Reasons(rt) + [Die(d)])
    else Rt(true, rt.errTag, rt.errObj, Reasons(rt) + [Die(d)])
  }

  // raiseInterrupt(fiber): an interruption outranks typed failures only.
  function InterruptOp(rt: Rt, f: int): Rt {
    if !rt.failed then Rt(true, InterruptTag, 0, [Interrupt(f)])
    else if !Lower(rt.errTag) then Rt(true, InterruptTag, 0, Reasons(rt) + [Interrupt(f)])
    else Rt(true, rt.errTag, rt.errObj, Reasons(rt) + [Interrupt(f)])
  }

  // clear(): a catch recovered, or a finalizer frame starts clean.
  function Clear(rt: Rt): Rt {
    Clean()
  }

  function SaveError(rt: Rt): Rt {
    if rt.failed then rt else Clean()
  }

  // restoreError(saved): four register writes from the snapshot.
  function RestoreError(rt: Rt, saved: Rt): Rt {
    Rt(saved.failed, saved.errTag, saved.errObj, saved.defects)
  }

  // other happened first. It stays primary unless the later one outranks it.
  predicate OtherWins(otherTag: int, thisTag: int) {
    otherTag == DieTag || !Lower(thisTag) || (otherTag == InterruptTag && thisTag != DieTag)
  }

  function MergeFailure(rt: Rt, other: Rt): Rt {
    if !other.failed then rt
    else if !rt.failed then RestoreError(rt, other)
    else if OtherWins(other.errTag, rt.errTag) then
      Rt(true, other.errTag, other.errObj, Reasons(other) + Reasons(rt))
    else
      Rt(true, rt.errTag, rt.errObj, Reasons(other) + Reasons(rt))
  }

  // An arbitrary inner region: any sequence of runtime operations.
  datatype Op = OpFail(t: int, v: int) | OpDie(d: int) | OpInterrupt(f: int) | OpClear

  function Apply(rt: Rt, op: Op): Rt {
    match op
    case OpFail(t, v) => FailOp(rt, t, v)
    case OpDie(d) => DieOp(rt, d)
    case OpInterrupt(f) => InterruptOp(rt, f)
    case OpClear => Clear(rt)
  }

  function Run(rt: Rt, ops: seq<Op>): Rt
    decreases |ops|
  {
    if |ops| == 0 then rt else Run(Apply(rt, ops[0]), ops[1..])
  }

  // Primary-cause precedence: Fail(A); Fail(B) keeps A and records [A, B].
  lemma SecondFailKeepsFirstPrimary(t1: int, v1: int, t2: int, v2: int)
    ensures
      var two := FailOp(FailOp(Clean(), t1, v1), t2, v2);
      two.failed && two.errTag == t1 && two.errObj == v1
      && Reasons(two) == [Fail(t1, v1), Fail(t2, v2)]
  {
    var one := FailOp(Clean(), t1, v1);
    assert Reasons(one) == [Fail(t1, v1)];
    assert [Fail(t1, v1)] + [Fail(t2, v2)] == [Fail(t1, v1), Fail(t2, v2)];
  }

  // Primary-cause precedence: a Die outranks a Fail in either order.
  lemma DieOutranksFail(t1: int, v1: int, d: int)
    requires t1 > 0
    ensures DieOp(FailOp(Clean(), t1, v1), d).errTag == DieTag
    ensures DieOp(FailOp(Clean(), t1, v1), d).errObj == d
    ensures FailOp(DieOp(Clean(), d), t1, v1).errTag == DieTag
    ensures FailOp(DieOp(Clean(), d), t1, v1).errObj == d
  {
  }

  // The two representations of one typed failure are indistinguishable.
  lemma UnboxedAndBoxedAgree(t: int, v: int, t2: int, v2: int, d: int)
    ensures
      var u := Rt(true, t, v, []);
      var b := Rt(true, t, v, [Fail(t, v)]);
      Reasons(u) == Reasons(b)
      && Reasons(FailOp(u, t2, v2)) == Reasons(FailOp(b, t2, v2))
      && FailOp(u, t2, v2).errTag == FailOp(b, t2, v2).errTag
      && Reasons(DieOp(u, d)) == Reasons(DieOp(b, d))
      && DieOp(u, d).errTag == DieOp(b, d).errTag
  {
  }

  // Obligation 1A: nested catch preservation, from any outer failure.
  lemma NestedCatchPreservesOuter(outer: Rt, t2: int, v2: int)
    requires outer.failed
    ensures
      var saved := SaveError(outer);
      var inner := FailOp(Clear(outer), t2, v2);
      var caught := Clear(inner);
      RestoreError(caught, saved) == outer
  {
  }

  // Obligation 1A, generalised: no inner operation sequence can clobber.
  lemma RestoreIsolatesAnyInnerRun(outer: Rt, ops: seq<Op>)
    requires outer.failed
    ensures RestoreError(Run(Clear(outer), ops), SaveError(outer)) == outer
    ensures Reasons(RestoreError(Run(Clear(outer), ops), SaveError(outer))) == Reasons(outer)
  {
  }

  // Obligation 1A at two nesting levels: each level is restored exactly.
  lemma TwoLevelNestingRestoresBoth(l1: Rt, t2: int, v2: int, inner2: seq<Op>)
    requires l1.failed
    ensures
      var s1 := SaveError(l1);
      var l2 := FailOp(Clear(l1), t2, v2);
      var s2 := SaveError(l2);
      var back2 := RestoreError(Run(Clear(l2), inner2), s2);
      var back1 := RestoreError(Clear(back2), s1);
      back2 == l2 && back1 == l1
  {
  }

  // Obligation 1A: the inner recovery leaves no residue.
  lemma InnerRecoveryLeavesNoResidue(rt: Rt, t2: int, v2: int, d: int)
    ensures Clear(DieOp(FailOp(Clear(rt), t2, v2), d)) == Clean()
    ensures Reasons(Clear(DieOp(FailOp(Clear(rt), t2, v2), d))) == []
  {
  }

  // Obligation 1B: body fails r1, finalizer fails r2 => Cause is [r1, r2]
  // and the body failure stays primary.
  lemma MergeBothFail(t1: int, v1: int, t2: int, v2: int)
    requires t1 > 0 && t2 > 0
    ensures
      var body := FailOp(Clean(), t1, v1);
      var fin := FailOp(Clear(body), t2, v2);
      var merged := MergeFailure(fin, SaveError(body));
      merged.failed && merged.errTag == t1 && merged.errObj == v1
      && Reasons(merged) == [Fail(t1, v1), Fail(t2, v2)]
  {
    var body := FailOp(Clean(), t1, v1);
    var fin := FailOp(Clear(body), t2, v2);
    assert Reasons(body) == [Fail(t1, v1)];
    assert Reasons(fin) == [Fail(t2, v2)];
    assert !Lower(fin.errTag);
    assert [Fail(t1, v1)] + [Fail(t2, v2)] == [Fail(t1, v1), Fail(t2, v2)];
  }

  // Obligation 1B: body fails r1, finalizer dies r2 => Cause is [r1, r2]
  // and the defect becomes primary, so no typed catch runs.
  lemma MergeFailThenDie(t1: int, v1: int, d2: int)
    requires t1 > 0
    ensures
      var body := FailOp(Clean(), t1, v1);
      var fin := DieOp(Clear(body), d2);
      var merged := MergeFailure(fin, SaveError(body));
      merged.failed && merged.errTag == DieTag && merged.errObj == d2
      && Reasons(merged) == [Fail(t1, v1), Die(d2)]
  {
    var body := FailOp(Clean(), t1, v1);
    var fin := DieOp(Clear(body), d2);
    assert Reasons(body) == [Fail(t1, v1)];
    assert Reasons(fin) == [Die(d2)];
    assert !OtherWins(body.errTag, fin.errTag);
    assert [Fail(t1, v1)] + [Die(d2)] == [Fail(t1, v1), Die(d2)];
  }

  // Obligation 1B: a later Fail never outranks an earlier Die.
  lemma MergeDieThenFail(d1: int, t2: int, v2: int)
    requires t2 > 0
    ensures
      var body := DieOp(Clean(), d1);
      var fin := FailOp(Clear(body), t2, v2);
      var merged := MergeFailure(fin, SaveError(body));
      merged.failed && merged.errTag == DieTag && merged.errObj == d1
      && Reasons(merged) == [Die(d1), Fail(t2, v2)]
  {
    var body := DieOp(Clean(), d1);
    var fin := FailOp(Clear(body), t2, v2);
    assert Reasons(body) == [Die(d1)];
    assert Reasons(fin) == [Fail(t2, v2)];
    assert [Die(d1)] + [Fail(t2, v2)] == [Die(d1), Fail(t2, v2)];
  }

  // Obligation 1B, general: zero dropped reasons, exact chronological order.
  lemma MergeIsCompleteAndChronological(rt: Rt, other: Rt)
    requires rt.failed && other.failed
    ensures
      var m := Reasons(MergeFailure(rt, other));
      m == Reasons(other) + Reasons(rt)
      && |m| == |Reasons(other)| + |Reasons(rt)|
      && (forall k :: 0 <= k < |Reasons(other)| ==> m[k] == Reasons(other)[k])
      && (forall k :: 0 <= k < |Reasons(rt)| ==> m[|Reasons(other)| + k] == Reasons(rt)[k])
  {
    assert |Reasons(other)| > 0 && |Reasons(rt)| > 0;
    assert |Reasons(other) + Reasons(rt)| > 0;
  }

  // Obligation 1B: the merged primary follows the class rule.
  lemma MergePrimaryFollowsClassRule(rt: Rt, other: Rt)
    requires rt.failed && other.failed
    ensures other.errTag == DieTag ==> MergeFailure(rt, other).errTag == DieTag
    ensures other.errTag == DieTag ==> MergeFailure(rt, other).errObj == other.errObj
    ensures rt.errTag == DieTag && other.errTag != DieTag ==> MergeFailure(rt, other).errTag == DieTag
    ensures !Lower(rt.errTag) ==> MergeFailure(rt, other).errTag == other.errTag
    ensures !Lower(rt.errTag) ==> MergeFailure(rt, other).errObj == other.errObj
  {
  }

  // A clean finalizer leaves the body failure untouched.
  lemma CleanFinalizerKeepsBodyFailure(body: Rt)
    requires body.failed
    ensures MergeFailure(Clear(body), SaveError(body)) == body
  {
  }

  // A finalizer failure after a successful body is surfaced, not swallowed.
  lemma FinalizerFailureSurfaces(t2: int, v2: int)
    ensures
      var fin := FailOp(Clear(Clean()), t2, v2);
      var m := MergeFailure(fin, SaveError(Clean()));
      m.failed && m.errTag == t2 && m.errObj == v2 && Reasons(m) == [Fail(t2, v2)]
  {
  }

  // The emitted runtime keeps a typed failure's payload in an inline register
  // beside the boxed object (objTag, objVal). An inline throw writes the
  // register only; restoreError reloads it from the saved object.
  datatype Em = Em(failed: bool, errTag: int, objTag: int, objVal: int, pay: int)

  function EmThrow(e: Em, t: int, v: int): Em {
    Em(true, t, 0, 0, v)
  }

  // error(): rebuild a stale object from the registers.
  function EmBox(e: Em): Em {
    if e.failed && e.objTag != e.errTag then e.(objTag := e.errTag, objVal := e.pay) else e
  }

  function EmClear(e: Em): Em {
    e.(failed := false, errTag := 0)
  }

  function EmRestore(e: Em, s: Em): Em {
    Em(s.failed, s.errTag, s.objTag, s.objVal,
       if s.failed && s.objTag > 0 then s.objVal else e.pay)
  }

  // Obligation 1A on the inline registers: an inner throw with the SAME tag
  // overwrites the payload register; restore brings the outer payload back.
  lemma RestoreReloadsPayloadRegister(e0: Em, t: int, v1: int, v2: int)
    requires t > 0
    ensures
      var outer := EmThrow(EmClear(e0), t, v1);
      var saved := EmBox(outer);
      var inner := EmClear(EmThrow(EmClear(saved), t, v2));
      inner.pay == v2
      && EmRestore(inner, saved).pay == v1
      && EmRestore(inner, saved).errTag == t
      && EmRestore(inner, saved).failed
  {
  }
}
