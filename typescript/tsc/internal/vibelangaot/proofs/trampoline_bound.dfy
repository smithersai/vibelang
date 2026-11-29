// Theorem 4 -- Bounded Native Stack Trampoline Safety
// (spec/proof-obligations.md).
//
// The program is the generic recursion f(0) = base, f(n) = combine(n, f(n-1))
// for an ARBITRARY combine, with failure short-circuiting. The same model is
// checked by Z3 in trampoline_bound.smt2 and executed in model_check_test.go.
module TrampolineBound {
  const MaxSyncDepth: nat := 256

  datatype Result = Result(value: int, failed: bool, errTag: int)

  // One returning frame: a failure propagates, otherwise combine runs.
  function StepFrame(combine: (nat, Result) -> Result, n: nat, r: Result): Result {
    if r.failed then r else combine(n, r)
  }

  // Unbounded direct recursion.
  function Direct(combine: (nat, Result) -> Result, base: Result, n: nat): Result
    decreases n
  {
    if n == 0 then base else StepFrame(combine, n, Direct(combine, base, n - 1))
  }

  // Native frames unbounded direct recursion needs.
  function DirectPeak(n: nat): nat
    decreases n
  {
    if n == 0 then 1 else DirectPeak(n - 1) + 1
  }

  // Trampolined recursion. d is rt.syncDepth. At d == MaxSyncDepth the call
  // suspends and resumes from the heap trampoline with d == 0.
  function Tramp(combine: (nat, Result) -> Result, base: Result, n: nat, d: nat): Result
    requires d <= MaxSyncDepth
    decreases n, if d == MaxSyncDepth then 1 else 0
  {
    if d == MaxSyncDepth then Tramp(combine, base, n, 0)
    else if n == 0 then base
    else StepFrame(combine, n, Tramp(combine, base, n - 1, d + 1))
  }

  function Max(a: nat, b: nat): nat {
    if a >= b then a else b
  }

  // Deepest native frame entered by Tramp. The frame running at syncDepth d
  // is native frame d + 1; a bounce empties the native stack.
  function TrampPeak(n: nat, d: nat): nat
    requires d <= MaxSyncDepth
    decreases n, if d == MaxSyncDepth then 1 else 0
  {
    if d == MaxSyncDepth then Max(d + 1, TrampPeak(n, 0))
    else if n == 0 then d + 1
    else Max(d + 1, TrampPeak(n - 1, d + 1))
  }

  // Obligation 4A: native depth never exceeds MaxSyncDepth + 1, for any N.
  lemma StackDepthIsBounded(n: nat, d: nat)
    requires d <= MaxSyncDepth
    ensures TrampPeak(n, d) <= MaxSyncDepth + 1
    decreases n, if d == MaxSyncDepth then 1 else 0
  {
    if d == MaxSyncDepth {
      StackDepthIsBounded(n, 0);
    } else if n != 0 {
      StackDepthIsBounded(n - 1, d + 1);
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

  // Obligation 4A: the limit suspends and resets syncDepth.
  lemma LimitSuspendsAndResetsDepth(combine: (nat, Result) -> Result, base: Result, n: nat)
    ensures Tramp(combine, base, n, MaxSyncDepth) == Tramp(combine, base, n, 0)
  {
  }

  // Obligation 4B: trampolining returns exactly what direct recursion does.
  lemma TrampolineEqualsDirect(combine: (nat, Result) -> Result, base: Result, n: nat, d: nat)
    requires d <= MaxSyncDepth
    ensures Tramp(combine, base, n, d) == Direct(combine, base, n)
    decreases n, if d == MaxSyncDepth then 1 else 0
  {
    if d == MaxSyncDepth {
      TrampolineEqualsDirect(combine, base, n, 0);
    } else if n != 0 {
      TrampolineEqualsDirect(combine, base, n - 1, d + 1);
    }
  }

  // Obligations 4A and 4B together, from the initial state.
  lemma TrampolineIsSafe(combine: (nat, Result) -> Result, base: Result, n: nat)
    ensures Tramp(combine, base, n, 0) == Direct(combine, base, n)
    ensures Tramp(combine, base, n, 0).value == Direct(combine, base, n).value
    ensures Tramp(combine, base, n, 0).failed == Direct(combine, base, n).failed
    ensures Tramp(combine, base, n, 0).errTag == Direct(combine, base, n).errTag
    ensures TrampPeak(n, 0) <= MaxSyncDepth + 1
  {
    TrampolineEqualsDirect(combine, base, n, 0);
    StackDepthIsBounded(n, 0);
  }
}
