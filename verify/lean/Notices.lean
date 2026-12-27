import Std
import Lean.Data.Json

namespace Notices

/-- Each input contributes a package identifier and the number of emitted bytes. -/
def owners : List (Nat × Nat) → List Nat
  | [] => []
  | (owner, bytes) :: rest =>
    if bytes = 0 then owners rest else (owners rest).insert owner

theorem exactlyContributors (name : Nat) (inputs : List (Nat × Nat)) :
    name ∈ owners inputs ↔ ∃ bytes, (name, bytes) ∈ inputs ∧ bytes ≠ 0 := by
  induction inputs with
  | nil => simp [owners]
  | cons input rest ih =>
    obtain ⟨owner, bytes⟩ := input
    by_cases empty : bytes = 0
    · simp [owners, empty, ih, or_and_right, exists_or]
    · simp [owners, empty, ih, or_and_right, exists_or, and_assoc]

theorem oncePerPackage (inputs : List (Nat × Nat)) : (owners inputs).Nodup := by
  induction inputs with
  | nil => simp [owners]
  | cons input rest ih =>
    obtain ⟨name, bytes⟩ := input
    by_cases empty : bytes = 0
    · simp [owners, empty, ih]
    · by_cases duplicate : name ∈ owners rest
      · simpa [owners, empty, duplicate] using ih
      · simp [owners, empty, duplicate, List.insert, ih]

end Notices

open Lean Notices

def main : IO Unit := do
  let matrices := (List.range 16).map fun mask =>
    let inputs := (List.range 4).flatMap fun owner =>
      let active := (mask / 2 ^ owner) % 2
      [(owner, active), (owner, 0), (owner, active)]
    (owners inputs).mergeSort
  IO.println (toJson matrices).compress
