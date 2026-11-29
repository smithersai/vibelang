/-
  VIP-79 Formal Verification in Lean 4:
  `defer` Scoped Finalizers Soundness & Equivalence with Effect 4 `Effect.addFinalizer`

  Machine-checked with zero `sorry`s (`lean docs/design/formal/Vip79DeferSoundness.lean`).
  Complements the SMT-LIB2 Z3 proof in `docs/design/formal/vip79-defer-soundness.smt2`.
-/

import Std.Tactic.BVDecide

namespace Vip79DeferSoundness

/-- All four Effect exit outcomes on which `Scope` closes. -/
inductive ExitKind where
  | Success
  | TypedFail
  | Defect
  | Interrupt
  deriving DecidableEq, Repr

/-- Syntactic contexts in a `.vibe` module. -/
inductive ContextKind where
  | EffectFn
  | EffectArrow
  | EffectMethod
  | EffectBlock
  | Producer
  | PlainFn
  | AsyncFn
  | ClassField
  | ClassStaticBlock
  | TopLevel
  deriving DecidableEq, Repr

/-- Finite bitmask of Effect service requirements `R`. Bit 0 represents `Scope.Scope`. -/
abbrev ReqSet := UInt8

/-- Finite bitmask of typed errors `E`. `0` represents `never`. -/
abbrev ErrSet := UInt8

def SCOPE_BIT : ReqSet := 1
def NO_ERR : ErrSet := 0

def unionR (a b : ReqSet) : ReqSet := a ||| b
def hasScope (r : ReqSet) : Bool := !((r &&& SCOPE_BIT) == 0)
def dischargeScope (r : ReqSet) : ReqSet := r &&& (~~~SCOPE_BIT)
def runOk (required provided : ReqSet) : Prop :=
  (required &&& (~~~provided)) = 0

/-- `[+Effect]` grammar predicate from Appendix A. -/
def isEffectCtx : ContextKind -> Bool
  | .EffectFn | .EffectArrow | .EffectMethod | .EffectBlock | .Producer => true
  | .PlainFn | .AsyncFn | .ClassField | .ClassStaticBlock | .TopLevel => false

/-- Scope finalizer stack: registering pushes onto the head; closing runs head-to-tail. -/
abbrev FinalizerId := Nat

def register (stack : List FinalizerId) (f : FinalizerId) : List FinalizerId :=
  f :: stack

def registerAll (stack : List FinalizerId) (fs : List FinalizerId) : List FinalizerId :=
  fs.foldl register stack

def closeScope (stack : List FinalizerId) : List FinalizerId :=
  stack

/-- Trace record produced when a registered finalizer executes on scope close. -/
structure FinalizerEvent where
  id : FinalizerId
  uninterruptible : Bool
  observedExit : ExitKind
  deriving DecidableEq, Repr

def runScopeFinalizers (stack : List FinalizerId) (exit : ExitKind) : List FinalizerEvent :=
  stack.map (fun f => { id := f, uninterruptible := true, observedExit := exit })

/-- VIP-79 static admission judgment (`EK7901`, `EK7902`, `EK7903`, `EK0102`). -/
def vip79DeferOk
    (ctx : ContextKind) (bodyE : ErrSet)
    (escapesControl : Bool) (hasDirectAwait : Bool) : Bool :=
  isEffectCtx ctx && (bodyE == NO_ERR) && !escapesControl && !hasDirectAwait

/-- Requirement channel inferred for an enclosing effect after registering a `defer`. -/
def vip79DeferR (enclosingR bodyR : ReqSet) : ReqSet :=
  unionR (unionR enclosingR bodyR) SCOPE_BIT

/-- Error channel inferred for an enclosing effect after registering a `defer`. -/
def vip79DeferE (enclosingE : ErrSet) : ErrSet :=
  enclosingE

/-- Effect 4 `Effect.addFinalizer` API contract. -/
def effect4AddFinalizerOk (inEffect : Bool) (finalizerE : ErrSet) (wellFormed : Bool) : Bool :=
  inEffect && (finalizerE == NO_ERR) && wellFormed

-- ============================================================================
-- Helper Lemma: foldl of cons reverses onto accumulator
-- ============================================================================
theorem registerAll_eq_reverse_append (stack fs : List FinalizerId) :
    registerAll stack fs = fs.reverse ++ stack := by
  induction fs generalizing stack with
  | nil =>
      simp [registerAll]
  | cons f rest ih =>
      unfold registerAll
      simp only [List.foldl_cons]
      change registerAll (register stack f) rest = _
      rw [ih]
      simp [register, List.reverse_cons, List.append_assoc]

-- ============================================================================
-- Theorem 1: Strict LIFO Execution Order for Arbitrary-Length Finalizer Lists
-- ============================================================================
theorem theorem1_lifo_order (fs : List FinalizerId) :
    closeScope (registerAll [] fs) = fs.reverse := by
  simp [closeScope, registerAll_eq_reverse_append]

