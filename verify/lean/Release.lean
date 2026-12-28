import Std
import Lean.Data.Json

namespace Release

/-- A fold has claimed the old file. A later write may now occupy its path.
    The model describes a successful write or a failure before writing notes. -/
def settle (success : Bool) (claimed : Nat) (replacement : Option Nat) :
    Option Nat × Option Nat :=
  (if success then some claimed else none,
   if success then replacement else replacement.orElse fun _ => some claimed)

theorem newerSaveSurvives (success : Bool) (old newer : Nat) :
    (settle success old (some newer)).2 = some newer := by
  cases success <;> rfl

theorem retryUnchanged (old : Nat) :
    settle false old none = (none, some old) := rfl

theorem noPartialFold (old : Nat) (pending : Option Nat) :
    (settle false old pending).1 = none := rfl

theorem publishesClaimed (old : Nat) (pending : Option Nat) :
    settle true old pending = (some old, pending) := rfl

theorem exactlyOnce (old : Nat) (success : Bool) :
    (settle success old none).1 = some old ↔ (settle success old none).2 = none := by
  cases success <;> simp [settle]

end Release

open Lean Release

def main : IO Unit := do
  let examples := (List.range 64).map fun mask =>
    (List.range 5).map fun i =>
      settle (mask.testBit 5) i (if mask.testBit i then some (i+5) else none)
  IO.println (toJson examples).compress
