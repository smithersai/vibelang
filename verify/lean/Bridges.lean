import Std
import Lean.Data.Json

namespace Bridges

/-- The catch mapper may return its input or throw a new failure. -/
def bridge (mapper : Nat → Except Nat Nat) : Except Nat Nat → Except Nat Nat
  | .ok n => .ok n
  | .error defect =>
    match mapper defect with
    | .ok original => .error original
    | .error replacement => .error replacement

theorem inlinePreservesExit (outcome : Except Nat Nat) :
    bridge (fun error => .ok error) outcome = outcome := by
  cases outcome <;> rfl

/-- Plain Effect.fn under the pinned Effect runtime. Each run invokes the
    callback (0) and executes its returned synchronous operation (1). -/
def phases : Nat → List Nat
  | 0 => []
  | n + 1 => 0 :: 1 :: phases n

theorem replay (first second : Nat) :
    phases (first + second) = phases first ++ phases second := by
  induction first with
  | zero => simp [phases]
  | succ n ih => simp [Nat.succ_add, phases, ih]

inductive Spelling where
  | bare | emitted | native
  deriving DecidableEq

def allowed (permit : Bool) (spelling : Spelling) : Bool :=
  spelling != .native || permit

theorem extensionRestriction (permit : Bool) (spelling : Spelling) :
    allowed permit spelling = false ↔ spelling = .native ∧ permit = false := by
  simp [allowed]

/-- The ordinary rewriter visits the callee of an invocation, never
    treating its callable argument as a second wrapper. -/
inductive Callee where
  | builder
  | plain (site : Nat)
  | invoke (callee : Callee)

def refusals (ordinary : Bool) : Callee → List Nat
  | .builder => []
  | .plain site => if ordinary then [site] else []
  | .invoke callee => refusals ordinary callee

def applyTo (callee : Callee) : Nat → Callee
  | 0 => callee
  | n + 1 => .invoke (applyTo callee n)

theorem applicationPreservesSites (ordinary : Bool) (callee : Callee) (depth : Nat) :
    refusals ordinary (applyTo callee depth) = refusals ordinary callee := by
  induction depth with
  | zero => rfl
  | succ n ih => simpa [applyTo, refusals] using ih

theorem exactlyOnce (site depth : Nat) :
    refusals true (applyTo (.plain site) depth) = [site] := by
  rw [applicationPreservesSites]
  rfl

theorem scopedRefusesNothing (callee : Callee) : refusals false callee = [] := by
  induction callee <;> simp_all [refusals]

end Bridges

open Bridges Lean

def main : IO Unit := do
  let exits := (List.range 33).map fun i =>
    let input := if i < 16 then Except.error 0 else Except.ok (i - 16)
    match bridge (fun error => .ok error) input with
    | .ok value => Int.ofNat value
    | .error _ => -1
  let events := (List.range 48).map fun n => phases (n % 5)
  let imports := [false, true].flatMap fun permit =>
    [Spelling.bare, .emitted, .native].map (allowed permit)
  let wrappers := [Callee.plain 0, .invoke (.plain 1), .invoke (.plain 2), .invoke (.plain 3), .builder]
  let sites := [true, true, false, false].map fun ordinary => wrappers.flatMap (refusals ordinary)
  IO.println (Json.mkObj [("exits", toJson exits), ("phases", toJson events),
    ("allowed", toJson imports), ("sites", toJson sites)]).compress
