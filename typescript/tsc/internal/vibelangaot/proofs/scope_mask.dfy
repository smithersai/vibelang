// Theorem 2 -- LIFO Scope Unwinding & Uninterruptible Mask Restoration
// (spec/proof-obligations.md).
//
// State: rt = (uninterruptible, pending, delivered, scopes). scopes holds
// finalizer identities; the top of the stack is the last element. pending is
// pendingInterrupt, delivered counts interrupts raised into the error slot.
//
// A finalizer is not atomic: closeTo logs its invocation and its settlement
// as separate events, an interrupt may arrive between the two (the finalizer
// is suspended on a promise), and it may fail by writing the error slot, by
// throwing, or by rejecting. The close leaves through restoreMask(prev), an
// absolute write of the depth captured on entry. The same model is checked by
// Z3 in scope_mask.smt2 and explored in model_scope_mask_test.go.
module ScopeMask {
  datatype Rt = Rt(uninterruptible: nat, pending: bool, delivered: nat, scopes: seq<int>)

  // Ok, SlotFail and Throw settle synchronously. Resolve and Reject are the
  // two settlements of a finalizer that returned a promise.
  datatype Outcome = Ok | SlotFail | Throw | Resolve | Reject

  datatype Event = Invoked(id: int) | Settled(id: int)

  predicate Failed(o: Outcome) {
    o == SlotFail || o == Throw || o == Reject
  }

  predicate Deliverable(rt: Rt) {
    rt.pending && rt.uninterruptible == 0
  }

  // checkInterrupt(): deliver a deferred interrupt once the mask is 0.
  function Check(rt: Rt): Rt {
    if Deliverable(rt) then rt.(pending := false, delivered := rt.delivered + 1) else rt
  }

  // interrupt(by): deferred while masked, raised at once otherwise.
  function Interrupt(rt: Rt): Rt {
    if rt.uninterruptible > 0 then rt.(pending := true)
    else rt.(pending := false, delivered := rt.delivered + 1)
  }

  function EnterMask(rt: Rt): Rt {
    rt.(uninterruptible := rt.uninterruptible + 1)
  }

  // exitUninterruptible(): relative decrement, then poll at 0.
  function ExitMask(rt: Rt): Rt
    requires rt.uninterruptible >= 1
  {
    var x := rt.(uninterruptible := rt.uninterruptible - 1);
    if x.uninterruptible > 0 then x else Check(x)
  }

  // restoreMask(prev): absolute write of a captured depth, then poll at 0.
  function RestoreMask(rt: Rt, prev: nat): Rt {
    var x := rt.(uninterruptible := prev);
    if prev == 0 then Check(x) else x
  }

  // closeTo(mark). outcomes[i] is how finalizer i ends. arrivals[i] says an
  // interrupt arrives between the invocation and the settlement of
  // finalizer i. events is the ghost log; masks records the mask depth at
  // each event; fails counts the failures folded into the Cause; seen says an
  // interrupt was pending on entry or arrived during the close.
  method CloseTo(rt: Rt, mark: nat, outcomes: seq<Outcome>, arrivals: seq<bool>)
    returns (out: Rt, ghost events: seq<Event>, ghost masks: seq<nat>, ghost fails: nat, ghost seen: bool)
    requires mark <= |rt.scopes|
    requires |outcomes| == |rt.scopes|
    requires |arrivals| == |rt.scopes|
    // 2A: strict LIFO, every settlement directly after its own invocation,
    // exactly the scopes above mark closed, whatever each finalizer did.
    ensures out.scopes == rt.scopes[..mark]
    ensures |events| == 2 * (|rt.scopes| - mark)
    ensures forall j :: 0 <= j < |rt.scopes| - mark ==>
              events[2 * j] == Invoked(rt.scopes[|rt.scopes| - 1 - j])
              && events[2 * j + 1] == Settled(rt.scopes[|rt.scopes| - 1 - j])
    ensures fails <= |rt.scopes| - mark
    // 2B: the mask is held at every event; the depth is restored exactly.
    ensures |masks| == |events|
    ensures forall j :: 0 <= j < |masks| ==> masks[j] >= 1
    ensures out.uninterruptible == rt.uninterruptible
    // 2C: interrupts are recorded, never lost, and delivered once at depth 0.
    ensures rt.pending ==> seen
    ensures forall i :: mark <= i < |rt.scopes| && arrivals[i] ==> seen
    ensures rt.uninterruptible > 0 ==> out.delivered == rt.delivered && out.pending == seen
    ensures rt.uninterruptible == 0 && seen ==> out.delivered == rt.delivered + 1 && !out.pending
    ensures rt.uninterruptible == 0 && !seen ==> out.delivered == rt.delivered && !out.pending
  {
    var cur := EnterMask(rt);
    events := [];
    masks := [];
    fails := 0;
    seen := rt.pending;
    while |cur.scopes| > mark
      invariant mark <= |cur.scopes| <= |rt.scopes|
      invariant cur.scopes == rt.scopes[..|cur.scopes|]
      invariant cur.uninterruptible == rt.uninterruptible + 1
      invariant cur.delivered == rt.delivered
      invariant cur.pending == seen
      invariant rt.pending ==> seen
      invariant forall i :: |cur.scopes| <= i < |rt.scopes| && arrivals[i] ==> seen
      invariant |events| == 2 * (|rt.scopes| - |cur.scopes|)
      invariant forall j :: 0 <= j < |rt.scopes| - |cur.scopes| ==>
                  events[2 * j] == Invoked(rt.scopes[|rt.scopes| - 1 - j])
                  && events[2 * j + 1] == Settled(rt.scopes[|rt.scopes| - 1 - j])
      invariant fails <= |rt.scopes| - |cur.scopes|
      invariant |masks| == |events|
      invariant forall j :: 0 <= j < |masks| ==> masks[j] >= 1
      decreases |cur.scopes|
    {
      var top := |cur.scopes| - 1;
      var id := cur.scopes[top];
      assert id == rt.scopes[top];
      assert cur.scopes[..top] == rt.scopes[..top];
      // Invocation: pop, then call the finalizer under the mask.
      events := events + [Invoked(id)];
      masks := masks + [cur.uninterruptible];
      cur := cur.(scopes := cur.scopes[..top]);
      // The finalizer runs or is suspended. An interrupt may arrive now.
      if arrivals[top] {
        cur := Interrupt(cur);
        seen := true;
      }
      // Settlement: a failure is folded into the Cause and the loop goes on.
      events := events + [Settled(id)];
      masks := masks + [cur.uninterruptible];
      if Failed(outcomes[top]) {
        fails := fails + 1;
      }
    }
    out := RestoreMask(cur, rt.uninterruptible);
  }

