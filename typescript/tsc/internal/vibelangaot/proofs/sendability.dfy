// Theorem 3 -- Sendability & Multi-Core Worker Isolation
// (spec/proof-obligations.md).
//
// Three layers, each transcribed from the code: the reference scan of
// sendability.go, the Int32 work cursor and byte layout of the pool, and the
// batch protocol of bunemit/rtlib/pool.go and packages/aot-runtime/src/pool.ts
// (generation bump, quiesce, header reset, publish as SEPARATE steps). The
// same model is checked by Z3 in sendability.smt2 and explored exhaustively in
// model_sendability_test.go.
module Sendability {
  // One reference inside a kernel body, by the branch of sendCheck.reference
  // that handles it.
  datatype Ref =
    | Local
    | SendableFn
    | MutableOuter
    | MutableModule
    | ModuleConst
    | PropertyWrite
    | HostGlobal
    | ServiceRef
    | RuntimeObject
    | Unanalyzed

  datatype Kind =
    | SendablePure
    | NotSendableMutableCapture
    | NotSendableService
    | NotSendableForeignEffect

  predicate IsMutable(r: Ref) {
    r == MutableOuter || r == MutableModule || r == ModuleConst || r == PropertyWrite
  }

  predicate IsService(r: Ref) {
    r == HostGlobal || r == ServiceRef
  }

  predicate IsForeign(r: Ref) {
    r == RuntimeObject || r == Unanalyzed
  }

  // The checker's verdict for one reference.
  function Verdict(r: Ref): Kind {
    match r
    case Local => SendablePure
    case SendableFn => SendablePure
    case MutableOuter => NotSendableMutableCapture
    case MutableModule => NotSendableMutableCapture
    case ModuleConst => NotSendableMutableCapture
    case PropertyWrite => NotSendableMutableCapture
    case HostGlobal => NotSendableService
    case ServiceRef => NotSendableService
    case RuntimeObject => NotSendableForeignEffect
    case Unanalyzed => NotSendableForeignEffect
  }

  // The scan: the first rejected reference decides.
  function Classify(refs: seq<Ref>): Kind
    decreases |refs|
  {
    if |refs| == 0 then SendablePure
    else if Verdict(refs[0]) != SendablePure then Verdict(refs[0])
    else Classify(refs[1..])
  }

  // Obligation 3A: an accepted body holds only sendable references.
  lemma AcceptedReferencesAreSendable(refs: seq<Ref>, j: nat)
    requires Classify(refs) == SendablePure
    requires j < |refs|
    ensures !IsMutable(refs[j]) && !IsService(refs[j]) && !IsForeign(refs[j])
    decreases |refs|
  {
    if j > 0 {
      assert refs[1..][j - 1] == refs[j];
      AcceptedReferencesAreSendable(refs[1..], j - 1);
    }
  }

  // Obligation 3A: two concurrent accepted tasks share no mutable cell.
  lemma NoSharedMutableHeapReference(t1: seq<Ref>, t2: seq<Ref>, j1: nat, j2: nat)
    requires Classify(t1) == SendablePure && Classify(t2) == SendablePure
    requires j1 < |t1| && j2 < |t2|
    ensures !IsMutable(t1[j1]) && !IsMutable(t2[j2])
  {
    AcceptedReferencesAreSendable(t1, j1);
    AcceptedReferencesAreSendable(t2, j2);
  }

  // The checker is not vacuous: a mutable capture anywhere rejects the body.
  lemma MutableCaptureIsRejected(refs: seq<Ref>, j: nat)
    requires j < |refs|
    requires IsMutable(refs[j])
    ensures Classify(refs) != SendablePure
    decreases |refs|
  {
    if j > 0 && Verdict(refs[0]) == SendablePure {
      assert refs[1..][j - 1] == refs[j];
      MutableCaptureIsRejected(refs[1..], j - 1);
    }
  }

  const HeaderBytes: nat := 64
  const Int32Max: nat := 2147483647

