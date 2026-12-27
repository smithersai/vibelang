import Std
import Lean.Data.Json

namespace Discovery

/-- True denotes an eligible open event after an initially missing compiler.
    Retry is claimed synchronously before queuing the restart. -/
def retries : List Bool → Nat
  | [] => 0
  | true :: _ => 1
  | false :: tail => retries tail

theorem onlyOneRetry (events : List Bool) : retries events ≤ 1 := by
  induction events with
  | nil => simp [retries]
  | cons head rest ih => cases head <;> simp [retries, ih]

theorem recovery (events : List Bool) : retries events = 1 ↔ true ∈ events := by
  induction events with
  | nil => simp [retries]
  | cons head rest ih => cases head <;> simp [retries, ih]

inductive Mode where
  | auto | enabled | disabled

def serves (builtin cursor tsgo : Bool) : Mode → Bool
  | .enabled => true
  | .disabled => false
  | .auto => !builtin || (cursor && tsgo)

def handoff (builtin cursor tsgo : Bool) (mode : Mode) : Bool :=
  match mode with
  | .disabled => false
  | _ => builtin && cursor && !tsgo

theorem handoffLeavesProvider (builtin cursor tsgo : Bool) (mode : Mode)
    (updated : handoff builtin cursor tsgo mode = true) : serves builtin cursor true mode = true := by
  cases mode <;> simp_all [handoff, serves]

theorem disabledPreservesPreference (builtin cursor tsgo : Bool) :
    serves builtin cursor tsgo .disabled = false ∧ handoff builtin cursor tsgo .disabled = false :=
  ⟨rfl, rfl⟩

end Discovery

open Discovery Lean

def main : IO Unit := do
  let bits := [false, true]
  let rows := [Mode.disabled, .auto, .enabled].flatMap fun mode =>
    bits.flatMap fun builtin => bits.flatMap fun cursor => bits.map fun tsgo =>
      [serves builtin cursor tsgo mode, handoff builtin cursor tsgo mode]
  IO.println (Json.mkObj [("rows", toJson rows), ("retries", toJson (retries [false, false, true, true]))]).compress
