import Std
import Lean.Data.Json

namespace History

/-- #352. A directed edge points from a consumer to one of its inputs. -/
inductive Depends (edges : Nat → List Nat) (changed : Nat) : Nat → Prop where
  | self : Depends edges changed changed
  | via {consumer input} : input ∈ edges consumer → Depends edges changed input →
      Depends edges changed consumer

def refresh (edges : Nat → List Nat) (changed : Nat) : Nat → Nat → Bool
  | 0, project => project == changed
  | fuel+1, project => project == changed || (edges project).any (refresh edges changed fuel)

theorem refreshSound (edges changed fuel project)
    (h : refresh edges changed fuel project = true) : Depends edges changed project := by
  induction fuel generalizing project with
  | zero =>
    simp [refresh] at h
    exact h.symm ▸ Depends.self
  | succ fuel ih =>
    simp [refresh, List.any_eq_true] at h
    rcases h with rfl | ⟨input, edge, selected⟩
    · exact .self
    · exact .via edge (ih input selected)

theorem refreshComplete {edges changed project} (depends : Depends edges changed project) :
    ∃ fuel, refresh edges changed fuel project = true := by
  induction depends with
  | self => exact ⟨0, by simp [refresh]⟩
  | via edge _ ih =>
    obtain ⟨fuel, h⟩ := ih
    exact ⟨fuel+1, by simp only [refresh, Bool.or_eq_true, List.any_eq_true]; exact .inr ⟨_, edge, h⟩⟩

/-- #332. Quoted arguments are payload. Only identified control tokens drop. -/
inductive Token where
  | mode | force | payload (text : String)

def arguments : List Token → List String
  | [] => []
  | .payload text :: tail => text :: arguments tail
  | _ :: tail => arguments tail

theorem preservesOrder (xs ys : List Token) :
    arguments (xs ++ ys) = arguments xs ++ arguments ys := by
  induction xs with
  | nil => rfl
  | cons x xs ih => cases x <;> simp [arguments, ih]

theorem controlsDrop (xs ys : List Token) :
    arguments (xs ++ [.mode, .force] ++ ys) = arguments (xs ++ ys) := by
  simp [preservesOrder, arguments]

/-- #351. Classify the extension separately from the stem. -/
inductive Extension where
  | ts | mts | tsx | vibex | declaration

def sibling (stem : String) : Extension → Option String
  | .ts => some (stem ++ ".platform.ts")
  | .mts => some (stem ++ ".platform.mts")
  | .tsx | .vibex => some (stem ++ ".platform.tsx")
  | .declaration => none

theorem jsxSibling (stem : String) :
    sibling stem .tsx = sibling stem .vibex ∧ sibling stem .vibex ≠ none ∧
    sibling stem .declaration = none := by simp [sibling]

/-- Search order is the file suffixes followed by the index suffixes.
    The sentinel for no match is the length of the list. -/
def first : List Bool → Nat
  | [] => 0
  | true :: _ => 0
  | false :: tail => 1 + first tail

theorem firstHit (n : Nat) (later : List Bool) :
    first (List.replicate n false ++ true :: later) = n := by
  induction n with
  | zero => rfl
  | succ n ih => simp [List.replicate_succ, first, ih, Nat.add_comm]

theorem misses (n : Nat) : first (List.replicate n false) = n := by
  induction n with
  | zero => rfl
  | succ n ih => simp [List.replicate_succ, first, ih, Nat.add_comm]

/-- #692. A key identifies subject, property and observation kind.
    Option distinguishes an absent slot from a cached undefined value. -/
def observe (cache : Nat → Option (Option Nat)) (key : Nat) (read : Option Nat) :=
  fun k => if k = key then some ((cache key).getD read) else cache k

theorem observeOnce (cache key value changed) :
    observe (observe cache key value) key changed = observe cache key value := by
  funext k
  by_cases h : k = key <;> simp [observe, h]

theorem otherSlotStable (cache key value k) (h : k ≠ key) :
    observe cache key value k = cache k := by simp [observe, h]

