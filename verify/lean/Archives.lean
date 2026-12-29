import Std
import Lean.Data.Json

namespace Archives

/-- A rank is the bytewise order of a distinct file name. Each rank identifies
    one complete local record, including any trailing data descriptor. -/
def canonical (ids : List Nat) := ids.mergeSort (fun x y => decide (x ≤ y))

theorem sorted (ids : List Nat) : (canonical ids).Pairwise (· ≤ ·) := by
  have order := List.pairwise_mergeSort (le := fun x y : Nat => decide (x ≤ y))
    (by simp only [decide_eq_true_eq]; intros; omega)
    (by simp; intros; omega) ids
  simpa [canonical] using order

theorem sameOrder {a b : List Nat} (h : a.Perm b) : canonical a = canonical b := by
  apply List.Perm.eq_of_pairwise (le := (· ≤ ·)) (fun _ _ _ _ => Nat.le_antisymm)
    (sorted a) (sorted b)
  exact (List.mergeSort_perm a _).trans (h.trans (List.mergeSort_perm b _).symm)

def offsets (size : Nat → Nat) (start : Nat) : List Nat → List Nat
  | [] => []
  | i :: tail => start :: offsets size (start + size i) tail

theorem nextStart (size : Nat → Nat) (start : Nat) (a b : List Nat) :
    offsets size start (a ++ b) =
      offsets size start a ++ offsets size (start + (a.map size).sum) b := by
  induction a generalizing start with
  | nil => simp [offsets]
  | cons _ _ ih => simp [offsets, ih, Nat.add_assoc]

theorem sameOffsets (size : Nat → Nat) {a b : List Nat} (h : a.Perm b) :
    offsets size 0 (canonical a) = offsets size 0 (canonical b) := by rw [sameOrder h]

/-- A rewritten archive starts at zero and has no unused bytes between its
    central directory and end record. Local offsets identify distinct records. -/
def complete (first directory bytes endPos : Nat) (starts : List Nat) : Bool :=
  decide (first = 0 ∧ directory + bytes = endPos ∧ starts.Nodup)

theorem refusesExtraBytes (first directory bytes gap : Nat) (starts : List Nat)
    (h : 0 < first + gap) :
    complete first directory bytes (directory + bytes + gap) starts = false := by
  simp only [complete, decide_eq_false_iff_not]
  intro h'
  omega

theorem refusesDuplicate (first directory bytes endPos i : Nat) (tail : List Nat) :
    complete first directory bytes endPos (i :: i :: tail) = false := by
  simp [complete]

/-- For a valid list of parsed archive records the record is unambiguous
    exactly when it is the only one in the report. -/
def one {α : Type} (records : List α) : Option α :=
  if records.length = 1 then records.head? else none

theorem exactlyOne {α : Type} (records : List α) (record : α) :
    one records = some record ↔ records = [record] := by
  match records with
  | [] => simp [one]
  | [_] => simp [one]
  | _ :: _ :: _ => simp [one]

/-- Repacking always reads the saved full package, even after a previous skip. -/
def repack (full : List Nat) (skips : List Nat) :=
  skips.foldl (fun _ mask => full.filter fun i => !mask.testBit i) full

theorem lastSelection (full history : List Nat) (last : Nat) :
    repack full (history ++ [last]) = repack full [last] := by
  simp [repack, List.foldl_append]

theorem restoresAll (full history : List Nat) :
    repack full (history ++ [0]) = full := by
  rw [lastSelection]
  simp [repack]

end Archives

open Archives Lean

def main : IO Unit := do
  let layouts := (List.range 128).map fun seed =>
    let ids := canonical (List.range (2 + seed % 7)).reverse
    let size := fun i => 55 + (41 * seed + 23 * i) % 251
    offsets size 0 ids ++ [(ids.map size).sum]
  let checks := (List.range 32).map fun n =>
    let k := n + 1
    [complete k k 0 k [], complete 0 128 142 (270+k) [0,64],
     complete 0 128 142 270 [0,0], complete 0 128 142 270 [0,64]]
  let kept := (List.range 64).map fun mask => repack (List.range 6) [31, 63, mask]
  let reports := (List.range 64).map fun mask =>
    (List.range 4).map fun n => one ((List.range n).map fun index => mask + index)
  IO.println (Json.mkObj [("layouts", toJson layouts), ("checks", toJson checks),
    ("kept", toJson kept), ("reports", toJson reports)]).compress