  // 2A corollary: a finalizer settles before the next one down is invoked.
  lemma SettlementPrecedesNextInvoke(scopes: seq<int>, events: seq<Event>, j: nat)
    requires |events| == 2 * |scopes|
    requires forall q :: 0 <= q < |scopes| ==>
               events[2 * q] == Invoked(scopes[|scopes| - 1 - q])
               && events[2 * q + 1] == Settled(scopes[|scopes| - 1 - q])
    requires j + 1 < |scopes|
    ensures events[2 * j + 1] == Settled(scopes[|scopes| - 1 - j])
    ensures events[2 * j + 2] == Invoked(scopes[|scopes| - 2 - j])
  {
    assert events[2 * (j + 1)] == Invoked(scopes[|scopes| - 1 - (j + 1)]);
  }

  // 2B: restoreMask(prev) returns to prev from ANY depth a body left behind.
  lemma RestoreMaskIsAbsolute(rt: Rt, prev: nat)
    ensures RestoreMask(rt, prev).uninterruptible == prev
    ensures RestoreMask(rt, prev).scopes == rt.scopes
    ensures prev > 0 ==> RestoreMask(rt, prev).delivered == rt.delivered
    ensures prev > 0 ==> RestoreMask(rt, prev).pending == rt.pending
  {
  }

  // 2B: for a balanced region the two exits of the two runtimes coincide.
  lemma RestoreMaskEqualsExitWhenBalanced(rt: Rt)
    ensures RestoreMask(EnterMask(rt), rt.uninterruptible) == ExitMask(EnterMask(rt))
    ensures ExitMask(EnterMask(rt)).uninterruptible == rt.uninterruptible
  {
  }

  // 2C: an interrupt arriving while masked is recorded and aborts nothing.
  lemma MaskedInterruptIsDeferred(rt: Rt)
    requires rt.uninterruptible > 0
    ensures Interrupt(rt).pending
    ensures !Deliverable(Interrupt(rt))
    ensures Interrupt(rt).delivered == rt.delivered
    ensures Interrupt(rt).scopes == rt.scopes
    ensures Interrupt(rt).uninterruptible == rt.uninterruptible
  {
  }

  // 2C: every mask operation keeps a pending interrupt or delivers it.
  lemma PendingInterruptIsNeverLost(rt: Rt, prev: nat)
    requires rt.pending
    requires rt.uninterruptible >= 1
    ensures EnterMask(rt).pending
    ensures ExitMask(rt).pending || ExitMask(rt).delivered == rt.delivered + 1
    ensures RestoreMask(rt, prev).pending || RestoreMask(rt, prev).delivered == rt.delivered + 1
    ensures Interrupt(rt).pending
  {
  }

  // 2C: the step that returns the mask to 0 delivers, exactly once.
  lemma DeliveryWhenMaskReachesZero(rt: Rt)
    requires rt.pending
    requires rt.uninterruptible == 1
    ensures !Deliverable(rt)
    ensures ExitMask(rt).delivered == rt.delivered + 1
    ensures RestoreMask(rt, 0).delivered == rt.delivered + 1
    ensures !RestoreMask(rt, 0).pending
    ensures Check(RestoreMask(rt, 0)) == RestoreMask(rt, 0)
  {
  }

  // 2C: leaving an inner mask under an outer one does not deliver.
  lemma NoDeliveryUnderOuterMask(rt: Rt)
    requires rt.pending
    requires rt.uninterruptible >= 2
    ensures ExitMask(rt).delivered == rt.delivered
    ensures ExitMask(rt).pending
    ensures RestoreMask(rt, rt.uninterruptible - 1).delivered == rt.delivered
    ensures !Deliverable(ExitMask(rt))
  {
  }
}
