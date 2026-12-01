/-
  VIP-77 Formal Verification in Lean 4:
  Nominal `brand` and Refinement `where` on `schema` Declarations

  Machine-checked with zero `sorry`s:
    lean docs/design/formal/Vip77SchemaBrandWhere.lean

  Complements the SMT-LIB2 Z3 proof in `docs/design/formal/vip77-schema-brand-where.smt2`.
-/

namespace Vip77SchemaBrandWhere

/-- Primitive and composite base schema sorts modeled for VIP-77. -/
inductive BaseType where
  | TString
  | TNumber
  | TInt
  | TBoolean
  | TStruct
  deriving DecidableEq, Repr

/-- Nominal brand identity attached to a schema type. -/
inductive BrandTag where
  | NoBrand
  | Brand (tag : String)
  deriving DecidableEq, Repr

/-- A schema type pairing its structural base with an optional nominal brand. -/
structure SchemaType where
  base : BaseType
  brand : BrandTag
  deriving DecidableEq, Repr

/-- Structural base subtyping (`int` is a subtype of `number`). -/
def baseAssignable (src dst : BaseType) : Bool :=
  (src == dst) || (src == .TInt && dst == .TNumber)

/-- Assignability between branded and unbranded schema types. -/
def assignable (src dst : SchemaType) : Bool :=
  baseAssignable src.base dst.base &&
  (dst.brand == .NoBrand || src.brand == dst.brand)

/-- Theorem 1: Nominal Brand Disjointness (`NoteId` vs `OrgId`). -/
theorem nominal_brand_disjointness
    (b1 b2 : BaseType) (t1 t2 : String) (hne : t1 ≠ t2) :
    assignable ⟨b1, .Brand t1⟩ ⟨b2, .Brand t2⟩ = false := by
  have hneq : (BrandTag.Brand t1 == BrandTag.Brand t2) = false := by
    apply beq_false_of_ne
    intro h
    cases h
    exact hne rfl
  simp [assignable, hneq]

/-- Theorem 2: Unbranded Primitive Cannot Satisfy a Branded Target. -/
theorem unbranded_cannot_satisfy_branded
    (b1 b2 : BaseType) (tag : String) :
    assignable ⟨b1, .NoBrand⟩ ⟨b2, .Brand tag⟩ = false := by
  simp [assignable]

/-- Theorem 3: Branded Value Erases Safely to Unbranded Base (Covariance). -/
theorem branded_erases_to_unbranded
    (b : BaseType) (tag : String) :
    assignable ⟨b, .Brand tag⟩ ⟨b, .NoBrand⟩ = true := by
  cases b <;> simp [assignable, baseAssignable]

/-- Theorem 4: `int` Subtypes `number` While Preserving Nominal Brand Discipline. -/
theorem int_subtypes_number (tag : String) :
    assignable ⟨.TInt, .NoBrand⟩ ⟨.TNumber, .NoBrand⟩ = true ∧
    assignable ⟨.TInt, .Brand tag⟩ ⟨.TNumber, .NoBrand⟩ = true ∧
    assignable ⟨.TNumber, .NoBrand⟩ ⟨.TInt, .NoBrand⟩ = false := by
  simp [assignable, baseAssignable]

/-- Theorem 5: Assignability Is Reflexive and Transitive (Preorder). -/
theorem assignable_refl (s : SchemaType) : assignable s s = true := by
  rcases s with ⟨b, br⟩
  cases b <;> cases br <;> simp [assignable, baseAssignable]

