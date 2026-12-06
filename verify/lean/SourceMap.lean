import Std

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

end SourceMap
