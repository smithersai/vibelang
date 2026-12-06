import Std

namespace Hygiene

/-- Entry zero reserves the unsuffixed helper. Entry n reserves suffix n. -/
def firstFree : List Bool → Nat
  | [] => 0
  | false :: _ => 0
  | true :: rest => 1 + firstFree rest

theorem chosenFree (reserved : List Bool) :
    reserved[firstFree reserved]?.getD false = false := by
  induction reserved with
  | nil => rfl
  | cons b rest ih =>
    cases b
    · rfl
    · simpa [firstFree, Nat.add_comm] using ih

end Hygiene
