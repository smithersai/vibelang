// Theorem 3 -- Sendability & Multi-Core Worker Isolation
// (spec/proof-obligations.md).
//
// The same model is checked by Z3 in sendability.smt2 and explored in
// model_check_test.go.
module Sendability {
  type Binding = nat

  datatype Kind =
    | SendablePure
    | SendableValue
    | NotSendableMutableCapture
    | NotSendableService
    | NotSendableForeignEffect

  datatype Program = Program(mutable: set<Binding>,
                             service: set<Binding>,
                             sendableService: set<Binding>)

  datatype Task = Task(captures: set<Binding>, foreign: bool)

  predicate IsSendable(k: Kind) {
    k == SendablePure || k == SendableValue
  }

  // The Sendability checker.
  function Classify(p: Program, t: Task): Kind {
    if t.captures * p.mutable != {} then NotSendableMutableCapture
    else if (t.captures * p.service) - p.sendableService != {} then NotSendableService
    else if t.foreign then NotSendableForeignEffect
    else if t.captures == {} then SendablePure
    else SendableValue
  }

  // Obligation 3A: an accepted task captures only sendable bindings.
  lemma AcceptedCapturesAreSendable(p: Program, t: Task, b: Binding)
    requires IsSendable(Classify(p, t))
    requires b in t.captures
    ensures b !in p.mutable
    ensures b in p.service ==> b in p.sendableService
    ensures !t.foreign
  {
    if b in p.mutable {
      assert b in t.captures * p.mutable;
    }
    if b in p.service && b !in p.sendableService {
      assert b in (t.captures * p.service) - p.sendableService;
    }
  }

  // Obligation 3A: two concurrent accepted tasks share no mutable cell.
  lemma NoSharedMutableHeapReference(p: Program, t1: Task, t2: Task, b: Binding)
    requires IsSendable(Classify(p, t1))
    requires IsSendable(Classify(p, t2))
    requires b in t1.captures && b in t2.captures
    ensures b !in p.mutable
  {
    AcceptedCapturesAreSendable(p, t1, b);
  }

  // The checker is not vacuous: it rejects a mutable capture.
  lemma MutableCaptureIsRejected(p: Program, t: Task, b: Binding)
    requires b in t.captures && b in p.mutable
    ensures !IsSendable(Classify(p, t))
  {
    assert b in t.captures * p.mutable;
  }

  const HeaderBytes: nat := 64

  // First byte of the output slice owned by task idx.
  function SliceStart(outputOffset: nat, outputStride: nat, idx: nat): nat {
    outputOffset + idx * outputStride
  }

  lemma MulMono(a: nat, b: nat, c: nat)
    requires a <= b
    ensures a * c <= b * c
    decreases b - a
  {
    if a < b {
      MulMono(a, b - 1, c);
      assert b * c == (b - 1) * c + c;
    }
  }

  // Obligation 3A: distinct task indices never address the same byte.
  lemma OutputSlicesAreDisjoint(off: nat, stride: nat, i: nat, j: nat, bi: nat, bj: nat)
    requires stride > 0
    requires i < j
    requires bi < stride && bj < stride
    ensures SliceStart(off, stride, i) + bi != SliceStart(off, stride, j) + bj
  {
    MulMono(i + 1, j, stride);
    assert (i + 1) * stride == i * stride + stride;
  }

  // Obligation 3A: output writes stay in bounds and off the control header.
  lemma OutputSlicesMissHeader(off: nat, stride: nat, total: nat, i: nat, bi: nat)
    requires off >= HeaderBytes
    requires i < total
    requires bi < stride
    ensures SliceStart(off, stride, i) + bi >= HeaderBytes
    ensures SliceStart(off, stride, i) + bi < off + total * stride
  {
    MulMono(i + 1, total, stride);
    assert (i + 1) * stride == i * stride + stride;
  }

  // Obligation 3A: the atomic cursor hands out distinct task indices.
  lemma AtomicCursorClaimsAreUnique(cursor: nat, others: nat)
    ensures cursor != cursor + 1 + others
  {
  }

  // The control header words that matter for cancellation.
  datatype Header = Header(gen: int, cancel: int)

  // Every step available inside one batch generation.
  datatype Step = RequestCancel | Poll | Work

  function Apply(h: Header, s: Step): Header {
    match s
    case RequestCancel => h.(cancel := 1)
    case Poll => h
    case Work => h
  }

  function RunSteps(h: Header, steps: seq<Step>): Header
    decreases |steps|
  {
    if |steps| == 0 then h else RunSteps(Apply(h, steps[0]), steps[1..])
  }

  // Obligation 3B: the flag is monotone within a generation.
  lemma CancelFlagIsMonotone(h: Header, steps: seq<Step>)
    requires h.cancel == 0 || h.cancel == 1
    ensures RunSteps(h, steps).gen == h.gen
    ensures RunSteps(h, steps).cancel >= h.cancel
    ensures RunSteps(h, steps).cancel == 0 || RunSteps(h, steps).cancel == 1
    decreases |steps|
  {
    if |steps| != 0 {
      CancelFlagIsMonotone(Apply(h, steps[0]), steps[1..]);
    }
  }

  // Obligation 3B: once set, the flag stays set for the rest of the batch.
  lemma CancelFlagStaysSet(h: Header, steps: seq<Step>)
    requires h.cancel == 1
    ensures RunSteps(h, steps).cancel == 1
  {
    CancelFlagIsMonotone(h, steps);
  }

  // A poll is an atomic load of the one shared word.
  function Observe(worker: nat, h: Header): int {
    h.cancel
  }

  predicate RunsTask(worker: nat, h: Header) {
    Observe(worker, h) == 0
  }

  // Obligation 3B: every worker polling after the set observes it and skips.
  lemma EveryPollingWorkerObservesCancel(h: Header, steps: seq<Step>, w1: nat, w2: nat)
    requires h.cancel == 1
    ensures Observe(w1, RunSteps(h, steps)) == 1
    ensures Observe(w2, RunSteps(h, steps)) == 1
    ensures !RunsTask(w1, RunSteps(h, steps)) && !RunsTask(w2, RunSteps(h, steps))
  {
    CancelFlagStaysSet(h, steps);
  }
}
