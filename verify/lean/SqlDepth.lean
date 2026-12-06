import Std

namespace SqlDepth

inductive Admission where
  | enter (depth : Nat)
  | diagnostic (code : Nat)
  deriving DecidableEq

def enterExpr (depth : Nat) : Admission :=
  if depth ≥ 64 then .diagnostic 8001 else .enter (depth + 1)

theorem admittedWithinBudget (depth next : Nat) (h : enterExpr depth = .enter next) :
    next = depth + 1 ∧ next ≤ 64 := by
  unfold enterExpr at h
  split at h <;> simp_all <;> omega

theorem diagnosticSound (depth : Nat) : enterExpr depth = .diagnostic 8001 ↔ 64 ≤ depth := by
  unfold enterExpr
  split <;> simp_all

end SqlDepth
