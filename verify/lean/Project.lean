import Std
import Lean.Data.Json

namespace Project

/-- #728. For diagnostics with identical message, code and range, the remaining
    identity is the canonical authored path. Numbers stand for interned paths. -/
def unique : List Nat → List Nat
  | [] => []
  | file :: rest => (unique rest).insert file

theorem retainsEveryFile (file : Nat) (errors : List Nat) :
    file ∈ unique errors ↔ file ∈ errors := by
  induction errors <;> simp_all [unique]

theorem reportsOnce (errors : List Nat) : (unique errors).Nodup := by
  induction errors with
  | nil => simp [unique]
  | cons file rest ih =>
    by_cases h : file ∈ unique rest
    · simpa [unique, h] using ih
    · simp [unique, h, ih, List.insert]

/-- #731. One revision ID represents the complete set of JS, declarations and
    maps for a project. No rejected candidate may replace part of the snapshot. -/
def publish (previous : Nat) (attempt : Nat × List Nat) : Nat :=
  if attempt.2.isEmpty then attempt.1 else previous

theorem failedBuildsKeepSnapshot (revision : Nat) (attempts : List (Nat × List Nat))
    (failed : ∀ attempt ∈ attempts, attempt.2 ≠ []) :
    attempts.foldl publish revision = revision := by
  induction attempts with
  | nil => rfl
  | cons attempt rest ih =>
    have blocked := failed attempt (by simp)
    have skip : publish revision attempt = revision := by simp [publish, blocked]
    simp only [List.foldl_cons, skip]
    exact ih (fun a h => failed a (by simp [h]))

/-- #734. Import and require sites for a given specifier have independent slots. -/
inductive SyntaxKind where
  | importSite | requireSite
  deriving DecidableEq

def bind (edges : SyntaxKind → Nat) (kind : SyntaxKind) (target : Nat) : SyntaxKind → Nat :=
  fun key => if key = kind then target else edges key

theorem independent (edges : SyntaxKind → Nat) (first second : SyntaxKind)
    (different : first ≠ second) (x y : Nat) :
    bind (bind edges first x) second y first = x ∧
    bind (bind edges first x) second y second = y := by
  simp [bind, different]

/-- #737. In the presence of both a usable reference and its declaration,
    only an explicit opt-out selects the built declaration. -/
def reference (disableRedirect : Bool) (source declaration : Nat) : Nat :=
  if disableRedirect then declaration else source

theorem liveUnaffectedByStaleBuild (source old fresh : Nat) :
    reference false source old = reference false source fresh := rfl

theorem optOutUnaffectedByEdit (old fresh declaration : Nat) :
    reference true old declaration = reference true fresh declaration := rfl

end Project

open Project Lean

-- The Node fixtures compare their real observations with these model traces.
def main : IO Unit := do
  let aliases := (List.range 16).flatMap fun i =>
    let edges := if i / 2 % 2 = 1 then
      bind (bind (fun _ => 0) .importSite (2*i)) .requireSite (2*i+1)
    else
      bind (bind (fun _ => 0) .requireSite (2*i+1)) .importSite (2*i)
    [edges .importSite, edges .requireSite]
  let edits := (List.range 8).map fun i =>
    [false, true].map fun optOut => reference optOut (i % 2) (i / 2 % 2)
  let builds := ([(1, []), (2, [0, 2, 5]), (2, [1, 3, 4]), (3, [])] : List (Nat × List Nat))
  let snapshots := (builds.foldl (fun xs attempt => publish (xs.headD 0) attempt :: xs) []).reverse
  let counts := (List.range 22).map fun n => (unique ((List.range n).flatMap fun i => [i, i])).length
  IO.println (Json.mkObj [("aliases", toJson aliases), ("edits", toJson edits),
    ("snapshots", toJson snapshots), ("counts", toJson counts)]).compress
