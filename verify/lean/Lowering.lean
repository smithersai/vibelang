import Std

namespace Lowering

/-- VIP-1 subset: pure return, typed failure, and addition of two tried effects. -/
inductive Source where
  | value (n : Nat)
  | failure (tag : String)
  | addTried (left right : Source)

def evaluate : Source → Except String Nat
  | .value n => .ok n
  | .failure e => .error e
  | .addTried left right => do
    let a ← evaluate left
    let b ← evaluate right
    return a + b

/-- Instructions model the yielded operands and return expression in a $gen body. -/
inductive Op where
  | push (n : Nat)
  | fail (tag : String)
  | add

def lower : Source → List Op
  | .value n => [.push n]
  | .failure e => [.fail e]
  | .addTried left right => lower left ++ lower right ++ [.add]

def run : List Op → List Nat → Except String (List Nat)
  | [], stack => .ok stack
  | .fail tag :: _, _ => .error tag
  | .push n :: rest, stack => run rest (n :: stack)
  | .add :: rest, b :: a :: stack => run rest ((a + b) :: stack)
  | .add :: _, _ => .error "stack underflow"

theorem lowerCorrect (term : Source) (tail : List Op) (stack : List Nat) :
    run (lower term ++ tail) stack =
      (evaluate term).bind (fun n => run tail (n :: stack)) := by
  induction term generalizing tail stack with
  | value n => rfl
  | failure tag => rfl
  | addTried a b left right =>
    simp only [lower, List.append_assoc, left, evaluate]
    cases ea : evaluate a with
    | error e => rfl
    | ok x =>
      simp only [Except.bind]
      rw [right]
      cases eb : evaluate b <;> rfl

end Lowering
