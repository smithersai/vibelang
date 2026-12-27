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

/-- #734. Explicit ".ts" value imports from a configured project. Rewriting
    a relative import cannot authorize a non-relative package alias. -/
def extensionDiagnostic (rewrite allow : Option Bool) (alias : Bool) : Nat :=
  if rewrite.getD false then (if alias then 2877 else 0)
  else if allow.getD false then 0 else 5097

theorem extensionAccepted (rewrite allow : Option Bool) (alias : Bool) :
    extensionDiagnostic rewrite allow alias = 0 ↔
    (rewrite = some true ∧ alias = false) ∨
    (rewrite ≠ some true ∧ allow = some true) := by
  have enabled (option : Option Bool) : option.getD false = true ↔ option = some true := by
    cases option <;> simp
  by_cases h : rewrite = some true <;> simp [extensionDiagnostic, enabled, h]

/-- #737. An attempted import registers its own path even on failure.
    Dependencies visited before that attempt remain observable too. -/
def observed (earlier : List Nat) (attempt : Nat) : List Nat := attempt :: earlier

theorem failedImportWatched (earlier : List Nat) (attempt : Nat) :
    attempt ∈ observed earlier attempt ∧ ∀ file ∈ earlier, file ∈ observed earlier attempt := by
  simp [observed]
  grind

/-- #737. A file ID represents a basename and extension, while a bit mask
    records the spelling of ASCII letters in the basename. -/
def ownerKey (sensitive : Bool) (id mask : Nat) : Nat × Nat :=
  (id, if sensitive then mask else 0)

theorem ownership (sensitive : Bool) (id mask candidate : Nat) :
    ownerKey sensitive id mask = ownerKey sensitive candidate 0 ↔
    id = candidate ∧ (sensitive = false ∨ mask = 0) := by
  cases sensitive <;> simp [ownerKey]

/-- Selection over the references in search order. An owner must list
    the file, even when another file in the directory has a different owner. -/
def owner (file : Nat) : List (Nat × List Nat) → Option Nat
  | [] => none
  | (id, files) :: more => if file ∈ files then some id else owner file more

theorem selectedListsFile (file id : Nat) (projects : List (Nat × List Nat))
    (found : owner file projects = some id) :
    ∃ files, (id, files) ∈ projects ∧ file ∈ files := by
  induction projects with
  | nil => simp [owner] at found
  | cons head rest ih =>
    rcases head with ⟨current, inputs⟩
    by_cases listed : file ∈ inputs
    · simp [owner, listed] at found
      exact ⟨inputs, by simp [found], listed⟩
    · obtain ⟨files, mem, hit⟩ := ih (by simpa [owner, listed] using found)
      exact ⟨files, by simp [mem], hit⟩

/-- A runtime entry outside the build root ignores the layout diagnostic
    TS6059, never an authored type error such as TS2322. -/
def emits (errors : List Nat) : Bool := errors.all (· == 6059)

theorem layoutOnly (errors : List Nat) :
    emits (6059 :: errors) = true ↔ ∀ code ∈ errors, code = 6059 := by
  simp [emits]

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
  let flags := [none, some false, some true]
  let extensions := flags.flatMap fun rewrite =>
    flags.flatMap fun allow => [false, true].map (extensionDiagnostic rewrite allow)
  let watch := (List.range 16).map fun i =>
    let depth := i % 8 + 1
    let files := observed (List.range depth) depth
    [files.contains (depth + 1), files.contains depth]
  let owns := fun sensitive => (List.range 64).flatMap fun mask =>
    [0, 1].map fun id => ownerKey sensitive id mask == ownerKey sensitive id 0
  let projects := (List.range 3).map fun id => (id, (List.range 8).map fun j => j*3+id)
  let owners := (List.range 24).map fun file => owner file projects
  let emitted := (List.range 4).flatMap fun _ => [emits [6059], emits [6059, 2322]]
  IO.println (Json.mkObj [("owners", toJson owners), ("emitted", toJson emitted),
    ("extensions", toJson extensions), ("watch", toJson watch),
    ("sensitive", toJson (owns true)), ("folded", toJson (owns false)), ("aliases", toJson aliases), ("edits", toJson edits),
    ("snapshots", toJson snapshots), ("counts", toJson counts)]).compress