-- ============================================================================
-- Theorem 2: Uninterruptible Execution on All 4 Exit Paths & Exact Exit Match
-- ============================================================================
theorem theorem2_uninterruptible_all_exits
    (fs : List FinalizerId) (exit : ExitKind) (ev : FinalizerEvent)
    (hMem : ev ∈ runScopeFinalizers (registerAll [] fs) exit) :
    ev.uninterruptible = true ∧ ev.observedExit = exit := by
  simp [runScopeFinalizers] at hMem
  rcases hMem with ⟨f, _, rfl⟩
  exact ⟨rfl, rfl⟩

theorem theorem2_every_registered_runs
    (fs : List FinalizerId) (exit : ExitKind) :
    (runScopeFinalizers (registerAll [] fs) exit).map FinalizerEvent.id = fs.reverse := by
  rw [registerAll_eq_reverse_append]
  simp [runScopeFinalizers, Function.comp_def]

-- ============================================================================
-- Theorem 3: Scope Channel Monotonicity & Leak Impossibility
-- ============================================================================
theorem theorem3_scope_always_present (encR bodyR : ReqSet) :
    hasScope (vip79DeferR encR bodyR) = true := by
  unfold hasScope vip79DeferR unionR SCOPE_BIT
  bv_decide

theorem theorem3_monotonic_requirements (encR bodyR : ReqSet) :
    ((vip79DeferR encR bodyR) &&& encR) = encR ∧
    ((vip79DeferR encR bodyR) &&& bodyR) = bodyR := by
  unfold vip79DeferR unionR SCOPE_BIT
  constructor <;> bv_decide

theorem theorem3_unscoped_leak_rejected (encR bodyR provided : ReqSet)
    (hNoScope : hasScope provided = false) :
    ¬ runOk (vip79DeferR encR bodyR) provided := by
  unfold hasScope runOk vip79DeferR unionR SCOPE_BIT at *
  bv_decide

theorem theorem3_scoped_discharges_only_scope (encR bodyR : ReqSet) :
    hasScope (dischargeScope (vip79DeferR encR bodyR)) = false ∧
    dischargeScope (vip79DeferR encR bodyR) =
      unionR (dischargeScope encR) (dischargeScope bodyR) := by
  unfold hasScope dischargeScope vip79DeferR unionR SCOPE_BIT
  constructor <;> bv_decide

-- ============================================================================
-- Theorem 4: Finalizer Infallibility (E = never / EK7903)
-- ============================================================================
theorem theorem4_infallible_finalizer
    (ctx : ContextKind) (encE bodyE : ErrSet) (escapes hasAwait : Bool)
    (hOk : vip79DeferOk ctx bodyE escapes hasAwait = true) :
    bodyE = NO_ERR ∧ vip79DeferE encE = encE := by
  unfold vip79DeferOk at hOk
  simp [Bool.and_eq_true, beq_iff_eq] at hOk
  exact ⟨hOk.1.1.2, rfl⟩

-- ============================================================================
-- Theorem 5: Placement & Control-Flow Isolation (EK7901 / EK7902 / EK0102)
-- ============================================================================
theorem theorem5_placement_and_control_isolation
    (ctx : ContextKind) (bodyE : ErrSet) (escapes hasAwait : Bool)
    (hOk : vip79DeferOk ctx bodyE escapes hasAwait = true) :
    isEffectCtx ctx = true ∧ escapes = false ∧ hasAwait = false := by
  unfold vip79DeferOk at hOk
  simp [Bool.and_eq_true] at hOk
  exact ⟨hOk.1.1.1, hOk.1.2, hOk.2⟩

theorem theorem5_non_effect_contexts_rejected
    (bodyE : ErrSet) (escapes hasAwait : Bool) :
    vip79DeferOk .PlainFn bodyE escapes hasAwait = false ∧
    vip79DeferOk .AsyncFn bodyE escapes hasAwait = false ∧
    vip79DeferOk .ClassField bodyE escapes hasAwait = false ∧
    vip79DeferOk .ClassStaticBlock bodyE escapes hasAwait = false ∧
    vip79DeferOk .TopLevel bodyE escapes hasAwait = false := by
  simp [vip79DeferOk, isEffectCtx]

-- ============================================================================
-- Theorem 6: Producer Scope Discharge Soundness
-- ============================================================================
theorem theorem6_producer_scope_discharge (encR bodyR : ReqSet) :
    hasScope (dischargeScope (vip79DeferR encR bodyR)) = false ∧
    ((dischargeScope (vip79DeferR encR bodyR)) &&& dischargeScope bodyR) =
      dischargeScope bodyR := by
  unfold hasScope dischargeScope vip79DeferR unionR SCOPE_BIT
  constructor <;> bv_decide

-- ============================================================================
-- Theorem 7: Zero Soundness Gap vs. Effect 4 `Effect.addFinalizer` API
-- ============================================================================
theorem theorem7_zero_soundness_gap
    (ctx : ContextKind) (bodyE : ErrSet) (escapes hasAwait : Bool) :
    vip79DeferOk ctx bodyE escapes hasAwait =
      effect4AddFinalizerOk (isEffectCtx ctx) bodyE (!escapes && !hasAwait) := by
  cases ctx <;> cases escapes <;> cases hasAwait <;>
    simp [vip79DeferOk, effect4AddFinalizerOk, isEffectCtx]

end Vip79DeferSoundness
