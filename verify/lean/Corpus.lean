import Std
import Lean.Data.Json

open Lean

namespace Corpus

/-- Only the source body changes. The configuration has independent positions. -/
structure Event where
  file : String
  row : Nat
  column : Nat
  level : String
  code : String
  deriving ToJson, FromJson, DecidableEq

structure Batch where
  delta : Nat
  original : List Event
  deriving FromJson

def shift (delta : Nat) (event : Event) : Event :=
  { event with row := event.row + (if event.file == "main.vibe" then delta else 0) }

def unshift (delta : Nat) (event : Event) : Event :=
  { event with row := event.row - (if event.file == "main.vibe" then delta else 0) }

theorem recover (delta : Nat) (events : List Event) :
    (events.map (shift delta)).map (unshift delta) = events := by
  induction events with
  | nil => rfl
  | cons event rest ih => simp [shift, unshift, ih] at *

theorem distinctTracesStayDistinct (delta : Nat) (left right : List Event)
    (different : left ≠ right) : left.map (shift delta) ≠ right.map (shift delta) := by
  intro same
  apply different
  simpa only [recover] using congrArg (List.map (unshift delta)) same

theorem maintainsMultiplicity (delta : Nat) (events : List Event) :
    (events.map (shift delta)).map Event.code = events.map Event.code := by
  induction events <;> simp_all [shift]

theorem maintainsSeverity (delta : Nat) (events : List Event) :
    (events.map (shift delta)).map Event.level = events.map Event.level := by
  induction events <;> simp_all [shift]

def errors (events : List Event) : List String :=
  events.filterMap fun e => if e.level = "error" then some e.code else none

def counts (events : List Event) : List (String × Nat) :=
  let codes := errors events
  codes.eraseDups.map fun code => (code, codes.count code)

theorem shiftErrors (delta : Nat) (events : List Event) :
    errors (events.map (shift delta)) = errors events := by
  simp [errors, List.filterMap_map, Function.comp_def, shift]

theorem shiftCounts (delta : Nat) (events : List Event) :
    counts (events.map (shift delta)) = counts events := by
  simp [counts, shiftErrors]

theorem droppingErrorChangesCount (e : Event) (events : List Event) (h : e.level = "error") :
    (errors (e :: events)).count e.code = (errors events).count e.code + 1 := by
  simp [errors, h]

theorem movedColumnDetected (delta : Nat) (e : Event) (column : Nat) (h : column ≠ e.column) :
    shift delta { e with column } ≠ shift delta e := by
  intro same
  exact h (congrArg Event.column same)

theorem combinedPadding (a b : Nat) (event : Event) :
    shift b (shift a event) = shift (a + b) event := by
  by_cases h : event.file = "main.vibe" <;> simp [shift, h, Nat.add_assoc]

end Corpus

def main : IO Unit := do
  let text ← (← IO.getStdin).getLine
  let .ok json := Json.parse text | throw (IO.userError "Malformed input")
  let .ok batches := fromJson? (α := List Corpus.Batch) json | throw (IO.userError "Malformed traces")
  let predictions := batches.map fun b => (b.original.map (Corpus.shift b.delta), Corpus.counts b.original)
  IO.println (toJson predictions).compress
