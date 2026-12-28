import Std
import Lean.Data.Json

namespace Wiki

/-- The declaration directory determines a package-relative input's anchor.
    The caller may be in .smithers while the declaration belongs to root. -/
def anchored (base relative : List String) := base ++ relative

def note (dirs : List String) (name : String) :=
  ["docs", "wiki"] ++ dirs ++ [name ++ ".md"]

theorem exactRoot (dirs : List String) (name : String) :
    anchored [] (note dirs name) = note dirs name := rfl

theorem wrongPackage (dirs : List String) (name : String) :
    anchored [".smithers"] (note dirs name) ≠ note dirs name := by
  simp [anchored, note]

theorem anchorInjective (base left right : List String)
    (same : anchored base left = anchored base right) : left = right := by
  simpa [anchored] using same

theorem noMissingInputs (inputs : List (List String)) :
    inputs.map (anchored []) = inputs := by
  induction inputs <;> simp_all [anchored]

end Wiki

open Lean Wiki

def main : IO Unit := do
  let samples := (List.range 64).map fun i =>
    let dirs := (List.range 6).filterMap fun bit =>
      if i.testBit bit then some ("group " ++ toString bit) else none
    let name := "Note-" ++ toString i
    (dirs, String.intercalate "/" (anchored [] (note dirs name)))
  IO.println (toJson samples).compress
