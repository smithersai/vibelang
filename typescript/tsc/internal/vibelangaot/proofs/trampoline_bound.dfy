// Theorem 4 -- Bounded Native Stack Trampoline Safety
// (spec/proof-obligations.md).
//
// The program is the generic recursion
//     f(0) = leaf      f(n) = try { combine(n, f(n-1)) } finally { cleanup }
// for an ARBITRARY combine. A failed error slot short-circuits; a thrown
// exception (leaf.thrown) unwinds every frame through its finally.
//
// Tramp transcribes the emitted call site (bunemit/expr.go) and $Trampoline
// (bunemit/rtlib/core.go). Below the limit a call recurses natively. At
// syncDepth == MaxSyncDepth the native frame hands the callee's generator
// twin to $Trampoline and WAITS: its native ancestors stay live. From there
// on (heap == true) recursion is a yield onto the driver's heap stack and
// the native stack no longer grows. The same model is checked by Z3 in
// trampoline_bound.smt2 and executed in model_trampoline_test.go.
module TrampolineBound {
  const MaxSyncDepth: nat := 256

  // Native frames above the entry: MaxSyncDepth + 1 frames of f, the driver,
  // and the one generator frame the driver is resuming.
  const NativeBound: nat := MaxSyncDepth + 3

  // finals counts the finally blocks that have run.
  datatype Result = Result(value: int, failed: bool, errTag: int, thrown: bool, finals: nat)

  // The leaf frame exits: its finally runs.
  function Leaf(base: Result): Result {
    base.(finals := 1)
  }

  // One frame exits: a throw or a failed slot propagates, otherwise combine
  // runs. Its finally runs in every case.
  function StepFrame(combine: (nat, Result) -> Result, n: nat, r: Result): Result {
    var x := if r.thrown || r.failed then r else combine(n, r).(thrown := false);
    x.(finals := r.finals + 1)
  }

  // Unbounded direct recursion.
  function Direct(combine: (nat, Result) -> Result, base: Result, n: nat): Result
    decreases n
  {
    if n == 0 then Leaf(base) else StepFrame(combine, n, Direct(combine, base, n - 1))
  }

  // Native frames unbounded direct recursion needs.
  function DirectPeak(n: nat): nat
    decreases n
  {
    if n == 0 then 1 else DirectPeak(n - 1) + 1
  }

  // Trampolined recursion. d is rt.syncDepth; heap says a $Trampoline driver
  // is running this frame as a generator.
  function Tramp(combine: (nat, Result) -> Result, base: Result, n: nat, d: nat, heap: bool): Result
    requires d <= MaxSyncDepth
    decreases n
  {
    if n == 0 then Leaf(base)
    else if heap || d == MaxSyncDepth then
      // yield (heap) or bounce (native frame at the limit): the callee is a
      // generator and the driver has stored syncDepth := 0.
      StepFrame(combine, n, Tramp(combine, base, n - 1, 0, true))
    else
      StepFrame(combine, n, Tramp(combine, base, n - 1, d + 1, false))
  }

  function Max(a: nat, b: nat): nat {
    if a >= b then a else b
  }

  // Deepest native stack reached by Tramp. The native frame running at
  // syncDepth d is native frame d + 1. Once a driver runs, the native stack
  // is the MaxSyncDepth + 1 frames below it, the driver and one generator
  // frame, however deep the recursion goes.
  function TrampPeak(n: nat, d: nat, heap: bool): nat
    requires d <= MaxSyncDepth
    decreases n
  {
    if heap then NativeBound
    else if n == 0 then d + 1
    else if d == MaxSyncDepth then Max(d + 1, TrampPeak(n - 1, 0, true))
    else Max(d + 1, TrampPeak(n - 1, d + 1, false))
  }

  // Suspended generators on the driver's heap stack at the deepest point.
  function HeapPeak(n: nat, d: nat, heap: bool): nat
    requires d <= MaxSyncDepth
    decreases n
  {
    if heap then n + 1
    else if n == 0 then 0
    else if d == MaxSyncDepth then HeapPeak(n - 1, 0, true)
    else HeapPeak(n - 1, d + 1, false)
  }

