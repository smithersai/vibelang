import Std
import Lean.Data.Json

namespace NativeMatch

/-- A path is required if every key is present in every alternative and
    no guard can reject the matched value. This fragment has no literals
    except the outer discriminant. -/
def covers (guarded : Bool) (paths : List (List Bool)) :=
  !guarded && paths.all (fun keys => keys.all id)

theorem coverageCriterion (guarded : Bool) (paths : List (List Bool)) :
    covers guarded paths = true ↔
    guarded = false ∧ ∀ keys ∈ paths, ∀ required ∈ keys, required = true := by
  simp [covers]

theorem deeperRequired (guarded : Bool) (paths : List (List Bool)) :
    covers guarded (paths.map (true :: ·)) = covers guarded paths := by
  simp [covers, List.all_map, Function.comp_def]

/-- Recovery records a missing or comma separator as a diagnostic. It
    never inserts an empty expression statement into the emitted arm list. -/
inductive Separator where
  | absent | comma | semicolon
  deriving DecidableEq

def recover (arms : List (Nat × Separator)) : List Nat × List Nat :=
  (arms.map Prod.fst, (arms.filter fun arm => arm.2 != .semicolon).map Prod.fst)

theorem recoveryPreservesArms (arms : List (Nat × Separator)) :
    (recover arms).1.length = arms.length ∧
    ∀ arm ∈ (recover arms).2, arm ∈ (recover arms).1 := by
  simp [recover]
  grind

/-- For a known missing case, a mistyped literal takes precedence over
    reporting the coverage gap. A successful repair leaves no diagnostic. -/
def diagnose (known arms : List String) : Option String :=
  if arms.any (fun arm => !known.contains arm) then some "TS2367"
  else if known.any (fun tag => !arms.contains tag) then some "EK4701"
  else none

theorem typoWins (known arms : List String) (typo : String)
    (used : typo ∈ arms) (impossible : typo ∉ known) :
    diagnose known arms = some "TS2367" := by
  simp [diagnose]
  exact ⟨typo, used, impossible⟩

theorem missingCase (known arms : List String)
    (valid : ∀ arm ∈ arms, arm ∈ known) (missing : ∃ tag ∈ known, tag ∉ arms) :
    diagnose known arms = some "EK4701" := by
  simpa [diagnose, missing] using valid

theorem allCasesHandled (known : List String) : diagnose known known = none := by
  simp [diagnose]

end NativeMatch

open NativeMatch Lean

def main : IO Unit := do
  let cases := (List.range 32).filter fun n =>
    let path := List.replicate ((n / 4) % 4 + 1) true
    !(covers (n.testBit 0) [true :: path, (!(n.testBit 1)) :: path])
  let arms := ((List.range 18).map fun n =>
    (n + 1, if n < 6 then Separator.absent else if n < 12 then .comma else .semicolon)) ++ [(19, .absent)]
  let missing := (List.range 8).map fun n =>
    diagnose ["A", "B"] (if n.testBit 0 then ["A", "BB"] else ["A"])
  IO.println (Json.mkObj [("uncovered", toJson (cases.map (· + 1))),
    ("separators", toJson (recover arms).2), ("missing", toJson missing)]).compress
