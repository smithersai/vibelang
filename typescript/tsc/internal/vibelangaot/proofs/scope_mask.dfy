// Theorem 2 -- LIFO Scope Unwinding & Uninterruptible Mask Restoration
// (spec/proof-obligations.md).
//
// State: rt = (uninterruptible, interrupted, scopes). scopes holds finalizer
// identities; the top of the stack is the last element. The same model is
// checked by Z3 in scope_mask.smt2 and explored in model_check_test.go.
module ScopeMask {
  datatype Rt = Rt(uninterruptible: nat, interrupted: bool, scopes: seq<int>)

  predicate Deliverable(rt: Rt) {
    rt.interrupted && rt.uninterruptible == 0
  }

  // An interrupt request only raises the pending flag.
  function Interrupt(rt: Rt): Rt {
    rt.(interrupted := true)
  }

  function EnterMask(rt: Rt): Rt {
    rt.(uninterruptible := rt.uninterruptible + 1)
  }

  function ExitMask(rt: Rt): Rt
    requires rt.uninterruptible >= 1
  {
    rt.(uninterruptible := rt.uninterruptible - 1)
  }

  // closeTo(mark). arrivals[i] says an interrupt arrives while finalizer i
  // runs. trace records the finalizers invoked, in order; masks records the
  // mask depth each one ran under.
  method CloseTo(rt: Rt, mark: nat, arrivals: seq<bool>)
    returns (out: Rt, ghost trace: seq<int>, ghost masks: seq<nat>)
    requires mark <= |rt.scopes|
    requires |arrivals| == |rt.scopes|
    // 2A: strict LIFO, and exactly the scopes above mark are closed.
    ensures out.scopes == rt.scopes[..mark]
    ensures |trace| == |rt.scopes| - mark
    ensures forall j :: 0 <= j < |trace| ==> trace[j] == rt.scopes[|rt.scopes| - 1 - j]
    // 2B: every finalizer ran masked; the depth is restored exactly.
    ensures |masks| == |trace|
    ensures forall j :: 0 <= j < |masks| ==> masks[j] >= 1
    ensures out.uninterruptible == rt.uninterruptible
    // 2C: interrupts are recorded, never lost, and deliverable at depth 0.
    ensures rt.interrupted ==> out.interrupted
    ensures forall i :: mark <= i < |rt.scopes| && arrivals[i] ==> out.interrupted
    ensures out.interrupted && rt.uninterruptible == 0 ==> Deliverable(out)
    ensures rt.uninterruptible > 0 ==> !Deliverable(out)
  {
    var cur := EnterMask(rt);
    trace := [];
    masks := [];
    while |cur.scopes| > mark
      invariant mark <= |cur.scopes| <= |rt.scopes|
      invariant cur.scopes == rt.scopes[..|cur.scopes|]
      invariant cur.uninterruptible == rt.uninterruptible + 1
      invariant !Deliverable(cur)
      invariant |trace| == |rt.scopes| - |cur.scopes|
      invariant forall j :: 0 <= j < |trace| ==> trace[j] == rt.scopes[|rt.scopes| - 1 - j]
      invariant |masks| == |trace|
      invariant forall j :: 0 <= j < |masks| ==> masks[j] >= 1
      invariant rt.interrupted ==> cur.interrupted
      invariant forall i :: |cur.scopes| <= i < |rt.scopes| && arrivals[i] ==> cur.interrupted
      decreases |cur.scopes|
    {
      var top := |cur.scopes| - 1;
      assert cur.scopes[top] == rt.scopes[top];
      assert cur.scopes[..top] == rt.scopes[..top];
      trace := trace + [cur.scopes[top]];
      masks := masks + [cur.uninterruptible];
      if arrivals[top] {
        cur := Interrupt(cur);
      }
      cur := cur.(scopes := cur.scopes[..top]);
    }
    out := ExitMask(cur);
  }

  // 2A corollary: consecutive invocations are adjacent stack entries, the
  // upper one first.
  lemma TraceIsDescending(scopes: seq<int>, trace: seq<int>, j: nat)
    requires |trace| <= |scopes|
    requires forall q :: 0 <= q < |trace| ==> trace[q] == scopes[|scopes| - 1 - q]
    requires j + 1 < |trace|
    ensures trace[j] == scopes[|scopes| - 1 - j]
    ensures trace[j + 1] == scopes[|scopes| - 2 - j]
  {
  }

  // 2C: an interrupt arriving while masked is recorded and aborts nothing.
  lemma MaskedInterruptIsDeferred(rt: Rt)
    requires rt.uninterruptible > 0
    ensures Interrupt(rt).interrupted
    ensures !Deliverable(Interrupt(rt))
    ensures Interrupt(rt).scopes == rt.scopes
    ensures Interrupt(rt).uninterruptible == rt.uninterruptible
  {
  }

  // 2C: a pending interrupt survives every mask operation.
  lemma PendingInterruptIsSticky(rt: Rt)
    requires rt.interrupted
    requires rt.uninterruptible >= 1
    ensures EnterMask(rt).interrupted
    ensures ExitMask(rt).interrupted
    ensures Interrupt(rt).interrupted
  {
  }

  // 2C: the step that returns the mask to 0 makes the interrupt deliverable.
  lemma DeliveryWhenMaskReachesZero(rt: Rt)
    requires rt.interrupted
    requires rt.uninterruptible == 1
    ensures !Deliverable(rt)
    ensures Deliverable(ExitMask(rt))
  {
  }

  // 2C: leaving an inner mask under an outer one does not deliver.
  lemma NoDeliveryUnderOuterMask(rt: Rt)
    requires rt.interrupted
    requires rt.uninterruptible >= 2
    ensures !Deliverable(ExitMask(rt))
  {
  }
}
