import Std
import Lean.Data.Json

open Lean

namespace Labels

/-- Markdown code delimiters are syntax. Backslash-escaped backticks and
    table separators inside the label are visible characters. -/
def flatten : List Char → List Char
  | [] => []
  | '\\' :: '`' :: rest => '`' :: flatten rest
  | '\\' :: '|' :: rest => '|' :: flatten rest
  | '`' :: rest => flatten rest
  | c :: rest => c :: flatten rest

def escape : List Char → List Char
  | [] => []
  | '`' :: rest => '\\' :: '`' :: escape rest
  | '|' :: rest => '\\' :: '|' :: escape rest
  | c :: rest => c :: escape rest

theorem codeRoundTrip (input : List Char) (noSlash : '\\' ∉ input) :
    flatten (escape input ++ ['`']) = input := by
  induction input with
  | nil => simp [escape, flatten]
  | cons c rest ih =>
    simp only [List.mem_cons, not_or] at noSlash
    have h : c ≠ '\\' := Ne.symm noSlash.1
    by_cases tick : c = '`'
    · simp [tick, escape, flatten, ih noSlash.2]
    by_cases pipe : c = '|'
    · simp [pipe, escape, flatten, ih noSlash.2]
    simp [h, escape, flatten, ih noSlash.2]

theorem inlineCode (input : List Char) (noSlash : '\\' ∉ input) :
    flatten ('`' :: escape input ++ ['`']) = input := by
  simpa [flatten] using codeRoundTrip input noSlash

end Labels

def main : IO Unit := do
  let text ← (← IO.getStdin).getLine
  let .ok json := Json.parse text | throw (IO.userError "Malformed input")
  let .ok labels := fromJson? (α := List String) json | throw (IO.userError "Malformed labels")
  IO.println (toJson (labels.map fun s => String.ofList (Labels.flatten s.toList))).compress
