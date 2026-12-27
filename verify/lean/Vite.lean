import Std
import Lean.Data.Json

namespace Vite

/-- A recognized query on an existing asset hands resolution to the host.
    The source module beside it remains the fallback when the file is absent. -/
def target (existsFile hasQuery : Bool) : Nat :=
  if existsFile && hasQuery then 1 else 0

theorem assetOnlyNamed (existsFile hasQuery : Bool) :
    target existsFile hasQuery = 1 ↔ existsFile = true ∧ hasQuery = true := by
  cases existsFile <;> cases hasQuery <;> decide

def fresh (seen batch : List Nat) : List Nat :=
  batch.eraseDups.filter fun key => !seen.contains key

theorem replayIsSilent (seen batch : List Nat) :
    fresh (batch ++ seen) batch = [] := by
  simp [fresh, List.filter_eq_nil_iff]
  grind

theorem warningCap (seen batch : List Nat) (cap : Nat) :
    ((fresh seen batch).take cap).length ≤ cap := List.length_take_le _ _

theorem warningAccounting (seen batch : List Nat) (cap : Nat) :
    ((fresh seen batch).take cap).length + ((fresh seen batch).drop cap).length =
      (fresh seen batch).length := by
  simp
  omega

end Vite

open Vite Lean

def main : IO Unit := do
  let targets := (List.range 21).flatMap fun _ => [target false true, target true true]
  let warnings := (List.range 21).map fun n =>
    let batch := (List.range n).flatMap fun i => [i, i, i]
    let unique := fresh [] batch
    (unique.take 5, (unique.drop 5).length)
  IO.println (Json.mkObj [("targets", toJson targets), ("warnings", toJson warnings)]).compress