  // Obligation 4A: the native stack never exceeds NativeBound, for any N.
  lemma StackDepthIsBounded(n: nat, d: nat, heap: bool)
    requires d <= MaxSyncDepth
    ensures TrampPeak(n, d, heap) <= NativeBound
    decreases n
  {
    if !heap && n != 0 {
      if d == MaxSyncDepth {
        StackDepthIsBounded(n - 1, 0, true);
      } else {
        StackDepthIsBounded(n - 1, d + 1, false);
      }
    }
  }

  // The bound is not vacuous: direct recursion needs n + 1 frames.
  lemma DirectRecursionIsUnbounded(n: nat)
    ensures DirectPeak(n) == n + 1
    decreases n
  {
    if n != 0 {
      DirectRecursionIsUnbounded(n - 1);
    }
  }

  // Obligation 4A: at the limit the call suspends into the heap driver with
  // syncDepth reset, and the native ancestors stay live under it.
  lemma LimitSuspendsAndResetsDepth(combine: (nat, Result) -> Result, base: Result, n: nat)
    requires n > 0
    ensures Tramp(combine, base, n, MaxSyncDepth, false)
         == StepFrame(combine, n, Tramp(combine, base, n - 1, 0, true))
    ensures TrampPeak(n, MaxSyncDepth, false) == NativeBound
    ensures HeapPeak(n, MaxSyncDepth, false) == n
  {
  }

  // Everything beyond the native limit lives on the heap stack.
  lemma DeepFramesLiveOnTheHeap(n: nat, d: nat)
    requires d <= MaxSyncDepth
    requires n > MaxSyncDepth - d
    ensures HeapPeak(n, d, false) == n - (MaxSyncDepth - d)
    decreases n
  {
    if d != MaxSyncDepth {
      DeepFramesLiveOnTheHeap(n - 1, d + 1);
    }
  }

  // Obligation 4B: trampolining returns exactly what direct recursion does,
  // by return, by failed slot and by thrown exception alike.
  lemma TrampolineEqualsDirect(combine: (nat, Result) -> Result, base: Result, n: nat, d: nat, heap: bool)
    requires d <= MaxSyncDepth
    ensures Tramp(combine, base, n, d, heap) == Direct(combine, base, n)
    decreases n
  {
    if n != 0 {
      if heap || d == MaxSyncDepth {
        TrampolineEqualsDirect(combine, base, n - 1, 0, true);
      } else {
        TrampolineEqualsDirect(combine, base, n - 1, d + 1, false);
      }
    }
  }

  // Every frame's finally runs exactly once, whatever the frames did.
  lemma EveryFinallyRunsOnce(combine: (nat, Result) -> Result, base: Result, n: nat)
    ensures Direct(combine, base, n).finals == n + 1
    decreases n
  {
    if n != 0 {
      EveryFinallyRunsOnce(combine, base, n - 1);
    }
  }

  // A throwing leaf unwinds through every frame: the throw survives, no
  // combine runs, and every finally still runs.
  lemma ThrowUnwindsEveryFrame(combine: (nat, Result) -> Result, base: Result, n: nat)
    requires base.thrown
    ensures Direct(combine, base, n).thrown
    ensures Direct(combine, base, n).value == base.value
    ensures Direct(combine, base, n).finals == n + 1
    decreases n
  {
    if n != 0 {
      ThrowUnwindsEveryFrame(combine, base, n - 1);
    }
  }

  // Obligations 4A and 4B together, from the initial state.
  lemma TrampolineIsSafe(combine: (nat, Result) -> Result, base: Result, n: nat)
    ensures Tramp(combine, base, n, 0, false) == Direct(combine, base, n)
    ensures Tramp(combine, base, n, 0, false).value == Direct(combine, base, n).value
    ensures Tramp(combine, base, n, 0, false).failed == Direct(combine, base, n).failed
    ensures Tramp(combine, base, n, 0, false).errTag == Direct(combine, base, n).errTag
    ensures Tramp(combine, base, n, 0, false).thrown == Direct(combine, base, n).thrown
    ensures Tramp(combine, base, n, 0, false).finals == n + 1
    ensures TrampPeak(n, 0, false) <= NativeBound
  {
    TrampolineEqualsDirect(combine, base, n, 0, false);
    EveryFinallyRunsOnce(combine, base, n);
    StackDepthIsBounded(n, 0, false);
  }
}