/-- Loader visibility after canonicalizing a diagnostic's nonempty path. -/
def visible (own source listed globals : Bool) : Bool :=
  own || (globals && !source && !listed)

theorem isolated (listed globals : Bool) : visible false true listed globals = false := by
  simp [visible]

theorem projectWide (own source listed : Bool) :
    visible own source listed true = true ↔ own = true ∨ (source = false ∧ listed = false) := by
  simp [visible]

/-- A missing receipt permits inference. An invalid or ambiguous explicit
    receipt is represented by some none and must never trigger inference. -/
def emitted (receipt : Option (Option Nat)) (siblings : List Nat) : Option Nat :=
  match receipt with
  | some source => source
  | none => match siblings with
    | [only] => some only
    | _ => none

theorem receiptWins (source : Option Nat) (siblings : List Nat) :
    emitted (some source) siblings = source := rfl

theorem noAmbiguousGuess (a b : Nat) (rest : List Nat) :
    emitted none (a :: b :: rest) = none := rfl

theorem uniqueInference (siblings : List Nat) (file : Nat) :
    emitted none siblings = some file ↔ siblings = [file] := by
  cases siblings with
  | nil => simp [emitted]
  | cons x xs => cases xs <;> simp [emitted]

/-- A migration edits an owned base first. A child without an explicit setting
    inherits the resulting value and overrides only an external true. -/
def redirectEdits (owns base : Bool) (child : Option Bool) : Bool × Bool :=
  let editBase := owns && base
  (editBase, child.getD (base && !editBase))

theorem externalBaseUnchanged (base : Bool) (child : Option Bool) :
    (redirectEdits false base child).1 = false := by simp [redirectEdits]

theorem noRedundantOverride (base : Bool) :
    (redirectEdits true base none).2 = false := by cases base <;> rfl

theorem overridesAreEffective (owns base : Bool) (child : Option Bool) :
    let edits := redirectEdits owns base child
    let inherited := base && !edits.1
    (if edits.2 then false else child.getD inherited) = false := by
  simp [redirectEdits]

/-- The cleanup candidates here all refer to existing declarations of sources
    belonging to a selected project. Compare paths after canonicalization. -/
def removeSidecar (tracked directory : Bool) (path : Nat) (outputs : List Nat) : Bool :=
  tracked && !directory && !outputs.contains path

theorem activeOutputsSurvive (tracked directory : Bool) (path : Nat) (outputs : List Nat)
    (selected : path ∈ outputs) : removeSidecar tracked directory path outputs = false := by
  simp [removeSidecar, selected]

theorem removalRequiresOwnership (tracked directory : Bool) (path : Nat) (outputs : List Nat)
    (removed : removeSidecar tracked directory path outputs = true) :
    tracked = true ∧ directory = false ∧ path ∉ outputs := by
  simpa [removeSidecar, and_assoc] using removed

/-- A mock edit requires an unambiguous value import from a runner that
    owns the binding, calling a recognized method. The lexer supplies these
    facts. This rule is intentionally separate from JavaScript scope analysis. -/
def mockEdits (trusted typeOnly ambiguous nested : Bool) (sites : List Nat) : List Nat :=
  if trusted && !typeOnly && !ambiguous && !nested then sites else []

theorem mockEditProvenance (trusted typeOnly ambiguous nested : Bool)
    (sites : List Nat) (site : Nat) :
    site ∈ mockEdits trusted typeOnly ambiguous nested sites ↔
    trusted = true ∧ typeOnly = false ∧ ambiguous = false ∧ nested = false ∧ site ∈ sites := by
  simp [mockEdits, and_assoc]

theorem firstBounded (files : List Bool) : first files ≤ files.length := by
  induction files with
  | nil => simp [first]
  | cons f rest ih => cases f <;> simp [first] <;> omega

/-- A diagnostic may explain a nonzero exit, but never an incomplete run. -/
def finished (nonzero diagnostic crash violation signal timeout : Bool) :=
  (!nonzero || diagnostic) && !(crash || violation || signal || timeout)

