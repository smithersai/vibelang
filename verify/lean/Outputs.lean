import Std
import Lean.Data.Json

namespace NativeOutputs

/-- The loader changes the complete declaration layout after checking.
    Each bit indicates that the corresponding old declaration is present. -/
def retained (old : List Bool) (errors : List Nat) :=
  if errors.isEmpty then old.map (fun _ => false) else old

theorem allOrNone (old : List Bool) (errors : List Nat) :
    (errors ≠ [] → retained old errors = old) ∧
    (errors = [] → ∀ bit ∈ retained old errors, bit = false) := by
  cases errors <;> simp [retained]

/-- A project with authored sources and compatibility declarations. A retry
    selects only the authored inputs, including those with a type error. -/
inductive Input where
  | source (id : Nat) | sidecar (id : Nat)

def roots (inputs : List Input) : List Nat := inputs.filterMap fun
  | .source id => some id
  | .sidecar _ => none

theorem outputsDoNotBecomeInputs (sources previous : List Nat) :
    roots (sources.map Input.source ++ previous.map Input.sidecar) = sources := by
  simp [roots, List.filterMap_map, Function.comp_def]

/-- Edges are labeled by the module selected by a relative or index lookup. -/
def affected (edges : List Nat) (changed : Nat) := edges.filter (· == changed)

theorem noUnrelatedEdge (edges : List Nat) (changed target : Nat) :
    target ∈ affected edges changed ↔ target ∈ edges ∧ target = changed := by
  simp [affected]

inductive Mode where
  | preserve | react | reactNative

def suffix : Mode → String
  | .preserve => ".jsx"
  | _ => ".js"

theorem jsxOnlyUnderPreserve (mode : Mode) :
    suffix mode = ".jsx" ↔ mode = .preserve := by
  cases mode <;> simp [suffix]

/-- Bun's literal and percent-encoded paths must not share an entry.
    A pair of distinct IDs also models the view and directory index. -/
def load (table : Bool → Nat) (key : Bool) (value : Nat) : Bool → Nat :=
  fun k => if k = key then value else table k

def loadBoth (reverse : Bool) (a b : Nat) : Bool → Nat :=
  if reverse then load (load (fun _ => 0) true b) false a
  else load (load (fun _ => 0) false a) true b

theorem independentTargets (reverse : Bool) (a b : Nat) :
    loadBoth reverse a b false = a ∧ loadBoth reverse a b true = b := by
  cases reverse <;> simp [loadBoth, load]

theorem loadOrderIrrelevant (a b : Nat) :
    loadBoth false a b = loadBoth true a b := by
  funext key
  cases key <;> rfl

end NativeOutputs

open NativeOutputs Lean

def main : IO Unit := do
  let previous := [[2322], [2307], []].map (retained [true, true])
  let ids := List.range 4
  let attempts := (List.range 3).map fun _ =>
    (roots (ids.map Input.source ++ ids.map Input.sidecar)).length
  let edges := [0, 0, 0, 1, 1, 1, 1, 1, 1, 1]
  let counts := [0, 1].map fun changed => (affected edges changed).length
  let names := [Mode.preserve, .react, .reactNative].map suffix
  let collisions := (List.range 8).map fun i =>
    [false, true].map (loadBoth (i.testBit 0) (2*i) (2*i+1))
  let preload := (List.range 12).map fun i =>
    let value := if i.testBit 0 then 19 else 7
    [false, false, true, true, false, false, false].map (loadBoth false value (2*value))
  IO.println (Json.mkObj [("collisions", toJson collisions), ("preload", toJson preload),
    ("previous", toJson previous), ("attempts", toJson attempts),
    ("affected", toJson counts), ("suffixes", toJson names)]).compress
