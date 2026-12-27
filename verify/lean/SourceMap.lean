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

/-- A single replacement. At a shared boundary, ends take the left span
    and starts take the right span. At offset zero there is no left span. -/
def project (before removed inserted pos : Nat) (atEnd : Bool) : Nat :=
  if pos < before ∨ (atEnd ∧ 0 < before ∧ pos = before) then pos
  else if pos < before + removed ∨ (atEnd ∧ pos = before + removed) then
    if atEnd then before + inserted else before
  else pos - removed + inserted

theorem insertionBias (before inserted : Nat) :
    project before 0 inserted before false = before + inserted ∧
    project before 0 inserted before true = (if before = 0 then inserted else before) := by
  cases before <;> simp [project]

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

/-- One replacement per plugin, in the coordinates of its own input. -/
structure Edit where
  start : Nat
  removed : Nat
  inserted : Nat

def forward (atEnd : Bool) : List Edit → Nat → Nat
  | [], p => p
  | e :: es, p => forward atEnd es (project e.start e.removed e.inserted p atEnd)

def backward (atEnd : Bool) : List Edit → Nat → Nat
  | [], p => p
  | e :: es, p => project e.start e.inserted e.removed (backward atEnd es p) atEnd

/-- Each stage consumes an in-bounds range and passes its new length to the next. -/
def Fits : List Edit → Nat → Nat → Prop
  | [], src, dst => src = dst
  | e :: es, src, dst => ∃ tail, src = e.start + e.removed + tail ∧
      Fits es (e.start + e.inserted + tail) dst

theorem pipelineBounds (es : List Edit) (src dst : Nat) (atEnd : Bool)
    (fits : Fits es src dst) :
    (∀ p, p ≤ src → forward atEnd es p ≤ dst) ∧
    (∀ p, p ≤ dst → backward atEnd es p ≤ src) := by
  induction es generalizing src with
  | nil =>
    simp only [Fits] at fits
    simp [forward, backward, fits]
  | cons e es ih =>
    obtain ⟨tail, rfl, next⟩ := fits
    obtain ⟨f, b⟩ := ih _ next
    constructor
    · intro p bound
      exact f _ (projectBounds _ _ _ _ _ atEnd bound)
    · intro p bound
      exact projectBounds _ _ _ _ _ atEnd (b p bound)

theorem projectMonotone (before removed inserted p q : Nat) (atEnd : Bool) (ordered : p ≤ q) :
    project before removed inserted p atEnd ≤ project before removed inserted q atEnd := by
  cases atEnd <;> simp [project] <;> repeat' first | omega | split

theorem pipelineMonotone (es : List Edit) (p q : Nat) (atEnd : Bool) (ordered : p ≤ q) :
    forward atEnd es p ≤ forward atEnd es q ∧ backward atEnd es p ≤ backward atEnd es q := by
  induction es generalizing p q with
  | nil => exact ⟨ordered, ordered⟩
  | cons e es ih =>
    constructor
    · exact (ih _ _ (projectMonotone e.start e.removed e.inserted p q atEnd ordered)).1
    · exact projectMonotone _ _ _ _ _ atEnd (ih p q ordered).2

def Copied (atEnd : Bool) : List Edit → Nat → Prop
  | [], _ => True
  | e :: es, p => (p < e.start ∨ e.start + e.removed < p) ∧
      Copied atEnd es (project e.start e.removed e.inserted p atEnd)

theorem pipelineRoundTrip (es : List Edit) (p : Nat) (atEnd : Bool)
    (copied : Copied atEnd es p) :
    backward atEnd es (forward atEnd es p) = p := by
  induction es generalizing p with
  | nil => rfl
  | cons e es ih =>
    obtain ⟨outside, next⟩ := copied
    rw [forward, backward, ih _ next]
    exact copiedRoundTrip _ _ _ _ _ outside

def replacements (size : Nat) : List Edit :=
  (List.range (size + 1)).flatMap fun start =>
    (List.range (size - start + 1)).flatMap fun removed =>
      (List.range 3).map fun inserted => ⟨start, removed, inserted⟩

def pairs : List (List Nat) :=
  (replacements 3).flatMap fun first =>
    let middle := 3 - first.removed + first.inserted
    (replacements middle).flatMap fun second =>
      let size := middle - second.removed + second.inserted
      [false, true].flatMap fun bias =>
        [(List.range 4).map (forward bias [first, second]),
         (List.range (size + 1)).map (backward bias [first, second])]

end SourceMap

open Lean

def main : IO Unit := do
  let positions := (List.range 9).flatMap fun removed =>
    (List.range 9).flatMap fun inserted =>
      [false, true].flatMap fun bias =>
        [(removed, inserted), (inserted, removed)].map fun (src, dst) =>
          (List.range (src+6)).map fun pos => SourceMap.project 2 src dst pos bias
  IO.println (Json.mkObj [("positions", toJson positions), ("pairs", toJson SourceMap.pairs)]).compress
