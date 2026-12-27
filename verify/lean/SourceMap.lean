import Std
import Lean.Data.Json

namespace SourceMap

/-- Offset lookup across one verbatim segment and its two synthesized gaps.
    The caller supplies ordered segments with equal virtual and original lengths. -/
def lookup (previous original start stop pos : Nat) : Nat :=
  if pos < start then previous
  else if pos < stop then original + (pos - start)
  else original + (stop - start)

theorem monotone (previous original start stop p q : Nat)
    (ordered : previous ≤ original) (segment : start ≤ stop) (positions : p ≤ q) :
    lookup previous original start stop p ≤ lookup previous original start stop q := by
  unfold lookup
  split <;> split <;> first | omega | (split <;> first | omega | (split <;> omega))

theorem roundTrip (previous original start stop pos : Nat)
    (lo : start ≤ pos) (hi : pos < stop) :
    start + (lookup previous original start stop pos - original) = pos := by
  simp only [lookup, ite_eq_right (Nat.not_lt.mpr lo), ite_eq_left hi]
  omega

/-- A single replacement with a nonempty copied prefix and suffix.
    Starts at an insertion move past it. Ends stay before it. -/
def project (before removed inserted pos : Nat) (atEnd : Bool) : Nat :=
  if pos < before ∨ (atEnd ∧ pos = before) then pos
  else if pos < before + removed ∨ (atEnd ∧ pos = before + removed) then
    if atEnd then before + inserted else before
  else pos - removed + inserted

theorem insertionBias (before inserted : Nat) :
    project before 0 inserted before false = before + inserted ∧
    project before 0 inserted before true = before := by
  simp [project]

theorem copiedRoundTrip (before removed inserted pos : Nat) (atEnd : Bool)
    (outside : pos < before ∨ before + removed < pos) :
    project before inserted removed (project before removed inserted pos atEnd) atEnd = pos := by
  rcases outside with left | right
  · simp [project, left]
  · have first : project before removed inserted pos atEnd = pos - removed + inserted := by
      unfold project
      split <;> first | omega | (split <;> omega)
    rw [first]
    unfold project
    split <;> first | omega | (split <;> omega)

theorem projectBounds (before removed inserted pos suffix : Nat) (atEnd : Bool)
    (bound : pos ≤ before + removed + suffix) :
    project before removed inserted pos atEnd ≤ before + inserted + suffix := by
  unfold project
  split <;> first | omega | (split <;> first | omega | (split <;> omega))

end SourceMap

open Lean

def main : IO Unit := do
  let positions := (List.range 9).flatMap fun removed =>
    (List.range 9).flatMap fun inserted =>
      [false, true].flatMap fun bias =>
        [(removed, inserted), (inserted, removed)].map fun (src, dst) =>
          (List.range (src+6)).map fun pos => SourceMap.project 2 src dst pos bias
  IO.println (Json.mkObj [("positions", toJson positions)]).compress
