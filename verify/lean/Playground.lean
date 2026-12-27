import Std
import Lean.Data.Json

namespace Playground

inductive Form
  | record | choice | shape | variants | model | action | operation | value

def forms : List Form := [.record, .choice, .shape, .variants, .model, .action, .operation, .value]

def role : Form → String
  | .record => "record"
  | .choice => "choice"
  | .shape => "shape"
  | .variants => "variants"
  | .model => "model"
  | .action => "action"
  | .operation => "operation"
  | .value => "value"

def keyword : Form → String
  | .record => "interface"
  | .choice | .shape => "type"
  | .variants => "enum"
  | .model => "class"
  | .action => "function"
  | .operation | .value => "const"

/-- A role is sufficient to recover the keyword even if two declarations
    with the same name appear in different modules. -/
def decode (name : String) : Option String :=
  match name with
  | "record" => some "interface"
  | "choice" | "shape" => some "type"
  | "variants" => some "enum"
  | "model" => some "class"
  | "action" => some "function"
  | "operation" | "value" => some "const"
  | _ => none

theorem agreement (f : Form) : decode (role f) = some (keyword f) := by
  cases f <;> rfl

theorem unambiguous (a b : Form) (same : role a = role b) :
    keyword a = keyword b := by
  have h := congrArg decode same
  simpa [agreement] using h

/-- Declaration boundaries are supplied by the parser. Unclassified text
    before, between and after the declarations is always copied. -/
inductive Piece
  | text (value : String)
  | declaration (form : Form) (name : String)

def original : Piece → String
  | .text value => value
  | .declaration form name => keyword form ++ " " ++ name

def restored : Piece → String
  | .text value => value
  | .declaration form name => (decode (role form)).getD "" ++ " " ++ name

theorem roundTrip (pieces : List Piece) :
    pieces.map restored = pieces.map original := by
  induction pieces with
  | nil => rfl
  | cons p rest ih => cases p <;> simp [restored, original, agreement, ih]

end Playground

open Playground Lean

def main : IO Unit := do
  IO.println (toJson (forms.map fun f => (role f, keyword f))).compress