theorem completedRequiresCleanExitOrDiagnostic (n d c v s t : Bool)
    (accepted : finished n d c v s t = true) :
    (n = false ∨ d = true) ∧ c = false ∧ v = false ∧ s = false ∧ t = false := by
  simpa [finished, and_assoc] using accepted

inductive Category where
  | error | warning | message | suggestion
  deriving DecidableEq

/-- Counts for identical repeated notices. A retained warning has one
    provenance record even if the compiler reported it several times. -/
def severity (category : Category) (own style : Bool) (copies : Nat) : List Nat :=
  let blocked := if own ∧ category = .error then copies else 0
  [blocked, if style then blocked else 0,
    if own ∧ category = .warning ∧ copies > 0 then 1 else 0]

theorem warningsNeverRefuse (style : Bool) (n : Nat) :
    severity .warning true style (n+1) = [0, 0, 1] := by
  cases style <;> simp [severity]

/-- Per identity (canonical file, code, message), consume the baseline
    occurrences one at a time. A location change does not add an error. -/
def unmatched : Nat → Nat → Nat
  | _, 0 => 0
  | 0, count+1 => count+1
  | before+1, after+1 => unmatched before after

theorem excessOnly (before after : Nat) : unmatched before after = after - before := by
  induction before generalizing after with
  | zero => cases after <;> simp [unmatched]
  | succ before ih => cases after <;> simp [unmatched, ih]

/-- Replacement is published only after the temporary write succeeds. -/
def replaceReceipt (old : Nat) (candidate : Option Nat) := candidate.getD old

theorem failedReplacementsPreserve (old n : Nat) :
    (List.replicate n none).foldl replaceReceipt old = old := by
  induction n with
  | zero => rfl
  | succ n ih => simpa [List.replicate_succ, replaceReceipt] using ih

/-- The formatter continues after a failure but returns the earliest status. -/
def firstFailure : List Nat → Nat
  | [] => 0
  | 0 :: tail => firstFailure tail
  | (n+1) :: _ => n+1

theorem subsequentChunksCannotHide (successes failure : Nat) (later : List Nat) :
    firstFailure (List.replicate successes 0 ++ (failure+1) :: later) = failure+1 := by
  induction successes with
  | zero => rfl
  | succ n ih => simp [List.replicate_succ, firstFailure, ih]

/-- Current and emitted sizes count the command prefix. Each argument size
    already includes its leading space and the bytes added by shell quoting. -/
def chunks (head limit used : Nat) : List Nat → List Nat
  | [] => [used]
  | arg :: rest =>
    if used + arg ≤ limit then chunks head limit (used + arg) rest
    else used :: chunks head limit (head + arg) rest

theorem boundedChunks (head limit used : Nat) (args : List Nat)
    (fits : used ≤ limit) (each : ∀ size ∈ args, head + size ≤ limit) :
    ∀ bytes ∈ chunks head limit used args, bytes ≤ limit := by
  induction args generalizing used with
  | nil => simp [chunks, fits]
  | cons arg rest ih =>
    have tail : ∀ size ∈ rest, head + size ≤ limit := fun s h => each s (by simp [h])
    unfold chunks
    split
    · exact ih _ (by assumption) tail
    · simp only [List.forall_mem_cons]
      exact ⟨fits, ih _ (each arg (by simp)) tail⟩

/-- One candidate file can change spelling only when its rename is recorded.
    The remaining booleans refer to differences from the public baseline. -/
def acceptPack (rename recorded declaration native reordered condition target : Bool) :=
  (!rename || recorded) && !(declaration || native || reordered || condition || target)

theorem acceptedRenameRecorded (recorded d n r c t : Bool)
    (ok : acceptPack true recorded d n r c t = true) :
    recorded = true ∧ d = false ∧ n = false ∧ r = false ∧ c = false ∧ t = false := by
  simpa [acceptPack, and_assoc] using ok

/-- For a broad wildcard and one generated companion, an author's file or
    explicit key takes precedence over the companion exclusion. -/
def excludeCompanion (file explicit foreignOwner outside : Bool) :=
  !(file || explicit || foreignOwner || outside)

