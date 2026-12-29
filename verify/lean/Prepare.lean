import Std
import Lean.Data.Json

namespace Prepare

/-- Values identify complete file contents. None denotes a deleted file. -/
def undo (before after : Nat) (disk : Option Nat) : Option Nat :=
  if disk = some after then some before else disk

theorem idempotent (before after : Nat) (disk : Option Nat) :
    undo before after (undo before after disk) = undo before after disk := by
  unfold undo
  split <;> simp_all

theorem keepsEdit (before after : Nat) (disk : Option Nat) (h : disk ≠ some after) :
    undo before after disk = disk := by simp [undo, h]

/-- At an arbitrary interruption, an unchanged file either still has its
    old contents or has been atomically replaced by the new contents. -/
theorem anyInterruption (before after i cut : Nat) :
    undo before after (some (if i < cut then after else before)) = some before := by
  by_cases h : i < cut <;> simp [undo, h]

/-- Each root lockfile section follows only its corresponding manifest pin.
    Its dependency may be missing, a direct release pin or an unrelated range. -/
def pin (root : Bool) (old next locked : Nat) (manifest : Option Nat) : Nat :=
  match root, manifest with
  | true, some v => if v = old then next else v
  | _, _ => locked

theorem preservesSibling (old next locked : Nat) (manifest : Option Nat) :
    pin false old next locked manifest = locked := rfl

theorem independentOfStalePin (old next a b v : Nat) :
    pin true old next a (some v) = pin true old next b (some v) := rfl

theorem catchesUp (old next locked : Nat) :
    pin true old next locked (some old) = next := by simp [pin]

theorem keepsRange (old next locked v : Nat) (h : v ≠ old) :
    pin true old next locked (some v) = v := by simp [pin, h]

/-- A marker identifies a line with the release notice syntax. Only the first
    such line announces the current version. Other lines can quote history. -/
def refresh (next : Nat) : List (Bool × Nat) → List (Bool × Nat)
  | [] => []
  | (true, _) :: tail => (true, next) :: tail
  | line :: tail => line :: refresh next tail

theorem firstNotice (next stale : Nat) (intro : List Nat) (tail : List (Bool × Nat)) :
    refresh next (intro.map (false, ·) ++ (true, stale) :: tail) =
      intro.map (false, ·) ++ (true, next) :: tail := by
  induction intro with
  | nil => rfl
  | cons _ _ ih => simp [refresh, ih]

end Prepare

open Lean Prepare

def main : IO Unit := do
  let positions := List.range 4
  let retries := (List.range 5).flatMap fun cut =>
    (List.range 81).map fun mask => positions.map fun i =>
      let disk := match mask / 3^i % 3 with
        | 0 => some (if i < cut then 2 else 1)
        | 1 => some 3
        | _ => none
      undo 1 2 disk
  let locks := (List.range 256).map fun mask => positions.map fun i =>
    let v := mask / 4^i % 4
    pin true 1 4 0 (if v = 0 then none else some v)
  let notices := (List.range 64).map fun i =>
    let intro := (List.range (i % 8)).map fun n => (false, n)
    (refresh 100 (intro ++ [(true, i), (false, i), (true, i)])).map Prod.snd
  IO.println (toJson (retries, locks, notices)).compress
