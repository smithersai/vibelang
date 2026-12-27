import Std
import Lean.Data.Json

namespace Starter

/-- Input is the ASCII basename *after* case folding and punctuation cleanup.
    On that alphabet a Lean character is one JS UTF-16 code unit. -/
def packageName (cleaned : String) : String :=
  let name := String.ofList (cleaned.toList.take 214)
  if name = "" ∨ name = "node_modules" ∨ name = "favicon.ico" then "vibelang-app" else name

theorem validName (cleaned : String) :
    (packageName cleaned).length ≤ 214 ∧ packageName cleaned ≠ "" ∧
    packageName cleaned ≠ "node_modules" ∧ packageName cleaned ≠ "favicon.ico" := by
  unfold packageName
  dsimp only
  split
  · decide
  · rename_i h
    exact ⟨by simp; omega, fun e => h (.inl e), fun e => h (.inr (.inl e)), fun e => h (.inr (.inr e))⟩

/-- POSIX single quote escaping, within the outer pair of quotes. -/
def escape : List Char → List Char
  | [] => []
  | c :: cs => if c = '\'' then '\'' :: '\\' :: '\'' :: '\'' :: escape cs else c :: escape cs

def unescape : List Char → Option (List Char)
  | [] => some []
  | '\'' :: '\\' :: '\'' :: '\'' :: cs => (unescape cs).map ('\'' :: ·)
  | '\'' :: _ => none
  | c :: cs => (unescape cs).map (c :: ·)

theorem quoteRoundTrip (cs : List Char) : unescape (escape cs) = some cs := by
  induction cs with
  | nil => rfl
  | cons c cs ih =>
    by_cases h : c = '\''
    · subst c; simp [escape, unescape, ih]
    · simp [escape, h, unescape, ih]

inductive PathState where
  | available | file | blockedParent
  deriving DecidableEq, Lean.FromJson

inductive Install where
  | manual | installed | missing
  deriving DecidableEq, Lean.FromJson

inductive Result where
  | reject (message : String)
  | recover (message : String)
  | ready (commands : List String)
  deriving DecidableEq

/-- The parser has already separated flags from the optional directory.
    Only recover and ready represent a written scaffold. -/
def plan (arg : Option String) (path : PathState) (install : Install) (manager : String) : Result :=
  let target := arg.getD "vibelang-app"
  if target = "" then .reject "empty directory argument" else
  match path with
  | .file => .reject "is not a directory"
  | .blockedParent => .reject "Could not create"
  | .available =>
    let steps := [manager ++ " run build", manager ++ " run start"]
    match install with
    | .manual => .ready ((manager ++ " install") :: steps)
    | .installed => .ready steps
    | .missing => .recover (manager ++ " was not found")

theorem emptyRejected (path install manager) :
    plan (some "") path install manager = .reject "empty directory argument" := by
  simp [plan]

theorem obstacleRejected (arg path install manager) (h : path ≠ PathState.available) :
    ∃ reason, plan arg path install manager = .reject reason := by
  cases path <;> simp_all [plan] <;> split <;> simp

theorem missingRecoverable (arg manager) (h : arg ≠ some "") :
    plan arg .available .missing manager = .recover (manager ++ " was not found") := by
  cases arg <;> simp_all [plan]

theorem installExactlyOnce (arg manager install steps)
    (h : plan arg .available install manager = .ready steps) :
    (if install = .installed then [manager ++ " install"] else []) ++ steps =
      [manager ++ " install", manager ++ " run build", manager ++ " run start"] := by
  unfold plan at h
  dsimp only at h
  split at h
  · contradiction
  · cases install <;> simp_all

/-- Manifest fields overwritten by the starter, even on a missing installer. -/
structure Metadata where
  name : String
  version : String
  compiler : String
  deriving Lean.ToJson

def metadata (result : Result) (cleaned compiler : String) : Option Metadata :=
  match result with
  | .reject _ => none
  | .recover _ | .ready _ => some ⟨packageName cleaned, "0.0.0", compiler⟩

theorem writesMetadata (arg path install manager cleaned compiler) :
    (metadata (plan arg path install manager) cleaned compiler).isSome = true ↔
      arg ≠ some "" ∧ path = PathState.available := by
  cases arg with
  | none => cases path <;> cases install <;> simp [plan, metadata]
  | some name =>
    by_cases h : name = ""
    · simp [plan, h, metadata]
    · cases path <;> cases install <;> simp [plan, h, metadata]

theorem freshMetadata (result cleaned compiler m) (h : metadata result cleaned compiler = some m) :
    m.version = "0.0.0" ∧ m.compiler = compiler ∧ m.name ≠ "" ∧ m.name.length ≤ 214 := by
  obtain ⟨hsize, hname, _⟩ := validName cleaned
  cases result <;> simp [metadata] at h <;> subst m <;> exact ⟨rfl, rfl, hname, hsize⟩

-- Check the actual template text against the two obsolete checkout instructions.
def readme : String := include_str "../../packages/create-vibelang/template/README.md"

theorem standaloneReadme :
    ¬ List.IsInfix "scripts/setup.sh".toList readme.toList ∧
    ¬ List.IsInfix "local VibeLang checkout".toList readme.toList := by
  decide +kernel

end Starter

-- The Node harness supplies the post-cleanup name and filesystem/installer
-- observations. Compare the projected decisions to the CLI on the same cases.
open Starter Lean

structure Sample where
  target : String
  cleaned : String
  path : PathState
  install : Install
  manager : String
  compiler : String
  deriving FromJson

def main (args : List String) : IO Unit := do
  for arg in args do
    let s : Sample ← IO.ofExcept (Json.parse arg >>= fromJson?)
    let result := plan (some s.target) s.path s.install s.manager
    let output := match result with
      | .reject reason => Json.mkObj [("reject", toJson reason)]
      | .recover reason => Json.mkObj [("recover", toJson reason)]
      | .ready steps => Json.mkObj [("steps", toJson steps)]
    IO.println (Json.mkObj [
      ("result", output), ("metadata", toJson (metadata result s.cleaned s.compiler)),
      ("escaped", toJson (String.ofList (escape s.target.toList))) ]).compress
