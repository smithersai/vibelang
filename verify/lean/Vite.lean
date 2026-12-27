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

/-- Only direct changes and compiled outputs propagate. Traversed JS ancestors
    participate in invalidation, but do not become roots on that basis. -/
def hotRoots (failed : Bool) (changed compiled : List Nat) : List Nat :=
  if failed then [] else (changed ++ compiled).eraseDups

theorem rootExactly (failed : Bool) (changed compiled : List Nat) (i : Nat) :
    i ∈ hotRoots failed changed compiled ↔
    failed = false ∧ (i ∈ changed ∨ i ∈ compiled) := by
  cases failed <;> simp [hotRoots]

theorem errorsBlockUpdates (changed compiled : List Nat) :
    hotRoots true changed compiled = [] := rfl

theorem unchangedJsExcluded (failed : Bool) (changed compiled : List Nat) (i : Nat)
    (hc : i ∉ changed) (hp : i ∉ compiled) :
    i ∉ hotRoots failed changed compiled := by
  simp [rootExactly, hc, hp]

/-- The scanner and the request loader consume the same emitted imports.
    A bit denotes use of a specific language feature in a source file. -/
def visible (mask : Nat) (features : List Nat) : List Nat :=
  features.filter fun i => mask.testBit i

theorem requiredDependencies (mask i : Nat) (features : List Nat) :
    i ∈ visible mask features ↔ i ∈ features ∧ mask.testBit i = true := by
  simp [visible]

end Vite

open Vite Lean

def main : IO Unit := do
  let targets := (List.range 21).flatMap fun _ => [target false true, target true true]
  let warnings := (List.range 21).map fun n =>
    let batch := (List.range n).flatMap fun i => [i, i, i]
    let unique := fresh [] batch
    (unique.take 5, (unique.drop 5).length)
  let dependencies := (List.range 16).map fun mask => visible mask (List.range 4)
  let roots := (List.range 16).map fun mask =>
    let changed := visible mask (List.range 4)
    (hotRoots false changed [2], hotRoots true changed [2])
  IO.println (Json.mkObj [("targets", toJson targets), ("warnings", toJson warnings),
    ("dependencies", toJson dependencies), ("roots", toJson roots)]).compress