theorem assignable_trans (a b c : SchemaType)
    (hab : assignable a b = true) (hbc : assignable b c = true) :
    assignable a c = true := by
  rcases a with ⟨ba, bra⟩
  rcases b with ⟨bb, brb⟩
  rcases c with ⟨bc, brc⟩
  have hbase : baseAssignable ba bc = true := by
    simp only [assignable, Bool.and_eq_true] at hab hbc
    cases ba <;> cases bb <;> cases bc <;> simp_all [baseAssignable]
  have hbrand : (brc == BrandTag.NoBrand || bra == brc) = true := by
    simp only [assignable, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at hab hbc ⊢
    rcases hbc.2 with hc0 | hbc_eq
    · left; exact hc0
    · rcases hab.2 with hb0 | hab_eq
      · left; rw [← hbc_eq, hb0]
      · right; exact hab_eq.trans hbc_eq
  simp [assignable, hbase, hbrand]

/-- Closed range `lo..hi` (`lo ≤ x ≤ hi`). -/
def inClosed (x lo hi : Int) : Bool :=
  decide (lo ≤ x ∧ x ≤ hi)

/-- Half-open range `lo..<hi` (`lo ≤ x < hi`). -/
def inHalfOpen (x lo hi : Int) : Bool :=
  decide (lo ≤ x ∧ x < hi)

/-- Runtime `Schema.isBetween({ minimum: lo, maximum: hi, exclusiveMaximum })` semantics. -/
def runtimeAccepts (x lo hi : Int) (exclusiveMax : Bool) : Bool :=
  if exclusiveMax then inHalfOpen x lo hi else inClosed x lo hi

/-- Compile-time `EK7704` static literal discharge predicate in `schema_brand_where.go`. -/
def ek7704Rejects (x lo hi : Int) (exclusiveMax : Bool) : Bool :=
  decide (x < lo ∨ x > hi ∨ (exclusiveMax = true ∧ x ≥ hi))

/-- Theorem 6: Closed Range `lo..hi` Is Empty Whenever `lo > hi` (`EK7702`). -/
theorem closed_range_empty_when_inverted (lo hi x : Int) (h : lo > hi) :
    inClosed x lo hi = false := by
  unfold inClosed
  simp only [decide_eq_false_iff_not]
  omega

/-- Theorem 7: Half-Open Range `lo..<hi` Rejects Upper Bound and Empty Ranges (`lo ≥ hi`). -/
theorem half_open_rejects_upper_and_empty (lo hi x : Int) :
    inHalfOpen hi lo hi = false ∧ (lo ≥ hi → inHalfOpen x lo hi = false) := by
  constructor
  · unfold inHalfOpen
    simp only [decide_eq_false_iff_not]
    omega
  · intro h
    unfold inHalfOpen
    simp only [decide_eq_false_iff_not]
    omega

/-- Theorem 8: Static `EK7704` Literal Discharge Is Sound and Exact Against Runtime Decode. -/
theorem ek7704_sound_and_exact (x lo hi : Int) (excl : Bool) :
    ek7704Rejects x lo hi excl = !(runtimeAccepts x lo hi excl) := by
  apply Bool.eq_iff_iff.mpr
  cases excl <;> simp [ek7704Rejects, runtimeAccepts, inClosed, inHalfOpen] <;> omega

theorem ek7704_rejection_implies_runtime_failure (x lo hi : Int) (excl : Bool)
    (h : ek7704Rejects x lo hi excl = true) :
    runtimeAccepts x lo hi excl = false := by
  rw [ek7704_sound_and_exact] at h
  cases hr : runtimeAccepts x lo hi excl
  · rfl
  · rw [hr] at h; contradiction

/-- Branded runtime witness produced by `Schema.brand(tag)`. -/
structure Branded (α : Type) where
  value : α
  tag : String
  deriving DecidableEq, Repr

/-- Evaluation of `Schema.check(p1, ..., pn)` in order. -/
def evalChecks {α : Type} (preds : List (α → Bool)) (x : α) : Option α :=
  if preds.all (fun p => p x) then some x else none

/-- Evaluation of `Schema.brand(tag)` applied after `Schema.check(...)`. -/
def evalBrand {α : Type} (tag : String) : Option α → Option (Branded α)
  | none => none
  | some x => some ⟨x, tag⟩

/-- VIP-77 canonical lowering: `base.pipe(Schema.check(preds...), Schema.brand(tag))`. -/
def evalLoweredSchema {α : Type} (preds : List (α → Bool)) (tag : String) (x : α) :
    Option (Branded α) :=
  evalBrand tag (evalChecks preds x)

/-- Theorem 9: Refinement-Before-Brand Ordering Invariant.
    No branded witness can ever be produced unless every `where` predicate holds. -/
theorem refinement_before_brand_sound
    {α : Type} (preds : List (α → Bool)) (tag : String) (x : α) (out : Branded α)
    (h : evalLoweredSchema preds tag x = some out) :
    out.value = x ∧ out.tag = tag ∧ ∀ p ∈ preds, p x = true := by
  cases hall : preds.all (fun p => p x)
  · simp [evalLoweredSchema, evalChecks, evalBrand, hall] at h
  · simp [evalLoweredSchema, evalChecks, evalBrand, hall] at h
    subst h
    exact ⟨rfl, rfl, fun p hp => List.all_eq_true.mp hall p hp⟩

/-- Theorem 10: Any Failing `where` Predicate Prevents Brand Construction. -/
theorem failing_predicate_blocks_brand
    {α : Type} (preds : List (α → Bool)) (tag : String) (x : α)
    (p : α → Bool) (hp : p ∈ preds) (hfail : p x = false) :
    evalLoweredSchema preds tag x = none := by
  unfold evalLoweredSchema evalChecks evalBrand
  have hnot : preds.all (fun q => q x) = false := by
    cases hall : preds.all (fun q => q x)
    · rfl
    · have htrue := List.all_eq_true.mp hall p hp
      rw [hfail] at htrue
      cases htrue
  simp [hnot]

end Vip77SchemaBrandWhere
