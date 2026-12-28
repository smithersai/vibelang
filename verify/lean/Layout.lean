import Std
import Lean.Data.Json

namespace Layout

/-- The test host reserves 24 px on each side at a 16 px root font.
    A 42 rem cap applies after subtracting the gutters. -/
def column (width : Nat) := min (width - 48) (42 * 16)

theorem fits (width : Nat) (enough : width ≥ 48) :
    column width + 48 ≤ width ∧ column width ≤ 672 := by
  unfold column
  omega

theorem monotone (a b : Nat) (le : a ≤ b) : column a ≤ column b := by
  unfold column
  omega

/-- Compare a clipboard completion with the latest request. The previous
    state is absent while waiting for the latest completion. -/
def finish (latest completed : Nat) (ok : Bool) (state : Option Bool) : Option Bool :=
  if latest = completed then some ok else state

theorem staleIgnored (latest completed : Nat) (ok : Bool) (state : Option Bool)
    (older : completed < latest) : finish latest completed ok state = state := by
  simp [finish, Nat.ne_of_gt older]

theorem orderIndependent (latest old : Nat) (ok previous : Bool)
    (earlier : old < latest) :
    finish latest old previous (finish latest latest ok none) =
    finish latest latest ok (finish latest old previous none) := by
  simp [finish, Nat.ne_of_gt earlier]

end Layout

open Layout Lean

def main : IO Unit := do
  let widths := [320, 399, 400, 401, 559, 560, 561, 719, 720, 721, 1024, 1366] ++
    (List.range 52).map (fun n => 320 + (n * 397 + 33) % 1280)
  let outcomes := (List.range 8).map fun mask =>
    let old := finish 2 1 (mask.testBit 0)
    let latest := finish 2 2 (mask.testBit 1)
    let (first, second) := if mask.testBit 2 then (latest, old) else (old, latest)
    (first none, second (first none))
  IO.println (Json.mkObj [("columns", toJson (widths.map fun w => (w, column w))),
    ("outcomes", toJson outcomes)]).compress