theorem authoredEntriesStayPublic (file explicit foreignOwner outside : Bool)
    (authored : file = true ∨ explicit = true) :
    excludeCompanion file explicit foreignOwner outside = false := by
  rcases authored with h | h <;> simp [excludeCompanion, h]

end History

open History Lean

def main : IO Unit := do
  -- Each bit denotes an edge to an earlier vertex. Isolated projects require
  -- no output refresh even when the file belongs to that project.
  let closures := (List.range 64).flatMap fun mask =>
    let edges := fun (i : Nat) => (List.range i).filter fun j => mask.testBit (i * (i-1) / 2 + j)
    (List.range 4).map fun changed => (List.range 4).filter fun i =>
      refresh edges changed 3 i && (!(edges i).isEmpty || (List.range 4).any fun j => (edges j).contains i)
  let selections := (List.range (2^14)).map fun mask =>
    first ((List.range 14).map fun i => mask.testBit i)
  let visibility := (List.range 16).map fun n =>
    visible (n.testBit 0) (n.testBit 1) (n.testBit 2) (n.testBit 3)
  let inference := (List.range 12).map fun n =>
    let siblings := List.range (n % 3)
    let receipt := match n / 3 with
      | 0 => none
      | 1 => some none
      | 2 => some (some 0)
      | _ => some (some 1)
    emitted receipt siblings
  let redirects := (List.range 16).map fun mask =>
    let child := if mask.testBit 2 then some (mask.testBit 3) else none
    let edits := redirectEdits (mask.testBit 0) (mask.testBit 1) child
    [edits.1, edits.2]
  let removals := (List.range 32).map fun mask =>
    let path := if mask.testBit 3 then 1 else 0
    let outputs := if mask.testBit 1 then [2, path] else [2]
    removeSidecar (mask.testBit 0) (mask.testBit 2) path
      (if mask.testBit 4 then outputs.reverse else outputs)
  let sourceChoices := (List.range (2^12)).map fun mask =>
    first ((List.range 12).map fun i => mask.testBit i)
  let mocks := (List.range 48).map fun n =>
    (mockEdits (n.testBit 0) (n.testBit 1) (n.testBit 2) (n.testBit 3) (List.range 8)).length
  let severities := (List.range 11).flatMap fun code =>
    [Category.error, .warning, .message, .suggestion].flatMap fun category =>
      [false, true].map fun own => severity category own (decide (code < 9)) 2
  let completed := (List.range 256).map fun n =>
    finished (n.testBit 0) (n.testBit 1) (n.testBit 2) (n.testBit 3) (n.testBit 4) (n.testBit 5)
  let added := (List.range 16).flatMap fun before =>
    (List.range 16).map fun after => unmatched before after + unmatched 0 1
  let attempts := (List.range 32).map fun n =>
    if (n+1) % 3 = 0 then none else some (n+1)
  let receipts := (attempts.foldl (fun acc entry =>
    replaceReceipt (acc.headD 0) entry :: acc) []).reverse
  let sizes := (List.range 32).map fun n =>
    chunks 5 (8+4*(n+1)) 5 ([3,4,1,2,4].map fun width => 3 + width * (n+1))
  let packs := (List.range 128).map fun n =>
    acceptPack (n.testBit 0) (n.testBit 1) (n.testBit 2) (n.testBit 3)
      (n.testBit 4) (n.testBit 5) (n.testBit 6)
  let exclusions := (List.range 32).map fun n =>
    [n.testBit 2, false].map fun explicit =>
      excludeCompanion (n.testBit 1) explicit (n.testBit 3) (n.testBit 4)
  IO.println (Json.mkObj [("pack", toJson packs), ("privateOutputs", toJson exclusions),
    ("chunks", toJson sizes), ("firstFailure", toJson (firstFailure [7,3,0])),
    ("receipts", toJson receipts), ("severity", toJson severities), ("finished", toJson completed),
    ("added", toJson added), ("sourceChoices", toJson sourceChoices), ("mocks", toJson mocks),
    ("redirects", toJson redirects), ("removals", toJson removals),
    ("closures", toJson closures), ("selections", toJson selections),
    ("visibility", toJson visibility), ("inference", toJson inference)]).compress