  // First byte of the slice owned by task idx in a region starting at off.
  function SliceStart(off: nat, stride: nat, idx: nat): nat {
    off + idx * stride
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

  // Obligation 3A: distinct task indices never address the same byte. It
  // holds for the output slots and for the per-task string arenas alike.
  lemma OutputSlicesAreDisjoint(off: nat, stride: nat, i: nat, j: nat, bi: nat, bj: nat)
    requires stride > 0
    requires i < j
    requires bi < stride && bj < stride
    ensures SliceStart(off, stride, i) + bi != SliceStart(off, stride, j) + bj
  {
    MulMono(i + 1, j, stride);
    assert (i + 1) * stride == i * stride + stride;
  }

  // Obligation 3A: writes stay in their region and off the control header.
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

  // Atomics.add on an Int32 word: two's-complement wraparound.
  function Wrap32(x: int): int {
    (x + 2147483648) % 4294967296 - 2147483648
  }

  // Obligation 3A: the k-th fetch-and-add of a batch returns k. Inside a
  // batch (at most total + threads claims) the Int32 cursor never wraps, so
  // two claims never return the same index.
  lemma Int32CursorClaimsAreUnique(k1: nat, k2: nat, total: nat, threads: nat)
    requires total <= 1073741824 && threads <= 65536
    requires k1 < k2 <= total + threads
    ensures Wrap32(k1 + 1) == k1 + 1
    ensures Wrap32(k2 + 1) == k2 + 1
    ensures k1 != k2
    ensures k1 >= total ==> k2 >= total
  {
  }

  // The batch protocol. pcO is the owner's program counter:
  //   0 idle, 1 quiescing (GEN odd), 2 resetting, 3 publishing, 4 waiting.
  // claiming is the number of workers inside their claim loop; parked the
  // number counted in SAB_READY.
  datatype Sys = Sys(gen: nat, cancel: int, pcO: nat, parked: nat, claiming: nat, threads: nat)

  function NextGen(g: nat): nat {
    (g + 1) % 1073741824
  }

  predicate Inv(s: Sys) {
    s.gen < 1073741824
    && s.pcO <= 4
    && s.parked + s.claiming <= s.threads
    && (s.cancel == 0 || s.cancel == 1)
    && (s.pcO == 0 || s.pcO == 4 ==> s.gen % 2 == 0)
    && (1 <= s.pcO <= 3 ==> s.gen % 2 == 1)
    && (s.pcO == 2 || s.pcO == 3 ==> s.claiming == 0)
  }

  datatype Step =
    | OwnerBegin        // GEN := nextGen(GEN), odd
    | OwnerParked       // observes READY == threads
    | OwnerReset        // CANCEL := 0 and the rest of the header
    | OwnerPublish      // GEN := nextGen(GEN), even
    | OwnerFinish
    | ParentCancel      // CANCEL := 1
    | WorkerPark        // leaves the claim loop, READY += 1
    | WorkerEnter       // READY -= 1, re-reads an even GEN, enters the loop
    | WorkerFail        // a task failed: CANCEL := 1
    | WorkerPoll

  predicate Enabled(s: Sys, st: Step) {
    match st
    case OwnerBegin => s.pcO == 0
    case OwnerParked => s.pcO == 1 && s.parked == s.threads
    case OwnerReset => s.pcO == 2
    case OwnerPublish => s.pcO == 3
    case OwnerFinish => s.pcO == 4
    case ParentCancel => s.pcO == 4
    case WorkerPark => s.claiming > 0
    case WorkerEnter => s.parked > 0 && s.gen % 2 == 0
    case WorkerFail => s.claiming > 0
    case WorkerPoll => s.claiming > 0
  }

  function Apply(s: Sys, st: Step): Sys
    requires Enabled(s, st)
  {
    match st
    case OwnerBegin => s.(gen := NextGen(s.gen), pcO := 1)
    case OwnerParked => s.(pcO := 2)
    case OwnerReset => s.(cancel := 0, pcO := 3)
    case OwnerPublish => s.(gen := NextGen(s.gen), pcO := 4)
    case OwnerFinish => s.(pcO := 0)
    case ParentCancel => s.(cancel := 1)
    case WorkerPark => s.(claiming := s.claiming - 1, parked := s.parked + 1)
    case WorkerEnter => s.(claiming := s.claiming + 1, parked := s.parked - 1)
    case WorkerFail => s.(cancel := 1)
    case WorkerPoll => s
  }

  // Obligation 3B: the generation step flips parity inside the finite word.
  lemma NextGenFlipsParity(g: nat)
    requires g < 1073741824
    ensures NextGen(g) < 1073741824
    ensures NextGen(g) % 2 != g % 2
    ensures NextGen(g) != g
  {
  }

  // Obligation 3B: the fence invariant is inductive over every interleaving.
  lemma FenceIsInductive(s: Sys, st: Step)
    requires Inv(s)
    requires Enabled(s, st)
    ensures Inv(Apply(s, st))
  {
    NextGenFlipsParity(s.gen);
  }

  // Obligation 3B: the flag is monotone. The one step that clears it is the
  // owner's reset, which runs under an odd generation with no worker in its
  // claim loop and changes no generation word.
  lemma CancelFlagIsMonotone(s: Sys, st: Step)
    requires Inv(s)
    requires Enabled(s, st)
    ensures st != OwnerReset ==> Apply(s, st).cancel >= s.cancel
    ensures st == OwnerReset ==> s.gen % 2 == 1 && s.claiming == 0 && Apply(s, st).gen == s.gen
  {
  }

  // Obligation 3B: once set inside a published batch, the flag stays set
  // for as long as the batch is live.
  lemma CancelFlagStaysSet(s: Sys, st: Step)
    requires Inv(s)
    requires s.pcO == 4 && s.cancel == 1
    requires Enabled(s, st)
    ensures Apply(s, st).cancel == 1
  {
  }

  // A poll is an atomic load of the one shared word, the same for everyone.
  function Observe(worker: nat, s: Sys): int {
    s.cancel
  }

  predicate RunsTask(worker: nat, s: Sys) {
    Observe(worker, s) == 0
  }

  // Obligation 3B: every worker polling after the set observes it and skips.
  lemma EveryPollingWorkerObservesCancel(s: Sys, st: Step, w1: nat, w2: nat)
    requires Inv(s)
    requires s.pcO == 4 && s.cancel == 1
    requires Enabled(s, st)
    requires st != OwnerFinish
    ensures Observe(w1, Apply(s, st)) == 1
    ensures Observe(w2, Apply(s, st)) == 1
    ensures !RunsTask(w1, Apply(s, st)) && !RunsTask(w2, Apply(s, st))
  {
    CancelFlagStaysSet(s, st);
  }
}
